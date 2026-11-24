// THE PANE GUARD OF THE LOCAL DOOR (the local door, ADR 0181).
//
// An agent does not use the door for itself: a caller whose process runs in a pane where an agent works
// is refused, on every request, reads included, with an audit line. The placement is the one `collie pair`
// and the hook edges use (the multiplexer's pane markers in a process's environment, matched against this
// bridge's panes by each adapter's beacon matcher), with one difference that makes it stronger: the CLI
// SENDS its markers, the door READS them, from `/proc/<pid>/environ` of the caller the kernel named and of
// every ancestor up to pid 1. So a child that cleans its own environment, or sets false markers, is still
// placed by its parent shell's real ones. Any process in the chain placed in an agent pane refuses the
// caller.
//
// WHAT IT DOES NOT STOP, and the docs say it plainly: a process the agent detached (a double fork with a
// clean environment, `systemd-run --user`, keys typed into a shell pane through the multiplexer) has no
// agent pane above it. This is a speed bump against an agent that grants itself rights by accident, not a
// wall; the user account is the boundary.
//
// UNDER THE STANDARD UNIT (round 3). With `PrivateTmp=yes`, systemd starts the bridge in its own user
// namespace. From there the kernel refuses `/proc/<pid>/environ`, `exe` and `cwd` of the user's other
// processes (they need ptrace access), while `stat`, `status` and `cmdline` stay readable. So the guard
// places a caller by what it CAN read, and any one signal that puts the caller in an agent's pane refuses it:
//
// 1. THE ANCESTRY, from `/proc/<pid>/status` (`PPid`): the caller, or an ancestor, is a process the bridge
//    knows as a pane's agent. Two sources: the process a pane's hook edges name, with its start time
//    (`agentProcesses`, surface/edges.ts), and a pane's foreground pids where the multiplexer reports them
//    (Herdr and the Herdr core, `DoorTarget.foreground`), read only when an environment in the chain could
//    not be read. A reused pid (another start time) is not that agent.
// 2. THE ENVIRONMENT, as before, where it can be read. An environment that cannot be read is no longer
//    `unreadable` by itself: the caller is placed by 1.
// 3. THE CALLER'S OWN WORD (`Collie-Caller-Markers`), only ever to refuse: markers that place in an agent's
//    pane refuse; markers never allow anything.
//
// A pid that is gone, or now held by another process (its start time changed), is `gone`: refused. A
// process of another uid (a root `sshd` or `login` above a person's ssh shell) ends the walk with what was
// found below it, so a person over ssh keeps working. `unreadable` (reads pass, every write is refused,
// `door.caller_unreadable`) is left for a caller, or an own-uid ancestor, whose `status` cannot be read
// while it runs. ONE EXCEPTION, found on the rig run of round 2: a process that is also an ancestor of the
// bridge itself (`sharedAncestors`: the user's service manager, or the shell that started the bridge by
// hand) ends the walk instead. Its markers, when they can be read, still count. A chain with no markers,
// or with markers no pane of this bridge carries (another multiplexer, a terminal outside it), is
// `outside`: allowed. A shell pane is `pane`: allowed.

import type { BeaconMatcher } from "../beacon/decorate.ts";
import { MARKER_ENV_NAMES, type MarkerEnv, readEnvMarkers } from "../beacon/env-markers.ts";
import type { BeaconMarker } from "../beacon/types.ts";

/** One terminal session as the door places a caller in it. */
export interface DoorTarget {
  readonly session: string;
  /** The adapter's beacon matcher; the guard reads only these three members. */
  readonly matcher: Pick<BeaconMatcher, "namespace" | "scope" | "matches">;
  paneIds(): readonly string[];
  /** Whether an agent works in this pane now. */
  isAgent(paneId: string): boolean;
  /**
   * The pids in the pane's foreground, where the multiplexer reports them (Herdr, the Herdr core); null when
   * there is no fact (no such read, a failed or late read). `write`: the request writes, so the reading must
   * be fresh (3 s); a read takes one up to 30 s old. Absent: the multiplexer has no such read.
   */
  foreground?(paneId: string, write: boolean): Promise<readonly number[] | null>;
}

/** A process the bridge knows as a pane's agent: the pid a pane's hook edges name, and its start time. */
export interface DoorAgentProcess {
  readonly session: string;
  readonly paneId: string;
  readonly pid: number;
  readonly startTime: number;
}

