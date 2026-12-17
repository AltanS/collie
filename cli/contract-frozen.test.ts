import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { hostname, tmpdir, userInfo } from "node:os";
import { join } from "node:path";

import { FROZEN, type FrozenKind } from "../integration/cli-contract/frozen.ts";
import type { Environment } from "./context.ts";
import { capture, context, fakeFiles, HOME, STATE, type FakeFiles, type Scripted } from "./fakes.ts";
import { EXIT, type Io } from "./io.ts";
import { COMMANDS, run } from "./program.ts";
import { isolateTestProcess } from "./test-isolation.ts";
import { type BeaconEmitDeps, cmdBeaconEmit, type ProcessInfo, runBeaconEmit } from "./beacon.ts";
import { type BeaconAsksDeps, cmdBeaconAsks, runBeaconAsks } from "./beacon-asks.ts";
import { type CodexHookDeps, cmdCodexHook, runCodexHook } from "./codex-hook.ts";
import { cmdCodexNotify, runCodexNotify } from "./codex-notify.ts";
import { cmdBeaconHold, type HoldDeps, runBeaconHold } from "./hold.ts";
import { cmdBeaconStatusline, type StatusLineDeps } from "./statusline.ts";

import type { BeaconMatcher } from "../bridge/beacon/decorate.ts";
import { askInput, askRig, ONE, posted } from "../bridge/hill/ask-rig.ts";
import type { JsonObject } from "../bridge/json.ts";
import type { SendResult, WalkyHost, WalkyPane } from "../bridge/walky/deliver.ts";
import { WalkyLog } from "../bridge/walky/log.ts";
import { WalkyService } from "../bridge/walky/service.ts";
import { spaceOf } from "../bridge/walky/space.ts";
import { type PlaceTarget, WalkyServer, walkySocketPath } from "../bridge/walky/socket.ts";
import type { HillDecision } from "../web/src/lib/hill/wire.ts";
import { parseJsonObject } from "../web/src/lib/json.ts";
import { cmdWalkyAsk, cmdWalkyAsks } from "./ask.ts";
import { cmdHillState, type HillDeps } from "./hill.ts";
import { takePlainFlag } from "./render.ts";
import { realFiles } from "./sys.ts";
import { askSocket, cmdWalky, cmdWalkyCancel, cmdWalkyInbox, cmdWalkyOff, cmdWalkyOn, cmdWalkyReply, cmdWalkySend, cmdWalkyStatus, cmdWalkyWho, type WalkyDeps } from "./walky.ts";

import { type ApiDeps, cmdApi } from "./api.ts";
import { cmdMcp, type McpDeps } from "./mcp.ts";
import { cmdTheme, cmdThemeCheck, type ThemeFiles } from "./theme-check.ts";
import { cmdThemeSkill } from "./theme-skill.ts";
import { cmdTrickGuide } from "./trick-guide.ts";
import { cmdTrickPropose } from "./trick-propose.ts";
import { cmdTrickView, type ViewDeps } from "./trick-view.ts";
import { cmdTrickDev } from "./trick-dev.ts";
import { cmdTrickCheck, cmdTrickInit, cmdTrickSkill, type TrickDeps } from "./trick.ts";
import type { Files } from "./sys.ts";
import { localSecretPath } from "../bridge/local-secret.ts";
import { cmdSessions, type SessionsDeps } from "./sessions.ts";
import { cmdRestart, cmdStart, cmdStatus, cmdStop, cmdUninstall, cmdUrl, type LifecycleDeps } from "./lifecycle.ts";
import { BINARY, type Harness as LifecycleHarness, type HarnessOptions as LifecycleOptions, harness as lifecycleRig } from "./lifecycle.rig.ts";
import { cmdUpdate } from "./update.ts";
import { GIT, harness as updateRig, type Harness as UpdateHarness, type HealthReply, STAGED_TARGET, LS_REMOTE, MANAGED, SHALLOW, TAG_REMOTE } from "./update.rig.ts";
import { cmdPushKeys, type PushKeysDeps } from "./push-keys.ts";
import { cmdPushTest } from "./push.ts";

// @@IMPORTS@@

// THE BYTE TESTS OF THE FROZEN VERBS (M116 spec 01). One golden file per pinned row and kind, in
// `integration/cli-contract/golden/`, recorded from the code as it was on 2026-12-03. A run compares the
// WHOLE stdout, the WHOLE stderr and the exit code of each case with its golden. A plain run never writes
// one: a missing golden is a failure, and so is a changed byte.
//
// To record on purpose (a wanted change, named in the milestone and the changelog):
//   CONTRACT_GOLDEN_RECORD=1 bun test cli/contract-frozen.test.ts
// then read the diff of `integration/cli-contract/golden/` before you commit it.
//
// Every case runs in process, against fakes, with no terminal. The verbs that need a bridge talk to a
// scripted one, or to a real `WalkyServer` on a socket in a scratch folder, as their own suites do. Nothing
// here reaches a real state folder, a real config, a real Herdr or a service: `isolateTestProcess` gives the
// run a scratch HOME and a PATH with no `herdr`. The two verbs whose text names the install (`version`,
// `skill`) run in a child process whose `COLLIE_PLUGIN_ROOT` names a fixture checkout, so a version string is
// the fixture's, whatever other test file ran first.

isolateTestProcess();

/** The switch that records. Not a `COLLIE_` name: it is no setting of the product. */
const RECORD = process.env.CONTRACT_GOLDEN_RECORD === "1";
const GOLDEN = join(import.meta.dir, "..", "integration", "cli-contract", "golden");

// ── The scratch the cases share ─────────────────────────────────────────────────────────────────────────
// A random folder name must never reach a golden: every scratch folder is registered, and its path is
// replaced by `<scratch>` in the text that is compared.

const scratches: string[] = [];
function scratchDir(label: string): string {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), `contract-${label}-`)));
  scratches.push(dir);
  return dir;
}
afterAll(() => {
  for (const dir of scratches) rmSync(dir, { recursive: true, force: true });
});

/** The fixture checkout: its `herdr-plugin.toml` is where a version is read from. */
const FIXTURE_ROOT = scratchDir("root");
writeFileSync(join(FIXTURE_ROOT, "herdr-plugin.toml"), 'id = "herdr.collie"\nversion = "9.9.9"\n');
mkdirSync(join(FIXTURE_ROOT, "web", "dist"), { recursive: true });

/** Where the fakes put a home. The golden says `/fake/home`: a fixed, plainly invented path. */
const FAKE_HOME = "/fake/home";

const WINDOWS = process.platform === "win32";

// WINDOWS SPELLS A PATH ITS OWN WAY, AND THE GOLDEN IS POSIX. The verbs print a path as the host builds it, so on
// Windows `<scratch>/config/.env` reads `<scratch>\config\.env`, a fake `/cfg` reads `\cfg`, `/opt/collie` reads
// `D:\opt\collie`, and a path inside a JSON string doubles its backslashes. None of that is a promise of the verb,
// so the text is folded to the golden's spelling before it is compared: the drive goes and every separator of a
// path becomes `/`. Only a run that starts at a known path root is folded (`<scratch>`, a drive, a fake root, `./`),
// so a backslash in prose or in a JSON escape stays as it is. The golden is never touched.
const SEP_RUN = String.raw`(?:\\{1,2}[\w.@~+-]+)+`;
const FAKE_ROOTS = ["cfg", "state", "opt", "fake"].join("|");
const PATH_RUNS = [
  new RegExp(String.raw`<scratch>${SEP_RUN}`, "gu"),
  new RegExp(String.raw`(?<!\w)[A-Za-z]:${SEP_RUN}`, "gu"),
  new RegExp(String.raw`(?<![\w>])\\{1,2}(?:${FAKE_ROOTS})(?:\\{1,2}[\w.@~+-]+)*`, "gu"),
  new RegExp(String.raw`(?<=\./[\w.@~+-]+)${SEP_RUN}`, "gu"),
];

/** The text with every Windows path spelled as the golden spells it. Only on Windows; elsewhere it is the text. */
function posixPaths(text: string): string {
  if (!WINDOWS) return text;
  let out = text;
  for (const dir of scratches) out = out.replaceAll(dir.replaceAll("\\", "\\\\"), "<scratch>");
  for (const spelling of PATH_RUNS) out = out.replace(spelling, (found) => found.replace(/^[A-Za-z]:/u, "").replace(/\\{1,2}/gu, "/"));
  return out;
}

function normal(text: string): string {
  let out = text.replaceAll(HOME, FAKE_HOME);
  for (const dir of scratches) out = out.replaceAll(dir, "<scratch>");
  out = posixPaths(out);
  // An edge file's name ends in a random word, and a child's run time is a clock reading: neither is a promise.
  return out.replace(/(\/edges\/\d+-\d+-)[0-9a-f]{8}(\.json)/gu, "$1<random>$2").replace(/ran in \d+ ms/gu, "ran in <n> ms");
}

// ── What a case observes ────────────────────────────────────────────────────────────────────────────────

type Cap = Io & { readonly stdout: string[]; readonly stderr: string[] };

/** One step of a case: its label, its exit code, and the whole of what it wrote, line by line. */
async function observe(label: string, body: (io: Cap) => number | Promise<number>, extra?: () => string, printed: readonly string[] = []): Promise<string> {
  const io = capture();
  const code = await body(io);
  // `printed` is what a verb wrote to stdout through a seam of its own (a hook's decision), not through `Io`.
  return section(label, code, [...io.stdout, ...printed], io.stderr, extra === undefined ? "" : extra());
}

