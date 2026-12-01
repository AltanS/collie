import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { hostFor } from "../bridge/host.ts";
import { capture, context, fakeExec, fakeFiles, fakeLinkFs, posixKey, type Scripted } from "./fakes.ts";
import { EXIT } from "./io.ts";
import type { Net } from "./sys.ts";
import { cmdUpdate, runnerEnv, withStoredInstance, type UpdateDeps } from "./update.ts";

// ADR 0194 inside `collie update`: no file of the person's is changed, and what the update passes on
// to the runner and to the build it restarts is the 1.31.0 form (the short word, nothing for the
// first instance), whichever form the person wrote. `cli/update.test.ts` holds the update machinery;
// these cases hold only the instance name through it.

const INST = "/inst";
const current = `${INST}/current/bin/collie`;
const restartCall = `${INST}$ ${current} restart`;

let home: string;
let configDir: string;
let envPath: string;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "collie-update-instance-"));
  configDir = join(home, ".config", "herdr", "plugins", "config", "herdr.collie-next");
  mkdirSync(configDir, { recursive: true });
  envPath = join(configDir, ".env");
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

/** A binary install at `at`, with `others` beside it, for the instance `instance`. */
function harness(opts: { at: string; others: string[]; instance: string; currentSays: string; env?: Record<string, string>; answers?: Scripted["answers"] }) {
  const io = capture();
  const root = `${INST}/versions/${opts.at}`;
  const envAtRestart: (string | null)[] = [];
  const exec = fakeExec({
    answers: [
      [`git -C ${root} rev-parse --show-prefix`, { code: 1 }],
      [
        `${INST}$ ${current} restart`,
        {
          perCall: () => {
            // What the build that is about to start would read, at the moment it starts.
            envAtRestart.push(readOrNull(envPath));
            return { code: 0 };
          },
        },
      ],
      [`${current} version`, { stdout: `${opts.currentSays}\n` }],
      [`${current} hooks status --check`, { code: EXIT.OK }],
      [`${current} skill status --check`, { code: EXIT.OK }],
      ...(opts.answers ?? []),
    ],
  });
  const files = fakeFiles({ [`${root}/bin/collie`]: "BINARY", [`${root}/herdr-plugin.toml`]: `version = "${opts.at}"\n` });
  for (const v of opts.others) files.write(`${INST}/versions/${v}/bin/collie`, "OTHER BINARY");
  const link = fakeLinkFs({ [`${INST}/current`]: { kind: "symlink", target: root } });
  const net: Net = {
    probe: () => Promise.resolve({ ok: false, failure: { status: null, message: "none" } }),
    tlsCertificate: () => Promise.resolve({ ok: false, failure: { status: null, message: "none" } }),
    download: () => Promise.resolve({ ok: false, failure: { status: null, message: "none" } }),
    getJson: (url) =>
      url.includes("/api/health")
        ? Promise.resolve({ ok: true as const, value: { version: opts.currentSays, deposed: false } })
        : Promise.resolve({ ok: false as const, failure: { status: null, message: "none" } }),
  };
  let restarts = 0;
  let now = 1_700_000_000_000;
  const deps: UpdateDeps = {
    ctx: context(opts.env ?? {}, { root, instance: opts.instance, home, configDir }),
    io,
    exec,
    files,
    link,
    net,
    host: hostFor("linux"),
    arch: "x64",
    restart: () => {
      restarts++;
      envAtRestart.push(readOrNull(envPath));
      return Promise.resolve(EXIT.OK);
    },
    now: () => now,
    sleep: (ms: number) => {
      now += ms;
      return Promise.resolve();
    },
    pid: 4242,
    execPath: `${root}/bin/collie`,
  };
  /** The env override each call to `current` was given, by its call line. */
  const overrideOf = (call: string) => exec.overrides.find((o) => posixKey(o.call) === call)?.env;
  return { deps, io, exec, files, envAtRestart, overrideOf, restarts: () => restarts };
}

function readOrNull(path: string): string | null {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
}

describe("collie update --rollback", () => {
  test("a full name a person wrote into the .env is left as it is: Collie rewrites no file", async () => {
    writeFileSync(envPath, "COLLIE_PORT=8788\nCOLLIE_INSTANCE=collie-next\n", { mode: 0o600 });
    const h = harness({ at: "9.0.0", others: ["1.0.0"], instance: "collie-next", currentSays: "1.0.0" });
    expect(await cmdUpdate(h.deps, ["--rollback"])).toBe(EXIT.OK);
    expect(readFileSync(envPath, "utf8")).toBe("COLLIE_PORT=8788\nCOLLIE_INSTANCE=collie-next\n");
    // The restart is the one 1.31.0 made: in process, through the service manager.
    expect(h.restarts()).toBe(1);
    expect(h.exec.calls).not.toContain(restartCall);
  });

  test("the first instance: the same flip and restart", async () => {
    writeFileSync(envPath, "COLLIE_PORT=8787\n", { mode: 0o600 });
    const h = harness({ at: "9.0.0", others: ["1.0.0"], instance: "collie", currentSays: "1.0.0" });
    expect(await cmdUpdate(h.deps, ["--rollback"])).toBe(EXIT.OK);
    expect(h.restarts()).toBe(1);
    expect(readFileSync(envPath, "utf8")).toBe("COLLIE_PORT=8787\n");
  });
});

describe("the update runner gets the 1.31.0 form", () => {
  // `handOff` starts the runner with exactly these values (`--setenv` under systemd-run), and the
  // runner's restart and smoke inherit them: an older build there reads them as 1.31.0 did.
  test("a named instance: the short word, over a full name the person's shell carried", () => {
    expect(runnerEnv({ COLLIE_INSTANCE: "collie-next", COLLIE_PORT: "8788" }, "collie-next")).toMatchObject({ COLLIE_INSTANCE: "next" });
    expect(runnerEnv({}, "collie-next")).toMatchObject({ COLLIE_INSTANCE: "next" });
  });
  test("the first instance: no COLLIE_INSTANCE at all", () => {
    expect(runnerEnv({ COLLIE_INSTANCE: "collie" }, "collie").COLLIE_INSTANCE).toBeUndefined();
  });
  test("the transient runner unit's --setenv values: the same form", () => {
    expect(withStoredInstance({ COLLIE_INSTANCE: "collie-next", HOME: "/h" }, "collie-next")).toEqual({ COLLIE_INSTANCE: "next", HOME: "/h" });
    expect(withStoredInstance({ COLLIE_INSTANCE: "collie", HOME: "/h" }, "collie")).toEqual({ HOME: "/h" });
  });
});
