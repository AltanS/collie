import { describe, expect, spyOn, test } from "bun:test";

import { createHash } from "node:crypto";
import { join } from "node:path";
import { holdInputHash } from "../web/src/lib/surface/hold.ts";
import { HOST } from "../bridge/host.ts";
import { managedSettingsPath } from "./hold-entry.ts";

import { parseBeacon, parseEdge } from "../bridge/beacon/parse.ts";
import { parseUsageRecord, usageFileName, type UsageRecord } from "../bridge/usage.ts";
import { readTail, statedWindow, TAIL_BYTES } from "./context-reading.ts";
import { beaconFileName, beaconKey, EDGE_FILE, EDGE_MAX_AGE_MS, EDGE_SPOOL_MAX } from "../bridge/beacon/paths.ts";
import { hookTargetFileName } from "../bridge/beacon/hook-targets.ts";
import { BEACON_SCHEMA_VERSION, type EdgeRecord } from "../bridge/beacon/types.ts";
import { parseLstart, PS_LSTART, type StartTimeCommand } from "../bridge/beacon/liveness.ts";
import { HERDR_CORE_MUX } from "../bridge/mux/herdr-core/adapter.ts";
import { REX_SERVER_UNSET } from "../bridge/beacon/env-markers.ts";
import { agentPidOf, BEACON_HARNESS, BEACON_HOOKS, HERDR_CORE_NAMESPACE, type BeaconEmitDeps, cmdBeaconEmit, liveHookTargets, type PidProbeDeps, parseProcCmdline, parsePsArgs, parsePsProcess, parseProcStatProcess, type ProcessInfo, readEnvMarkers, runBeaconEmit, unwrapPrompt } from "./beacon.ts";
import { context, fakeFiles, HOME, STATE } from "./fakes.ts";
import { EXIT } from "./io.ts";
import type { Environment } from "./context.ts";
import type { JsonObject, JsonValue } from "../bridge/json.ts";

// `collie beacon emit`. Everything here is driven through the two seams (`cli/sys.ts`), so no test
// reads a real `/proc`, writes a real state dir, or touches stdin.
//
// The load-bearing assertion in this file is the boring one: EVERY path returns `EXIT.OK`. A hook
// that exits non-zero blocks the operator's prompt, so a beacon that cannot be written must be a
// beacon that is simply absent.

/** The pid the fake `/proc` knows about, and the start time it reports for it. */
const AGENT_PID = 4242;
const START_TIME = 987_654;
const PROC = `/proc/${AGENT_PID}/stat`;
/** A real `/proc/<pid>/stat` shape: the comm field carries spaces AND brackets on purpose. */
const STAT = `${AGENT_PID} (claude (dev)) S 4200 ${Array.from({ length: 17 }, (_v, i) => i).join(" ")} ${START_TIME} 0 0`;

const TMUX: Environment = { TMUX_PANE: "%7", TMUX: "/tmp/tmux-1000/default,3311,0" };
const SESSION = "ff2dd3c2-e3d5-40db-9474-eea02e606c6c";

function payload(over: JsonObject = {}): string {
  return JSON.stringify({
    session_id: SESSION,
    transcript_path: "/home/pat/.claude/projects/-x/y.jsonl",
    cwd: "/home/pat/work",
    hook_event_name: "UserPromptSubmit",
    ...over,
  });
}

function deps(
  over: { env?: Environment; stdin?: string; proc?: string | null; pid?: number; pidProbe?: PidProbeDeps } = {},
): BeaconEmitDeps & { files: ReturnType<typeof fakeFiles> } {
  const files = fakeFiles(over.proc === null ? {} : { [PROC]: over.proc ?? STAT });
  return {
    ctx: context(over.env ?? TMUX),
    files,
    readStdin: () => Promise.resolve(over.stdin ?? payload()),
    agentPid: over.pid ?? AGENT_PID,
    now: () => 1_700_000_000_000,
    uid: 1000,
    // Linux's probe unless a test names another, so no run of this file forks `ps`, on a Mac either.
    pidProbe: over.pidProbe ?? { platform: "linux" },
  };
}

/** The beacon files a run left behind, by name. */
function beacons(files: ReturnType<typeof fakeFiles>): Map<string, string> {
  const found = new Map<string, string>();
  for (const [path, entry] of files.entries) {
    if (path.startsWith(`${STATE}/beacons/`) && path.endsWith(".json")) {
      found.set(path.slice(`${STATE}/beacons/`.length), entry.text);
    }
  }
  return found;
}

describe("the environment gate", () => {
  test("reads tmux's pane raw, and the SOCKET out of $TMUX — never the server pid with it", () => {
    expect(readEnvMarkers(TMUX)).toEqual([
      { namespace: "tmux", scope: "/tmp/tmux-1000/default", pane: "%7" },
    ]);
  });

  test("reads zellij's pane raw — the `terminal_` prefix belongs to the join, not here", () => {
    expect(readEnvMarkers({ ZELLIJ_PANE_ID: "3", ZELLIJ_SESSION_NAME: "herd" })).toEqual([
      { namespace: "zellij", scope: "herd", pane: "3" },
    ]);
  });

  test("records BOTH when the pane is nested — the emitter cannot know which one Collie drives", () => {
    expect(readEnvMarkers({ ...TMUX, ZELLIJ_PANE_ID: "3", ZELLIJ_SESSION_NAME: "herd" })).toHaveLength(2);
  });

  test("skips a namespace with no scope: `%7` on another server is another pane", () => {
    expect(readEnvMarkers({ TMUX_PANE: "%7" })).toEqual([]);
    expect(readEnvMarkers({ ZELLIJ_PANE_ID: "3" })).toEqual([]);
  });

  test("a plain terminal has nothing at all", () => {
    expect(readEnvMarkers({ HOME: "/home/pat" })).toEqual([]);
  });
});

// herdr-core (M74 spec 04): the core exports the terminal's address and its own socket into every
// terminal it runs. Probed 2026-10-29 on hc 0.1.14: HC_TERMINAL_ID=t1 and HC_TERMINAL_SOCKET, which
// stays the core's own path when HC_SOCKET names another one.
describe("a herdr-core terminal", () => {
  const CORE: Environment = { HC_TERMINAL_ID: "t3", HC_TERMINAL_SOCKET: "/run/user/1000/herdr-core/default.sock" };

  test("the namespace is the adapter's registry key", () => {
    expect(HERDR_CORE_NAMESPACE).toBe(HERDR_CORE_MUX);
  });

  test("the address is the pane and the core's socket is the scope, raw", () => {
    expect(readEnvMarkers(CORE)).toEqual([{ namespace: "herdr-core", scope: "/run/user/1000/herdr-core/default.sock", pane: "t3" }]);
  });

  test("a terminal without the socket variable, or with only HC_SESSION, carries no marker", () => {
    expect(readEnvMarkers({ HC_TERMINAL_ID: "t3" })).toEqual([]);
    expect(readEnvMarkers({ HC_SESSION: "work", HC_SOCKET: "/x.sock" })).toEqual([]);
  });

  test("a core terminal started inside the Herdr TUI carries both markers, each naming its own", () => {
    const both = readEnvMarkers({ ...CORE, HERDR_PANE_ID: "w6Y:pG", HERDR_SOCKET_PATH: "/home/pat/.config/herdr/herdr.sock" });
    expect(both.map((m) => m.namespace)).toEqual(["herdr", "herdr-core"]);
  });

  test("the emitter writes a beacon keyed by the core terminal, with the session id", async () => {
    const d = deps({ env: CORE });
    expect(await cmdBeaconEmit(d)).toBe(EXIT.OK);
    const [text] = [...beacons(d.files).values()];
    const record = parseBeacon(text ?? "");
    expect(record?.markers).toEqual([{ namespace: "herdr-core", scope: "/run/user/1000/herdr-core/default.sock", pane: "t3" }]);
    expect(record?.session).toEqual({ kind: "id", value: SESSION });
  });
});

describe("a rex block", () => {
  const BLOCK = "block:01a26164-ed57-7230-acd1-db7a0d4914cb";

  test("the block id is the pane and REX_SERVER is the scope, raw", () => {
    expect(readEnvMarkers({ REX_BLOCK: BLOCK, REX_SERVER: "unix:///run/user/1000/rex/server.sock" })).toEqual([
      { namespace: "rex", scope: "unix:///run/user/1000/rex/server.sock", pane: BLOCK },
    ]);
  });

  test("a block without REX_SERVER, as rex 1.0 opens one, still carries its marker", () => {
    expect(readEnvMarkers({ REX_BLOCK: BLOCK })).toEqual([{ namespace: "rex", scope: REX_SERVER_UNSET, pane: BLOCK }]);
    expect(readEnvMarkers({ REX_BLOCK: BLOCK, REX_SERVER: "  " })).toEqual([{ namespace: "rex", scope: REX_SERVER_UNSET, pane: BLOCK }]);
  });

  test("REX_SERVER alone names no block", () => {
    expect(readEnvMarkers({ REX_SERVER: "unix:///run/user/1000/rex/server.sock" })).toEqual([]);
  });

  test("the emitter writes a beacon for a block without REX_SERVER, with the session id", async () => {
    const d = deps({ env: { REX_BLOCK: BLOCK } });
    expect(await cmdBeaconEmit(d)).toBe(EXIT.OK);
    const [text] = [...beacons(d.files).values()];
    const record = parseBeacon(text ?? "");
    expect(record?.markers).toEqual([{ namespace: "rex", scope: REX_SERVER_UNSET, pane: BLOCK }]);
    expect(record?.session).toEqual({ kind: "id", value: SESSION });
  });
});