function section(label: string, code: number, stdout: readonly string[], stderr: readonly string[], extra: string): string {
  const lines = [`== ${label} ==`, `exit: ${String(code)}`, "--- stdout", ...stdout.map((line) => `${line}`), "--- stderr", ...stderr.map((line) => `${line}`)];
  if (extra !== "") lines.push("--- also", extra);
  return `${lines.join("\n")}\n`;
}

/** What a run wrote into a fake filesystem, beyond what it was seeded with: path, then text, sorted by path. */
function written(files: FakeFiles, seeded: ReadonlySet<string>): string {
  const rows = [...files.entries].filter(([path]) => !seeded.has(path)).toSorted(([a], [b]) => a.localeCompare(b));
  if (rows.length === 0) return "(nothing written)";
  return rows.map(([path, entry]) => `${path}\n${entry.text.trimEnd()}`).join("\n");
}

/** The table's own route, as `main.ts` takes it: for the verbs whose answer needs no bridge and no deps of ours. */
async function viaRun(label: string, argv: readonly string[]): Promise<string> {
  return await observe(label, (io) => run(argv, io, COMMANDS));
}

/**
 * The same call in a child process: `bun cli/main.ts <argv>` with a scratch home and the fixture checkout.
 * For the verbs whose text names the install (`version`, `skill`): `pluginRoot()` is resolved once per
 * process, so in one `bun test` run the first test file to ask decides it for every file after it. A
 * child gets its own, and the golden does not depend on which files ran before.
 */
async function viaChild(label: string, argv: readonly string[]): Promise<string> {
  const home = scratchDir("child-home");
  const child = Bun.spawn([process.execPath, join(import.meta.dir, "main.ts"), ...argv], {
    cwd: home,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: home, XDG_STATE_HOME: join(home, "state"), XDG_CONFIG_HOME: join(home, "config"), COLLIE_PLUGIN_ROOT: FIXTURE_ROOT },
  });
  const [code, stdout, stderr] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  const lines = (text: string): string[] => (text === "" ? [] : text.replace(/\n$/u, "").split("\n"));
  return section(label, code, lines(stdout), lines(stderr), "");
}

// ── The cases ───────────────────────────────────────────────────────────────────────────────────────────

// Cold `bun cli/main.ts` startup on Windows CI runners can take 5 to 7s under load, exceeding Bun's 5s default.
const DEFAULT_CASE_TIMEOUT_MS = 5_000;
const CHILD_CASE_TIMEOUT_MS = 30_000;

interface Case {
  readonly id: string;
  readonly kind: FrozenKind;
  readonly run: () => Promise<string>;
  readonly timeout?: number;
}

const CASES: Case[] = [];

function row(id: string, kind: FrozenKind, body: () => Promise<string>, timeout?: number): void {
  CASES.push(timeout === undefined ? { id, kind, run: body } : { id, kind, run: body, timeout });
}

/** The help of a row: the table's own `--help` for its words. */
function helpOf(id: string, words: readonly string[], via: typeof viaRun = viaRun): void {
  row(id, "help", async () => await via(`collie ${words.join(" ")} --help`, [...words, "--help"]), via === viaChild ? CHILD_CASE_TIMEOUT_MS : undefined);
}

// ── The hook verbs ──────────────────────────────────────────────────────────────────────────────────────
// A hook prints nothing a harness could read as a block and exits 0 on EVERY path (cli/beacon.ts header).
// Their "usage error" is the call that does nothing: no multiplexer, a payload that is not JSON, a missing
// file, a build that throws. Each is silent with exit 0. The success path is a call that writes: the golden
// then holds the files it wrote, because the bytes of a beacon and an edge are the contract with the bridge.

const AGENT_PID = 4242;
const START_TIME = 987_654;
const PROC = `/proc/${String(AGENT_PID)}/stat`;
/** A real `/proc/<pid>/stat` shape: the comm field carries spaces and brackets on purpose. */
const STAT = `${String(AGENT_PID)} (claude (dev)) S 4200 ${Array.from({ length: 17 }, (_v, i) => i).join(" ")} ${String(START_TIME)} 0 0`;
const TMUX: Environment = { TMUX_PANE: "%7", TMUX: "/tmp/tmux-1000/default,3311,0" };
const SESSION_ID = "ff2dd3c2-e3d5-40db-9474-eea02e606c6c";
const NOW = 1_700_000_000_000;

function hookPayload(over: JsonObject = {}): string {
  return JSON.stringify({ session_id: SESSION_ID, cwd: "/work/repo", hook_event_name: "Stop", ...over });
}

/** The world of `beacon emit`: a fake `/proc`, fake files, a pinned clock, a pinned probe. */
function emitWorld(over: { env?: Environment; stdin?: string; proc?: string | null } = {}) {
  const seed = over.proc === null ? {} : { [PROC]: over.proc ?? STAT };
  const files = fakeFiles(seed);
  const deps: BeaconEmitDeps = {
    ctx: context(over.env ?? TMUX, { home: FAKE_HOME }),
    files,
    readStdin: () => Promise.resolve(over.stdin ?? hookPayload()),
    agentPid: AGENT_PID,
    now: () => NOW,
    uid: 1000,
    pidProbe: { platform: "linux" },
  };
  return { deps, files, seeded: new Set(Object.keys(seed)) };
}

row("beacon-emit", "usage", async () => {
  const steps: string[] = [];
  const none = emitWorld({ env: {} });
  steps.push(await observe("no multiplexer: nothing read, nothing written", async () => await cmdBeaconEmit(none.deps), () => written(none.files, none.seeded)));
  const garbage = emitWorld({ stdin: "this is not json" });
  steps.push(await observe("a payload that is not JSON", async () => await cmdBeaconEmit(garbage.deps), () => written(garbage.files, garbage.seeded)));
  const lost = emitWorld({ proc: null });
  steps.push(await observe("a missing /proc file: the agent's start time is unknown", async () => await cmdBeaconEmit(lost.deps), () => written(lost.files, lost.seeded)));
  steps.push(await observe("the context fails to load: the verb still ends with exit 0", async () => await runBeaconEmit(() => {
    throw new Error("COLLIE_INSTANCE names an instance with no port");
  })));
  return steps.join("");
});
helpOf("beacon-emit", ["beacon", "emit"]);
row("beacon-emit", "success", async () => {
  const w = emitWorld();
  return await observe("a Stop event inside tmux: one edge and one beacon", async () => await cmdBeaconEmit(w.deps), () => written(w.files, w.seeded));
});

const CODEX_SOCKET = "/run/user/1000/herdr/herdr.sock";
const CODEX_DAEMON = ["/opt/codex/bin/codex", "app-server", "--listen", "unix://", "--manage"];

/** The world of `beacon emit codex`: a TUI in a Herdr pane, and the daemon that runs the notify command. */
function codexNotifyWorld(over: { daemonOnly?: boolean } = {}) {
  const stat = (pid: number, start: number): string => `${String(pid)} (codex) S 1 ${Array.from({ length: 17 }, (_v, i) => i).join(" ")} ${String(start)} 0 0`;
  const env = (pane: string): string => `${["CODEX_HOME=/opt/codex-home", `HERDR_PANE_ID=${pane}`, `HERDR_SOCKET_PATH=${CODEX_SOCKET}`].join("\u0000")}\u0000`;
  const seed = {
    "/proc/500/cmdline": "codex\u0000",
    "/proc/500/environ": env("w9:p1"),
    "/proc/500/stat": stat(500, 100),
    "/proc/600/cmdline": `${CODEX_DAEMON.join("\u0000")}\u0000`,
    "/proc/600/environ": env("w9:p1"),
    "/proc/600/stat": stat(600, 120),
  };
  const files = fakeFiles(over.daemonOnly === true ? {} : seed);
  if (over.daemonOnly !== true) {
    files.realPaths.set("/proc/500/cwd", "/work/proj");
    files.realPaths.set("/proc/600/cwd", "/work/proj");
  }
  const deps: BeaconEmitDeps = { ctx: context({}, { home: FAKE_HOME }), files, readStdin: () => Promise.resolve(""), agentPid: 600, now: () => NOW, uid: 1000 };
  return { deps, files, seeded: new Set(Object.keys(over.daemonOnly === true ? {} : seed)) };
}

const NOTIFY = JSON.stringify({ type: "agent-turn-complete", "thread-id": "019a-thread", "turn-id": "019a-turn", cwd: "/work/proj", client: "codex-tui", "input-messages": ["say hi"], "last-assistant-message": "hi" });

row("beacon-emit-codex", "usage", async () => {
  const steps: string[] = [];
  const none = codexNotifyWorld();
  steps.push(await observe("no payload argument", () => cmdCodexNotify(none.deps, []), () => written(none.files, none.seeded)));
  const other = codexNotifyWorld();
  steps.push(await observe("an event this verb does not take", () => cmdCodexNotify(other.deps, [JSON.stringify({ type: "approval-requested", cwd: "/work/proj" })]), () => written(other.files, other.seeded)));
  const lost = codexNotifyWorld({ daemonOnly: true });
  steps.push(await observe("a parent process that is unknown", () => cmdCodexNotify(lost.deps, [NOTIFY]), () => written(lost.files, lost.seeded)));
  steps.push(await observe("the context fails to load: the verb still ends with exit 0", () => runCodexNotify(() => {
    throw new Error("no context");
  }, [NOTIFY])));
  return steps.join("");
});
helpOf("beacon-emit-codex", ["beacon", "emit", "codex"]);
row("beacon-emit-codex", "success", async () => {
  const w = codexNotifyWorld();
  return await observe("a turn that completed: one stop edge for the TUI's pane", () => cmdCodexNotify(w.deps, [NOTIFY]), () => written(w.files, w.seeded));
});

