// Hook edges into the Surface (M56 spec 11). The harness's own hook writes one edge file per event
// (`collie beacon emit`, cli/beacon.ts). This router takes each file once, places the edge on one
// pane, and hands it to that pane's Surface and Send Protocol.
//
// Placing: the edge names the harness pid and every multiplexer marker the hook saw (`HERDR_PANE_ID`,
// `TMUX_PANE`, `ZELLIJ_PANE_ID`, with the scope of each). Each terminal session's adapter has a beacon
// matcher; exactly one pane across all sessions must match. The pid must still be the process that
// wrote the edge (its start time), and where the multiplexer reports the pane's foreground pids, the
// pid must be one of them. An edge that fails any of these is logged and dropped (one that only waits for
// a trailing foreground is held first, see below).
//
// What an edge does is the fold's business (web/src/lib/surface/fold.ts): it marks the read stale and
// asks for a fresh read about 700 ms later, it may say "a turn runs" or "a modal is up", and a prompt
// edge may close a send receipt as `effective`. It never makes a `free`, never sends a key, never types.
//
// The hook source of a pane is live while the pid of its last edge runs and no `end` edge came. When
// that pid is gone, the router hands the pane one `end` edge (the hook connection closed) and the
// pane info says "hooks: none" again. The live sources are kept in `<stateDir>/surface/hook-sources.json`,
// so a restarted bridge reads a hooked pane as live at once, before its agent's next event: each saved
// source is placed again like an edge (its markers, its pid and start time), and one whose pid is gone
// is dropped.
//
// A FOREGROUND THAT TRAILS (2026-11-24). Where the multiplexer answers the pane's foreground from its last
// snapshot rather than a live read, an agent typed into the pane's shell runs its first hook before that
// snapshot names it, so the edge reads `not-foreground` though the process is the pane's. A target that says
// its foreground may trail ({@link EdgeTarget.foregroundLagMs}) gets such an edge HELD, not dropped: the
// router places it again on each take, and applies it, with the time it was first taken, as soon as the
// foreground names its pid. Order per process is kept: while one edge of a process waits, every later edge of
// that process queues behind it, and edges of other processes go on at once. One that is still not the
// foreground after the bound is dropped as before, with the same line, and that process is never held again,
// so a second agent process that is truly not the pane's (a nested run from the agent's own shell) stays
// dropped. Held edges are capped ({@link HELD_EDGES_MAX}) and live in memory only: a restart forgets them.
// A target that says nothing drops at once, as it always did.
//
// A VIEWER IN FRONT (2026-12-02, PR 891; .adr/0207). A harness that moved its session into a host process of
// its own leaves a viewer as the pane's foreground, and the agent that writes the hooks runs under a session
// host, never in the foreground. Such an edge is placed only when its profile declares that shape
// (`identity.viewerInFront`), the router has a process table ({@link EdgeRouterDeps.table}), and the walk of
// surface/relay.ts proves it: a chain of the profile's binary alone up to a session host that names, through
// the profile's flag, a viewer in the pane's foreground. A name chain with no such host, a shell or any other
// program in between, and every read that fails, keep the edge dropped `not-foreground`. Without a table, on
// a host with no reading, or for a profile that declares no shape, every edge is handled as before. A placed
// relayed edge is still told as another process of the pane ({@link EdgeRouterDeps.onForeign}). Its end edge
// ends only its own source. While two live relayed writers claim one pane (one viewer whose host runs two
// sessions), the router cannot know which one the viewer shows: the pane's source is dropped, and their edges
// only ask for a fresh read until one of them is gone ({@link EdgeRouter.mayHold}).
//
// THE START'S MODEL. A start edge may name the model the session starts on (`EdgeRecord.model`). The
// router keeps it on the pane's hook source, carries it over the later edges of the same pid, and drops
// it with the source, so a pane whose agent left names no model from a hook. It is saved with the
// source, so a restarted bridge still knows it. bridge/pane-model.ts decides when it is shown.
//
// A PROMPT LATCH PER SOURCE. The source also keeps one fact about its session: whether a prompt has
// reached it ({@link PromptState}). A prompt edge sets it; a start edge whose `source` is `startup` or
// `clear` (a new conversation) says no prompt yet; one whose `source` is `resume` or `fork` (an old
// conversation, which holds prompts) makes it unknown; every other start (`compact`, a word this build does
// not know, or none from an older emitter) and every other edge leaves it as it was.
// A source with no known state reads `unknown`, and so does a new process on the pane that no start
// edge opened as a new conversation. It is saved with the source, so a restart keeps it, and a saved
// record from before the latch reads `unknown`. The phone gets `noPromptYet` in the one known state
// only (bridge/types.ts), so an excuse for an empty log never rests on a guess.
//
// THE AGENT SESSION PER SOURCE (2026-11-23). An edge of the session's own names the agent session the
// hook's payload named (`EdgeRecord.session`). The source keeps it, and the one the SAME process named just
// before it ({@link sessionAfter}): `/clear`, `/resume` and a fork move one process to another conversation.
// `/clear` sends an end edge (the old id) and then a start (the new one) from the same process, so the
// session of a source an end edge closed is kept until that pane's next edge. A new process on the pane
// starts with no previous one. The reminder of open asks reads both
// ({@link EdgeRouter.agentSessionOf}): it answers only the pane's current agent session, and a `/clear`
// closes only what the conversation it cleared had posted. Saved with the source; a restart keeps the
// current one and forgets the previous.
//
// No harness name lives here (no-harness-names.test.ts scans this folder). The edge names its own
// harness, and that harness's profile maps the event to a kind.

