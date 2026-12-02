import { edgeModelOf, edgeSourceOf } from "../bridge/beacon/parse.ts";
import { BEACON_SCHEMA_VERSION, EDGE_SCHEMA_VERSION, type BeaconMarker, type BeaconRecord, type EdgeRecord } from "../bridge/beacon/types.ts";
import type { JsonObject } from "../bridge/json.ts";
import { asJsonString, parseJsonObject } from "../web/src/lib/json.ts";
import { loadProfiles, nativeHookEvents, type NativeHookEvent } from "../web/src/lib/surface/profile.ts";
import {
  agentPidOf,
  edgeStateDirs,
  herdrOnly,
  promptHashOf,
  readEnvMarkers,
  readPidStartTime,
  sessionIdOf,
  writeBeacon,
  writeEdge,
  type BeaconEmitDeps,
  type ProcessInfo,
} from "./beacon.ts";
import { codexTuiFor, environOf, isAppServer, isCodexTui } from "./codex-notify.ts";
import { EXIT } from "./io.ts";

// `collie beacon codex-hook`: the command every native Codex hook runs (`collie hooks install codex
// --native`, cli/codex-native.ts). It is the Codex twin of `collie beacon emit`, and it exists for one
// reason: herdr-core knows that a terminal runs Codex but not which conversation, so without it a
// Codex pane there has no Chat and no History (M74 spec 04 is the same gap for Claude).
//
// Codex runs it on four of its own events with the event as JSON on stdin. It writes a hook edge for
// the pane, and, outside the Herdr TUI, the beacon that names the pane's Codex session. The journal
// reads that session by id: Codex's `session_id` is the rollout id, the same id `bridge/journal/codex.ts`
// keys a session file by.
//
// ── THE SAME TWO PROMISES AS `beacon emit` ────────────────────────────────────────────────────────
//
// A hook's stdout reaches Codex as context or as a decision, and a non-zero exit is a decision too
// (exit 2 on UserPromptSubmit blocks the prompt). So this verb prints nothing and returns `EXIT.OK` on
// every path. A beacon that cannot be written is absent, and the reader handles absence honestly.
//
// It is a sub-verb of `beacon` for the same reason: `collie beacon <anything>` has answered with
// silence and exit 0 since 1.0.0, so a Collie rolled back to a build without this verb still does
// nothing to the operator's Codex. A verb of its own would print a usage error and exit 2 there.
//
// ── WHICH PROCESS, AND HOW THE DAEMON IS HANDLED ──────────────────────────────────────────────────
//
// The beacon names a pane by the multiplexer markers of the pane's own Codex, and a process by its pid
// and start time (the reader's liveness check).
//
//  - `codex --no-daemon` runs a hook as a child of the Codex window itself, with the window's own
//    environment (probed 2026-11-06, Codex 0.167.0 on hc 0.1.16): `HC_TERMINAL_ID` and
//    `HC_TERMINAL_SOCKET` are that terminal's. The parent, past any shell, is the window, and its
//    arguments say so (`isCodexTui`: the program `codex`, no `app-server`, no `exec`).
//  - Plain `codex` runs its sessions in a shared `codex app-server` daemon, and the daemon runs the
//    hooks with ITS environment: the markers of whichever pane started it, or none. Those markers are
//    never used. The window is found the way the notify path finds it (`codexTuiFor`,
//    cli/codex-notify.ts): the one Codex window on the daemon's CODEX_HOME whose thread folder is the
//    payload's `cwd` (its working folder, moved by `-C`/`--cd`; a `resume` or `fork` window counts in
//    every folder), with the markers of that window's own environment. It reads `/proc`, so it works
//    on Linux only. No such window, or two in one folder, writes nothing; so does a daemon on macOS.
//    There, for two Codex windows in one folder and beside a resumed one, `codex --no-daemon` is the
//    way (ADR 0197).
//  - Anything else (a `codex exec` run, an unreadable process) writes nothing at all, edge included.
//
// The climb past a shell is `agentPidOf`'s, shared with `beacon emit` (issue 689). The arguments come
// from `/proc/<pid>/cmdline` on Linux and one `ps` run on macOS (`readProcessArgs`).
//
// ── WHAT THE PROBE ALSO SETTLED ───────────────────────────────────────────────────────────────────
//
// A sub-agent (multi_agent) fired no hook at all, only the main thread did. A payload naming
// `agent_id` is still refused, as `beacon emit` refuses one, so a later Codex that does fire them
// cannot hand the pane a sub-agent's session. After `/new` nothing fires until the next prompt; then
// SessionStart fires with the new id. The beacon is keyed by the pane, so it follows `/new` there.