/** A hook socket the safety check takes: a socket of this uid, in a private folder. */
function hookSocketWorld(socket: string, extraSeed: Record<string, string> = {}): FakeFiles {
  const files = fakeFiles(extraSeed);
  files.mkdirp("/s", 0o700);
  files.mkdirp(socket.slice(0, socket.lastIndexOf("/")), 0o700);
  files.entryTypes.set(socket, "other");
  return files;
}

const HOLD_SOCKET = "/s/hold/sock";
const HOLD_PAYLOAD = JSON.stringify({ hook_event_name: "PermissionRequest", tool_name: "Bash", tool_input: { command: "mkfifo fixture-fifo", description: "Make a fifo" }, cwd: "/work/repo" });

/** A bridge's side of one hold connection: it sees the request line and answers with `reply`, if it does. */
function holdWorld(reply: string | null, over: { env?: Environment; stdin?: string } = {}) {
  const sent: string[] = [];
  const printed: string[] = [];
  const files = hookSocketWorld(HOLD_SOCKET, { [PROC]: STAT });
  const deps: HoldDeps = {
    ctx: context(over.env ?? TMUX, { home: FAKE_HOME }),
    files,
    readStdin: () => Promise.resolve(over.stdin ?? HOLD_PAYLOAD),
    agentPid: AGENT_PID,
    now: () => NOW,
    uid: undefined,
    pidProbe: { platform: "linux" },
    sockets: () => [HOLD_SOCKET],
    connect: async () => {
      let onLine: (line: string) => void = () => undefined;
      return {
        send: (line) => {
          sent.push(line.trimEnd());
          if (reply !== null && sent.length === 1) queueMicrotask(() => onLine(reply));
        },
        onLine: (listener) => {
          onLine = listener;
        },
        onClose: () => undefined,
        close: () => undefined,
      };
    },
    print: async (text) => void printed.push(text),
    after: () => () => undefined,
  };
  return { deps, sent, printed };
}

row("beacon-hold", "usage", async () => {
  const steps: string[] = [];
  const none = holdWorld(null, { env: {} });
  steps.push(await observe("no multiplexer: the bridges only hear that nothing was held", async () => await cmdBeaconHold(none.deps), () => `sent to the bridge: ${JSON.stringify(none.sent)}`, none.printed));
  const garbage = holdWorld(null, { stdin: "this is not json" });
  steps.push(await observe("a payload that is not JSON", async () => await cmdBeaconHold(garbage.deps), () => `sent to the bridge: ${JSON.stringify(garbage.sent)}`, garbage.printed));
  steps.push(await observe("the context fails to load: the verb still ends with exit 0", async () => await runBeaconHold(() => {
    throw new Error("no context");
  })));
  return steps.join("");
});
helpOf("beacon-hold", ["beacon", "hold"]);
row("beacon-hold", "success", async () => {
  const w = holdWorld(JSON.stringify({ decision: "allow" }));
  return await observe("a permission request that a person allows on the phone", async () => await cmdBeaconHold(w.deps), () => `sent to the bridge: ${JSON.stringify(w.sent)}`, w.printed);
});

const ASKS_SOCKET = "/s/asks/sock";
const ASKS_LIST = { ok: true, remind: "full", asks: [{ id: "ak_aaaaaaaaaaaa", title: "Ship the retry fix before the migration?" }] };

/** The world of `beacon asks`: one live bridge whose Asks switch reads on, and what it answers. */
function asksWorld(answer: string | null, payload: JsonObject) {
  const asked: string[] = [];
  const printed: string[] = [];
  const files = hookSocketWorld(ASKS_SOCKET, { [`/state${ASKS_SOCKET}/asks/switch.json`]: JSON.stringify({ v: 1, on: true, at: "2026-11-23T00:00:00.000Z" }) });
  const deps: BeaconAsksDeps = {
    ctx: context(TMUX, { home: FAKE_HOME }),
    files,
    uid: undefined,
    readStdin: async () => JSON.stringify(payload),
    bridges: () => [{ socket: ASKS_SOCKET, stateDir: `/state${ASKS_SOCKET}` }],
    ask: async (_path, line) => {
      asked.push(line.trimEnd());
      return answer;
    },
    print: async (text) => void printed.push(text),
    binary: () => "/opt/collie/bin/collie",
    now: () => 5_000_000,
    after: () => () => undefined,
  };
  return { deps, asked, printed };
}

const ASKS_START = { session_id: "s1", cwd: "/repo", hook_event_name: "SessionStart", source: "clear" };

row("beacon-asks", "usage", async () => {
  const steps: string[] = [];
  const startup = asksWorld(JSON.stringify(ASKS_LIST), { ...ASKS_START, source: "startup" });
  steps.push(await observe("a session start that gets nothing: no bridge is asked", async () => await cmdBeaconAsks(startup.deps), () => `asked the bridge: ${JSON.stringify(startup.asked)}`, startup.printed));
  const refused = asksWorld(JSON.stringify({ ok: false, error: "not here" }), ASKS_START);
  steps.push(await observe("a bridge that refuses: silence", async () => await cmdBeaconAsks(refused.deps), () => `asked the bridge: ${JSON.stringify(refused.asked)}`, refused.printed));
  steps.push(await observe("the context fails to load: the verb still ends with exit 0", async () => await runBeaconAsks(() => {
    throw new Error("no context");
  })));
  return steps.join("");
});
helpOf("beacon-asks", ["beacon", "asks"]);
row("beacon-asks", "success", async () => {
  const w = asksWorld(JSON.stringify(ASKS_LIST), ASKS_START);
  return await observe("a session start after /clear: the open asks as context, one JSON line", async () => await cmdBeaconAsks(w.deps), () => `asked the bridge: ${JSON.stringify(w.asked)}`, w.printed);
});

const OWN_STATUSLINE = "printf 'ready'";

function statusLineWorld(stdin: string) {
  const files = fakeFiles();
  const ran: string[] = [];
  const deps: StatusLineDeps = {
    ctx: context(TMUX, { home: FAKE_HOME }),
    files,
    readStdin: async () => stdin,
    uid: 1000,
    run: async (command, input) => {
      ran.push(`${command}\n<<< ${input}`);
      return 0;
    },
    now: () => NOW,
  };
  return { deps, files, seeded: new Set<string>(), ran };
}

const STATUSLINE_DOC = JSON.stringify({
  session_id: SESSION_ID,
  model: { id: "claude-opus-5-5", display_name: "Opus" },
  context_window: { used_percentage: 42, remaining_percentage: 58, context_window_size: 200000 },
  rate_limits: { five_hour: { used_percentage: 23.5, resets_at: 1_800_003_600 }, seven_day: { used_percentage: 41.2, resets_at: 1_800_500_000 } },
});
const STATUSLINE_TOKEN = Buffer.from(OWN_STATUSLINE, "utf8").toString("base64url");

row("beacon-statusline", "usage", async () => {
  const steps: string[] = [];
  const bare = statusLineWorld(STATUSLINE_DOC);
  steps.push(await observe("no encoded command: nothing to run, nothing printed", async () => await cmdBeaconStatusline(bare.deps, []), () => `ran: ${JSON.stringify(bare.ran)}\n${written(bare.files, bare.seeded)}`));
  const garbled = statusLineWorld(STATUSLINE_DOC);
  steps.push(await observe("a token that is not base64url of text: nothing to run", async () => await cmdBeaconStatusline(garbled.deps, ["not base64!"]), () => `ran: ${JSON.stringify(garbled.ran)}\n${written(garbled.files, garbled.seeded)}`));
  return steps.join("");
});
helpOf("beacon-statusline", ["beacon", "statusline"]);
row("beacon-statusline", "success", async () => {
  const w = statusLineWorld(STATUSLINE_DOC);
  return await observe("the numbers are kept, then the person's own command runs with the document on its stdin", async () => await cmdBeaconStatusline(w.deps, [STATUSLINE_TOKEN]), () => `ran: ${JSON.stringify(w.ran)}\n${written(w.files, w.seeded)}`);
});

const CODEX_TUI = 4400;
const CODEX_SHELL = 4500;
const CODEX_PROCESSES = new Map<number, { info: ProcessInfo; args: readonly string[] }>([
  [CODEX_TUI, { info: { comm: "codex", ppid: 4000 }, args: ["/opt/codex/bin/codex", "--no-daemon"] }],
  [CODEX_SHELL, { info: { comm: "sh", ppid: CODEX_TUI }, args: ["/bin/sh", "-c", "collie beacon codex-hook"] }],
]);
const CODEX_START = 1_793_960_000;
const CODEX_CORE: Environment = { HC_TERMINAL_ID: "t1kh", HC_TERMINAL_SOCKET: "/run/user/1000/herdr-core/default.sock", HC_SCOPE: "default", CODEX_HOME: "/opt/codex-home" };
const CODEX_SESSION = "01a1b0a5-b1ce-7951-953b-cd404f5b8c7d";