// macOS has no `/proc` (M80 spec 11, issue 647): the start time comes from one `ps -o lstart=` run,
// injected here, so no test forks a process.
describe("on macOS, the probe is ps lstart", () => {
  const CORE: Environment = { HC_TERMINAL_ID: "t3", HC_TERMINAL_SOCKET: "/Users/pat/.local/state/herdr-core/default.sock" };
  const LSTART = "Mon Nov  2 10:15:33 2026\n";

  /** A `ps` that knows the agent alone; every call is recorded as its argv and its environment. */
  function fakePs(answers: Record<number, string | null> = { [AGENT_PID]: LSTART }) {
    const calls: { argv: string[]; env: Readonly<Record<string, string>> }[] = [];
    const run = (command: StartTimeCommand, pid: number): string | null => {
      calls.push({ argv: [command.file, ...command.args(pid)], env: command.env });
      return answers[pid] ?? null;
    };
    return { calls, run };
  }

  test("a herdr-core pane gets its edge and its beacon, carrying the lstart time", async () => {
    const ps = fakePs();
    const d = deps({ env: CORE, proc: null, pidProbe: { platform: "darwin", run: ps.run } });
    expect(await cmdBeaconEmit(d)).toBe(EXIT.OK);
    const [text, ...more] = [...beacons(d.files).values()];
    expect(more).toEqual([]);
    const record = parseBeacon(text ?? "");
    expect(record?.session).toEqual({ kind: "id", value: SESSION });
    expect(record?.pid).toBe(AGENT_PID);
    expect(record?.pidStartTime).toBe(parseLstart(LSTART)!);
    const edges = [...d.files.entries].filter(([path]) => path.startsWith(`${STATE}/edges/`) && EDGE_FILE.test(path.slice(`${STATE}/edges/`.length)));
    expect(edges.map(([, entry]) => parseEdge(entry.text)?.pidStartTime)).toEqual([parseLstart(LSTART)!]);
    expect(ps.calls).toEqual([{ argv: ["/bin/ps", "-o", "lstart=", "-p", String(AGENT_PID)], env: PS_LSTART.env }]);
    expect(ps.calls[0]?.env.LC_ALL).toBe("C");
  });

  test("a ps that answers nothing (the agent is gone, or ps failed) writes nothing, and exits 0", async () => {
    for (const answer of [null, "", "not a date"]) {
      const d = deps({ env: CORE, proc: null, pidProbe: { platform: "darwin", run: fakePs({ [AGENT_PID]: answer }).run } });
      expect(await cmdBeaconEmit(d)).toBe(EXIT.OK);
      expect(d.files.entries.size).toBe(0);
    }
  });

  test("a registered bridge is a live target while ps returns its stored start, and dead once it differs", () => {
    const REGISTRY = `${HOME}/.local/state/collie/hook-targets`;
    const BRIDGE = 5001;
    const d = deps({ env: CORE, proc: null, pidProbe: { platform: "darwin", run: fakePs({ [BRIDGE]: LSTART }).run } });
    const file = `${REGISTRY}/${hookTargetFileName("/srv/a")}`;
    const register = (start: number) =>
      d.files.write(file, JSON.stringify({ schemaVersion: 1, stateDir: "/srv/a", pid: BRIDGE, pidStartTime: start, bootedAt: 1 }), 0o600);
    d.files.mkdirp(REGISTRY, 0o700);
    register(parseLstart(LSTART)!);
    expect(liveHookTargets(d).map((t) => t.stateDir)).toEqual(["/srv/a"]);
    register(parseLstart(LSTART)! - 1);
    expect(liveHookTargets(d)).toEqual([]);
    expect(d.files.read(file)).toBeNull();
  });


  test("Linux never runs ps: a pid with no stat file has no start time", async () => {
    const ps = fakePs();
    const d = deps({ env: CORE, proc: null, pidProbe: { platform: "linux", run: ps.run } });
    expect(await cmdBeaconEmit(d)).toBe(EXIT.OK);
    expect(beacons(d.files).size).toBe(0);
    expect(ps.calls).toEqual([]);
  });
});

// Windows has neither `/proc` nor `ps` (issue 798): the start time is kernel32's creation time, read in
// process. The read is injected here, so the Windows branch runs on Linux.
describe("on Windows, the probe is the native creation time (#798)", () => {
  const CORE: Environment = { HC_TERMINAL_ID: "t1d5", HC_TERMINAL_SOCKET: "\\\\.\\pipe\\herdr-core-pat-default.sock" };
  /** Microseconds since the Unix epoch, the unit `bridge/win32-process.ts` answers in. */
  const CREATED = 1_794_847_739_081_296;

  function fakeNative(answers: Record<number, number | null> = { [AGENT_PID]: CREATED }) {
    const asked: number[] = [];
    const native = (pid: number): number | null => {
      asked.push(pid);
      return answers[pid] ?? null;
    };
    return { asked, native };
  }

  test("a herdr-core Claude pane gets its edge and its beacon, carrying the creation time", async () => {
    const win = fakeNative();
    const runs: number[] = [];
    // The fake disk holds a stat file for the agent (START_TIME), as a planted `C:\proc` would. Windows never reads it.
    const d = deps({ env: CORE, pidProbe: { platform: "win32", native: win.native, run: (_c, pid) => (runs.push(pid), null) } });
    expect(await cmdBeaconEmit(d)).toBe(EXIT.OK);
    const [text, ...more] = [...beacons(d.files).values()];
    expect(more).toEqual([]);
    const record = parseBeacon(text ?? "");
    expect(record?.session).toEqual({ kind: "id", value: SESSION });
    expect(record?.pid).toBe(AGENT_PID);
    expect(record?.pidStartTime).toBe(CREATED);
    expect(record?.markers).toEqual([{ namespace: HERDR_CORE_NAMESPACE, scope: "\\\\.\\pipe\\herdr-core-pat-default.sock", pane: "t1d5" }]);
    const edges = [...d.files.entries].filter(([path]) => path.startsWith(`${STATE}/edges/`) && EDGE_FILE.test(path.slice(`${STATE}/edges/`.length)));
    expect(edges.map(([, entry]) => parseEdge(entry.text)?.pidStartTime)).toEqual([CREATED]);
    expect(win.asked.every((pid) => pid === AGENT_PID)).toBe(true);
    expect(runs).toEqual([]);
  });

  test("an agent the native read cannot see (gone, ended, denied) writes nothing, and exits 0", async () => {
    const d = deps({ env: CORE, proc: null, pidProbe: { platform: "win32", native: fakeNative({ [AGENT_PID]: null }).native } });
    expect(await cmdBeaconEmit(d)).toBe(EXIT.OK);
    expect(d.files.entries.size).toBe(0);
  });

  test("a registered bridge is a live target while the native read returns its stored start, and dead once it differs", () => {
    const REGISTRY = `${HOME}/.local/state/collie/hook-targets`;
    const BRIDGE = 5001;
    const d = deps({ env: CORE, proc: null, pidProbe: { platform: "win32", native: fakeNative({ [BRIDGE]: CREATED }).native } });
    const file = `${REGISTRY}/${hookTargetFileName("/srv/a")}`;
    const register = (start: number) =>
      d.files.write(file, JSON.stringify({ schemaVersion: 1, stateDir: "/srv/a", pid: BRIDGE, pidStartTime: start, bootedAt: 1 }), 0o600);
    d.files.mkdirp(REGISTRY, 0o700);
    register(CREATED);
    expect(liveHookTargets(d).map((t) => t.stateDir)).toEqual(["/srv/a"]);
    // The same pid, started one microsecond later: another process, so the target is dead.
    register(CREATED - 1);
    expect(liveHookTargets(d)).toEqual([]);
    expect(d.files.read(file)).toBeNull();
  });
});