/** The harness this verb speaks for, in the journal registry's vocabulary. */
export const CODEX_HOOK_HARNESS = "codex";

/**
 * The Codex hook events, from the Codex profile's `nativeHooks` block (ADR 0197): each event, its edge
 * kind, the beacon status that kind says (`nativeHookStatus`) and the seconds `hooks.json` gives the
 * command. Data, not a table here: the next harness with its own hook file adds a block to its
 * profile. SessionEnd's timeout is short because Codex allows that event only a few seconds.
 */
export function codexHookEvents(): readonly NativeHookEvent[] {
  const profile = loadProfiles().get(CODEX_HOOK_HARNESS);
  return profile === undefined ? [] : nativeHookEvents(profile);
}

export interface CodexHookDeps extends Omit<BeaconEmitDeps, "agentPid"> {
  /** This process's parent (`process.ppid`): the Codex window, a shell under it, or the daemon. */
  readonly parentPid: number;
  /** One process's name and parent. Production: `readProcessInfo` (cli/beacon.ts). */
  readProcess(pid: number): ProcessInfo | null;
  /** One process's arguments. Production: `readProcessArgs` (cli/beacon.ts). */
  readArgs(pid: number): readonly string[] | null;
}

/**
 * The Codex window this hook runs under, or null. The parent is climbed past any shell, then its
 * arguments must name a Codex window: a daemon, a `codex exec` run, an unreadable process or anything
 * else is null, and null writes nothing.
 */
export function codexHostOf(deps: Pick<CodexHookDeps, "parentPid" | "readProcess" | "readArgs">): number | null {
  const pid = agentPidOf(deps.parentPid, (at) => deps.readProcess(at));
  const args = deps.readArgs(pid);
  return args !== null && isCodexTui(args) ? pid : null;
}

/** The Codex window a hook speaks for, and the multiplexer markers of its pane. */
interface CodexHost {
  readonly pid: number;
  readonly markers: BeaconMarker[];
}

/** Whether this hook runs under Codex's shared `codex app-server` (past any shell), by its arguments. */
function runsUnderDaemon(deps: Pick<CodexHookDeps, "parentPid" | "readProcess" | "readArgs">): boolean {
  const args = deps.readArgs(agentPidOf(deps.parentPid, (at) => deps.readProcess(at)));
  return args !== null && isAppServer(args);
}

/** A hook run by the Codex window itself (`codex --no-daemon`): that window, with this process's own markers. */
function windowHostOf(deps: CodexHookDeps): CodexHost | null {
  const pid = codexHostOf(deps);
  if (pid === null) return null;
  const markers = readEnvMarkers(deps.ctx.env);
  return markers.length === 0 ? null : { pid, markers };
}

/**
 * A hook run by the shared daemon: the one Codex window on the daemon's CODEX_HOME whose thread folder
 * is the payload's `cwd`, with the markers of THAT window's own environment, never the daemon's. The
 * lookup is `codexTuiFor`, the notify path's (cli/codex-notify.ts): `/proc`, so Linux only; none, or
 * two windows in one folder, is null, and null writes nothing.
 */
function daemonHostOf(deps: CodexHookDeps, payload: JsonObject): CodexHost | null {
  const daemon = agentPidOf(deps.parentPid, (at) => deps.readProcess(at));
  const pid = codexTuiFor(deps.files, daemon, asJsonString(payload.cwd) ?? null);
  if (pid === null || pid === daemon) return null;
  const env = environOf(deps.files, pid);
  const markers = env === null ? [] : readEnvMarkers(env);
  return markers.length === 0 ? null : { pid, markers };
}

/**
 * `collie beacon codex-hook`: one Codex hook event in, at most one edge and one beacon per bridge out.
 *
 * The gate order is the cost order: the environment before stdin (a Codex outside every multiplexer
 * reads nothing), the payload before any process is probed, and the host before anything is written.
 */