import type { BeaconMatcher } from "../beacon/decorate.ts";
import { parseEdge } from "../beacon/parse.ts";
import type { BeaconLiveness } from "../beacon/reader.ts";
import type { EdgeRecord } from "../beacon/types.ts";
import type { EdgeSpool } from "../beacon-io.ts";
import type { ForegroundProcess } from "../journal/types.ts";
import type { JsonValue } from "../json.ts";
import type { MuxOutcome } from "../mux/types.ts";
import type { ModelReading } from "../pane-model.ts";
import { edgeKindOf, type EdgeKind } from "../../web/src/lib/surface/edges.ts";
import { relayedBy, viewerHostingOf, type ProcessTable } from "./relay.ts";
import { findProfile, loadProfiles } from "../../web/src/lib/surface/profile.ts";

/** How often the router takes the spool. */
export const EDGE_TAKE_MS = 200;
/** An edge older than this when taken is dropped: the bridge was down, and its turn is history. */
export { EDGE_MAX_AGE_MS } from "../beacon/paths.ts";
import { EDGE_MAX_AGE_MS } from "../beacon/paths.ts";
/** How often the live hook sources are checked for a gone pid. */
export const HOOK_LIVENESS_MS = 2000;
/** How often one drop reason for one pid makes a journal line. Every drop is counted. */
const DROP_LOG_REPEAT_MS = 60_000;
/** The journal tag of a placed edge. `journalctl ... | grep surface.edge` reads them. */
export const EDGE_TAG = "surface.edge";
/** At most this many edges wait for a trailing foreground, over every process. A later one is dropped. */
export const HELD_EDGES_MAX = 64;
/** At most this many processes are remembered as "held once, never the foreground"; then the list starts over. */
const GAVE_UP_MAX = 256;
/** At most this many panes keep their relayed writers ({@link EdgeRouter.mayHold}); the oldest pane goes first. */
const RELAYED_PANES_MAX = 256;

export type DropReason = "unparsed" | "old" | "foreign-mux" | "no-pane" | "ambiguous" | "dead-pid" | "not-foreground";

/** One terminal session, as the router sees it. */
export interface EdgeTarget {
  readonly session: string;
  readonly matcher: BeaconMatcher;
  /** The ids of the session's panes in its newest snapshot. */
  paneIds(): readonly string[];
  /** The pane's foreground processes, when the multiplexer reports them. */
  readonly foreground?: (paneId: string) => Promise<MuxOutcome<readonly ForegroundProcess[]>>;
  /**
   * How long {@link foreground} may trail the process that took the pane, in ms: a read from the last
   * snapshot rather than a live one. An edge whose pid it does not name yet is held that long (see the
   * header). Absent or 0: the read is live, and such an edge is dropped at once.
   */
  readonly foregroundLagMs?: number;
  /** Hand a placed edge to the pane's Surface and Send Protocol. Never throws to the router. */
  deliver(paneId: string, edge: PlacedEdge): void;
}

/** A placed edge: its kind for the fold, its record, and when the bridge took it. */
export interface PlacedEdge {
  readonly kind: EdgeKind;
  readonly record: EdgeRecord;
  /** The bridge's clock when the edge was taken. The fold uses this clock, never the hook's. */
  readonly at: number;
}

/** The tool edge's facts a hold book reads (see bridge/surface/hold.ts `EdgeInfo`). */
export interface EdgeHoldInfo {
  readonly tool: string | null;
  readonly agent: string | null;
  readonly at: number;
  readonly inputHash: string | null;
}

/** Where one placed edge goes on a terminal session. */
export interface EdgeSinks {
  /** The pane's Surface (its fold). True when the pane took it; a pane not read yet takes none. */
  fold(paneId: string, kind: EdgeKind, at: number): boolean;
  /** An edge of the main session that no fold took: it is counted under its harness, like a dropped one. */
  unfolded?(record: EdgeRecord, kind: EdgeKind): void;
  /** A prompt edge with its salted hash: the Send Protocol closes a receipt as `effective` on it. */
  promptEdge?(paneId: string, promptHash: string, at: number): void;
  /** The hold book: a tool edge ends a "Sent" card of a hook-held permission, a subagent's too. */
  hold?(paneId: string, kind: EdgeKind, info: EdgeHoldInfo): void;
}

/**
 * Hand a placed edge to its sinks. A SUBAGENT IS NOT THE PANE: an edge whose record names a subagent
 * (`agent`, only a tool edge carries it) came from a task inside the session, while the pane's own
 * turn may be idle. It never goes into the fold, so it neither marks the read stale nor opens or
 * closes a block, and it is not counted as an edge of the pane. It still reaches the hold book, which
 * ends a subagent's held permission on it.
 */
export function deliverEdge(sinks: EdgeSinks, paneId: string, edge: PlacedEdge): void {
  const { record, kind, at } = edge;
  const subagent = record.agent !== undefined;
  if (!subagent && !sinks.fold(paneId, kind, at)) sinks.unfolded?.(record, kind);
  if (!subagent && kind === "prompt" && record.promptHash !== null) sinks.promptEdge?.(paneId, record.promptHash, record.at);
  sinks.hold?.(paneId, kind, { tool: record.tool ?? null, agent: record.agent ?? null, at: record.at, inputHash: record.inputHash ?? null });
}

