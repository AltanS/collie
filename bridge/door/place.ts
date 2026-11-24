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
// A pid that is gone, or now held by another process (its start time changed), is `gone`: refused. A
// process in the chain whose environment cannot be read is judged by its owner: another uid's (a root
// `sshd` or `login` above a person's ssh shell) ends the walk with what was found below it, so a person
// over ssh keeps working; one of the bridge's own uid that hides its environment makes the caller
// `unreadable`: reads pass, every write is refused (`door.caller_unreadable`). ONE EXCEPTION, found on the
// rig run of round 2: the user's own service manager (`systemd --user`) is not dumpable, so its environment
// cannot be read, and it is an ancestor of nearly every process of the user. A process that is also an
// ancestor of the bridge itself (`sharedAncestors`: the service manager, or the shell that started the
// bridge by hand) ends the walk as another uid's does. Its markers, when it can be read, still count. A chain with no markers, or with markers no pane of this bridge carries (another multiplexer,
// a terminal outside it), is `outside`: allowed. A shell pane is `pane`: allowed.

import type { BeaconMatcher } from "../beacon/decorate.ts";
import { MARKER_ENV_NAMES, readEnvMarkers } from "../beacon/env-markers.ts";
import type { BeaconMarker } from "../beacon/types.ts";

/** One terminal session as the door places a caller in it. */
export interface DoorTarget {
  readonly session: string;
  /** The adapter's beacon matcher; the guard reads only these three members. */
  readonly matcher: Pick<BeaconMatcher, "namespace" | "scope" | "matches">;
  paneIds(): readonly string[];
  /** Whether an agent works in this pane now. */
  isAgent(paneId: string): boolean;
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
}

export type DoorPlacement =
  | { readonly kind: "agent"; readonly session: string; readonly paneId: string }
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

/** Place the caller `pid`, whose start time was `startTime` when it connected. */
export async function placeDoorCaller(pid: number, startTime: number, deps: PlaceDeps): Promise<DoorPlacement> {
  if (!Number.isInteger(pid) || pid <= 0) return { kind: "gone" };
  const now = await deps.startTimeOf(pid).catch(() => null);
  if (now === null || now !== startTime) return { kind: "gone" };
  const targets = deps.targets();
  let firstPane: { session: string; paneId: string } | null = null;
  let current = pid;
  for (let depth = 0; depth < MAX_DEPTH; depth++) {
    const env = deps.environOf(current, MARKER_ENV_NAMES);
    // An environment that cannot be read: a gone caller is gone; a process of another uid (a root sshd)
    // ends the walk with what was found below it; one of our own uid hides what it is: unreadable.
    if (env === null) {
      const owner = deps.uidOf(current);
      if (owner === null) {
        if (current === pid) return { kind: "gone" };
        break;
      }
      if (owner !== deps.uid || deps.sharedAncestors?.has(current) === true) break;
      return { kind: "unreadable", pid: current };
    }
    const markers = readEnvMarkers(env);
    if (markers.length > 0) {
      const hits = await panesOf(markers, targets);
      const agent = hits.find((hit) => hit.agent);
      if (agent !== undefined) return { kind: "agent", session: agent.session, paneId: agent.paneId };
      if (firstPane === null && hits.length === 1) firstPane = { session: hits[0]!.session, paneId: hits[0]!.paneId };
    }
    const parent = deps.parentOf(current);
    if (parent === null || parent <= 1) break;
    current = parent;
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