export async function cmdCodexHook(deps: CodexHookDeps): Promise<number> {
  try {
    // The daemon's own markers name whichever pane started it, so they gate nothing there.
    const viaDaemon = runsUnderDaemon(deps);
    if (!viaDaemon && readEnvMarkers(deps.ctx.env).length === 0) return EXIT.OK;

    const payload = parseJsonObject(await deps.readStdin());
    if (payload === undefined) return EXIT.OK;
    const row = codexHookEvents().find((candidate) => candidate.event === asJsonString(payload.hook_event_name));
    if (row === undefined) return EXIT.OK;
    // A SUB-AGENT IS NOT THE PANE (see the header).
    if (payload.agent_id !== undefined && payload.agent_id !== null) return EXIT.OK;

    const found = viaDaemon ? daemonHostOf(deps, payload) : windowHostOf(deps);
    if (found === null) return EXIT.OK;
    const { pid: host, markers } = found;
    const pidStartTime = readPidStartTime(deps, host);
    if (pidStartTime === null) return EXIT.OK;

    const emit: BeaconEmitDeps = { ...deps, agentPid: host };
    const now = (deps.now ?? Date.now)();
    let targets: string[] | undefined;
    const stateDirs = (): string[] => (targets ??= edgeStateDirs(emit));

    // Every native hook event is an edge by the profile's own check, so each one writes its edge.
    const session = sessionIdOf(payload);
    const base: EdgeRecord = { schemaVersion: EDGE_SCHEMA_VERSION, harness: CODEX_HOOK_HARNESS, event: row.event, detail: null, pid: host, pidStartTime, markers, at: now, promptHash: null };
    // The start's model rides on its edge, as Claude's does: the pane names it before the first turn.
    const model = row.kind === "start" ? edgeModelOf(payload.model) : null;
    const withModel = model === null ? base : { ...base, model };
    // How the session began rides on the start edge (`startup`, `resume`, ...), as on Claude's, so the
    // bridge can tell a new conversation from one with a past (`noPromptYet`, bridge/surface/edges.ts).
    const source = row.kind === "start" ? edgeSourceOf(payload.source) : null;
    const withSource = source === null ? withModel : { ...withModel, source };
    // The agent session rides on the edge, as `beacon emit` writes it, so the bridge knows which
    // conversation the edge belongs to (bridge/surface/edges.ts agentSessionOf).
    writeEdges(emit, stateDirs(), session === null ? withSource : { ...withSource, session }, payload);

    // A Herdr TUI pane gets edges only: Herdr names the agent and its session on its own wire.
    if (herdrOnly(markers)) return EXIT.OK;
    if (session === null) return EXIT.OK;
    const beacon: BeaconRecord = {
      schemaVersion: BEACON_SCHEMA_VERSION,
      harness: CODEX_HOOK_HARNESS,
      session: { kind: "id", value: session },
      status: row.status,
      pid: host,
      pidStartTime,
      markers,
      heartbeatMs: now,
    };
    for (const stateDir of stateDirs()) {
      try {
        writeBeacon(emit, stateDir, beacon);
      } catch {
        // No beacon for this target. Its pane reads as having no session until the next event.
      }
    }
    return EXIT.OK;
  } catch {
    // Every failure is the same failure: there is no beacon for this pane right now.
    return EXIT.OK;
  }
}

/**
 * One edge per state dir, each in its own guard. A prompt edge carries the prompt's hash, salted with
 * that bridge's send store, so a send from the phone can read as Confirmed. The prompt is never written.
 */
function writeEdges(deps: BeaconEmitDeps, stateDirs: readonly string[], record: EdgeRecord, payload: JsonObject): void {
  for (const stateDir of stateDirs) {
    try {
      const promptHash = record.event === "UserPromptSubmit" ? promptHashOf(deps, stateDir, payload) : null;
      writeEdge(deps, stateDir, { ...record, promptHash });
    } catch {
      // No edge for this target. The screen still reads the pane on its own poll.
    }
  }
}

/** The verb, with its dependency construction inside the same promise: silent, and exit 0. */
export async function runCodexHook(build: () => CodexHookDeps): Promise<number> {
  try {
    return await cmdCodexHook(build());
  } catch {
    return EXIT.OK;
  }
}