/**
 * Where an edge lands. A `not-foreground` drop also names the pane its markers matched: another process
 * of that pane wrote it (a background agent whose viewer holds the pane, a child run of the agent).
 * `relayedBy` on a placed edge: its pid is not in the foreground, and this foreground pid is the viewer it
 * runs under (surface/relay.ts).
 */
export type Placement =
  | { readonly kind: "placed"; readonly target: EdgeTarget; readonly paneId: string; readonly relayedBy?: number }
  | { readonly kind: "dropped"; readonly reason: DropReason; readonly pane?: { readonly session: string; readonly paneId: string } };

/** The edge's kind under its harness's profile. No profile, or no row: a `reread`. */
export function kindOfEdge(record: EdgeRecord): EdgeKind {
  const events = findProfile(loadProfiles(), record.harness)?.edges?.events ?? {};
  return edgeKindOf(events, record.event, record.detail);
}

/**
 * Place one edge on one pane, or say why not. Exactly one pane across every target must match one of
 * the edge's markers; the pid must still be the writer; a reported foreground must hold the pid, or, with
 * a process `table` and a profile that declares the viewer shape, hold the viewer the pid's session host
 * names (surface/relay.ts).
 * An edge whose markers all name other multiplexers than every target's is `foreign-mux`: its pane
 * lives under another bridge on this machine.
 */
export async function placeEdge(record: EdgeRecord, targets: readonly EdgeTarget[], liveness: BeaconLiveness, table?: ProcessTable): Promise<Placement> {
  const hits: { target: EdgeTarget; paneId: string }[] = [];
  let sharesNamespace = false;
  for (const target of targets) {
    const markers = record.markers.filter((marker) => marker.namespace === target.matcher.namespace);
    if (markers.length === 0) continue;
    sharesNamespace = true;
    const scope = await target.matcher.scope().catch(() => null);
    if (scope === null) continue;
    for (const paneId of target.paneIds()) {
      if (markers.some((marker) => target.matcher.matches({ paneId }, marker, scope))) hits.push({ target, paneId });
    }
  }
  if (hits.length === 0 && record.markers.length > 0 && targets.length > 0 && !sharesNamespace) return { kind: "dropped", reason: "foreign-mux" };
  if (hits.length === 0) return { kind: "dropped", reason: "no-pane" };
  if (hits.length > 1) return { kind: "dropped", reason: "ambiguous" };
  const hit = hits[0]!;
  const start = await liveness.startTimeOf(record.pid).catch(() => null);
  if (start === null || start !== record.pidStartTime) return { kind: "dropped", reason: "dead-pid" };
  if (hit.target.foreground !== undefined) {
    const outcome = await hit.target.foreground(hit.paneId).catch(() => null);
    const pids = outcome?.ok === true ? outcome.value.flatMap((process) => (process.pid === undefined ? [] : [process.pid])) : [];
    if (pids.length > 0 && !pids.includes(record.pid)) {
      const viewer = table === undefined ? null : await relayedViewer(record, pids, table);
      if (viewer === null) return { kind: "dropped", reason: "not-foreground", pane: { session: hit.target.session, paneId: hit.paneId } };
      return { kind: "placed", target: hit.target, paneId: hit.paneId, relayedBy: viewer };
    }
  }
  return { kind: "placed", target: hit.target, paneId: hit.paneId };
}

/** The viewer an edge from outside the foreground is hosted for (surface/relay.ts), or null. Reads nothing for a profile with no viewer shape; never throws. */
async function relayedViewer(record: EdgeRecord, foreground: readonly number[], table: ProcessTable): Promise<number | null> {
  try {
    const hosting = viewerHostingOf(record);
    return hosting === null ? null : await relayedBy(record, foreground, table, hosting);
  } catch {
    return null;
  }
}

/**
 * Whether a prompt has reached the session a pane's hook source speaks for. `no-prompt-yet`: a start edge
 * opened a new conversation and no prompt edge came after it. `prompted`: a prompt edge came. `unknown`:
 * the router cannot say (it joined the session mid-way, an older emitter, a resumed conversation).
 */
export type PromptState = "no-prompt-yet" | "prompted" | "unknown";

/** The words a saved record may carry for {@link PromptState}. Anything else reads as `unknown`. */
export function promptStateOf(raw: JsonValue | undefined): PromptState {
  return raw === "no-prompt-yet" || raw === "prompted" ? raw : "unknown";
}

/**
 * The prompt state after one more edge. The state carries over only while the process is the same one
 * that held it: a new process on the pane starts from `unknown`, and only a start edge that opens a new
 * conversation (`startup`, `clear`) makes it `no-prompt-yet`. A start edge that opens an OLD conversation
 * (`resume`, `fork`) makes it `unknown`, also in the same process: that conversation has prompts, and the pane
 * must not open on an empty Chat. A `compact` follows prompts and keeps what is known. A prompt edge makes it
 * `prompted`.
 */
export function promptStateAfter(known: Pick<HookSource, "pid" | "pidStartTime" | "prompt"> | undefined, record: EdgeRecord, kind: EdgeKind): PromptState {
  if (kind === "prompt") return "prompted";
  if (kind === "start" && (record.source === "startup" || record.source === "clear")) return "no-prompt-yet";
  if (kind === "start" && (record.source === "resume" || record.source === "fork")) return "unknown";
  if (known === undefined || known.pid !== record.pid || known.pidStartTime !== record.pidStartTime) return "unknown";
  return known.prompt;
}