function codexHookWorld(over: { env?: Environment; stdin?: string; parent?: number } = {}) {
  const seed = { [`/proc/${String(CODEX_TUI)}/stat`]: `${String(CODEX_TUI)} (codex) S 1 ${Array.from({ length: 17 }, (_v, i) => i).join(" ")} ${String(CODEX_START)} 0 0` };
  const files = fakeFiles(seed);
  const deps: CodexHookDeps = {
    ctx: context(over.env ?? CODEX_CORE, { home: FAKE_HOME }),
    files,
    readStdin: () => Promise.resolve(over.stdin ?? JSON.stringify({ session_id: CODEX_SESSION, cwd: "/work/proj", hook_event_name: "SessionStart", source: "startup", model: "gpt-6-luna" })),
    parentPid: over.parent ?? CODEX_TUI,
    readProcess: (pid) => CODEX_PROCESSES.get(pid)?.info ?? null,
    readArgs: (pid) => CODEX_PROCESSES.get(pid)?.args ?? null,
    now: () => 1_793_960_100_000,
    uid: 1000,
    pidProbe: { platform: "linux" },
  };
  return { deps, files, seeded: new Set(Object.keys(seed)) };
}

row("beacon-codex-hook", "usage", async () => {
  const steps: string[] = [];
  const outside = codexHookWorld({ env: { CODEX_HOME: "/opt/codex-home" } });
  steps.push(await observe("outside every multiplexer", async () => await cmdCodexHook(outside.deps), () => written(outside.files, outside.seeded)));
  const garbage = codexHookWorld({ stdin: "this is not json" });
  steps.push(await observe("a payload that is not JSON", async () => await cmdCodexHook(garbage.deps), () => written(garbage.files, garbage.seeded)));
  const lost = codexHookWorld({ parent: 999 });
  steps.push(await observe("a parent that is no Codex window", async () => await cmdCodexHook(lost.deps), () => written(lost.files, lost.seeded)));
  steps.push(await observe("the context fails to load: the verb still ends with exit 0", async () => await runCodexHook(() => {
    throw new Error("no context");
  })));
  return steps.join("");
});
helpOf("beacon-codex-hook", ["beacon", "codex-hook"]);
row("beacon-codex-hook", "success", async () => {
  const w = codexHookWorld();
  return await observe("a native SessionStart in a herdr-core terminal: the pane's Codex session is named", async () => await cmdCodexHook(w.deps), () => written(w.files, w.seeded));
});

// A bare `beacon`, or a misspelt sub-verb, is still an invocation from a hook: silent, exit 0 (cli/program.ts).
row("beacon", "usage", async () => {
  const steps: string[] = [];
  steps.push(await viaRun("collie beacon", ["beacon"]));
  steps.push(await viaRun("collie beacon frobnicate", ["beacon", "frobnicate"]));
  return steps.join("");
});
helpOf("beacon", ["beacon"]);

// ── WalkyTalky ─────────────────────────────────────────────────────────────────────────────────────────
// The CLI against a real bridge socket in a scratch state folder (as cli/walky.test.ts does it): the socket,
// the request lines and the answers are the real ones, and only the panes and the Send Protocol are fakes.
// Ids and the clock are pinned. A usage error never reaches the socket.

const SOLO_SPACE = spaceOf({ memberId: "local", spaceId: "w1", spaceLabel: "work", spaceNamed: true });
const walkyMatcher: BeaconMatcher = {
  namespace: "tmux",
  scope: async () => "/tmp/tmux-1/default",
  matches: (pane, marker, scope) => marker.scope === scope && pane.paneId === marker.pane,
  notesWithoutHooks: { agentDetection: "", agentSessionRef: "" },
};
const walkyTarget: PlaceTarget = { session: "main", matcher: walkyMatcher, paneIds: () => ["%1", "%2"] };
const inPane = (pane: string) => ({ TMUX: "/tmp/tmux-1/default,123,0", TMUX_PANE: pane });

const walkyPanes = (): WalkyPane[] => [
  { session: "main", paneId: "%1", agent: true, harness: "agent-x", label: "repo#one", state: "idle", activeAt: null, instance: "aaaa", terminal: true, off: false, space: SOLO_SPACE },
  { session: "main", paneId: "%2", agent: true, harness: "agent-y", label: "repo#two", state: "working", activeAt: null, instance: "bbbb", terminal: true, off: false, space: SOLO_SPACE },
];

interface Bridge {
  readonly stateDir: string;
  readonly stop: () => void;
}

/** A state folder and a service over fake panes, with a real server on the walky socket. */
async function walkyBridge(host?: WalkyHost): Promise<Bridge> {
  const stateDir = scratchDir("walky");
  const fallback: WalkyHost = {
    panes: walkyPanes,
    send: async () => ({ outcome: "sent" }),
    sendState: () => ({ outcome: "sent" }),
    cancelHeld: () => undefined,
  };
  const service = new WalkyService({ log: new WalkyLog(join(stateDir, "walky")), host: host ?? fallback, memberId: null, enabled: () => true, machine: "desk", keyPem: () => null });
  const server = new WalkyServer({ socketPath: walkySocketPath(stateDir), service, targets: () => [walkyTarget], log: () => undefined });
  if (!(await server.start())) throw new Error("the walky socket did not start");
  return { stateDir, stop: () => server.stop() };
}

/** A state folder with no server in it: nothing answers. */
function walkyScratch(): Bridge {
  return { stateDir: scratchDir("walky"), stop: () => undefined };
}

function walkyDeps(b: Bridge, io: Io, env: Record<string, string> = {}, over: Partial<WalkyDeps> = {}): WalkyDeps {
  return {
    ctx: context(env, { stateDir: b.stateDir, home: FAKE_HOME }),
    files: realFiles,
    uid: process.getuid?.(),
    platform: "linux",
    readStdin: async () => "",
    stdinIsTty: true,
    ask: (path, line) => askSocket(path, line, 2000),
    sockets: () => [walkySocketPath(b.stateDir)],
    mintId: () => "wt_aaaaaaaaaaa1",
    sleep: async () => undefined,
    io,
    ...over,
  };
}

/** One walky step: the bridge is stopped when it ends. */
async function walkyStep(label: string, b: Bridge, env: Record<string, string>, over: Partial<WalkyDeps>, verb: (deps: WalkyDeps) => number | Promise<number>): Promise<string> {
  return await observe(label, async (io) => await verb(walkyDeps(b, io, env, over)));
}

const walkyHelp = (id: string, verb: string): void => helpOf(id, ["walky", verb]);

row("walky", "usage", async () => {
  const steps: string[] = [];
  steps.push(await observe("collie walky", (io) => cmdWalky({ io }, [])));
  steps.push(await observe("collie walky frobnicate", (io) => cmdWalky({ io }, ["frobnicate"])));
  return steps.join("");
});
helpOf("walky", ["walky"]);

row("walky-who", "usage", async () => {
  const b = walkyScratch();
  return (
    (await walkyStep("--bogus", b, {}, {}, (d) => cmdWalkyWho(d, ["--bogus"]))) +
    (await walkyStep("--all --here", b, {}, {}, (d) => cmdWalkyWho(d, ["--all", "--here"]))) +
    (await walkyStep("no bridge answers", b, {}, { sockets: () => [join(b.stateDir, "nowhere", "sock")] }, (d) => cmdWalkyWho(d, [])))
  );
});
walkyHelp("walky-who", "who");
row("walky-who", "success", async () => {
  const b = await walkyBridge();
  try {
    return (await walkyStep("who, from agent pane 1", b, inPane("%1"), {}, (d) => cmdWalkyWho(d, []))) + (await walkyStep("who --json, from agent pane 1", b, inPane("%1"), {}, (d) => cmdWalkyWho(d, ["--json"])));
  } finally {
    b.stop();
  }
});

row("walky-send", "usage", async () => {
  const b = walkyScratch();
  return (
    (await walkyStep("no address", b, {}, {}, (d) => cmdWalkySend(d, []))) +
    (await walkyStep("a bad address", b, {}, {}, (d) => cmdWalkySend(d, ["../etc", "x"]))) +
    (await walkyStep("no text on a terminal", b, {}, {}, (d) => cmdWalkySend(d, ["local/%2"]))) +
    (await walkyStep("outside any pane the bridge cannot place the sender", b, {}, { sockets: () => [join(b.stateDir, "nowhere", "sock")] }, (d) => cmdWalkySend(d, ["local/%2", "hi"])))
  );
});
walkyHelp("walky-send", "send");
row("walky-send", "success", async () => {
  const b = await walkyBridge();
  try {
    return await walkyStep("from pane 1 to pane 2", b, inPane("%1"), {}, (d) => cmdWalkySend(d, ["local/%2", "Tests", "are", "green."]));
  } finally {
    b.stop();
  }
});