/** What the guard reads of the machine, injected so a test plants a process tree. */
export interface PlaceDeps {
  /** The named variables of a process's environment, or null when it cannot be read. */
  environOf(pid: number, names: readonly string[]): Readonly<Record<string, string>> | null;
  /** A process's parent pid, or null when it cannot be read. */
  parentOf(pid: number): number | null;
  /** A process's real uid, or null when it cannot be read (the process is gone). */
  uidOf(pid: number): number | null;
  /** The bridge's own uid. */
  readonly uid: number;
  /** The bridge's own ancestors: an unreadable one ends the walk instead of making the caller unreadable. */
  readonly sharedAncestors?: ReadonlySet<number>;
  /** The start time of the process holding `pid` now, or null. */
  startTimeOf(pid: number): Promise<number | null>;
  targets(): readonly DoorTarget[];
  /** The processes the pane's hook edges name now (surface/edges.ts `EdgeRouter.agentProcesses`). */
  agentProcesses?(): readonly DoorAgentProcess[];
}

/** What the request adds to the placement: the caller's own markers, and whether it writes. */
export interface DoorAsk {
  /** The caller's own markers (the `Collie-Caller-Markers` header): they can refuse, never allow. */
  readonly word?: MarkerEnv;
  /** The request writes: a foreground reading must then be fresh. */
  readonly write?: boolean;
}

/** Which signal put the caller in an agent's pane: its chain's markers, its chain's processes, or its own word. */
export type DoorAgentSignal = "markers" | "process" | "word";

export type DoorPlacement =
  | { readonly kind: "agent"; readonly session: string; readonly paneId: string; readonly by: DoorAgentSignal }
  | { readonly kind: "pane"; readonly session: string; readonly paneId: string }
  | { readonly kind: "outside" }
  | { readonly kind: "unreadable"; readonly pid: number }
  | { readonly kind: "gone" };

/** How far up the walk goes: far past any real process tree. */
const MAX_DEPTH = 64;

/** Every pane of this bridge one process's markers name. */
async function panesOf(markers: readonly BeaconMarker[], targets: readonly DoorTarget[]): Promise<{ session: string; paneId: string; agent: boolean }[]> {
  const hits: { session: string; paneId: string; agent: boolean }[] = [];
  for (const target of targets) {
    const own = markers.filter((marker) => marker.namespace === target.matcher.namespace);
    if (own.length === 0) continue;
    const scope = await target.matcher.scope().catch(() => null);
    if (scope === null) continue;
    for (const paneId of target.paneIds()) {
      if (own.some((marker) => target.matcher.matches({ paneId }, marker, scope))) hits.push({ session: target.session, paneId, agent: target.isAgent(paneId) });
    }
  }
  return hits;
}

/** One step of the walk, as the guard decides it. */
type Step = { readonly kind: "on"; readonly parent: number | null } | { readonly kind: "stop" } | { readonly kind: "gone" } | { readonly kind: "unreadable" };

/** Read one process of the chain by its `status`: its owner decides whether the walk goes on. */
async function stepOf(current: number, caller: number, deps: PlaceDeps): Promise<Step> {
  const owner = deps.uidOf(current);
  if (owner === null) {
    // The status cannot be read: a process that is gone is gone (the caller) or ends the walk (an ancestor);
    // one that runs hides what it is, unless the bridge shares it.
    const alive = (await deps.startTimeOf(current).catch(() => null)) !== null;
    if (!alive) return current === caller ? { kind: "gone" } : { kind: "stop" };
    if (current !== caller && deps.sharedAncestors?.has(current) === true) return { kind: "stop" };
    return { kind: "unreadable" };
  }
  if (owner !== deps.uid) return { kind: "stop" };
  return { kind: "on", parent: deps.parentOf(current) };
}

/** The agent pane whose hook-edge process is one of `chain` (pid and start time), or null. */
async function agentByEdges(chain: readonly number[], deps: PlaceDeps): Promise<DoorAgentProcess | null> {
  const known = deps.agentProcesses?.() ?? [];
  for (const pid of chain) {
    const candidates = known.filter((process) => process.pid === pid);
    if (candidates.length === 0) continue;
    const start = await deps.startTimeOf(pid).catch(() => null);
    const hit = candidates.find((process) => process.startTime === start);
    if (hit !== undefined) return hit;
  }
  return null;
}