/**
 * Whether a pane's hooks send prompt edges after one more edge: a prompt or a start edge says so, and the
 * fact carries over while the process is the same one. A source whose edges are only stops (a harness's
 * turn-end notifier, with no prompt hook installed) never says so, so the Send Protocol opens no wait for
 * a prompt edge that cannot come (ADR 0197).
 */
export function promptsAfter(known: Pick<HookSource, "pid" | "pidStartTime" | "prompts"> | undefined, record: EdgeRecord, kind: EdgeKind): boolean {
  if (kind === "prompt" || kind === "start") return true;
  return known !== undefined && known.pid === record.pid && known.pidStartTime === record.pidStartTime && known.prompts;
}

/** The live hook source of one pane. */
interface HookSource {
  readonly target: EdgeTarget;
  readonly paneId: string;
  readonly pid: number;
  readonly pidStartTime: number;
  readonly record: EdgeRecord;
  /**
   * The model the newest start edge of this pid named, and when the hook ran: the edge's own `at`, by
   * the same machine clock the transcript's timestamps use, so the label can tell which came later.
   * Undefined when no start of this pid named one.
   */
  readonly model: ModelReading | undefined;
  /** Whether a prompt has reached the pane's session ({@link PromptState}). */
  readonly prompt: PromptState;
  /**
   * Whether this process's hooks send prompt edges: a prompt or a start edge of the same process came
   * ({@link promptsAfter}). In memory; a seed reads it back from the saved latch and record.
   */
  readonly prompts: boolean;
  /** The agent session its edges name now, and the one the same process named before ({@link sessionAfter}). */
  readonly agentSession: AgentSessionPair | undefined;
}

/** A pane's current agent session as its edges name it, and the one the same process named just before. */
export interface AgentSessionPair {
  readonly current: string;
  readonly previous: string | null;
  /**
   * The `SessionStart` source (`startup`, `resume`, `fork`, ...) of the start edge that first named
   * `current` in this process, or undefined when a non-start edge named it first. In memory: a restart
   * forgets it (.adr/0180: unknown is never proof that another conversation started).
   */
  readonly startSource?: string;
}

/** {@link AgentSessionPair} with the process whose edges named it: what the asks read (.adr/0180). */
export interface AgentSessionView extends AgentSessionPair {
  readonly pid: number;
  readonly pidStartTime: number;
}

/**
 * The pair after one more edge with the start source kept: a start edge that newly names a conversation
 * records its source; any later edge of the same conversation keeps it; a conversation named first by
 * another edge has none.
 */
export function withStartSource(before: AgentSessionPair | undefined, after: AgentSessionPair | undefined, record: EdgeRecord, kind: EdgeKind): AgentSessionPair | undefined {
  if (after === undefined) return undefined;
  const fresh = before === undefined || before.current !== after.current || after.previous !== before.previous;
  if (!fresh) return after;
  const { startSource: _old, ...bare } = after;
  return kind === "start" && record.source !== undefined && record.session === after.current ? { ...bare, startSource: record.source } : bare;
}

/**
 * The agent session a pane's hook source names after one more edge. An edge that names one sets it; when
 * the same process named another before, that one becomes `previous` (a `/clear`, a `/resume`, a fork). An
 * edge that names none keeps what the same process had. A new process starts from its own edge alone.
 */
export function sessionAfter(known: Pick<HookSource, "pid" | "pidStartTime" | "agentSession"> | undefined, record: EdgeRecord): AgentSessionPair | undefined {
  const same = known !== undefined && known.pid === record.pid && known.pidStartTime === record.pidStartTime;
  const had = same ? known.agentSession : undefined;
  if (record.session === undefined) return had;
  if (had === undefined) return { current: record.session, previous: null };
  if (had.current === record.session) return had;
  return { current: record.session, previous: had.current };
}

/**
 * The model a pane's hook source names after one more edge: the edge's own when it carries one, else
 * the one the source already had while the pid is the same process, else none.
 */
export function modelAfter(known: Pick<HookSource, "pid" | "pidStartTime" | "model"> | undefined, record: EdgeRecord): ModelReading | undefined {
  if (record.model !== undefined) return { model: record.model, at: record.at };
  if (known === undefined || known.pid !== record.pid || known.pidStartTime !== record.pidStartTime) return undefined;
  return known.model;
}

/** A live source as saved across a restart: the session, the pane and the last edge it sent. */
export interface SavedSource {
  readonly session: string;
  readonly paneId: string;
  readonly record: EdgeRecord;
  /** When the hook that named `record.model` ran, which may be an earlier edge than `record`. */
  readonly modelAt?: number;
  /** The prompt latch ({@link PromptState}). Absent from a record saved before the latch, which reads `unknown`. */
  readonly prompt?: PromptState;
}

/** Where the live sources are kept across a restart. Both calls never throw to the router. */
export interface SourceStore {
  load(): readonly SavedSource[];
  save(sources: readonly SavedSource[]): void;
}

/** How long after the start a saved source waits for its pane to show in a snapshot. */
export const SEED_WINDOW_MS = 60_000;