// `--plain` in `walky send` (M116 spec 02): the whole argv goes through `takePlainFlag`, as `collie` takes it,
// and the case also prints whether the output was switched, the line the pane was given, and the body pane 2 reads.
function plainSendCase(id: string, label: string, argv: readonly string[]): void {
  row(id, "success", async () => {
    const typed: string[] = [];
    const b = await walkyBridge({
      panes: walkyPanes,
      send: async (_pane, _sendId, text) => {
        typed.push(text);
        return { outcome: "sent" };
      },
      sendState: () => ({ outcome: "sent" }),
      cancelHeld: () => undefined,
    });
    try {
      const taken = takePlainFlag(argv);
      const sent = await observe(label, async (io) => await cmdWalkySend(walkyDeps(b, io, inPane("%1")), taken.rest.slice(2)), () => [`plain: ${String(taken.plain)}`, "typed:", ...typed].join("\n"));
      // The body as the receiving pane reads it.
      return sent + (await walkyStep("pane 2 reads it", b, inPane("%2"), {}, (d) => cmdWalkyInbox(d, ["wt_aaaaaaaaaaa1"])));
    } finally {
      b.stop();
    }
  });
}
plainSendCase("walky-send-plain-before", "--plain before the words is the switch", ["--plain", "walky", "send", "local/%2", "Tests", "are", "green."]);
plainSendCase("walky-send-plain-among", "--plain among the words is a word", ["walky", "send", "local/%2", "pass", "--plain", "to", "it"]);
plainSendCase("walky-send-plain-last", "--plain as the last word is a word", ["walky", "send", "local/%2", "tell", "him", "to", "pass", "--plain"]);

row("walky-reply", "usage", async () => {
  const b = walkyScratch();
  return (
    (await walkyStep("no id", b, {}, {}, (d) => cmdWalkyReply(d, []))) +
    (await walkyStep("--wake on a reply", b, {}, {}, (d) => cmdWalkyReply(d, ["--wake", "wt_aaaaaaaaaaa1", "x"])))
  );
});
walkyHelp("walky-reply", "reply");
row("walky-reply", "success", async () => {
  const b = await walkyBridge();
  try {
    return (
      (await walkyStep("pane 2 asks pane 1", b, inPane("%2"), {}, (d) => cmdWalkySend(d, ["local/%1", "question"]))) +
      (await walkyStep("pane 1 answers", b, inPane("%1"), { mintId: () => "wt_aaaaaaaaaaa2" }, (d) => cmdWalkyReply(d, ["wt_aaaaaaaaaaa1", "answer"])))
    );
  } finally {
    b.stop();
  }
});

row("walky-inbox", "usage", async () => {
  const b = walkyScratch();
  return (
    (await walkyStep("not a message id", b, {}, {}, (d) => cmdWalkyInbox(d, ["nope"]))) +
    (await walkyStep("--all with an id", b, {}, {}, (d) => cmdWalkyInbox(d, ["--all", "wt_aaaaaaaaaaa1"])))
  );
});
walkyHelp("walky-inbox", "inbox");
row("walky-inbox", "success", async () => {
  const b = await walkyBridge();
  try {
    return (
      (await walkyStep("pane 1 sends", b, inPane("%1"), {}, (d) => cmdWalkySend(d, ["local/%2", "Tests are green."]))) +
      (await walkyStep("pane 2 reads its inbox", b, inPane("%2"), {}, (d) => cmdWalkyInbox(d, [])))
    );
  } finally {
    b.stop();
  }
});

row("walky-status", "usage", async () => {
  const b = walkyScratch();
  return (await walkyStep("no id", b, {}, {}, (d) => cmdWalkyStatus(d, []))) + (await walkyStep("not a message id", b, {}, {}, (d) => cmdWalkyStatus(d, ["nope"])));
});
walkyHelp("walky-status", "status");
row("walky-status", "success", async () => {
  const b = await walkyBridge();
  try {
    return (
      (await walkyStep("pane 1 sends", b, inPane("%1"), {}, (d) => cmdWalkySend(d, ["local/%2", "Tests are green."]))) +
      (await walkyStep("the receipt", b, inPane("%1"), {}, (d) => cmdWalkyStatus(d, ["wt_aaaaaaaaaaa1"])))
    );
  } finally {
    b.stop();
  }
});

row("walky-cancel", "usage", async () => {
  const b = walkyScratch();
  return (await walkyStep("no id", b, {}, {}, (d) => cmdWalkyCancel(d, []))) + (await walkyStep("not a message id", b, {}, {}, (d) => cmdWalkyCancel(d, ["nope"])));
});
walkyHelp("walky-cancel", "cancel");
row("walky-cancel", "success", async () => {
  const states = new Map<string, SendResult>();
  const heldHost: WalkyHost = {
    panes: walkyPanes,
    send: async (_pane, sendId): Promise<SendResult> => {
      states.set(sendId, { outcome: "held", reason: "draft_present" });
      return { outcome: "held", reason: "draft_present" };
    },
    sendState: (sendId) => states.get(sendId) ?? null,
    cancelHeld: (_session, _paneId, sendId) => states.set(sendId, { outcome: "cancelled" }),
  };
  const b = await walkyBridge(heldHost);
  try {
    let at = 0;
    const clock = { now: () => at, sleep: async (ms: number) => void (at += ms) };
    return (
      (await walkyStep("pane 1 sends to a pane whose box is not free: the message is held", b, inPane("%1"), clock, (d) => cmdWalkySend(d, ["local/%2", "hi"]))) +
      (await walkyStep("pane 1 takes it back", b, inPane("%1"), {}, (d) => cmdWalkyCancel(d, ["wt_aaaaaaaaaaa1"])))
    );
  } finally {
    b.stop();
  }
});

row("walky-off", "usage", async () => {
  const b = walkyScratch();
  return await walkyStep("an unknown argument", b, {}, {}, (d) => cmdWalkyOff(d, ["--bogus"]));
});
walkyHelp("walky-off", "off");
row("walky-off", "success", async () => {
  const b = await walkyBridge();
  try {
    return (await walkyStep("pane 1 turns it off", b, inPane("%1"), {}, (d) => cmdWalkyOff(d, []))) + (await walkyStep("--json", b, inPane("%1"), {}, (d) => cmdWalkyOff(d, ["--json"])));
  } finally {
    b.stop();
  }
});

row("walky-on", "usage", async () => {
  const b = walkyScratch();
  return await walkyStep("an unknown argument", b, {}, {}, (d) => cmdWalkyOn(d, ["--bogus"]));
});
walkyHelp("walky-on", "on");
row("walky-on", "success", async () => {
  const b = await walkyBridge();
  try {
    return (await walkyStep("pane 1 turns it on", b, inPane("%1"), {}, (d) => cmdWalkyOn(d, []))) + (await walkyStep("--json", b, inPane("%1"), {}, (d) => cmdWalkyOn(d, ["--json"])));
  } finally {
    b.stop();
  }
});

// ── `walky ask` and `walky asks`, and the read of `asks state` ──────────────────────────────────────────
// The bridge here is a scripted one: each case answers what a bridge would, as cli/ask.test.ts does it.

const ASK_SOCKET = "/s/walky/sock";

/** HillDeps whose one bridge answers `reply` to every line. The fake filesystem holds the socket the safety check takes. */
function scriptedHill(reply: (line: JsonObject) => object, io: Io, over: Partial<HillDeps> = {}): HillDeps & { readonly lines: JsonObject[] } {
  const lines: JsonObject[] = [];
  const files = hookSocketWorld(ASK_SOCKET);
  return {
    ctx: context({ TMUX: "/tmp/tmux-1/default,123,0", TMUX_PANE: "%1" }, { stateDir: STATE, home: FAKE_HOME }),
    files,
    uid: undefined,
    platform: "linux",
    readStdin: async () => "",
    stdinIsTty: true,
    ask: async (_path, line) => {
      lines.push(parseJsonObject(line) ?? {});
      return `${JSON.stringify(reply(parseJsonObject(line) ?? {}))}\n`;
    },
    sockets: () => [ASK_SOCKET],
    mintRequestId: () => "0f8b5c1e-5a7d-4b8e-9f00-1a2b3c4d5e6f",
    now: () => 1000,
    cwd: () => "/work/repo",
    io,
    lines,
    ...over,
  };
}

const ASK_BASE = ["Ship the fix on Edge first?", "--fact", "The fix is green on the leg.", "--option", "edge=Ship it on Edge first", "--does", "edge=Testers get it today.", "--option", "stable=Ship it on Stable now", "--does", "stable=Everyone gets it today."];

function storedAsk(n: number): HillDecision {
  const r = askRig();
  return posted(r.hill.post(ONE, askInput(n)));
}

row("walky-ask", "usage", async () => {
  const none = () => ({ ok: false });
  return (
    (await observe("no question", async (io) => await cmdWalkyAsk(scriptedHill(none, io), ["--fact", "x"]))) +
    (await observe("a question that does not end with a question mark", async (io) => await cmdWalkyAsk(scriptedHill(none, io), ["Ship it.", "--fact", "x"]))) +
    (await observe("no options", async (io) => await cmdWalkyAsk(scriptedHill(none, io), ["Ship?"])))
  );
});
helpOf("walky-ask", ["walky", "ask"]);
row("walky-ask", "success", async () => {
  const stored = storedAsk(1);
  return (
    (await observe("--dry-run prints the card and sends nothing", async (io) => await cmdWalkyAsk(scriptedHill(() => ({ ok: true }), io), [...ASK_BASE, "--recommend", "edge", "--why", "Testers see it first.", "--dry-run"]))) +
    (await observe("an ask the bridge takes: its id and its card", async (io) => await cmdWalkyAsk(scriptedHill(() => ({ ok: true, decision: stored }), io), [...ASK_BASE])))
  );
});

row("walky-asks", "usage", async () => await observe("an argument", async (io) => await cmdWalkyAsks(scriptedHill(() => ({ ok: true, decisions: [] }), io), ["x"])));
helpOf("walky-asks", ["walky", "asks"]);
row("walky-asks", "success", async () => {
  const a = storedAsk(1);
  return (
    (await observe("two open asks... one", async (io) => await cmdWalkyAsks(scriptedHill(() => ({ ok: true, decisions: [a] }), io), []))) +
    (await observe("none open", async (io) => await cmdWalkyAsks(scriptedHill(() => ({ ok: true, decisions: [] }), io), [])))
  );
});