describe("the status map", () => {
  test("is paseo's four rows, plus `SessionStart` → idle so a launched agent is not a shell", () => {
    expect(BEACON_HOOKS.map((r) => [r.event, r.matcher, r.status])).toEqual([
      ["SessionStart", undefined, "idle"],
      ["UserPromptSubmit", undefined, "working"],
      ["Stop", undefined, "idle"],
      ["SessionEnd", undefined, "idle"],
      ["Notification", undefined, "waiting"],
    ]);
    // The idle kind writes `waiting`; the permission and question kinds write an edge and no beacon.
    expect(BEACON_HOOKS.at(-1)?.details).toEqual({ idle_prompt: "waiting", permission_prompt: null, elicitation_dialog: null });
  });

  test("each event writes its own status", async () => {
    for (const registration of BEACON_HOOKS) {
      const d = deps({ stdin: payload({ hook_event_name: registration.event, notification_type: "idle_prompt" }) });
      expect(await cmdBeaconEmit(d)).toBe(EXIT.OK);
      const [text] = [...beacons(d.files).values()];
      expect(parseBeacon(text ?? "")?.status).toBe(registration.status);
    }
  });

  test("`SessionStart` writes an idle beacon before the first prompt, whatever its `source`", async () => {
    for (const source of ["startup", "resume", "clear", "compact", "fork"]) {
      const d = deps({ stdin: payload({ hook_event_name: "SessionStart", source }) });
      expect(await cmdBeaconEmit(d)).toBe(EXIT.OK);
      const written = beacons(d.files);
      expect(written.size).toBe(1);
      const [text] = [...written.values()];
      const record = parseBeacon(text ?? "");
      expect(record?.status).toBe("idle");
      // The session ref is set from the first moment — that is what the journal looks history up by.
      expect(record?.session).toEqual({ kind: "id", value: SESSION });
    }
  });

  test("`SessionEnd` with reason `clear` is not the agent leaving — it is an ordinary overwrite", async () => {
    const d = deps({ stdin: payload({ hook_event_name: "SessionEnd", reason: "clear" }) });
    expect(await cmdBeaconEmit(d)).toBe(EXIT.OK);
    const [name] = [...beacons(d.files).keys()];
    // Same pane, so the same file the `UserPromptSubmit` above wrote: the next prompt re-keys it.
    const fresh = deps();
    await cmdBeaconEmit(fresh);
    expect([...beacons(fresh.files).keys()]).toEqual([name!]);
  });
});

describe("the beacon it writes", () => {
  test("is one file, named by the digest of its own markers, and the reader accepts it", async () => {
    const d = deps();
    expect(await cmdBeaconEmit(d)).toBe(EXIT.OK);
    const written = beacons(d.files);
    expect(written.size).toBe(1);
    const [name, text] = [...written.entries()][0]!;
    const record = parseBeacon(text)!;
    expect(record).toEqual({
      schemaVersion: BEACON_SCHEMA_VERSION,
      harness: BEACON_HARNESS,
      session: { kind: "id", value: SESSION },
      status: "working",
      pid: AGENT_PID,
      pidStartTime: START_TIME,
      markers: [{ namespace: "tmux", scope: "/tmp/tmux-1000/default", pane: "%7" }],
      heartbeatMs: 1_700_000_000_000,
    });
    // The reader refuses a record whose name is not its markers' digest, so this is the join working.
    expect(name).toBe(beaconFileName(beaconKey(record.markers)));
  });

  test("carries the session ID, never the payload's transcript_path (.adr/0024)", async () => {
    const d = deps();
    await cmdBeaconEmit(d);
    const [text] = [...beacons(d.files).values()];
    expect(text).not.toContain("transcript_path");
    expect(text).not.toContain(".jsonl");
  });

  test("lands by rename, not by writing the live file — and the temp file does not survive", async () => {
    const d = deps();
    await cmdBeaconEmit(d);
    const renames = d.files.ops.filter((op) => op.startsWith("mv ") && op.includes(`${STATE}/beacons/`));
    expect(renames).toHaveLength(1);
    expect([...d.files.entries.keys()].filter((p) => p.endsWith(".tmp"))).toEqual([]);
  });

  test("the directory is owner-only — anything that can write one can name a pane's agent", async () => {
    const modes: number[] = [];
    const d = deps();
    const spy = { ...d, files: { ...d.files, mkdirp: (_p: string, mode?: number) => void modes.push(mode ?? -1) } };
    await cmdBeaconEmit(spy);
    // The edge spool first, then the beacons directory: both owner-only.
    expect(modes).toEqual([0o700, 0o700]);
  });
});