export interface EdgeRouterDeps {
  readonly spool: EdgeSpool;
  /** The live sources across a restart. Absent: every pane starts at "hooks: none". */
  readonly store?: SourceStore;
  /** Called once per {@link HOOK_LIVENESS_MS} on a take: the bridge keeps its hook target file there. */
  readonly keep?: () => void;
  readonly liveness: BeaconLiveness;
  /**
   * The host's process table, for an edge whose agent runs under a viewer in the pane's foreground
   * (surface/relay.ts). Absent: such an edge is dropped `not-foreground`, as before.
   */
  readonly table?: ProcessTable;
  /** Every terminal session that can take edges, read on each take. */
  targets(): readonly EdgeTarget[];
  /** Where a dropped edge is counted, by its harness. Never throws to the router. */
  readonly onDrop?: (record: EdgeRecord | null, reason: DropReason) => void;
  /**
   * A live agent process that is not the pane's foreground wrote an edge for this pane: dropped
   * `not-foreground`, or placed through the viewer in front (`Placement.relayedBy`). Its pid, and whether
   * the edge was its end. The inside hub reads it as "the pane's part may not be the process that runs the
   * agent" (`InsideHub.noteForeignEdge`). Never throws to the router.
   */
  readonly onForeign?: (pane: { readonly session: string; readonly paneId: string }, pid: number, ended: boolean) => void;
  readonly log?: (line: string) => void;
  readonly now?: () => number;
}

/** A live source as it is saved. The model rides on the saved record, with the time its own hook ran. */
function savedOf(source: HookSource): SavedSource {
  // The current agent session rides on the saved record, also when the newest edge named none.
  const record = source.agentSession === undefined ? source.record : { ...source.record, session: source.agentSession.current };
  const saved: SavedSource = { session: source.target.session, paneId: source.paneId, record };
  const latched = source.prompt === "unknown" ? saved : { ...saved, prompt: source.prompt };
  if (source.model === undefined) return latched;
  return { ...latched, record: { ...record, model: source.model.model }, modelAt: source.model.at };
}

function keyOf(session: string, paneId: string): string {
  return `${session}\u0000${paneId}`;
}

/** One process, by its pid and start time: the key edges of one process are held under. */
function processKeyOf(record: EdgeRecord): string {
  return `${String(record.pid)}:${String(record.pidStartTime)}`;
}

/** The edges of one process that wait for the pane's foreground to name it, oldest first. */
interface HeldQueue {
  /** Until when the oldest may still wait, on the router's clock. */
  readonly until: number;
  /** Each edge with the time the router first took it. */
  readonly edges: { readonly record: EdgeRecord; readonly at: number }[];
}

/** Takes the spool, places each edge, and keeps the live hook source of each pane. */
export class EdgeRouter {
  private readonly sources = new Map<string, HookSource>();
  private readonly dropLogged = new Map<string, number>();
  /** The agent session of a source an end edge closed, by pane, until the next edge of that pane. */
  private readonly ended = new Map<string, Pick<HookSource, "pid" | "pidStartTime" | "agentSession">>();
  /** Edges held for a trailing foreground, by process ({@link processKeyOf}). */
  private readonly held = new Map<string, HeldQueue>();
  /** Processes held once that never became the foreground in time: never held again. */
  private readonly gaveUp = new Set<string>();
  /** The live relayed writers of each pane (surface/relay.ts), by pane key, then process key ({@link mayHold}). */
  private readonly relayed = new Map<string, Map<string, { readonly pid: number; readonly pidStartTime: number }>>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private taking = false;
  private lastLiveness = Number.NEGATIVE_INFINITY;
  private lastKeep = Number.NEGATIVE_INFINITY;
  private readonly log: (line: string) => void;
  private readonly now: () => number;
  /** Saved sources not placed yet, and until when they may still be. */
  private seeds: readonly SavedSource[];
  private readonly seedUntil: number;

  constructor(private readonly deps: EdgeRouterDeps) {
    this.log = deps.log ?? ((line) => console.log(line));
    this.now = deps.now ?? (() => Date.now());
    this.seeds = deps.store?.load() ?? [];
    this.seedUntil = this.now() + SEED_WINDOW_MS;
  }

  /** Take the spool every {@link EDGE_TAKE_MS}. The timer never keeps the process alive. */
  start(): void {
    if (this.timer !== null) return;
    this.timer = setInterval(() => void this.tick(), EDGE_TAKE_MS);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
  }

  /**
   * "live" while the pane has a hook source whose pid runs; "holds" when its newest edge also says the
   * harness's settings hold permissions (M56 spec 12); "none" otherwise.
   */
  hooksOf(session: string, paneId: string): "live" | "holds" | "none" {
    const source = this.sources.get(keyOf(session, paneId));
    if (source === undefined) return "none";
    return source.record.holds === true ? "holds" : "live";
  }

  /**
   * The process each live hook source names, with its start time: a pane's agent as its own hooks name it.
   * The local door's guard refuses a caller that is one of them or descends from one (ADR 0181).
   */
  agentProcesses(): readonly { session: string; paneId: string; pid: number; startTime: number }[] {
    return [...this.sources.values()].map((source) => ({ session: source.target.session, paneId: source.paneId, pid: source.pid, startTime: source.pidStartTime }));
  }

