import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { runBeaconEmit } from "./beacon.ts";
import { loadContext, type Environment } from "./context.ts";
import { fakeFiles, posixKey } from "./fakes.ts";
import { EXIT } from "./io.ts";
import { codexHookDeps, HOOK_CONTEXT } from "./program.ts";
import { isolateTestProcess } from "./test-isolation.ts";

// A scratch HOME and no Herdr for every test here (round 9 point 2, cli/test-isolation.ts).
isolateTestProcess();

// ADR 0194 and the hook: a pane started under an older build keeps `COLLIE_INSTANCE=next` in its
// environment for as long as it lives. `beacon emit` builds its context inside the swallow
// (`runBeaconEmit`), so a context that refused the short value would mean silence: no beacon, no
// error, and a pane that reads as having no session. The short value must still resolve, and emit.

const AGENT_PID = 4242;
const STAT = `${AGENT_PID} (claude) S 4200 ${Array.from({ length: 17 }, (_v, i) => i).join(" ")} 987654 0 0`;
const TMUX: Environment = { TMUX_PANE: "%7", TMUX: "/tmp/tmux-1000/default,3311,0" };
const PAYLOAD = JSON.stringify({
  session_id: "ff2dd3c2-e3d5-40db-9474-eea02e606c6c",
  transcript_path: "/home/tester/.claude/projects/-x/y.jsonl",
  cwd: "/home/tester/work",
  hook_event_name: "UserPromptSubmit",
});

let home: string;
let stateDir: string;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "collie-beacon-instance-"));
  stateDir = join(home, "state-next");
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

function instance(dotenvName: string): void {
  const dir = join(home, ".config", "herdr", "plugins", "config", "herdr.collie-next");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, ".env"), `COLLIE_PORT=8788\nCOLLIE_INSTANCE=${dotenvName}\nCOLLIE_STATE_DIR=${stateDir}\n`, { mode: 0o600 });
}

async function emitFromPane(env: Environment) {
  const files = fakeFiles({ [`/proc/${AGENT_PID}/stat`]: STAT });
  const code = await runBeaconEmit(() => ({
    // The hooks' own context policy (cli/program.ts): a full name in the file is named, never a stop.
    ctx: loadContext(() => {}, { ...HOOK_CONTEXT, ambient: { HOME: home, XDG_CONFIG_HOME: join(home, ".config"), ...TMUX, ...env } }),
    files,
    readStdin: () => Promise.resolve(PAYLOAD),
    agentPid: AGENT_PID,
    now: () => 1_700_000_000_000,
    uid: 1000,
    pidProbe: { platform: "linux" },
  }));
  // The fake keeps its keys in the POSIX spelling (`posixKey`), also on Windows.
  const beacons = posixKey(join(stateDir, "beacons"));
  const written = [...files.entries.keys()].filter((p) => p.startsWith(beacons) && p.endsWith(".json"));
  return { code, written };
}

describe("beacon emit in a pane that still holds the short name", () => {
  test("a full name in the .env (refused by an ordinary verb): the hook still writes the beacon", async () => {
    instance("collie-next");
    const { code, written } = await emitFromPane({ COLLIE_INSTANCE: "next" });
    expect(code).toBe(EXIT.OK);
    expect(written).toHaveLength(1);
  });

  test("the .env still short too: the beacon is written", async () => {
    instance("next");
    const { code, written } = await emitFromPane({ COLLIE_INSTANCE: "next" });
    expect(code).toBe(EXIT.OK);
    expect(written).toHaveLength(1);
  });

  test("a pane started under this build (full name) writes the same beacon", async () => {
    instance("collie-next");
    const { written } = await emitFromPane({ COLLIE_INSTANCE: "collie-next" });
    expect(written).toHaveLength(1);
  });
});

// The Codex hook verb builds its context in cli/program.ts from the real environment, then swallows any
// error (cli/codex-hook.ts). A context that stopped on the one guard's case would mean no edge and no
// beacon, and nothing that says why. Its context follows the slip as every other hook's does.
describe("beacon codex-hook in an environment that names the full name", () => {
  const KEYS = ["HOME", "XDG_CONFIG_HOME", "COLLIE_INSTANCE", "HERDR_PLUGIN_CONFIG_DIR"] as const;
  let kept: Partial<Record<(typeof KEYS)[number], string>>;
  beforeEach(() => {
    kept = Object.fromEntries(KEYS.flatMap((key) => (process.env[key] === undefined ? [] : [[key, process.env[key]!]])));
    for (const key of KEYS) delete process.env[key];
    process.env.HOME = home;
    process.env.XDG_CONFIG_HOME = join(home, ".config");
    process.env.COLLIE_INSTANCE = "collie-next";
  });
  afterEach(() => {
    for (const key of KEYS) delete process.env[key];
    Object.assign(process.env, kept);
  });

  test("an ordinary verb stops there, and the codex-hook context does not", () => {
    instance("next");
    expect(() => loadContext(() => {})).toThrow();
    expect(() => codexHookDeps()).not.toThrow();
  });
});