describe("it never fails, and it never speaks", () => {
  const silent = async (over: Parameters<typeof deps>[0]): Promise<Map<string, string>> => {
    const d = deps(over);
    expect(await cmdBeaconEmit(d)).toBe(EXIT.OK);
    return beacons(d.files);
  };

  test("outside a multiplexer it writes nothing — and does not even read stdin", async () => {
    let read = false;
    const d = {
      ...deps({ env: {} }),
      readStdin: () => {
        read = true;
        return Promise.resolve(payload());
      },
    };
    expect(await cmdBeaconEmit(d)).toBe(EXIT.OK);
    expect(read).toBe(false);
    expect(beacons(d.files).size).toBe(0);
  });

  test("garbage on stdin is exit 0 and no file", async () => {
    for (const junk of ["not json", "", "[]", "null", '"a string"', "{", '{"a":']) {
      expect((await silent({ stdin: junk })).size).toBe(0);
    }
  });

  test("a subagent's payload is ignored — its session id is not the pane's", async () => {
    expect((await silent({ stdin: payload({ agent_id: "sub-1", agent_type: "explore" }) })).size).toBe(0);
  });

  test("an unregistered event writes nothing", async () => {
    for (const event of ["SessionResume", "PreToolUse", "StopFailure", ""]) {
      expect((await silent({ stdin: payload({ hook_event_name: event }) })).size).toBe(0);
    }
  });

  test("a missing or unusable session id writes nothing", async () => {
    for (const id of [undefined, "", "../../etc/passwd", "a/b", { kind: "id" }, false, 12]) {
      expect((await silent({ stdin: payload({ session_id: id }) })).size).toBe(0);
    }
  });

  test("an unreadable pid start time writes nothing rather than a beacon that reads dead", async () => {
    expect((await silent({ proc: null })).size).toBe(0);
    expect((await silent({ proc: "not a stat line" })).size).toBe(0);
  });

  test("an unwritable state dir is exit 0, not a blocked prompt", async () => {
    const d = deps();
    const boom = {
      ...d,
      files: {
        ...d.files,
        write: () => {
          throw new Error("ENOSPC: no space left on device");
        },
      },
    };
    expect(await cmdBeaconEmit(boom)).toBe(EXIT.OK);
  });

  test("a context that cannot even be resolved is exit 0", async () => {
    expect(
      await runBeaconEmit(() => {
        throw new Error('COLLIE_INSTANCE="v1" needs an explicit COLLIE_PORT');
      }),
    ).toBe(EXIT.OK);
  });

  test("stdin that never resolves as text is exit 0", async () => {
    const d = { ...deps(), readStdin: () => Promise.reject(new Error("EIO")) };
    expect(await cmdBeaconEmit(d)).toBe(EXIT.OK);
  });

  test("the context reading's failures print nothing and exit 0", async () => {
    const root = join(HOME, ".claude");
    const transcript = join(root, "projects", "-x", "y.jsonl");
    const spoken: string[] = [];
    const listen = (...args: unknown[]): boolean => {
      spoken.push(args.map(String).join(" "));
      return true;
    };
    const spies = [
      spyOn(process.stdout, "write").mockImplementation(listen),
      spyOn(process.stderr, "write").mockImplementation(listen),
      ...(["log", "error", "warn", "info", "debug"] as const).map((name) => spyOn(console, name).mockImplementation(listen)),
    ];
    try {
      const boom = (): never => {
        throw new Error("EIO: i/o error");
      };
      type Files = BeaconEmitDeps["files"];
      const cases: [string, string, (files: Files) => Partial<Files>][] = [
        ["a relative path", "y.jsonl", () => ({})],
        ["a path that is not .jsonl", join(root, "projects", "-x", "y.txt"), () => ({})],
        ["a path outside the config root", "/etc/passwd.jsonl", () => ({})],
        ["a missing file", join(root, "projects", "-x", "gone.jsonl"), () => ({})],
        ["an unreadable file", transcript, () => ({ tail: () => null })],
        ["a read that throws", transcript, () => ({ tail: boom })],
        ["a realpath that throws", transcript, () => ({ realpath: boom })],
        ["a type check that throws", transcript, () => ({ entryType: boom })],
        ["a usage read that throws", transcript, (files) => ({ read: (p: string) => (p.includes("/usage/") ? boom() : files.read(p)) })],
        ["a usage write that throws", transcript, () => ({ write: boom, rename: boom })],
      ];
      for (const [what, path, broken] of cases) {
        for (const event of ["Stop", "PostToolUse", "SessionStart"]) {
          const d = deps({ stdin: payload({ hook_event_name: event, transcript_path: path, source: "resume", model: "m[1m]", context_tokens: 5, tool_name: "Bash" }) });
          d.files.write(transcript, `${JSON.stringify({ type: "assistant", message: { model: "m", usage: { input_tokens: 5 } } })}\n`);
          const run = { ...d, files: { ...d.files, ...broken(d.files) } };
          expect(`${what} ${event}: ${await cmdBeaconEmit(run)}`).toBe(`${what} ${event}: ${EXIT.OK}`);
        }
      }
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
    expect(spoken).toEqual([]);
  });
});

describe("the hook edges it writes (M56 spec 11)", () => {
  const HERDR: Environment = { HERDR_PANE_ID: "w54:pW", HERDR_SOCKET_PATH: "/home/pat/.config/herdr/herdr.sock" };
  const SALT = "0123456789abcdef0123456789abcdef";

  function edges(files: ReturnType<typeof fakeFiles>): EdgeRecord[] {
    const out: EdgeRecord[] = [];
    for (const [path, entry] of files.entries) {
      const name = path.slice(`${STATE}/edges/`.length);
      if (path.startsWith(`${STATE}/edges/`) && EDGE_FILE.test(name)) {
        const record = parseEdge(entry.text);
        if (record !== null) out.push(record);
      }
    }
    return out;
  }

  test("reads Herdr's pane and socket raw, so a Herdr pane gets edges too", () => {
    expect(readEnvMarkers(HERDR)).toEqual([{ namespace: "herdr", scope: "/home/pat/.config/herdr/herdr.sock", pane: "w54:pW" }]);
  });

  test("each registered event writes one edge with the agent pid, its start time and the markers", async () => {
    for (const registration of BEACON_HOOKS) {
      const d = deps({ env: HERDR, stdin: payload({ hook_event_name: registration.event, notification_type: "idle_prompt" }) });
      expect(await cmdBeaconEmit(d)).toBe(EXIT.OK);
      const [edge, ...rest] = edges(d.files);
      expect(rest).toEqual([]);
      expect(edge?.event).toBe(registration.event);
      expect(edge?.pid).toBe(AGENT_PID);
      expect(edge?.pidStartTime).toBe(START_TIME);
      expect(edge?.markers).toEqual(readEnvMarkers(HERDR));
      expect(edge?.at).toBe(1_700_000_000_000);
    }
  });

  test("a permission notification writes an edge with its kind, and no beacon", async () => {
    const d = deps({ stdin: payload({ hook_event_name: "Notification", notification_type: "permission_prompt", message: "Claude needs your permission" }) });
    expect(await cmdBeaconEmit(d)).toBe(EXIT.OK);
    expect(edges(d.files).map((edge) => [edge.event, edge.detail])).toEqual([["Notification", "permission_prompt"]]);
    expect(beacons(d.files).size).toBe(0);
  });

  test("a notification kind it does not list writes nothing at all", async () => {
    for (const kind of ["auth_success", undefined, "Bad Kind"]) {
      const d = deps({ stdin: payload({ hook_event_name: "Notification", notification_type: kind }) });
      expect(await cmdBeaconEmit(d)).toBe(EXIT.OK);
      expect(edges(d.files)).toEqual([]);
      expect(beacons(d.files).size).toBe(0);
    }
  });

  test("a tool edge names the tool, the subagent and the hash of the input shown, never the input", async () => {
    const d = deps({ stdin: payload({ hook_event_name: "PostToolUse", tool_name: "Bash", agent_id: "sub-1", tool_input: { command: "touch secret-ish.txt" } }) });
    expect(await cmdBeaconEmit(d)).toBe(EXIT.OK);
    const [edge] = edges(d.files);
    expect(edge).toMatchObject({ event: "PostToolUse", tool: "Bash", agent: "sub-1", inputHash: holdInputHash("Bash", "touch secret-ish.txt") });
    const raw = [...d.files.entries].find(([path]) => path.startsWith(`${STATE}/edges/`))?.[1].text ?? "";
    expect(raw).not.toContain("secret");
  });

  test("an edge says holds only when the settings the agent reads hold permissions and no file turns hooks off", async () => {
    const HOLD_ENTRY = JSON.stringify({ hooks: { PermissionRequest: [{ hooks: [{ type: "command", command: "/opt/collie beacon hold # collie-beacon v1" }] }] } });
    const userFile = join(HOME, ".claude", "settings.json");
    const run = async (files: Record<string, string>): Promise<boolean | undefined> => {
      const d = deps({ stdin: payload({ hook_event_name: "Stop", cwd: "/work/project" }) });
      for (const [path, text] of Object.entries(files)) d.files.write(path, text);
      await cmdBeaconEmit(d);
      return edges(d.files)[0]?.holds;
    };
    expect(await run({ [userFile]: HOLD_ENTRY })).toBe(true);
    expect(await run({ "/work/project/.claude/settings.json": HOLD_ENTRY })).toBe(true);
    expect(await run({ [userFile]: HOLD_ENTRY, "/work/project/.claude/settings.local.json": '{"disableAllHooks":true}' })).toBeUndefined();
    expect(await run({ [userFile]: HOLD_ENTRY, [managedSettingsPath(HOST.platform)]: '{"allowManagedHooksOnly":true}' })).toBeUndefined();
    expect(await run({ [userFile]: HOLD_ENTRY, [managedSettingsPath(HOST.platform)]: '{"disableAllHooks":true}' })).toBeUndefined();
    expect(await run({})).toBeUndefined();
  });

  test("a start edge carries the model the start names, so a fresh pane names it before its first message", async () => {
    const run = async (event: string, model: JsonValue | undefined): Promise<EdgeRecord | undefined> => {
      const d = deps({ stdin: payload({ hook_event_name: event, source: "startup", model }) });
      expect(await cmdBeaconEmit(d)).toBe(EXIT.OK);
      const [edge, ...rest] = edges(d.files);
      expect(rest).toEqual([]);
      return edge;
    };
    // As Claude Code 2.1.310 sends it, with and without the 1M window tag.
    expect((await run("SessionStart", "claude-sonnet-5-5"))?.model).toBe("claude-sonnet-5-5");
    expect((await run("SessionStart", "claude-opus-5-5[1m]"))?.model).toBe("claude-opus-5-5[1m]");
    // Absent (`claude -p` sends none): the edge goes out without the field.
    const absent = await run("SessionStart", undefined);
    expect(absent?.event).toBe("SessionStart");
    expect(absent !== undefined && "model" in absent).toBe(false);
    // Refused whole, never cleaned: too long, a newline (even a trailing one), a control character, not text.
    for (const bad of ["m".repeat(129), "claude-opus-5-5\n", "opus\n5", "\u001b[1mopus", 7, { id: "opus" }, ""]) {
      const edge = await run("SessionStart", bad);
      expect(edge?.event).toBe("SessionStart");
      expect(edge?.model).toBeUndefined();
    }
    expect((await run("SessionStart", "m".repeat(128)))?.model).toHaveLength(128);
    // Only the start speaks for the model: a prompt edge with one in its payload carries none.
    expect((await run("UserPromptSubmit", "claude-opus-5-5"))?.model).toBeUndefined();
  });

  test("a start edge carries how the session began, as a short word, and no other edge does", async () => {
    const run = async (event: string, source: JsonValue | undefined): Promise<EdgeRecord | undefined> => {
      const d = deps({ stdin: payload({ hook_event_name: event, source }) });
      expect(await cmdBeaconEmit(d)).toBe(EXIT.OK);
      const [edge, ...rest] = edges(d.files);
      expect(rest).toEqual([]);
      return edge;
    };
    for (const source of ["startup", "resume", "clear", "compact", "fork"]) expect((await run("SessionStart", source))?.source).toBe(source);
    // A word this build does not know is carried as text: the bridge treats every word but two alike.
    expect((await run("SessionStart", "teleport"))?.source).toBe("teleport");
    // Absent, or not a short lower-case word: dropped, and the edge still goes out.
    const absent = await run("SessionStart", undefined);
    expect(absent?.event).toBe("SessionStart");
    expect(absent !== undefined && "source" in absent).toBe(false);
    for (const bad of ["Startup", "start up", "startup\n", "s".repeat(33), "", 3, null, { source: "startup" }]) {
      const edge = await run("SessionStart", bad);
      expect(edge?.event).toBe("SessionStart");
      expect(edge?.source).toBeUndefined();
    }
    expect((await run("SessionStart", "s".repeat(32)))?.source).toHaveLength(32);
    // Only the start speaks for it, and nothing else of the payload rides on the edge: no transcript path, no prompt.
    for (const event of ["UserPromptSubmit", "Stop", "SessionEnd"]) expect((await run(event, "startup"))?.source).toBeUndefined();
    const d = deps({ stdin: payload({ hook_event_name: "SessionStart", source: "startup", prompt: "do the thing" }) });
    await cmdBeaconEmit(d);
    const text = JSON.stringify(edges(d.files));
    expect(text).not.toContain("transcript_path");
    expect(text).not.toContain("projects");
    expect(text).not.toContain("do the thing");
  });

  test("an edge needs no session id: the pid places it", async () => {
    const d = deps({ stdin: payload({ hook_event_name: "Stop", session_id: undefined }) });
    await cmdBeaconEmit(d);
    expect(edges(d.files)).toHaveLength(1);
    expect(beacons(d.files).size).toBe(0);
  });

  test("a prompt edge holds the salted hash of the prompt, never the text", async () => {
    const d = deps({ stdin: payload({ hook_event_name: "UserPromptSubmit", prompt: "  ship the secret-ish thing \n" }) });
    d.files.write(`${STATE}/sends/.salt`, `${SALT}\n`);
    await cmdBeaconEmit(d);
    const [edge] = edges(d.files);
    const expected = createHash("sha256").update(SALT).update("\u0000").update("ship the secret-ish thing").digest("hex");
    expect(edge?.promptHash).toBe(expected);
    const raw = [...d.files.entries].find(([path]) => path.startsWith(`${STATE}/edges/`))?.[1].text ?? "";
    expect(raw).not.toContain("secret");
  });

  test("a collapsed paste is unwrapped before the hash, so it matches the text the send typed", () => {
    const wrapped = '\n\n<pasted_content id="f27a">\nline 1\nline 2\n</pasted_content id="f27a">\n';
    expect(unwrapPrompt(wrapped).trim()).toBe("line 1\nline 2");
  });

  test("no salt, no hash: the send store never ran here", async () => {
    const d = deps({ stdin: payload({ hook_event_name: "UserPromptSubmit", prompt: "hello" }) });
    await cmdBeaconEmit(d);
    expect(edges(d.files)[0]?.promptHash).toBeNull();
  });

  test("a full spool of fresh edges takes no more: no bridge is taking them", async () => {
    const d = deps({ stdin: payload({ hook_event_name: "Stop" }) });
    d.files.mkdirp(`${STATE}/edges`, 0o700);
    for (let i = 0; i < EDGE_SPOOL_MAX; i++) d.files.write(`${STATE}/edges/1700000000000-1-${i.toString(16)}.json`, "{}");
    await cmdBeaconEmit(d);
    expect(edges(d.files)).toEqual([]);
    expect(beacons(d.files).size).toBe(1);
  });

  test("a full spool first loses its edges older than the bridge would take, then takes the new one", async () => {
    const d = deps({ stdin: payload({ hook_event_name: "Stop" }) });
    d.files.mkdirp(`${STATE}/edges`, 0o700);
    const old = 1_700_000_000_000 - EDGE_MAX_AGE_MS - 1;
    for (let i = 0; i < EDGE_SPOOL_MAX; i++) d.files.write(`${STATE}/edges/${String(i < 10 ? old : 1_700_000_000_000)}-1-${i.toString(16)}.json`, "{}");
    await cmdBeaconEmit(d);
    const names = [...d.files.entries.keys()].filter((path) => path.startsWith(`${STATE}/edges/`));
    expect(names.filter((path) => path.includes(`/${String(old)}-`))).toEqual([]);
    expect(edges(d.files)).toHaveLength(1);
  });

  test("a spool folder another user can write into takes no edge", async () => {
    const d = deps({ stdin: payload({ hook_event_name: "Stop" }) });
    d.files.mkdirp(`${STATE}/edges`, 0o777);
    await cmdBeaconEmit(d);
    expect(edges(d.files)).toEqual([]);
    const owned = deps({ stdin: payload({ hook_event_name: "Stop" }) });
    owned.files.mkdirp(`${STATE}/edges`, 0o700);
    owned.files.rootOwned.add(`${STATE}/edges`);
    await cmdBeaconEmit(owned);
    expect(edges(owned.files)).toEqual([]);
  });

  test("a Herdr pane gets the edge and no beacon file: Herdr names its agents itself", async () => {
    const d = deps({ env: HERDR, stdin: payload({ hook_event_name: "UserPromptSubmit" }) });
    await cmdBeaconEmit(d);
    expect(edges(d.files)).toHaveLength(1);
    expect(beacons(d.files).size).toBe(0);
    const nested = deps({ env: { ...HERDR, ...TMUX }, stdin: payload({ hook_event_name: "UserPromptSubmit" }) });
    await cmdBeaconEmit(nested);
    expect(beacons(nested.files).size).toBe(1);
  });

  test("a subagent's event writes no edge", async () => {
    const d = deps({ stdin: payload({ hook_event_name: "Stop", agent_id: "sub-1" }) });
    await cmdBeaconEmit(d);
    expect(edges(d.files)).toEqual([]);
  });
});

describe("the hook target registry (M56 spec 11)", () => {
  const REGISTRY = "/home/pat/.local/state/collie/hook-targets";
  const A = { dir: "/srv/collie-a", pid: 5001, start: 11, salt: "a".repeat(32) };
  const B = { dir: "/srv/collie-b", pid: 5002, start: 22, salt: "b".repeat(32) };
  const statOf = (pid: number, start: number): string => `${String(pid)} (bun) S 1 ${Array.from({ length: 17 }, (_v, i) => i).join(" ")} ${String(start)} 0 0`;

  function withTargets(targets: { dir: string; pid: number; start: number; salt: string; alive?: boolean; file?: string }[], env: Environment = TMUX) {
    const d = deps({ env, stdin: payload({ hook_event_name: "UserPromptSubmit", prompt: "fix the parser" }) });
    d.files.mkdirp(REGISTRY, 0o700);
    for (const t of targets) {
      d.files.write(`${REGISTRY}/${t.file ?? hookTargetFileName(t.dir)}`, JSON.stringify({ schemaVersion: 1, stateDir: t.dir, pid: t.pid, pidStartTime: t.start, bootedAt: 1 }), 0o600);
      d.files.write(`${t.dir}/sends/.salt`, t.salt);
      if (t.alive !== false) d.files.write(`/proc/${String(t.pid)}/stat`, statOf(t.pid, t.start));
    }
    return d;
  }
  function edgesIn(files: ReturnType<typeof fakeFiles>, dir: string): EdgeRecord[] {
    return [...files.entries]
      .filter(([path]) => path.startsWith(`${dir}/edges/`) && EDGE_FILE.test(path.slice(`${dir}/edges/`.length)))
      .flatMap(([, entry]) => {
        const record = parseEdge(entry.text);
        return record === null ? [] : [record];
      });
  }
  const hash = (salt: string): string => createHash("sha256").update(salt).update("\u0000").update("fix the parser").digest("hex");

  test("two live targets: each gets the edge, its prompt hashed with that target's own salt", async () => {
    const d = withTargets([A, B]);
    await cmdBeaconEmit(d);
    expect(edgesIn(d.files, A.dir).map((edge) => edge.promptHash)).toEqual([hash(A.salt)]);
    expect(edgesIn(d.files, B.dir).map((edge) => edge.promptHash)).toEqual([hash(B.salt)]);
    // The default state dir is not a target while bridges are registered and none names it.
    expect(edgesIn(d.files, STATE)).toEqual([]);
  });

  test("a dead target is skipped and its file deleted; a reused pid counts as dead", async () => {
    const d = withTargets([A, { ...B, alive: false }]);
    await cmdBeaconEmit(d);
    expect(edgesIn(d.files, A.dir)).toHaveLength(1);
    expect(edgesIn(d.files, B.dir)).toEqual([]);
    expect(d.files.read(`${REGISTRY}/${hookTargetFileName(B.dir)}`)).toBeNull();
    const reused = withTargets([A]);
    reused.files.write(`/proc/${String(A.pid)}/stat`, statOf(A.pid, 999));
    await cmdBeaconEmit(reused);
    expect(edgesIn(reused.files, A.dir)).toEqual([]);
    expect(edgesIn(reused.files, STATE)).toHaveLength(1);
  });

  test("records that carry mux, instance and port are read as before: the emitter ignores all three", async () => {
    const d = withTargets([A, B]);
    for (const [t, extra] of [[A, { mux: "herdr", instance: "collie-next", port: 8788 }], [B, { mux: "x".repeat(300), instance: 5, port: "no" }]] as const) {
      d.files.write(`${REGISTRY}/${hookTargetFileName(t.dir)}`, JSON.stringify({ schemaVersion: 1, stateDir: t.dir, pid: t.pid, pidStartTime: t.start, bootedAt: 1, ...extra }), 0o600);
    }
    await cmdBeaconEmit(d);
    expect(edgesIn(d.files, A.dir).map((edge) => edge.promptHash)).toEqual([hash(A.salt)]);
    expect(edgesIn(d.files, B.dir).map((edge) => edge.promptHash)).toEqual([hash(B.salt)]);
  });

  test("liveHookTargets returns the live records with their identity, and deletes the dead one's file", () => {
    const d = withTargets([A, { ...B, alive: false }]);
    d.files.write(`${REGISTRY}/${hookTargetFileName(A.dir)}`, JSON.stringify({ schemaVersion: 1, stateDir: A.dir, pid: A.pid, pidStartTime: A.start, bootedAt: 1, mux: "tmux", instance: "tmux", port: 8789 }), 0o600);
    expect(liveHookTargets(d).map((t) => [t.stateDir, t.mux, t.instance, t.port])).toEqual([[A.dir, "tmux", "collie-tmux", 8789]]);
    expect(d.files.read(`${REGISTRY}/${hookTargetFileName(B.dir)}`)).toBeNull();
  });

  test("no registry: the edge goes to the emitter's own state dir, as before", async () => {
    const d = deps({ stdin: payload({ hook_event_name: "Stop" }) });
    await cmdBeaconEmit(d);
    expect(edgesIn(d.files, STATE)).toHaveLength(1);
  });

  test("an explicit COLLIE_STATE_DIR is always a target, beside the registered ones", async () => {
    const d = withTargets([A], { ...TMUX, COLLIE_STATE_DIR: STATE });
    await cmdBeaconEmit(d);
    expect(edgesIn(d.files, A.dir)).toHaveLength(1);
    expect(edgesIn(d.files, STATE)).toHaveLength(1);
  });

  describe("the beacon follows the edge", () => {
    const beaconsIn = (files: ReturnType<typeof fakeFiles>, dir: string): [string, string][] =>
      [...files.entries.entries()]
        .filter(([path]) => path.startsWith(`${dir}/beacons/`) && path.endsWith(".json"))
        .map(([path, entry]) => [path.slice(`${dir}/beacons/`.length), entry.text]);
    const sessionOf = (text: string): string | undefined => parseBeacon(text)?.session.value;

    test("two live targets: the beacon lands in both, under one name, carrying the session id", async () => {
      const d = withTargets([A, B]);
      await cmdBeaconEmit(d);
      const inA = beaconsIn(d.files, A.dir);
      const inB = beaconsIn(d.files, B.dir);
      expect(inA).toHaveLength(1);
      expect(inB.map(([name]) => name)).toEqual(inA.map(([name]) => name));
      expect(inA.map(([, text]) => sessionOf(text))).toEqual([SESSION]);
      expect(inB.map(([, text]) => sessionOf(text))).toEqual([SESSION]);
      expect(beaconsIn(d.files, STATE)).toEqual([]);
    });

    test("no target: the beacon goes to the emitter's own state dir only, as before", async () => {
      const d = deps();
      await cmdBeaconEmit(d);
      expect(beaconsIn(d.files, STATE)).toHaveLength(1);
      expect(beaconsIn(d.files, A.dir)).toEqual([]);
    });

    test("one target that cannot be written costs the others neither their beacon nor their edge", async () => {
      const d = withTargets([A, B]);
      const mkdirp = d.files.mkdirp.bind(d.files);
      d.files.mkdirp = (path, mode) => {
        // The code under test joins with the host separator, so Windows hands this a backslash path.
        if (path.replaceAll("\\", "/").startsWith(`${A.dir}/beacons`)) throw new Error("EACCES");
        mkdirp(path, mode);
      };
      expect(await cmdBeaconEmit(d)).toBe(EXIT.OK);
      expect(beaconsIn(d.files, A.dir)).toEqual([]);
      expect(beaconsIn(d.files, B.dir)).toHaveLength(1);
      expect(edgesIn(d.files, A.dir)).toHaveLength(1);
      expect(edgesIn(d.files, B.dir)).toHaveLength(1);
    });
  });

  test("XDG_STATE_HOME moves the registry", async () => {
    const d = deps({ env: { ...TMUX, XDG_STATE_HOME: "/xdg" }, stdin: payload({ hook_event_name: "Stop" }) });
    d.files.mkdirp("/xdg/collie/hook-targets", 0o700);
    d.files.write(`/xdg/collie/hook-targets/${hookTargetFileName(A.dir)}`, JSON.stringify({ schemaVersion: 1, stateDir: A.dir, pid: A.pid, pidStartTime: A.start, bootedAt: 1 }));
    d.files.write(`/proc/${String(A.pid)}/stat`, statOf(A.pid, A.start));
    await cmdBeaconEmit(d);
    expect(edgesIn(d.files, A.dir)).toHaveLength(1);
  });
});

describe("the context reading (.adr/0115, amended 2026-10-24)", () => {
  const ROOT = join(HOME, ".claude");
  const TRANSCRIPT = join(ROOT, "projects", "-x", "y.jsonl");
  const USAGE = `${STATE}/usage/${usageFileName(SESSION)}`;
  const NOW = 1_700_000_000_000;

  const assistant = (usage: JsonObject | string, model = "claude-opus-5-5", extra: JsonObject = {}): string =>
    JSON.stringify({ type: "assistant", message: { model, usage }, ...extra });
  const userLine = JSON.stringify({ type: "user", message: { role: "user", content: "hello" } });
  const tail = JSON.stringify({ type: "system", subtype: "turn_duration", durationMs: 12 });
  const lines = (...rows: string[]): string => `${rows.join("\n")}\n`;

  /** Run one hook event against a deps whose transcript is `text`, and give back the deps. */
  async function run(event: string, over: JsonObject = {}, text: string | null = null, setup?: (d: ReturnType<typeof deps>) => void) {
    const d = deps({ stdin: payload({ hook_event_name: event, transcript_path: TRANSCRIPT, ...over }) });
    if (text !== null) d.files.write(TRANSCRIPT, text);
    setup?.(d);
    expect(await cmdBeaconEmit(d)).toBe(EXIT.OK);
    return d;
  }
  const record = (d: ReturnType<typeof deps>) => {
    const text = d.files.read(USAGE);
    return text === null ? null : parseUsageRecord(text);
  };
  const seed = (d: ReturnType<typeof deps>, over: JsonObject): void =>
    d.files.write(USAGE, JSON.stringify({ schemaVersion: 1, harness: "claude", at: NOW - 5000, window: 1_000_000, windowBy: "statusline", ...over }));
  const USED = lines(userLine, assistant({ input_tokens: 10, cache_creation_input_tokens: 20_000, cache_read_input_tokens: 130_000, output_tokens: 900 }), tail);

  describe("the window is only the one the statusLine stated", () => {
    test("statedWindow: the size a statusLine run wrote, and nothing else", () => {
      const rec = (over: Partial<UsageRecord>): UsageRecord => ({ schemaVersion: 1, harness: "claude", at: 1, ...over });
      expect(statedWindow(rec({ window: 1_000_000, windowBy: "statusline" }))).toBe(1_000_000);
      expect(statedWindow(rec({ window: 400_000, windowBy: "fable" }))).toBeUndefined();
      expect(statedWindow(rec({ window: 200_000 }))).toBeUndefined();
      expect(statedWindow(rec({}))).toBeUndefined();
      expect(statedWindow(null)).toBeUndefined();
    });

    test("a start names no window, whatever its model: fable, opus[1m], an API id, a gateway model", async () => {
      for (const model of ["fable", "claude-opus-5-5[1m]", "claude-opus-5-5", "claude-fable-5-2", "glm-5"]) {
        expect(record(await run("SessionStart", { source: "startup", model }))).toBeNull();
      }
    });

    test("the 2026-11-13 report: a 1M Fable session reads 22.2, as Claude Code's own 22, not 55.5", async () => {
      // Field shapes as the live session wrote them: the statusLine stated `context_window_size: 1000000`,
      // the transcript's newest line is the bare API id with these counts. Output tokens are not context.
      const fable = assistant({ input_tokens: 2, cache_creation_input_tokens: 1_913, cache_read_input_tokens: 220_285, output_tokens: 277 }, "claude-fable-5-2");
      const d = await run("Stop", {}, lines(userLine, fable, tail), (x) => seed(x, {}));
      // 2 + 1_913 + 220_285 = 222_200 of 1_000_000.
      expect(record(d)).toMatchObject({ window: 1_000_000, windowBy: "statusline", context: 22.2, contextTokens: 222_200 });
    });

    test("with no statusLine the transcript writes the count and no share; compact and clear remove the count", async () => {
      expect(record(await run("SessionStart", { source: "startup", model: "fable" }))).toBeNull();
      const stop = await run("Stop", {}, USED);
      expect(record(stop)?.contextTokens).toBe(150_010);
      expect(record(stop)?.context).toBeUndefined();
      for (const source of ["compact", "clear"]) {
        const d = await run("SessionStart", { source }, null, (x) => x.files.write(USAGE, stop.files.read(USAGE) ?? ""));
        expect(record(d)?.contextTokens).toBeUndefined();
      }
      // Nothing on file: nothing to forget, no file.
      expect(record(await run("SessionStart", { source: "compact", model: "fable" }))).toBeNull();
    });

    test("an older build's table window is not divided by: no context, not a wrong one", async () => {
      for (const over of [{ window: 400_000, windowBy: "fable", context: 55.5 }, { window: 200_000, windowBy: "opus", context: 100 }]) {
        const d = await run("Stop", {}, USED, (x) => x.files.write(USAGE, JSON.stringify({ schemaVersion: 1, harness: "claude", at: NOW - 5000, ...over })));
        expect(record(d)?.context).toBeUndefined();
        expect(record(d)?.window).toBeUndefined();
      }
    });

    test("a context the statusLine stated with no size (an older Claude Code) is left to the statusLine", async () => {
      const d = await run("Stop", {}, USED, (x) => x.files.write(USAGE, JSON.stringify({ schemaVersion: 1, harness: "claude", at: NOW - 5000, context: 22 })));
      expect(record(d)?.context).toBe(22);
    });

    test("the stated size stands for any model, one the transcript names or not", async () => {
      const opus = lines(userLine, assistant({ input_tokens: 200_000 }, "claude-opus-5-5"), tail);
      expect(record(await run("Stop", {}, opus, (x) => seed(x, { window: 400_000 })))).toMatchObject({ window: 400_000, windowBy: "statusline", context: 50 });
      const unknown = lines(userLine, assistant({ input_tokens: 100_000 }, "glm-5"), tail);
      expect(record(await run("Stop", {}, unknown, (x) => seed(x, { window: 128_000 })))?.context).toBe(78.1);
      const none = lines(userLine, JSON.stringify({ type: "assistant", message: { usage: { input_tokens: 100_000 } } }), tail);
      expect(record(await run("Stop", {}, none, (x) => seed(x, { window: 400_000 })))?.context).toBe(25);
    });

    test("a source it does not know writes nothing", async () => {
      const d = await run("SessionStart", { source: "teleport", model: "claude-opus-5-5" }, null, (x) => seed(x, { context: 30 }));
      expect(record(d)?.context).toBe(30);
    });

    test("compact and clear drop the context and keep the limits and the stated window", async () => {
      const limits = [{ window: "5h" as const, used: 30, resetsAt: NOW + 3_600_000 }];
      for (const source of ["compact", "clear"]) {
        const d = await run("SessionStart", { source, model: "claude-opus-5-5[1m]" }, null, (x) => seed(x, { context: 71, limits }));
        const written = record(d);
        expect(written?.context).toBeUndefined();
        expect(written).toMatchObject({ window: 1_000_000, windowBy: "statusline", limits });
      }
    });

    test("resume and fork with context_tokens write the context at once, against the stated window", async () => {
      for (const source of ["resume", "fork"]) {
        const d = await run("SessionStart", { source, model: "fable", context_tokens: 250_000 }, null, (x) => seed(x, {}));
        expect(record(d)).toMatchObject({ window: 1_000_000, context: 25 });
      }
      const small = await run("SessionStart", { source: "resume", context_tokens: 50_000 }, null, (x) => seed(x, { window: 200_000 }));
      expect(record(small)?.context).toBe(25);
    });

    test("resume with no stated window writes the count and no share", async () => {
      const d = await run("SessionStart", { source: "resume", model: "opus[1m]", context_tokens: 50_000 });
      expect(record(d)).toEqual({ schemaVersion: 1, harness: "claude", at: NOW, contextTokens: 50_000 });
    });
  });

  describe("the transcript, on Stop and PostToolUse", () => {
    test("Stop: input, cache creation and cache read tokens of the last assistant line, over the window", async () => {
      // 10 + 20_000 + 130_000 = 150_010 of 1_000_000. Output tokens are not context.
      const d = await run("Stop", {}, USED, (x) => seed(x, {}));
      expect(record(d)).toMatchObject({ schemaVersion: 1, harness: "claude", window: 1_000_000, context: 15 });
      expect(d.files.read(USAGE)?.length ?? 0).toBeLessThan(4096);
      const small = await run("Stop", {}, USED, (x) => seed(x, { window: 200_000 }));
      expect(record(small)?.context).toBe(75);
    });

    test("no window on file, no share: the token count alone, honest beats guessed", async () => {
      const d = await run("Stop", {}, USED);
      expect(record(d)).toEqual({ schemaVersion: 1, harness: "claude", at: NOW, contextTokens: 150_010 });
    });

    test("PostToolUse reads it too, and still writes its tool edge", async () => {
      const d = await run("PostToolUse", { tool_name: "Bash", tool_input: { command: "ls" } }, USED, (x) => seed(x, {}));
      expect(record(d)?.context).toBe(15);
      expect([...d.files.entries.keys()].filter((path) => path.startsWith(`${STATE}/edges/`))).toHaveLength(1);
    });

    test("a subagent's tool call is not the session's turn", async () => {
      const d = await run("PostToolUse", { tool_name: "Bash", agent_id: "sub-1" }, USED, (x) => seed(x, {}));
      expect(record(d)?.context).toBeUndefined();
    });

    test("UserPromptSubmit and SessionEnd do not read the transcript", async () => {
      for (const event of ["UserPromptSubmit", "SessionEnd"]) {
        expect(record(await run(event, {}, USED, (x) => seed(x, {})))?.context).toBeUndefined();
      }
    });

    test("takes the newest assistant line, past a trailing non-assistant line, a subagent line and a synthetic notice", async () => {
      const text = lines(
        assistant({ input_tokens: 900_000 }),
        assistant({ input_tokens: 100_000 }),
        assistant({ input_tokens: 800_000 }, "claude-opus-5-5", { isSidechain: true }),
        assistant({ input_tokens: 0, output_tokens: 0 }, "<synthetic>"),
        userLine,
        tail,
      );
      expect(record(await run("Stop", {}, text, (x) => seed(x, {})))?.context).toBe(10);
    });

    test("an assistant line with no usage object is skipped; a file with no assistant line writes nothing", async () => {
      const noUsage = lines(userLine, JSON.stringify({ type: "assistant", message: { model: "m", content: "x" } }), tail);
      expect(record(await run("Stop", {}, noUsage, (x) => seed(x, {})))?.context).toBeUndefined();
      const none = await run("Stop", {}, lines(userLine, tail));
      expect(record(none)).toBeNull();
      expect(none.files.read(USAGE)).toBeNull();
    });

    test("a compact boundary after the last assistant line removes the context", async () => {
      const boundary = JSON.stringify({ type: "system", subtype: "compact_boundary", compactMetadata: { trigger: "auto" } });
      const text = lines(assistant({ input_tokens: 900_000 }), boundary, userLine);
      const d = await run("Stop", {}, text, (x) => seed(x, { context: 90 }));
      expect(record(d)?.context).toBeUndefined();
      expect(record(d)?.window).toBe(1_000_000);
      // A response after the boundary measures the new context again.
      const after = lines(boundary, userLine, assistant({ input_tokens: 40_000 }));
      expect(record((await run("Stop", {}, after, (x) => seed(x, {}))))?.context).toBe(4);
    });

    test("reads only the last 256 KiB: an assistant line before that is out of sight, and a cut first line is skipped", async () => {
      const filler = JSON.stringify({ type: "user", message: { content: "x".repeat(1000) } });
      const many = Array.from({ length: Math.ceil(TAIL_BYTES / 1000) + 20 }, () => filler);
      const out = await run("Stop", {}, lines(assistant({ input_tokens: 500_000 }), ...many), (x) => seed(x, {}));
      expect(record(out)?.context).toBeUndefined();
      const inside = await run("Stop", {}, lines(...many, assistant({ input_tokens: 500_000 }), tail), (x) => seed(x, {}));
      expect(record(inside)?.context).toBe(50);
    });

    test("a cut tail with no deciding line removes the stale context; a whole file with none keeps it", async () => {
      // One tool result longer than the tail after the last answer: the context grew by that much.
      const huge = JSON.stringify({ type: "user", message: { content: "x".repeat(TAIL_BYTES + 1000) } });
      const cut = await run("Stop", {}, lines(assistant({ input_tokens: 200_000 }), huge), (x) => seed(x, { context: 20 }));
      expect(record(cut)?.context).toBeUndefined();
      expect(record(cut)?.window).toBe(1_000_000);
      // A short file before the first answer (a resume whose start wrote context_tokens) keeps its value.
      const whole = await run("Stop", {}, lines(userLine, tail), (x) => seed(x, { context: 20 }));
      expect(record(whole)?.context).toBe(20);
    });

    test("the torn first line of a cut tail is never read, even when its piece would parse", async () => {
      // The cut falls exactly at the start of a whole assistant object inside a longer line.
      const piece = assistant({ input_tokens: 900_000 });
      // The tail is `piece \n filler \n`: the filler takes what is left of TAIL_BYTES.
      const empty = JSON.stringify({ type: "user", message: { content: "" } }).length;
      const filler = JSON.stringify({ type: "user", message: { content: "y".repeat(TAIL_BYTES - piece.length - 2 - empty) } });
      const text = `${"z".repeat(5000)}${piece}\n${filler}\n`;
      expect(Buffer.byteLength(text) - TAIL_BYTES).toBe(5000);
      expect(readTail(`${piece}\n${filler}\n`, false)).toEqual({ kind: "used", tokens: 900_000 });
      expect(readTail(`${piece}\n${filler}\n`, true)).toBeNull();
      const d = await run("Stop", {}, text, (x) => seed(x, { context: 20 }));
      expect(record(d)?.context).toBeUndefined();
    });

    test("an unchanged whole percent writes nothing", async () => {
      // On file: 15.2. The transcript says 15.0. Both round to 15, so the file is not touched.
      // The count on file draws as 150k, as the transcript's 150,010 does.
      const d = await run("Stop", {}, USED, (x) => seed(x, { context: 15.2, contextTokens: 150_400 }));
      expect(JSON.parse(d.files.read(USAGE) ?? "{}").context).toBe(15.2);
      expect(JSON.parse(d.files.read(USAGE) ?? "{}").at).toBe(NOW - 5000);
      const moved = await run("Stop", {}, USED, (x) => seed(x, { context: 17, contextTokens: 150_400 }));
      expect(JSON.parse(moved.files.read(USAGE) ?? "{}").context).toBe(15);
      // A count that draws another figure is a write, even with the share unchanged.
      const grown = await run("Stop", {}, USED, (x) => seed(x, { context: 15.2, contextTokens: 149_000 }));
      expect(JSON.parse(grown.files.read(USAGE) ?? "{}").contextTokens).toBe(150_010);
    });

    test("keeps an existing file's running limits and drops the expired ones, and the file's own time", async () => {
      const limits = [
        { window: "5h", used: 30, resetsAt: NOW + 3_600_000 },
        { window: "7d", used: 50, resetsAt: NOW - 1 },
      ];
      const d = await run("Stop", {}, USED, (x) => seed(x, { context: 3, limits }));
      expect(record(d)).toMatchObject({ context: 15, window: 1_000_000, at: NOW - 5000, limits: [limits[0]] });
      const none = await run("Stop", {}, USED, (x) => seed(x, { context: 3 }));
      expect(record(none)?.at).toBe(NOW);
      expect(record(none)?.limits).toBeUndefined();
    });

    test("goes to every state dir the edges go to", async () => {
      const A = { dir: "/srv/collie-a", pid: 5001, start: 11 };
      const d = deps({ stdin: payload({ hook_event_name: "Stop", transcript_path: TRANSCRIPT }) });
      d.files.write(TRANSCRIPT, USED);
      d.files.mkdirp("/home/pat/.local/state/collie/hook-targets", 0o700);
      d.files.write(`${HOME}/.local/state/collie/hook-targets/${hookTargetFileName(A.dir)}`, JSON.stringify({ schemaVersion: 1, stateDir: A.dir, pid: A.pid, pidStartTime: A.start, bootedAt: 1 }));
      d.files.write(`/proc/${String(A.pid)}/stat`, `${String(A.pid)} (bun) S 1 ${Array.from({ length: 17 }, (_v, i) => i).join(" ")} ${String(A.start)} 0 0`);
      for (const dir of [A.dir, STATE]) d.files.write(`${dir}/usage/${usageFileName(SESSION)}`, JSON.stringify({ schemaVersion: 1, harness: "claude", at: 1, window: 1_000_000, windowBy: "statusline" }));
      await cmdBeaconEmit(d);
      for (const dir of [A.dir]) expect(parseUsageRecord(d.files.read(`${dir}/usage/${usageFileName(SESSION)}`) ?? "")?.context).toBe(15);
    });
  });

  describe("the path is checked before it is opened", () => {
    const refused = async (path: string, setup?: (d: ReturnType<typeof deps>) => void) => {
      const d = await run("Stop", { transcript_path: path }, null, (x) => {
        seed(x, {});
        setup?.(x);
      });
      expect(record(d)?.context).toBeUndefined();
    };

    test("a path outside the Claude config root", async () => {
      await refused("/tmp/elsewhere.jsonl", (d) => d.files.write("/tmp/elsewhere.jsonl", USED));
    });

    test("a symlink under the root that points out of it", async () => {
      const link = join(ROOT, "projects", "link.jsonl");
      await refused(link, (d) => {
        d.files.write("/etc/secret.jsonl", USED);
        d.files.write(link, USED);
        d.files.realPaths.set(link, "/etc/secret.jsonl");
      });
    });

    test("a relative path, a path that is not .jsonl, a folder and a missing file", async () => {
      await refused("projects/-x/y.jsonl", (d) => d.files.write(TRANSCRIPT, USED));
      await refused(join(ROOT, "projects", "-x", "y.json"), (d) => d.files.write(join(ROOT, "projects", "-x", "y.json"), USED));
      await refused(join(ROOT, "projects", "-x"), (d) => d.files.write(TRANSCRIPT, USED));
      await refused(join(ROOT, "projects", "-x", "gone.jsonl"));
    });

    test("$CLAUDE_CONFIG_DIR moves the root", async () => {
      const path = "/data/claude/projects/y.jsonl";
      const d = deps({ env: { ...TMUX, CLAUDE_CONFIG_DIR: "/data/claude" }, stdin: payload({ hook_event_name: "Stop", transcript_path: path }) });
      d.files.write(path, USED);
      seed(d, {});
      await cmdBeaconEmit(d);
      expect(record(d)?.context).toBe(15);
      // And the default root no longer counts.
      const other = deps({ env: { ...TMUX, CLAUDE_CONFIG_DIR: "/data/claude" }, stdin: payload({ hook_event_name: "Stop", transcript_path: TRANSCRIPT }) });
      other.files.write(TRANSCRIPT, USED);
      seed(other, {});
      await cmdBeaconEmit(other);
      expect(record(other)?.context).toBeUndefined();
    });

    test("outside a multiplexer nothing is read or written", async () => {
      const d = deps({ env: { HOME }, stdin: payload({ hook_event_name: "Stop", transcript_path: TRANSCRIPT }) });
      d.files.write(TRANSCRIPT, USED);
      seed(d, {});
      expect(await cmdBeaconEmit(d)).toBe(EXIT.OK);
      expect(record(d)?.context).toBeUndefined();
    });
  });
});

describe("agentPidOf: the first non-shell ancestor (#689)", () => {
  /** A fake process table, pid to {comm, ppid}; a pid not in it reads as null. */
  function table(rows: Record<number, ProcessInfo>): (pid: number) => ProcessInfo | null {
    return (pid) => rows[pid] ?? null;
  }

  test("dash as the parent: the grandparent claude is the agent", () => {
    const read = table({ 100: { comm: "dash", ppid: 50 }, 50: { comm: "claude", ppid: 10 } });
    expect(agentPidOf(100, read)).toBe(50);
  });

  test("a parent that already is claude stays as it is (bash, macOS sh)", () => {
    const read = table({ 50: { comm: "claude", ppid: 10 } });
    expect(agentPidOf(50, read)).toBe(50);
  });

  test("sh under sh under claude climbs two hops", () => {
    const read = table({ 100: { comm: "sh", ppid: 90 }, 90: { comm: "sh", ppid: 50 }, 50: { comm: "claude", ppid: 10 } });
    expect(agentPidOf(100, read)).toBe(50);
  });

  test("four shells deep stops after three hops", () => {
    const read = table({
      100: { comm: "sh", ppid: 90 },
      90: { comm: "bash", ppid: 80 },
      80: { comm: "zsh", ppid: 70 },
      70: { comm: "sh", ppid: 60 },
      60: { comm: "claude", ppid: 10 },
    });
    expect(agentPidOf(100, read)).toBe(70);
  });

  test("a shell whose parent is pid 1 or 0 keeps its own pid", () => {
    expect(agentPidOf(100, table({ 100: { comm: "sh", ppid: 1 } }))).toBe(100);
    expect(agentPidOf(100, table({ 100: { comm: "sh", ppid: 0 } }))).toBe(100);
  });

  test("a read that fails keeps the pid reached so far", () => {
    expect(agentPidOf(100, () => null)).toBe(100);
    expect(agentPidOf(100, table({ 100: { comm: "dash", ppid: 50 } }))).toBe(50);
  });

  test("Windows: Git's bash launcher and the bash it starts are both climbed, to claude (#798)", () => {
    const read = table({ 300: { comm: "bash", ppid: 200 }, 200: { comm: "bash", ppid: 100 }, 100: { comm: "claude", ppid: 40 } });
    expect(agentPidOf(300, read)).toBe(100);
  });

  test("Windows: a parent the reader could not vouch for (ppid 0) ends the climb at the shell", () => {
    expect(agentPidOf(300, table({ 300: { comm: "bash", ppid: 0 } }))).toBe(300);
  });

  test("every shell name in the set is climbed, and a name that merely contains one is not", () => {
    for (const comm of ["sh", "dash", "bash", "zsh", "ksh", "ash", "busybox", "cmd", "powershell", "pwsh"]) {
      expect(agentPidOf(100, table({ 100: { comm, ppid: 50 }, 50: { comm: "claude", ppid: 10 } }))).toBe(50);
    }
    expect(agentPidOf(100, table({ 100: { comm: "bash-wrapper", ppid: 50 } }))).toBe(100);
  });
});

describe("the process readers behind agentPidOf (#689)", () => {
  test("a /proc stat line whose comm has spaces and parentheses is split on the last bracket", () => {
    expect(parseProcStatProcess("12 (my (odd) sh) S 7 12 12 0 -1 4194560")).toEqual({ comm: "my (odd) sh", ppid: 7 });
    expect(parseProcStatProcess("2688865 (dash) S 2679878 2688865 0 0")).toEqual({ comm: "dash", ppid: 2_679_878 });
  });

  test("text that is not a stat line is null", () => {
    expect(parseProcStatProcess("")).toBeNull();
    expect(parseProcStatProcess("12 dash S 7")).toBeNull();
    expect(parseProcStatProcess("12 (dash) S x")).toBeNull();
    expect(parseProcStatProcess("12 (dash)")).toBeNull();
  });

  test("a ps line gives the parent and the basename of the command", () => {
    expect(parsePsProcess("  4321 /bin/sh\n")).toEqual({ comm: "sh", ppid: 4321 });
    expect(parsePsProcess("1 /Applications/Claude Code/claude")).toEqual({ comm: "claude", ppid: 1 });
    expect(parsePsProcess("77 -zsh")).toEqual({ comm: "-zsh", ppid: 77 });
    expect(parsePsProcess("")).toBeNull();
    expect(parsePsProcess("garbage")).toBeNull();
  });

  // The argument readers `beacon codex-hook` tells a Codex window from its daemon with (cli/codex-hook.ts).
  test("a /proc cmdline is the arguments between the NULs; an empty one is none", () => {
    expect(parseProcCmdline("codex\u0000--no-daemon\u0000")).toEqual(["codex", "--no-daemon"]);
    expect(parseProcCmdline("/usr/bin/codex\u0000app-server\u0000--manage")).toEqual(["/usr/bin/codex", "app-server", "--manage"]);
    expect(parseProcCmdline("")).toBeNull();
  });

  test("a ps args line is split on white space, so a path with a space names no program", () => {
    expect(parsePsArgs("/opt/homebrew/bin/codex --no-daemon\n")).toEqual(["/opt/homebrew/bin/codex", "--no-daemon"]);
    expect(parsePsArgs("/Users/pat/My Tools/codex")).toEqual(["/Users/pat/My", "Tools/codex"]);
    expect(parsePsArgs("   \n")).toBeNull();
  });
});