row("asks-state", "usage", async () => await observe("a word that is no crew state", async (io) => await cmdHillState(scriptedHill(() => ({ ok: true }), io), ["sideways"])));
helpOf("asks-state", ["asks", "state"]);
row("asks-state", "success", async () => {
  const view = { state: "away", at: Date.UTC(2026, 10, 11, 14, 2), by: "Pixel 9", told: null };
  const dflt = { state: "here", at: null, by: null, told: null };
  return (
    (await observe("the default state, read from the running bridge", async (io) => await cmdHillState(scriptedHill(() => ({ ok: true, crewState: dflt }), io), []))) +
    (await observe("a state a person set", async (io) => await cmdHillState(scriptedHill(() => ({ ok: true, crewState: view }), io), []))) +
    (await observe("--json", async (io) => await cmdHillState(scriptedHill(() => ({ ok: true, crewState: view }), io), ["--json"])))
  );
});

// ── Tricks ──────────────────────────────────────────────────────────────────────────────────────────────
// Folders are real folders in a scratch place (the verbs read and write them with node's own fs); the
// scratch path is `<scratch>` in the golden. `trick dev` runs the shell form, a real `sh` child, on the
// fixture facts. Nothing reaches the person's tricks folder, because `configDir` is a scratch one.

/** The deps of the trick verbs over a fresh config and state folder, and a bridge that does not answer. */
function trickWorld(io: Io, over: { env?: Environment; cwd?: string; paneKind?: TrickDeps["paneKind"] } = {}): TrickDeps & { readonly root: string } {
  const root = scratchDir("trick");
  const configDir = join(root, "config");
  const stateDir = join(root, "state");
  mkdirSync(configDir, { recursive: true });
  mkdirSync(stateDir, { recursive: true });
  const deps: TrickDeps = {
    ctx: { configDir, stateDir, port: 18_999, env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: root, ...over.env } },
    io,
    files: realFiles,
    fetch: async () => {
      throw new Error("connection refused");
    },
    now: () => Date.parse("2026-11-08T09:00:00Z"),
    cwd: over.cwd ?? root,
  };
  if (over.paneKind !== undefined) deps.paneKind = over.paneKind;
  return { ...deps, root };
}

/** A trick folder `trick init --sh` made, in a scratch place: its path. */
async function madeTrick(id: string, form: "ts" | "sh" = "sh"): Promise<string> {
  const quiet = capture();
  const world = trickWorld(quiet);
  const code = await cmdTrickInit(world, ["--dir", "drafts", ...(form === "sh" ? ["--sh"] : []), id]);
  if (code !== EXIT.OK) throw new Error(`trick init failed: ${quiet.stderr.join(" ")}`);
  return join(world.root, "drafts", id);
}

/** What a folder holds, as sorted relative names: the shape `trick init` writes. */
function listing(dir: string): string {
  return readdirSync(dir).toSorted().join(", ");
}

row("trick-guide", "usage", async () => await observe("an argument", (io) => cmdTrickGuide({ io }, ["bogus"])));
helpOf("trick-guide", ["trick", "guide"]);
row("trick-guide", "success", async () => (await observe("the guide", (io) => cmdTrickGuide({ io }, []))) + (await observe("--json", (io) => cmdTrickGuide({ io }, ["--json"]))));

row("trick-skill", "usage", async () => await observe("an id that is no id", async (io) => await cmdTrickSkill(trickWorld(io), ["Not An Id"])));
helpOf("trick-skill", ["trick", "skill"]);
row("trick-skill", "success", async () => await observe("with no id: how to write a trick", async (io) => await cmdTrickSkill(trickWorld(io), [])));

row("trick-init", "usage", async () => (await observe("no id", async (io) => await cmdTrickInit(trickWorld(io), []))) + (await observe("an id that is no id", async (io) => await cmdTrickInit(trickWorld(io), ["Not An Id"]))));
helpOf("trick-init", ["trick", "init"]);
row("trick-init", "success", async () => {
  const outside = trickWorld(capture());
  return (
    (await observe("outside an agent's pane: a trick in the tricks folder, off", async (io) => await cmdTrickInit({ ...outside, io }, ["demo"]), () => `the folder holds: ${listing(join(outside.ctx.configDir, "tricks", "demo"))}\ntrick.toml:\n${readFileSync(join(outside.ctx.configDir, "tricks", "demo", "trick.toml"), "utf8").trimEnd()}`)) +
    (await (async () => {
      const draft = trickWorld(capture());
      return await observe("--sh --dir: a draft with a shell provider", async (io) => await cmdTrickInit({ ...draft, io }, ["--sh", "--dir", "drafts", "demo"]), () => `the folder holds: ${listing(join(draft.root, "drafts", "demo"))}\ntrick.toml:\n${readFileSync(join(draft.root, "drafts", "demo", "trick.toml"), "utf8").trimEnd()}`);
    })())
  );
});

row("trick-check", "usage", async () => (await observe("no folder", async (io) => await cmdTrickCheck(trickWorld(io), []))) + (await observe("not a folder", async (io) => await cmdTrickCheck(trickWorld(io), ["/nowhere/at/all"]))));
helpOf("trick-check", ["trick", "check"]);
row("trick-check", "success", async () => {
  const folder = await madeTrick("demo");
  return (await observe("a folder `trick init --sh` made", async (io) => await cmdTrickCheck(trickWorld(io), [folder]))) + (await observe("--json", async (io) => await cmdTrickCheck(trickWorld(io), ["--json", folder])));
});

row("trick-dev", "usage", async () => (await observe("no folder", async (io) => await cmdTrickDev(trickWorld(io), []))) + (await observe("not a folder", async (io) => await cmdTrickDev(trickWorld(io), ["/nowhere/at/all"]))));
helpOf("trick-dev", ["trick", "dev"]);
row("trick-dev", "success", async () => {
  const folder = await madeTrick("demo");
  return await observe("one run on the fixture facts", async (io) => await cmdTrickDev(trickWorld(io), [folder]), undefined);
});

const TRICK_ASK_SOCKET = "/s/walky/sock";

/** A file seam over the real filesystem in which one fake socket and its folders pass the safety check. */
const SOCKET_FILES: Files = {
  ...realFiles,
  entryType: (path) => (path === TRICK_ASK_SOCKET ? "other" : path === "/s/walky" || path === "/s" ? "directory" : realFiles.entryType(path)),
  mode: (path) => (path === "/s/walky" || path === "/s" ? 0o700 : realFiles.mode(path)),
};

row("trick-propose", "usage", async () => {
  const none = () => ({ ok: false });
  return (
    (await observe("no folder", async (io) => await cmdTrickPropose(scriptedHill(none, io), []))) +
    (await observe("a --request-id that is no UUID", async (io) => await cmdTrickPropose(scriptedHill(none, io), ["--request-id", "nope", "x"]))) +
    (await observe("not a folder", async (io) => await cmdTrickPropose(scriptedHill(none, io), ["/nowhere/at/all"])))
  );
});
helpOf("trick-propose", ["trick", "propose"]);
row("trick-propose", "success", async () => {
  const folder = await madeTrick("demo");
  const taken = { ok: true, kind: "proposal", id: "demo", decision: "ak_aaaaaaaaaaaa", where: "in Asks" };
  return (
    (await observe("a draft the lead takes", async (io) => await cmdTrickPropose(scriptedHill(() => taken, io, { files: SOCKET_FILES }), [folder]))) +
    (await observe("--json", async (io) => await cmdTrickPropose(scriptedHill(() => taken, io, { files: SOCKET_FILES }), ["--json", folder])))
  );
});

function viewWorld(io: Io, reply: (line: JsonObject) => object): ViewDeps {
  return scriptedHill(reply, io, { files: SOCKET_FILES });
}

row("trick-view", "usage", async () => {
  const none = () => ({ ok: false });
  return (
    (await observe("no trick", async (io) => await cmdTrickView(viewWorld(io, none), []))) +
    (await observe("an id that is no id", async (io) => await cmdTrickView(viewWorld(io, none), ["Not An Id", "status"]))) +
    (await observe("a verb that is none", async (io) => await cmdTrickView(viewWorld(io, none), ["demo", "frobnicate"])))
  );
});
helpOf("trick-view", ["trick", "view"]);
row("trick-view", "success", async () => await observe("collie trick view demo help: the bridge answers the trick's own rules", async (io) => await cmdTrickView(viewWorld(io, () => ({ ok: true, help: ["Collie's core view help.", "The rules of demo."] })), ["demo", "help"])));

// ── The API and MCP ─────────────────────────────────────────────────────────────────────────────────────

/** The deps of `api` and `mcp`: one instance on this machine, a pinned port, and a bridge that answers `answer`. */
function apiWorld(io: Io, over: { ambient?: Environment; answer?: () => Response; known?: string[] } = {}): ApiDeps & McpDeps & { readonly urls: string[] } {
  const urls: string[] = [];
  return {
    io,
    load: () => context({}, { port: 18_999, home: FAKE_HOME }),
    known: () => over.known ?? ["collie"],
    ambient: over.ambient ?? {},
    fetch: async (url) => {
      urls.push(url);
      return over.answer === undefined ? new Response("{}", { status: 200 }) : over.answer();
    },
    readFile: () => "",
    lines: () => (async function* () {})(),
    urls,
  };
}