/** The agent pane whose foreground holds one of `chain`, or null. Read only where the multiplexer reports it. */
async function agentByForeground(chain: readonly number[], targets: readonly DoorTarget[], write: boolean): Promise<{ session: string; paneId: string } | null> {
  const inChain = new Set(chain);
  for (const target of targets) {
    if (target.foreground === undefined) continue;
    for (const paneId of target.paneIds().filter((id) => target.isAgent(id))) {
      const pids = await target.foreground(paneId, write).catch(() => null);
      if (pids?.some((pid) => inChain.has(pid)) === true) return { session: target.session, paneId };
    }
  }
  return null;
}

/**
 * Place the caller `pid`, whose start time was `startTime` when it connected. The signs are asked in order of
 * cost: the chain's markers, the hook-edge processes, then the foreground (a multiplexer read), then the
 * caller's own word ({@link DoorAsk}).
 */
export async function placeDoorCaller(pid: number, startTime: number, deps: PlaceDeps, ask: DoorAsk = {}): Promise<DoorPlacement> {
  const { word, write = false } = ask;
  if (!Number.isInteger(pid) || pid <= 0) return { kind: "gone" };
  const now = await deps.startTimeOf(pid).catch(() => null);
  if (now === null || now !== startTime) return { kind: "gone" };
  const targets = deps.targets();
  let firstPane: { session: string; paneId: string } | null = null;
  // Every process of the walk, and whether one of our own uid hid its environment.
  const chain: number[] = [];
  let blind = false;
  let current = pid;
  for (let depth = 0; depth < MAX_DEPTH; depth++) {
    const step = await stepOf(current, pid, deps);
    if (step.kind === "gone") return { kind: "gone" };
    if (step.kind === "unreadable") return { kind: "unreadable", pid: current };
    if (step.kind === "stop") break;
    chain.push(current);
    const env = deps.environOf(current, MARKER_ENV_NAMES);
    if (env === null && deps.sharedAncestors?.has(current) !== true) blind = true;
    const markers = env === null ? [] : readEnvMarkers(env);
    if (markers.length > 0) {
      const hits = await panesOf(markers, targets);
      const agent = hits.find((hit) => hit.agent);
      if (agent !== undefined) return { kind: "agent", session: agent.session, paneId: agent.paneId, by: "markers" };
      if (firstPane === null && hits.length === 1) firstPane = { session: hits[0]!.session, paneId: hits[0]!.paneId };
    }
    if (step.parent === null || step.parent <= 1) break;
    current = step.parent;
  }
  const edge = await agentByEdges(chain, deps);
  if (edge !== null) return { kind: "agent", session: edge.session, paneId: edge.paneId, by: "process" };
  if (blind) {
    const front = await agentByForeground(chain, targets, write);
    if (front !== null) return { kind: "agent", ...front, by: "process" };
  }
  if (word !== undefined) {
    const own = await panesOf(readEnvMarkers(word), targets);
    const agent = own.find((hit) => hit.agent);
    if (agent !== undefined) return { kind: "agent", session: agent.session, paneId: agent.paneId, by: "word" };
  }
  return firstPane === null ? { kind: "outside" } : { kind: "pane", ...firstPane };
}

/** A process's parent from Linux's `/proc/<pid>/status`, or null when it cannot be read. */
export function procParentOf(readText: (path: string) => string | null): (pid: number) => number | null {
  return (pid) => {
    const status = readText(`/proc/${pid}/status`);
    if (status === null) return null;
    const match = /^PPid:\s*(\d+)$/mu.exec(status);
    return match === null ? null : Number(match[1]);
  };
}

/** A process's real uid from Linux's `/proc/<pid>/status`, or null when it cannot be read. */
export function procUidOf(readText: (path: string) => string | null): (pid: number) => number | null {
  return (pid) => {
    const status = readText(`/proc/${pid}/status`);
    if (status === null) return null;
    const match = /^Uid:\s*(\d+)/mu.exec(status);
    return match === null ? null : Number(match[1]);
  };
}

/** The ancestors of `pid` (not `pid` itself), up to pid 1: the bridge's own chain, read once at start. */
export function ancestorsOf(pid: number, parentOf: (pid: number) => number | null): Set<number> {
  const seen = new Set<number>();
  let current = parentOf(pid);
  for (let depth = 0; depth < MAX_DEPTH && current !== null && current > 1 && !seen.has(current); depth++) {
    seen.add(current);
    current = parentOf(current);
  }
  return seen;
}