  /** One take: every edge file in the spool, in name order, then the liveness of the sources. Never throws. */
  async tick(): Promise<void> {
    if (this.taking) return;
    this.taking = true;
    try {
      const texts = await this.deps.spool.take().catch(() => []);
      if (this.seeds.length > 0) await this.seed();
      const targets = texts.length === 0 && this.held.size === 0 ? [] : this.deps.targets();
      if (this.held.size > 0) await this.placeHeld(targets);
      for (const text of texts) await this.route(text, targets);
      await this.checkLiveness();
    } catch (err) {
      console.warn(`[surface] edge take failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      this.taking = false;
    }
  }

  private async route(text: string, targets: readonly EdgeTarget[]): Promise<void> {
    const record = parseEdge(text);
    if (record === null) return this.drop(null, "unparsed");
    const now = this.now();
    if (now - record.at > EDGE_MAX_AGE_MS) return this.drop(record, "old");
    const queue = this.held.get(processKeyOf(record));
    if (queue !== undefined) return this.holdBehind(queue, record, now);
    const placement = await placeEdge(record, targets, this.deps.liveness, this.deps.table);
    if (placement.kind === "dropped") {
      if (this.hold(record, placement, targets, now)) return;
      return this.refuse(record, placement);
    }
    this.apply(record, placement, now, null);
  }

  /** A dropped placement: the foreign note for a `not-foreground` one, then the drop. */
  private refuse(record: EdgeRecord, placement: Extract<Placement, { kind: "dropped" }>): void {
    if (placement.pane !== undefined) this.foreign(placement.pane, record);
    this.drop(record, placement.reason);
  }

  /** The number of edges held now, over every process. */
  private heldCount(): number {
    let count = 0;
    for (const queue of this.held.values()) count += queue.edges.length;
    return count;
  }

  /**
   * Hold a `not-foreground` edge when its pane's target says the foreground may trail, the process was
   * not held once in vain before, and the cap has room. True when held.
   */
  private hold(record: EdgeRecord, placement: Extract<Placement, { kind: "dropped" }>, targets: readonly EdgeTarget[], now: number): boolean {
    if (placement.reason !== "not-foreground" || placement.pane === undefined) return false;
    const session = placement.pane.session;
    const lag = targets.find((target) => target.session === session)?.foregroundLagMs ?? 0;
    if (lag <= 0) return false;
    const key = processKeyOf(record);
    if (this.gaveUp.has(key) || this.heldCount() >= HELD_EDGES_MAX) return false;
    this.held.set(key, { until: now + lag, edges: [{ record, at: now }] });
    return true;
  }

  /** A later edge of a process that has one waiting queues behind it, so its order holds. A full cap drops it. */
  private holdBehind(queue: HeldQueue, record: EdgeRecord, now: number): void {
    if (this.heldCount() >= HELD_EDGES_MAX) return this.drop(record, "not-foreground");
    queue.edges.push({ record, at: now });
  }

  /**
   * Place the held edges again, each process oldest first. A placed one is applied with the time it was
   * first taken, and the next of that process is tried at once. One still not the foreground waits while
   * its bound runs, and the rest of its process with it. After the bound each is dropped as before, and
   * the process is never held again.
   */
  private async placeHeld(targets: readonly EdgeTarget[]): Promise<void> {
    for (const [key, queue] of this.held) {
      const now = this.now();
      while (queue.edges.length > 0) {
        const head = queue.edges[0]!;
        const placement = await placeEdge(head.record, targets, this.deps.liveness, this.deps.table);
        if (placement.kind === "dropped" && placement.reason === "not-foreground" && now < queue.until) break;
        queue.edges.shift();
        if (placement.kind === "placed") {
          this.apply(head.record, placement, head.at, now - head.at);
          continue;
        }
        if (placement.reason === "not-foreground") this.giveUp(key);
        this.refuse(head.record, placement);
      }
      if (queue.edges.length === 0) this.held.delete(key);
    }
  }

  private giveUp(key: string): void {
    if (this.gaveUp.size >= GAVE_UP_MAX) this.gaveUp.clear();
    this.gaveUp.add(key);
  }

  /** Apply one placed edge: the pane's hook source, the journal line, the delivery. `heldMs`: how long it waited. */
  private apply(record: EdgeRecord, placement: Extract<Placement, { kind: "placed" }>, at: number, heldMs: number | null): void {
    const key = keyOf(placement.target.session, placement.paneId);
    const relayed = placement.relayedBy !== undefined;
    // The agent runs under the viewer in front: the pane's part may still be the viewer's, not the agent's.
    if (relayed) this.foreign({ session: placement.target.session, paneId: placement.paneId }, record);
    const rereadOnly = relayed && !this.mayHold(key, record, kindOfEdge(record));
    const kind = rereadOnly ? "reread" : kindOfEdge(record);
    // A reread-only edge leaves the pane's source as mayHold left it: its kind is never `end`, and it remembers nothing.
    if (kind === "end") {
      this.noteEnded(key);
      this.forget(key);
    } else if (!rereadOnly) {
      const model = modelAfter(this.sources.get(key), record);
      const prompt = promptStateAfter(this.sources.get(key), record, kind);
      const prompts = promptsAfter(this.sources.get(key), record, kind);
      // `/clear` sends an end and then a start from the same process: the session it ended is the previous one.
      const known = this.sources.get(key) ?? this.ended.get(key);
      const same = known !== undefined && known.pid === record.pid && known.pidStartTime === record.pidStartTime;
      const agentSession = withStartSource(same ? known.agentSession : undefined, sessionAfter(known, record), record, kind);
      this.ended.delete(key);
      this.remember(key, { target: placement.target, paneId: placement.paneId, pid: record.pid, pidStartTime: record.pidStartTime, record, model, prompt, prompts, agentSession });
    }
    this.log(
      [
        `[surface] ${EDGE_TAG}`,
        `event=${record.event}${record.detail === null ? "" : `:${record.detail}`}`,
        `kind=${kind}`,
        `pid=${String(record.pid)}`,
        `session=${placement.target.session}`,
        `pane=${placement.paneId}`,
        `prompt=${record.promptHash === null ? "-" : "hashed"}`,
        ...(record.model === undefined ? [] : [`model=${record.model}`]),
        ...(heldMs === null ? [] : [`held=${String(heldMs)}ms`]),
        ...(placement.relayedBy === undefined ? [] : [`via=${String(placement.relayedBy)}`]),
        ...(rereadOnly ? ["as=reread"] : []),
      ].join(" "),
    );
    this.deliver(placement.target, placement.paneId, { kind, record, at });
  }

  /**
   * Note a relayed writer on its pane; true when its edge may act as the pane's source. False, and the edge
   * only asks for a fresh read, while ANOTHER live relayed writer claims the pane too (contested: the router
   * cannot know which hosted session the viewer shows, so the source of either is dropped and neither takes
   * it), and for an end edge while the pane's source is another process's (it ends only its own). An end
   * edge takes its writer off the pane; a gone writer leaves at the next liveness check.
   */
  private mayHold(key: string, record: EdgeRecord, kind: EdgeKind): boolean {
    const own = processKeyOf(record);
    let claims = this.relayed.get(key);
    if (claims === undefined) {
      const oldest = this.relayed.size >= RELAYED_PANES_MAX ? this.relayed.keys().next() : null;
      if (oldest !== null && oldest.done !== true) this.relayed.delete(oldest.value);
      claims = new Map();
      this.relayed.set(key, claims);
    }
    const contested = [...claims.keys()].some((other) => other !== own);
    const source = this.sources.get(key);
    const sourceKey = source === undefined ? null : `${String(source.pid)}:${String(source.pidStartTime)}`;
    if (contested && sourceKey !== null && (sourceKey === own || claims.has(sourceKey))) this.forget(key);
    if (kind === "end") claims.delete(own);
    else claims.set(own, { pid: record.pid, pidStartTime: record.pidStartTime });
    if (claims.size === 0) this.relayed.delete(key);
    return !contested && (kind !== "end" || sourceKey === null || sourceKey === own);
  }

  /**
   * Places the saved sources of the last run. A source whose pid is gone or reused is dropped; one
   * whose pane is not in a snapshot yet waits, up to {@link SEED_WINDOW_MS} after the start. Nothing is
   * delivered: a seed only says the pane's hooks are live.
   */
  private async seed(): Promise<void> {
    const targets = this.deps.targets();
    const waiting: SavedSource[] = [];
    for (const saved of this.seeds) {
      const placement = await placeEdge(saved.record, targets.filter((target) => target.session === saved.session), this.deps.liveness, this.deps.table);
      if (placement.kind === "placed") {
        const key = keyOf(placement.target.session, placement.paneId);
        // A saved relayed source claims its pane again, so a second hosted writer finds it contested.
        if (placement.relayedBy !== undefined && !this.mayHold(key, saved.record, "reread")) continue;
        // The saved model keeps the time its hook ran, so a log that named a model after it still wins.
        const model = saved.record.model === undefined ? undefined : { model: saved.record.model, at: saved.modelAt ?? saved.record.at };
        const agentSession = saved.record.session === undefined ? undefined : { current: saved.record.session, previous: null };
        const prompt = promptStateOf(saved.prompt);
        // A known latch came from a prompt or a start edge; so does a saved record of either kind.
        const prompts = prompt !== "unknown" || promptsAfter(undefined, saved.record, kindOfEdge(saved.record));
        if (!this.sources.has(key)) this.remember(key, { target: placement.target, paneId: placement.paneId, pid: saved.record.pid, pidStartTime: saved.record.pidStartTime, record: saved.record, model, prompt, prompts, agentSession });
      } else if (placement.reason === "no-pane" && this.now() < this.seedUntil) {
        waiting.push(saved);
      }
    }
    this.seeds = waiting;
    if (waiting.length === 0) this.persist();
  }

  /**
   * The model the pane's live hook source names, from its newest start edge, or undefined: no live
   * source, or a start that named none.
   */
  modelOf(session: string, paneId: string): ModelReading | undefined {
    return this.sources.get(keyOf(session, paneId))?.model;
  }

  /**
   * Whether the pane's live hook source knows that no prompt has reached its session yet. True only in
   * that one known state: no live source, a prompted session and an unknown one all read false.
   */
  noPromptYet(session: string, paneId: string): boolean {
    return this.sources.get(keyOf(session, paneId))?.prompt === "no-prompt-yet";
  }

  /**
   * Whether the pane's live hook source sends prompt edges ({@link promptsAfter}): only then may a send's
   * `unknown` wait for one (M102 spec 13). No live source, or one that sent only stops, reads false.
   */
  promptEdgesOf(session: string, paneId: string): boolean {
    return this.sources.get(keyOf(session, paneId))?.prompts === true;
  }

  /**
   * The agent session the pane's live hook source names now, and the one the same process named before it;
   * undefined with no live source, or one whose edges named none (an older emitter).
   */
  agentSessionOf(session: string, paneId: string): AgentSessionPair | undefined {
    const pair = this.sources.get(keyOf(session, paneId))?.agentSession;
    return pair === undefined ? undefined : { current: pair.current, previous: pair.previous };
  }

  /**
   * {@link agentSessionOf} with the start source that first named the current conversation and the process
   * that wrote the pane's source: what an ask's conversation is checked against (.adr/0180).
   */
  agentSessionViewOf(session: string, paneId: string): AgentSessionView | undefined {
    const source = this.sources.get(keyOf(session, paneId));
    if (source?.agentSession === undefined) return undefined;
    return { ...source.agentSession, pid: source.pid, pidStartTime: source.pidStartTime };
  }

  /**
   * The pid and start time of the live hook source whose edges name this agent session now, when exactly
   * one does: a part with no pid of its own (macOS) is placed through it (`bridge/inside/place.ts`).
   */
  pidOfAgentSession(agentSession: string): { pid: number; pidStartTime: number } | undefined {
    const named = [...this.sources.values()].filter((source) => source.agentSession?.current === agentSession);
    const only = named.length === 1 ? named[0] : undefined;
    return only === undefined ? undefined : { pid: only.pid, pidStartTime: only.pidStartTime };
  }

  /** A pane's source is live, its pid changed, its start named another model, or its latch moved: saved when that is news. */
  private remember(key: string, source: HookSource): void {
    const known = this.sources.get(key);
    this.sources.set(key, source);
    if (known === undefined || known.pid !== source.pid || known.pidStartTime !== source.pidStartTime || known.model?.model !== source.model?.model || known.prompt !== source.prompt || known.agentSession?.current !== source.agentSession?.current) this.persist();
  }

  /** Keep the agent session of a source an end edge closes, so the same process's next start names it as previous. */
  private noteEnded(key: string): void {
    const source = this.sources.get(key);
    if (source === undefined || source.agentSession === undefined) return;
    this.ended.set(key, { pid: source.pid, pidStartTime: source.pidStartTime, agentSession: source.agentSession });
    if (this.ended.size > 256) {
      const oldest = this.ended.keys().next();
      if (oldest.done !== true) this.ended.delete(oldest.value);
    }
  }

  private forget(key: string): void {
    if (this.sources.delete(key)) this.persist();
  }

  /** The live sources to the store. Seeds still waiting are kept in it too. */
  private persist(): void {
    const store = this.deps.store;
    if (store === undefined) return;
    const live: SavedSource[] = [...this.sources.values()].map(savedOf);
    try {
      store.save([...live, ...this.seeds]);
    } catch (err) {
      console.warn(`[surface] could not save the hook sources: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  private deliver(target: EdgeTarget, paneId: string, edge: PlacedEdge): void {
    try {
      target.deliver(paneId, edge);
    } catch (err) {
      console.warn(`[surface] edge delivery to ${paneId} failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  private drop(record: EdgeRecord | null, reason: DropReason): void {
    try {
      this.deps.onDrop?.(record, reason);
    } catch {
      // A counter is not a verdict.
    }
    if (reason === "old" || reason === "unparsed" || reason === "foreign-mux") return;
    const key = `${reason}:${String(record?.pid ?? 0)}`;
    const now = this.now();
    const last = this.dropLogged.get(key);
    if (last !== undefined && now - last < DROP_LOG_REPEAT_MS) return;
    if (this.dropLogged.size > 256) this.dropLogged.clear();
    this.dropLogged.set(key, now);
    this.log(`[surface] ${EDGE_TAG}.dropped reason=${reason} event=${record?.event ?? "-"} pid=${String(record?.pid ?? "-")}`);
  }

  /** Tell {@link EdgeRouterDeps.onForeign} of a `not-foreground` or relayed edge. A subagent's edge is the same process: never. */
  private foreign(pane: { readonly session: string; readonly paneId: string }, record: EdgeRecord): void {
    if (record.agent !== undefined) return;
    try {
      this.deps.onForeign?.(pane, record.pid, kindOfEdge(record) === "end");
    } catch {
      // A note is not a verdict.
    }
  }

  /**
   * A source whose pid is gone, or whose pane left its session, closed its hook connection: the pane
   * gets one `end` edge and reads "hooks: none". At most once per {@link HOOK_LIVENESS_MS}.
   */
  private async checkLiveness(): Promise<void> {
    const now = this.now();
    if (this.deps.keep !== undefined && now - this.lastKeep >= HOOK_LIVENESS_MS) {
      this.lastKeep = now;
      try {
        this.deps.keep();
      } catch (err) {
        console.warn(`[surface] could not keep the hook target: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    if (now - this.lastLiveness < HOOK_LIVENESS_MS || (this.sources.size === 0 && this.relayed.size === 0)) return;
    this.lastLiveness = now;
    const alive = new Set<string>();
    // Deleting the entry being visited is safe in a Map's own iteration.
    for (const [key, source] of this.sources) {
      const start = await this.deps.liveness.startTimeOf(source.pid).catch(() => null);
      const paneThere = source.target.paneIds().includes(source.paneId);
      if (start === source.pidStartTime) alive.add(`${String(source.pid)}:${String(start)}`);
      if (start === source.pidStartTime && paneThere) continue;
      this.forget(key);
      this.log(`[surface] ${EDGE_TAG} event=closed kind=end pid=${String(source.pid)} session=${source.target.session} pane=${source.paneId}`);
      if (paneThere) this.deliver(source.target, source.paneId, { kind: "end", record: source.record, at: now });
    }
    // A relayed writer that is gone stops claiming its pane ({@link mayHold}); one a live source holds needs no second read.
    for (const [key, claims] of this.relayed) {
      for (const [process, claim] of claims) {
        if (alive.has(process)) continue;
        const start = await this.deps.liveness.startTimeOf(claim.pid).catch(() => null);
        if (start !== claim.pidStartTime) claims.delete(process);
      }
      if (claims.size === 0) this.relayed.delete(key);
    }
  }
}