const FAKE_API_TOKEN = "fake-test-token-not-a-secret";

row("api", "usage", async () => {
  return (
    (await observe("an operation that does not exist", async (io) => await cmdApi(apiWorld(io), ["frobnicate"]))) +
    (await observe("an operation with an unknown flag", async (io) => await cmdApi(apiWorld(io), ["sessions", "--bogus"]))) +
    (await observe("no token", async (io) => await cmdApi(apiWorld(io), ["sessions"]))) +
    (await observe("--token is refused: a flag shows in the process list", async (io) => await cmdApi(apiWorld(io), ["sessions", "--token", "x"])))
  );
});
helpOf("api", ["api"]);
row("api", "success", async () => {
  const body = JSON.stringify({ sessions: [] });
  return (
    (await observe("collie api config", async (io) => await cmdApi(apiWorld(io, { ambient: { COLLIE_API_TOKEN: FAKE_API_TOKEN }, answer: () => new Response(body, { status: 200 }) }), ["config", "--json"]), undefined)) +
    (await observe("collie api sessions, as the bridge answered it", async (io) => await cmdApi(apiWorld(io, { ambient: { COLLIE_API_TOKEN: FAKE_API_TOKEN }, answer: () => new Response(body, { status: 200 }) }), ["sessions", "--json"])))
  );
});

row("mcp", "usage", async () => {
  return (
    (await observe("an unknown argument", async (io) => await cmdMcp(apiWorld(io), ["--bogus"]))) +
    (await observe("--print-config names a client that is none", async (io) => await cmdMcp(apiWorld(io), ["--print-config", "emacs"]))) +
    (await observe("--http without --print-config", async (io) => await cmdMcp(apiWorld(io), ["--http"])))
  );
});
helpOf("mcp", ["mcp"]);
row("mcp", "success", async () => {
  return (
    (await observe("--print-config claude", async (io) => await cmdMcp(apiWorld(io), ["--print-config", "claude"]))) +
    (await observe("--print-config codex --http", async (io) => await cmdMcp(apiWorld(io), ["--print-config", "codex", "--http"])))
  );
});

// ── Briefs and checks an agent reads ────────────────────────────────────────────────────────────────────

row("skill", "usage", async () => await viaChild("collie skill frobnicate", ["skill", "frobnicate"]), CHILD_CASE_TIMEOUT_MS);
helpOf("skill", ["skill"], viaChild);
row("skill", "success", async () => await viaChild("collie skill", ["skill"]), CHILD_CASE_TIMEOUT_MS);
row("skill-flag", "success", async () => await viaChild("collie --skill", ["--skill"]), CHILD_CASE_TIMEOUT_MS);

const THEME_OK = JSON.stringify({ id: "contract-demo", name: "Contract demo", scheme: "dark", colors: {} });

/** A theme file seam over a map, so no theme file is read from a disk. */
function themeFiles(files: Record<string, string>): ThemeFiles {
  return {
    size: (path) => (files[path] === undefined ? null : Buffer.byteLength(files[path]!)),
    read: (path) => files[path] ?? null,
  };
}

row("theme-check", "usage", async () => {
  return (
    (await observe("no file", (io) => cmdThemeCheck({ io, files: themeFiles({}) }, []))) +
    (await observe("an unknown option", (io) => cmdThemeCheck({ io, files: themeFiles({}) }, ["--bogus", "x.json"]))) +
    (await observe("a file that is not there", (io) => cmdThemeCheck({ io, files: themeFiles({}) }, ["missing.collie-theme.json"])))
  );
});
helpOf("theme-check", ["theme", "check"]);
row("theme-check", "success", async () => {
  const files = themeFiles({ "demo.collie-theme.json": THEME_OK });
  return (await observe("a theme file", (io) => cmdThemeCheck({ io, files }, ["demo.collie-theme.json"]))) + (await observe("--json", (io) => cmdThemeCheck({ io, files }, ["--json", "demo.collie-theme.json"])));
});

row("theme-skill", "usage", async () => await observe("collie theme with no sub-verb", (io) => cmdTheme({ io, files: themeFiles({}) }, [])));
helpOf("theme-skill", ["theme", "skill"]);
row("theme-skill", "success", async () => (await observe("collie theme skill", (io) => cmdThemeSkill(io))) + (await observe("collie theme --skill", (io) => cmdTheme({ io, files: themeFiles({}) }, ["--skill"]))));

// ── Sessions, version and url ───────────────────────────────────────────────────────────────────────────

const NO_SYSTEMD: NonNullable<Scripted["answers"]> = [["systemctl --user show-environment", { code: 1 }]];

const SESSIONS_NOW = 1_800_000_000_000;
const SESSIONS_SECRET = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

const sessionPane = (over: JsonObject): JsonObject => ({
  paneId: "t1",
  workspaceId: "w1",
  workspaceLabel: "repo",
  workspaceNumber: 1,
  tabId: "w1:t1",
  agent: "claude",
  status: "idle",
  cwd: "/work/repo",
  focused: false,
  kind: "agent",
  hasSession: true,
  lastActiveAt: SESSIONS_NOW - 3 * 60_000,
  ...over,
});

const SESSIONS_ANSWER = {
  agents: [
    sessionPane({ host: "lead-01", paneId: "t2", workspaceLabel: "zeta", workspaceNumber: 2, agent: "codex", model: "gpt-9", status: "working", session: "default", lastActiveAt: SESSIONS_NOW - 2 * 3_600_000 }),
    sessionPane({ host: "lead-01", paneId: "t1", session: "default", status: "blocked", model: "claude-opus-5-5" }),
  ],
  shellPanes: [],
  sessions: [{ name: "default", isPrimary: true, reachable: true, agents: 2, working: 1, blocked: 1, host: "lead-01", kind: "terminal" }],
  servers: [{ id: "lead-01", name: "annex", isLead: true, reachable: true, protocol: "ok", lastSeenAt: SESSIONS_NOW, mux: "herdr" }],
};

function sessionsWorld(io: Io, answer: () => Response | Error = () => new Response(JSON.stringify(SESSIONS_ANSWER))): SessionsDeps {
  return {
    ctx: context({}, { port: 18_999 }),
    io,
    files: fakeFiles({ [localSecretPath(STATE)]: `${SESSIONS_SECRET}\n` }),
    now: () => SESSIONS_NOW,
    fetch: async () => {
      const r = answer();
      if (r instanceof Error) throw r;
      return r;
    },
  };
}

row("sessions", "usage", async () => (await observe("an unknown flag", async (io) => await cmdSessions(sessionsWorld(io), ["--bogus"]))) + (await observe("a state no session is in: an empty answer, not an error", async (io) => await cmdSessions(sessionsWorld(io), ["--state", "sideways"]))));
helpOf("sessions", ["sessions"]);
row("sessions", "success", async () => (await observe("the table", async (io) => await cmdSessions(sessionsWorld(io), []))) + (await observe("--json", async (io) => await cmdSessions(sessionsWorld(io), ["--json"]))));

row("version", "success", async () => await viaChild("collie version", ["version"]), CHILD_CASE_TIMEOUT_MS);
row("version-flag", "success", async () => await viaChild("collie --version", ["--version"]), CHILD_CASE_TIMEOUT_MS);

const lifecycleHarness = (over: LifecycleOptions = {}): LifecycleHarness => {
  const h = lifecycleRig(over);
  h.deps.ctx = { ...h.deps.ctx, port: 18_999 };
  return h;
};
const TAILSCALE_NAME: NonNullable<Scripted["answers"]> = [["tailscale status --json", { stdout: '{"Self":{"DNSName":"host.example."},"CertDomains":["host.example"]}' }]];
const lifecycleStep = async (label: string, h: LifecycleHarness, verb: (deps: LifecycleDeps) => number | Promise<number>): Promise<string> => {
  const code = await verb(h.deps);
  return section(label, code, h.io.stdout, h.io.stderr, "");
};

row("url", "usage", async () => await lifecycleStep("no Tailscale name: the loopback address, said so", lifecycleHarness({ absent: ["tailscale"] }), cmdUrl));
helpOf("url", ["url"]);
row("url", "success", async () => await lifecycleStep("the tailnet name", lifecycleHarness({ answers: TAILSCALE_NAME }), cmdUrl));

// ── The verbs the Herdr plugin calls ────────────────────────────────────────────────────────────────────
// Each runs over the lifecycle fakes (cli/lifecycle.rig.ts): a service manager and a filesystem that
// record, and no process of the machine. A bridge is never started and no unit is written.

row("start", "usage", async () => {
  const noBinary = lifecycleHarness();
  noBinary.files.remove(BINARY);
  const unchosen = lifecycleHarness({ answers: NO_SYSTEMD, env: { COLLIE_MUX: undefined } });
  return (await lifecycleStep("no binary to start", noBinary, cmdStart)) + (await lifecycleStep("no multiplexer chosen", unchosen, cmdStart));
});
helpOf("start", ["start"]);
row("start", "success", async () => await lifecycleStep("a first start under systemd", lifecycleHarness({ answers: TAILSCALE_NAME }), cmdStart));

row("stop", "success", async () => await lifecycleStep("under systemd", lifecycleHarness(), (deps) => cmdStop(deps)));
helpOf("stop", ["stop"]);

row("restart", "usage", async () => await lifecycleStep("no multiplexer chosen: nothing is stopped", lifecycleHarness({ answers: NO_SYSTEMD, env: { COLLIE_MUX: undefined } }), cmdRestart));
helpOf("restart", ["restart"]);
row("restart", "success", async () => await lifecycleStep("under systemd", lifecycleHarness({ answers: TAILSCALE_NAME }), cmdRestart));

row("uninstall", "success", async () => await lifecycleStep("under systemd", lifecycleHarness(), cmdUninstall));
helpOf("uninstall", ["uninstall"]);

row("status", "success", async () => {
  const h = lifecycleHarness({ answers: TAILSCALE_NAME });
  return (await lifecycleStep("the banner", h, (deps) => cmdStatus(deps, []))) + (await lifecycleStep("--json", lifecycleHarness({ answers: TAILSCALE_NAME }), (deps) => cmdStatus(deps, ["--json"])));
});
helpOf("status", ["status"]);

// `update` over the update fakes (cli/update.rig.ts), a checkout whose remote answers a fixed tag list.

function updateWorld(answers: NonNullable<Scripted["answers"]>, installed: string, health: readonly HealthReply[] = [{ version: STAGED_TARGET }]): UpdateHarness {
  return updateRig({ installed, answers: [...MANAGED, ...answers], health });
}
const TAGS: NonNullable<Scripted["answers"]>[number] = [`${GIT} ls-remote --tags ${TAG_REMOTE}`, { stdout: LS_REMOTE }];
const updateStep = async (label: string, h: UpdateHarness, args: readonly string[]): Promise<string> => {
  const code = await cmdUpdate(h.deps, args);
  return section(label, code, h.io.stdout, h.io.stderr, "");
};

row("update", "usage", async () => {
  const notGit = updateRig({ answers: [[`${GIT} rev-parse --show-prefix`, { code: 128 }]] });
  return await updateStep("a checkout that is no git checkout: the reinstall command, nothing moved", notGit, []);
});
helpOf("update", ["update"]);
row("update", "success", async () => await updateStep("already on the newest release of its major", updateWorld([TAGS, [`${GIT} rev-parse HEAD`, { stdout: "b2peeled\n" }]], "0.32.0"), []));

row("update-major", "usage", async () => await updateStep("--major with nothing above the installed major: nothing moves", updateWorld([TAGS, [`${GIT} rev-parse HEAD`, { stdout: "cccccccc\n" }]], "1.0.0"), ["--major"]));
helpOf("update-major", ["update", "--major"]);
row("update-major", "success", async () => await updateStep("a managed checkout on 0.31.1 crosses to 1.0.0", updateWorld([TAGS, [`${GIT} rev-parse HEAD`, { stdout: "a1a1a1a1\n" }], ...SHALLOW, [`${GIT} log -1`, { stdout: "abc1234 the newest release\n" }]], "0.31.1", [{ version: "1.0.0" }]), ["--major"]));

// ── push ────────────────────────────────────────────────────────────────────────────────────────────────
// `push-keys` writes `.env` in a scratch config folder; the keys it makes are random and never printed.

function pushWorld(io: Io): PushKeysDeps & { readonly configDir: string } {
  const root = scratchDir("push");
  const configDir = join(root, "config");
  mkdirSync(configDir, { recursive: true });
  return { configDir, ctx: context({}, { configDir, stateDir: join(root, "state"), home: root }), io };
}

row("push-keys", "usage", async () => await observe("a subject that is not mailto: or https:", async (io) => await cmdPushKeys(pushWorld(io), ["frobnicate"])));
helpOf("push-keys", ["push-keys"]);
row("push-keys", "success", async () => {
  const world = pushWorld(capture());
  const first = await observe("first run: keys written, mode 600", async (io) => await cmdPushKeys({ ...world, io }, ["mailto:ops@example.com"]), () => `.env mode: ${(statSync(join(world.configDir, ".env")).mode & 0o777).toString(8)}\n.env lines: ${readFileSync(join(world.configDir, ".env"), "utf8").split("\n").map((line) => line.split("=")[0]).filter((name) => name !== "").join(", ")}`);
  const again = await observe("a second run with no flag: refused, nothing replaced", async (io) => await cmdPushKeys({ ...world, io }, []));
  return first + again;
});

row("push-test", "usage", async () => await observe("push is not set up: the refusal, nothing sent", async (io) => await cmdPushTest({ ctx: context({}, { configDir: join(scratchDir("push-test"), "config"), stateDir: scratchDir("push-test-state"), home: FAKE_HOME }), io }, [])));
helpOf("push-test", ["push-test"]);

// @@CASES@@

// ── The console ─────────────────────────────────────────────────────────────────────────────────────────
// A screen for a person. What an agent or a script gets is the refusal: no terminal here, so one sentence
// that names what to type instead, and exit 4, whether or not `--plain` is given. A stray word is the usage
// error, exit 2. Run through the table in process, with no terminal: nothing is drawn and no pane is asked.

row("console", "usage", async () => {
  const bare = await viaRun("collie console", ["console"]);
  const plain = await viaRun("collie console --plain", ["console", "--plain"]);
  const stray = await viaRun("collie console status", ["console", "status"]);
  return bare + plain + stray;
});
helpOf("console", ["console"]);

// ── The runner ──────────────────────────────────────────────────────────────────────────────────────────

function goldenPath(id: string, kind: FrozenKind): string {
  return join(GOLDEN, `${id}.${kind}.txt`);
}

// WHAT A WINDOWS HOST CANNOT SHOW. These cases are held on Linux and macOS, where their golden was recorded, and are
// skipped on Windows for one reason each. A skip here is not a change of the promise: the verb is not run on Windows
// the way the case runs it.
const NO_UNIX_SOCKET = ["who", "send", "send-plain-before", "send-plain-among", "send-plain-last", "reply", "inbox", "status", "cancel", "off", "on"].map((word) => `walky-${word}.success`);
const WINDOWS_SKIPS: ReadonlyMap<string, string> = new Map([
  // Walky talky needs a Unix socket and the bridge answers "no socket" on Windows (bridge/walky/socket.ts start).
  ...NO_UNIX_SOCKET.map((key): [string, string] => [key, "walky talky has no socket on Windows"]),
  // The case runs a `program.sh` and a Windows trick runs only a script (`spawn-failed`, the golden says exit 0).
  ["trick-dev.success", "a shell trick does not run on Windows"],
  // The proposal hash binds each file's executable mark, and NTFS has none, so `program.sh` hashes as `-`, not `x`.
  ["trick-propose.success", "NTFS has no executable bit, and the proposal hash binds it"],
]);

/** The `.env mode:` line is the test's own read of a POSIX mode; NTFS says 666, so on Windows neither side holds it. */
const MODE_LINE = /^\.env mode: \d+\n/mu;
const withoutMode = (text: string): string => (WINDOWS ? text.replace(MODE_LINE, "") : text);

describe("the frozen verbs, byte for byte", () => {
  for (const one of CASES) {
    const skipped = WINDOWS && WINDOWS_SKIPS.has(`${one.id}.${one.kind}`);
    test.skipIf(skipped)(`${one.id} ${one.kind}`, async () => {
      const text = normal(await one.run());
      const path = goldenPath(one.id, one.kind);
      if (RECORD) {
        mkdirSync(GOLDEN, { recursive: true });
        writeFileSync(path, text);
        return;
      }
      expect(existsSync(path)).toBe(true);
      expect(withoutMode(text)).toBe(withoutMode(readFileSync(path, "utf8")));
    }, one.timeout ?? DEFAULT_CASE_TIMEOUT_MS);
  }
});

describe("the frozen list and its goldens agree", () => {
  const pinned = FROZEN.filter((one) => one.pinned);

  test("every pinned row has a case for each of its kinds, and no case belongs to no row", () => {
    const wanted = pinned.flatMap((one) => one.kinds.map((kind) => `${one.id}.${kind}`)).toSorted();
    const have = CASES.map((one) => `${one.id}.${one.kind}`).toSorted();
    expect(have).toEqual(wanted);
  });

  test("a row that is not pinned says why, and holds no golden", () => {
    for (const one of FROZEN.filter((r) => !r.pinned)) {
      expect(one.reason ?? "").not.toBe("");
      expect(one.kinds).toEqual([]);
    }
  });

  test("row ids are unique", () => {
    const ids = FROZEN.map((one) => one.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  test("the golden folder holds exactly the goldens of the pinned rows", () => {
    if (RECORD) return;
    const wanted = pinned.flatMap((one) => one.kinds.map((kind) => `${one.id}.${kind}.txt`)).toSorted();
    expect(readdirSync(GOLDEN).toSorted()).toEqual(wanted);
  });

  test("no golden holds a home path, a user name, a machine name or a random scratch folder", () => {
    if (RECORD) return;
    const user = userInfo().username;
    const host = hostname();
    for (const name of readdirSync(GOLDEN)) {
      const text = readFileSync(join(GOLDEN, name), "utf8");
      expect(text).not.toMatch(/\/home\/|\/var\/home|\/Users\/|\/root\//u);
      expect(text).not.toContain(tmpdir());
      expect(text).not.toMatch(/contract-[a-z]+-[A-Za-z0-9]{6}/u);
      if (user.length > 2) expect(text).not.toContain(user);
      if (host.length > 2) expect(text).not.toContain(host);
      if (process.env.HOME !== undefined && process.env.HOME.length > 2) expect(text).not.toContain(process.env.HOME);
    }
  });
});
