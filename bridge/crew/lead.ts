import type { JsonValue } from "../json.ts";
import { linkHostOf } from "../pane-signals-wire.ts";
import type { SnapshotView } from "../sessions.ts";
import { parsePeerMachineStats } from "../machine-parse.ts";
import { WALKY_REPORT_FIELD } from "../walky/crew.ts";
import { readWalkyReport } from "../walky/parse.ts";
import type { WalkyReceipt } from "../walky/types.ts";
import type { MachineSample, MuxConfig, SessionCard, SnapshotResponse } from "../types.ts";
import { CLIENT_FORWARD_MESSAGE, CLIENT_FORWARD_WRITES, forwardToPeer, MemberPaneReads, type ForwardDeps, type ForwardTransport } from "./forward.ts";
import {
  mergeSnapshot,
  narrowedSessionOf,
  narrowPeerBody,
  parsePeerSnapshot,
  SWEEP_VIEW,
  type MergeContext,
  type PeerContribution,
  type PeerSnapshotBody,
  type SnapshotPlan,
} from "./merge.ts";
import { parsePeerStatus, parsePeerVersion, sweepPeers, type CrewLink, type LaunchersCopyAnswer, type PeerOutcome } from "./peer-client.ts";
import type { HostResolution, HostSelector, CrewRegistry, PeerHealth, PeerState } from "./registry.ts";
import { PAIRING_LABEL_COLLISION } from "./router.ts";
import {
  pairingPushNeeded,
  parseCollisionReport,
  parsePairingReport,
  type PairingSync,
} from "./standby-devices.ts";
import { copyPushNeeded, parseCopyReport, type CopiedRow } from "./standby-launchers.ts";
import type { Warrant } from "./trust-store.ts";
import { parseWarrantReport, warrantPushNeeded, type WarrantPush } from "./warrant.ts";
import {
  crewUpdateRows,
  parsePeerPreflight,
  parsePeerRun,
  type CrewUpdateRow,
} from "../update-action.ts";
import { UpdateTurns, type PeerLeg, type TurnMember } from "./follow.ts";
import type { UpdateRun } from "../update-run.ts";

// The lead's side of the crew, assembled: sweep the peers, remember the last-good body, merge.
//
// ── NO SECOND TIMER. NOT ONE. ────────────────────────────────────────────────
// CREW_PROTOCOL.md §10.1: "the peer sweep is a *part of* the existing poll, not a second timer", and
// §11 lists "no second timer, no peer sweep" as a row of the solo contract. So this class arms
// nothing: it exposes {@link CrewLead.sweep}, and `bridge/index.ts` calls it from the primary
// session's poll tick (`StateEngine.onTick`). Search this file for `setInterval`/`setTimeout` — the
// absence is the feature, and `lead.test.ts` pins it by asserting a constructed lead makes no call
// until something calls `sweep()`.
//
// The one thing that IS stateful here is what the registry cannot hold: the last-good BODY. Health
// (`reachable`/`lastSeenAt`/reason) lives in `CrewRegistry` and only there, so there is still exactly
// one owner of "what the lead believes about peer X"; this class adds "and here is the last thing it
// said", which is what makes §10.2's *a peer's sessions never vanish* mechanical rather than
// aspirational.

/**
 * How long the lead waits before re-probing a member whose protocol it cannot speak (§10.2:
 * "no (probed on a slow backoff)"). The last entry repeats forever — the `bridge/event-poker.ts`
 * backoff convention.
 *
 * **Why a version skew is not retried on the cadence:** it cannot resolve on its own. A peer speaks
 * a different protocol until somebody updates a build, which is minutes-to-days away, so polling it
 * at 1.5 s would be N pointless round trips per second for an outcome that is already known and
 * already rendered. Unreachable is the opposite — a cable, a sleep, a restart — and stays on the
 * cadence.
 */
export const INCOMPATIBLE_BACKOFF_MS: readonly number[] = [30_000, 120_000, 600_000];

/** The delay before the `n`-th consecutive incompatible verdict is re-probed (0-based, clamped). */
export function incompatibleBackoffMs(consecutive: number): number {
  const idx = Math.min(Math.max(consecutive, 1), INCOMPATIBLE_BACKOFF_MS.length) - 1;
  return INCOMPATIBLE_BACKOFF_MS[idx]!;
}

/** What the lead remembers about one peer beyond its health. Pure data; the fold below owns it. */
export interface PeerMemory {
  /** The most recent body that parsed. **Never cleared by a failure** — §10.2's stale-never-vanish. */
  readonly body: PeerSnapshotBody | null;
  /** Consecutive `incompatible` verdicts; 0 whenever the last call was anything else. */
  readonly incompatibleRuns: number;
  /** Epoch ms before which an incompatible member is not dialled again. 0 ⇒ dial now. */
  readonly probeAfter: number;
}

const FRESH: PeerMemory = { body: null, incompatibleRuns: 0, probeAfter: 0 };

/**
 * How long after a phone last named a member's NON-primary session the sweep keeps fetching that
 * session's own spaces and tabs (issue 785).
 *
 * ── WHY A SECOND DIAL EXISTS AT ALL ──────────────────────────────────────────
 * The sweep asks every member for {@link SWEEP_VIEW}: every session's panes, but the spaces and tabs of
 * the member's PRIMARY session only, because a snapshot has one `workspaces` and one `tabs` list and
 * the member fills them from the session it was asked about. Narrowing cannot recover another
 * session's lists from that body, and space and tab ids collide across Herdr sessions, so the phone
 * showed the primary's Spaces over the other session's panes. The member already answers
 * `?session=<name>` with that session's own lists, so the lead asks for them, with no wire change.
 *
 * ── WHY ON DEMAND, AND WHY ON THE SWEEP ──────────────────────────────────────
 * Not every session on every sweep: a member with five sessions would cost five extra dials every
 * 1.5 s for lists nobody looks at. And never inside the phone's request: the lead answers the poll from
 * its cache (§10.1), and a handler that dials would let a phone poll make the lead reach a machine.
 * So a request that names such a session leaves a note ({@link CrewLead.merge}), and the sweep fetches
 * what is noted, concurrently with that member's own dial and on the same per-call budget, so the
 * member's share of the sweep still ends within one budget. The first poll after a switch is served
 * the old way, and the next sweep, 1.5 s later, brings the session's own lists.
 *
 * Fifteen seconds is ten phone polls: a phone that keeps looking keeps the note warm, and a phone
 * that left stops costing a dial soon after.
 */
export const SESSION_TOPOLOGY_DEMAND_MS = 15_000;

/**
 * How old a fetched session's spaces and tabs may be and still be served (issue 785).
 *
 * While a phone looks, they are re-fetched on every sweep, so they are as fresh as the member's body.
 * A failed re-fetch keeps the last good lists, as a failed sweep keeps the last good body (§10.2), but
 * only up to this age: past it the merge serves today's body again rather than lists that may no
 * longer match the panes beside them. It also lets a phone that comes back within a minute see the
 * right Spaces on its first poll.
 */
export const SESSION_TOPOLOGY_MAX_AGE_MS = 60_000;

/** One member session's own spaces and tabs, fetched for a request that named it (issue 785). */
export interface SessionTopology {
  readonly workspaces: PeerSnapshotBody["workspaces"];
  readonly tabs: PeerSnapshotBody["tabs"];
  /** This lead's clock when the answer arrived. A peer's clock is never read (§10.2). */
  readonly at: number;
}

/**
 * The member session whose own spaces and tabs a request needs, or `undefined` when the cached body
 * already holds the right ones. **Pure.**
 *
 * Only a session the member itself PUBLISHES, that is reachable, and that is not its primary. A name
 * the member never listed is never dialled: the phone's `?session=` is a string from a URL, and only
 * the member's own registry turns it into a session (§4). The primary is the sweep body's own, and a
 * member with one session therefore never costs a second dial.
 */
export function topologySessionOf(body: PeerSnapshotBody | null, view: SnapshotView): string | undefined {
  if (body === null) return undefined;
  const named = view.session;
  if (named === undefined || named === "") return undefined;
  const session = body.sessions.find((s) => s.name === named);
  if (session === undefined || session.reachable !== true) return undefined;
  const primary = (body.sessions.find((s) => s.isPrimary === true) ?? body.sessions[0])?.name;
  return named === primary ? undefined : named;
}

/**
 * A member body with one session's own spaces and tabs in place of the primary's. **Pure.** No
 * topology, or no body, is the body as it is, which is today's answer.
 */
export function withSessionTopology(
  body: PeerSnapshotBody | null,
  topology: SessionTopology | undefined,
): PeerSnapshotBody | null {
  if (body === null || topology === undefined) return body;
  return { ...body, workspaces: topology.workspaces, tabs: topology.tabs };
}

/** No member is owed the proof — every lead that never took over, which is almost all of them. */
const EMPTY_PENDING: ReadonlySet<string> = new Set<string>();

/**
 * Fold one call's outcome into what the lead remembers. **Pure** — the whole point, so the three
 * states of §10.2 are unit-testable as data.
 *
 * - success with a parseable body → the body is replaced, backoff cleared.
 * - success with a body that will not parse → the OLD body is kept. A peer that answered 200 with
 *   nonsense has not told us its panes are gone, and inventing "gone" from a parse failure would
 *   empty the phone's triage list on a bad deploy.
 * - unreachable → nothing changes but the clock the registry already stamped. Body kept.
 * - incompatible → body kept, backoff advanced.
 */
export function foldPeerMemory(
  prev: PeerMemory | undefined,
  outcome: PeerOutcome<unknown>,
  now: number,
  linkHost: string | null = null,
): PeerMemory {
  const base = prev ?? FRESH;
  if (outcome.ok) {
    // SAFETY: `value` is a peer's HTTP body after `res.json()` — a JsonValue by construction. The
    // type argument stays `unknown` because a caller may script any outcome; `parsePeerSnapshot`
    // re-checks every field of it before a byte is used, so nothing downstream trusts this cast.
    const parsed = parsePeerSnapshot(outcome.value as JsonValue, linkHost);
    return { body: parsed ?? base.body, incompatibleRuns: 0, probeAfter: 0 };
  }
  if (outcome.state === "incompatible") {
    const runs = base.incompatibleRuns + 1;
    return { body: base.body, incompatibleRuns: runs, probeAfter: now + incompatibleBackoffMs(runs) };
  }
  return { ...base, incompatibleRuns: 0, probeAfter: 0 };
}

/**
 * At most one backoff reset per member per this window (M20/02).
 *
 * The reset is triggered by the peer, so without a floor a peer that dials in a loop would keep
 * itself permanently due and turn the ladder into a hot loop this lead pays for. Ten seconds is far
 * longer than the sweep cadence, so the reset always gets its dial, and far shorter than the ladder's
 * first step, so it is still a shortcut.
 */
export const CONTACT_RESET_FLOOR_MS = 10_000;

/**
 * How many resets one member gets before the ladder stands (M20/02).
 *
 * Contact is EVIDENCE that the lead's guess is stale, and five pieces of evidence that never once
 * produced a successful sweep answer is not evidence any more, it is a peer that can reach us and
 * cannot serve us. The ladder is the right answer to that, and the counter is cleared by the one
 * thing that settles the question: an `ok` answer to a real dial.
 */
export const MAX_CONTACT_RESETS = 5;

/** How often one member's dropped stale replies make a journal line. Every drop still happens. */
export const STALE_DIAL_LOG_REPEAT_MS = 60_000;

/**
 * `memory` with its incompatible backoff forgotten — pure, and the only shape a reset may take.
 *
 * `undefined` in, `undefined` out: a member this lead has never folded has no backoff to clear and is
 * already due, so there is nothing here to invent. Every other field is carried through untouched,
 * `body` above all: the last good snapshot is what §10.2 promises a peer's sessions never lose, and a
 * reset is about the SCHEDULE and never about what this lead knows.
 */
export function clearPeerBackoff(memory: PeerMemory | undefined): PeerMemory | undefined {
  if (memory === undefined) return undefined;
  return { ...memory, incompatibleRuns: 0, probeAfter: 0 };
}

/**
 * Whether this member is dialled on this tick. Only an incompatible one is ever skipped, and only
 * while no live run is waiting on it.
 *
 * `urgent` is the run's veto (M20/01): a member with an open leg is dialled every sweep, whatever
 * `probeAfter` holds. It is a SECOND RULE and not a cap, which is the counsel decision of
 * 2026-09-07. A cap would write the run's opinion into the backoff record, and the peer's real
 * backoff would be gone the moment the run touched it. Here the run reads and never writes, so the
 * ladder the peer earned is intact and waiting the moment the run is over.
 */
export function dueForProbe(memory: PeerMemory | undefined, now: number, urgent = false): boolean {
  return urgent || memory === undefined || now >= memory.probeAfter;
}

export interface CrewLeadDeps {
  readonly registry: CrewRegistry;
  /**
   * `cfg.maxUploadBytes` — this lead's own attachment cap, forwarded into every §13 pre-check.
   * Per host, so a member on a different `COLLIE_MAX_UPLOAD_MB` is legal and answers for itself.
   */
  readonly maxUploadBytes: number;
  /**
   * `(link, view) => the peer's /crew/v1/snapshot outcome`. Injected so the sweep is testable
   * without TLS.
   *
   * `view` is how much of that machine to ask for (M22/06). {@link CrewLead.sweep} always passes
   * `SWEEP_VIEW`, so the lead's cache holds every session a member has and the narrowing happens at
   * the merge instead — a view the lead does not already hold cannot be fetched inside a phone poll
   * (§10.1). It is additive and optional on the wire: a member too old to read the parameter answers
   * with its primary session, exactly as before.
   *
   * `freshPreflight` is §19's one header reaching through: the phone's own on-demand read asks every
   * member to re-run its update check on this one dial. It is a REQUEST — a peer that ignores it
   * answers with an older report and an `asOf` that says so — and the periodic sweep never sets it.
   */
  readonly snapshot: (
    link: CrewLink,
    view: SnapshotView,
    freshPreflight?: boolean,
    follow?: {
      readonly leadRelease?: string | null;
      readonly leadLine?: string | null;
      readonly turn?: string | null;
      readonly walkyAck?: string | null;
    },
  ) => Promise<PeerOutcome<unknown>>;
  /**
   * §20's half of the sweep (M16/04): what this lead may state about ITSELF, and the queue that
   * hands out one turn at a time.
   *
   * Injected and optional, for the reason `hello` is: a lead built without it keeps today's sweep
   * byte for byte, and neither header goes on the wire. Every production wiring supplies it.
   */
  readonly follow?: FollowDistribution;
  /**
   * `PeerClient.proxy`, for the per-pane forward (M4/05). Injected for the same reason `snapshot` is
   * — the routes must be exercisable without a socket — and typed as the pass-through variant, so a
   * peer's own status codes reach the phone intact (§9.1).
   */
  readonly proxy: ForwardTransport;
  /**
   * `PeerClient.hello` — the VERDICT probe (§10.4), on the patient budget.
   *
   * Injected and optional for the same reason `snapshot` is injected: the decision logic must be
   * exercisable without a socket, and a lead built without one simply keeps the pre-2026-08-18
   * behaviour (a timed-out sweep is the whole verdict). Every production wiring supplies it.
   */
  readonly hello?: (
    link: CrewLink,
  ) => Promise<
    PeerOutcome<{ readonly version: string | null; readonly mux?: MuxConfig | null; readonly sessions?: readonly SessionCard[] | null; readonly surfaceVersion?: number; readonly clientForward?: number; readonly launchPlace?: number; readonly suggestions?: number; readonly mention?: number; readonly paneSeen?: number; readonly order?: number; readonly paneRelation?: number }>
  >;
  /** This collie's member id and label — the `servers[0]` entry (§9.2). */
  readonly self: { readonly id: string; readonly name: string };
  /**
   * The registry name of the multiplexer this lead drives, read on every merge (the primary session
   * can change under a running bridge). The same source `hello` states; `null` or absent when none.
   */
  readonly selfMux?: () => string | null;
  /** This lead's own host name for its `servers` row (M77 spec 01); `null` or absent when the OS gives none. */
  readonly selfHost?: () => string | null;
  /**
   * Called with a body **that just parsed on this sweep** — never with a retained last-good one.
   * That distinction is the whole contract: `PeerNotifier` derives transitions by diffing successive
   * bodies, so re-offering the retained body of an unreachable peer would make a peer going down
   * look like "nothing changed" forever (harmless) and a peer coming back look like a fresh round of
   * transitions (not harmless — it would re-buzz the phone about hour-old blocks).
   */
  readonly onPeerSnapshot?: (memberId: string, body: PeerSnapshotBody) => void;
  /** Called for a member the registry has dropped (`leave`/revocation/rotation) — see PeerNotifier.forget. */
  readonly onPeerGone?: (memberId: string) => void;
  /**
   * A member's own load sample, read off the answer this sweep just parsed (ADR 0084), with this
   * lead's receipt time (§10.2: a peer's clock is never trusted).
   *
   * Called only when the answer CARRIED a sample that parsed: an absent or malformed field is "not
   * reported" and calls nothing, so the lead keeps the last sample it had and its age says how old
   * it is. Optional, so a lead built without the machine watch sweeps exactly as before.
   */
  readonly onMachineStats?: (memberId: string, sample: MachineSample, at: number) => void;
  /**
   * A member's walky talky report, read off the answer this sweep just parsed (CREW_PROTOCOL §21):
   * the receipts it holds for messages from elsewhere that this lead has not acked, and the report's
   * cursor (null from a member before the ack). Called only when the answer carried at least one
   * receipt, so a member with nothing to say costs nothing. The receiver decides which of them it
   * believes (`bridge/walky/crew.ts` → `mergeReport`) and keeps the cursor for {@link walkyAck}.
   */
  readonly onWalkyReceipts?: (memberId: string, receipts: readonly WalkyReceipt[], cursor: string | null) => void;
  /**
   * The cursor this lead acks on its next snapshot dial of a member (§21, added 2026-10-18): sent
   * as `X-Crew-Walky-Ack`, read per dial. Absent, or null: no header, and the member keeps its report.
   */
  readonly walkyAck?: (memberId: string) => string | null;
  /**
   * The members whose snapshot answered on this sweep, after their answers are banked (§21, added
   * 2026-10-18): walky talky pushes a member's outcomes again from here. Never awaited.
   */
  readonly onWalkySwept?: (memberIds: readonly string[]) => void;
  /**
   * A member answered §18.10's named `lead_conflict`: **it follows somebody else now.**
   *
   * This is the fast path of §18.12's delivery — best-effort and time-boxed, because it only works
   * while this lead is still in that member's TLS anchor list, i.e. until that member's next restart.
   * The boot gate is the reliable path and this must never be built on instead of it.
   *
   * The warrant is handed over unverified: verifying it is the receiver's job and it verifies against
   * its OWN certificate (`deposed.ts`), so nothing in the sweep decides anything about trust.
   */
  readonly onLeadConflict?: (memberId: string, warrant: Warrant | null) => void;
  /**
   * Warrant distribution (§18). Absent ⇒ this lead distributes none, which is every lead that has
   * never named a deputy and every test that is not about warrants.
   */
  readonly warrant?: WarrantDistribution;
  /**
   * Pairing-registry distribution to the DEPUTY (RFC §6.5). Absent ⇒ this lead syncs none, which is
   * every lead that has never named a deputy and every test that is not about the standby door.
   */
  readonly pairing?: PairingDistribution;
  /**
   * The launcher-row copy to the DEPUTY (ADR 0127 point 5, §18.14). Absent ⇒ this lead sends none,
   * which is every lead that has never named a deputy and every test that is not about the copy.
   */
  readonly launchersCopy?: LaunchersCopyDistribution;
  /**
   * The §25 copies to the DEPUTY: the tricks this lead runs and its open Decisions. Absent ⇒ none, which
   * is every lead that has never named a deputy and every test that is not about them.
   */
  readonly carry?: readonly CarryDistribution[];
  readonly now?: () => number;
  /**
   * Where a `[crew]` line goes. Defaults to `console.log`, which is the bridge's journal.
   *
   * Injected for the reason `snapshot` is: a test asserts the sentence rather than the side effect,
   * and a suite that exercises a hundred sweeps stays silent. It changes nothing about the sweep —
   * every line below is emitted on a state CHANGE, so a member that keeps saying the same thing
   * costs one line ever, not one per tick.
   */
  readonly log?: (line: string) => void;
}

/**
 * The lead's half of RFC §6.5: keep the DEPUTY's copy of the paired-device registry current.
 *
 * **No second timer and no dial to decide.** The lead already knows when its own registry changed —
 * the store caches on mtime — so the decision is a digest comparison against what this process last
 * delivered, and only a genuine change costs a dial. It rides the sweep for the reason everything
 * else does (§10.1, §11).
 */
export interface PairingDistribution {
  /** The deputy this lead has designated, or `null`. Read through the store, never captured. */
  deputy(): string | null;
  /**
   * What would be sent right now, with a digest over the SENT projection. `null` ⇒ nothing to send
   * (no crew, or a registry this lead cannot read). An EMPTY device list is still something to send:
   * a revocation on the lead has to reach the deputy, or a door stays armed on a dead credential.
   */
  current(): { readonly sync: PairingSync; readonly digest: string } | null;
  /** Deliver it. Failure is a value here as everywhere else in the crew client. */
  push(link: CrewLink, sync: PairingSync): Promise<PeerOutcome<unknown>>;
  /**
   * What the last delivered sync came to: the labels the deputy refused on (§18.14), or `null` for
   * "it landed". Optional, and a lead that wires none simply reports none.
   *
   * Only the two *decided* outcomes are reported. A sync that could not be delivered at all says
   * nothing here on purpose: an unreachable deputy is already rendered as unreachable, and a
   * collision finding raised by silence would be a fact this lead never learned.
   */
  collision?(labels: readonly string[] | null): void;
}

/**
 * The lead's half of ADR 0127 point 5: keep the DEPUTY's copy of the crew's launcher rows current.
 *
 * The pairing sync's discipline, on the same sweep: the deputy reports the digest of the copy it holds
 * (`launchersDigest`), and the lead sends only when its own differs. One difference: a deputy that
 * predates the route answers 404, and the lead then stops sending to it until the next connect.
 */
export interface LaunchersCopyDistribution {
  /** The deputy this lead has designated, or `null`. Read through the store, never captured. */
  deputy(): string | null;
  /**
   * The rows a launch on this lead matches, as they would be sent, with their digest. `null` ⇒ nothing
   * to send (no crew, or rows this lead cannot read). An EMPTY list is still something to send: a row
   * removed on the lead has to go from the deputy's copy too.
   */
  current(): Promise<{ readonly rows: readonly CopiedRow[]; readonly digest: string } | null>;
  /** Deliver it. `no_route` is a deputy that predates the route (404). */
  push(link: CrewLink, rows: readonly CopiedRow[]): Promise<LaunchersCopyAnswer>;
}

/**
 * One §25 copy to the DEPUTY (CREW_PROTOCOL §25): the tricks this lead runs, or its open Decisions.
 *
 * The launchers copy's discipline, on the same sweep: the distribution reads the deputy's own report off
 * the snapshot answer and decides itself whether anything must go (`carry-sync.ts`). This class only
 * schedules it, one at a time and off the tick, and stops asking a deputy whose build has no route (404)
 * until it reconnects or names another release.
 */
export interface CarryDistribution {
  /** A word for the journal: `tricks copy`, `hill copy`. */
  readonly name: string;
  /** The deputy this lead has designated, or `null`. Read through the store, never captured. */
  deputy(): string | null;
  /** One sync, given the deputy's snapshot answer. `no_route` is a deputy before the routes. */
  sync(link: CrewLink, body: JsonValue): Promise<"idle" | "done" | "no_route" | "failed">;
}

/** What the sweep needs to state a release and hand out a turn (§20, M16/04). */
export interface FollowDistribution {
  /**
   * This lead's own settled release, or `null` while it may state nothing —
   * `bridge/crew/follow.ts`'s `leadReleaseHeader` over this process's own version and run
   * record. Read on every sweep rather than captured: a lead settles mid-life, and a value taken at
   * boot would keep a whole crew waiting for a restart.
   */
  readonly leadRelease: () => string | null;
  /**
   * This lead's release line, and its step when the release it states is where a rollback or a
   * switch back to Stable landed (`X-Crew-Lead-Line`, M60 spec 01). Sent only beside the release.
   * Optional: a caller that passes none sends no line, which every member reads as Stable.
   */
  readonly leadLine?: () => string | null;
  /**
   * This lead's own run record, resolved, or null. The queue reads it to tell a lead still taking
   * the release from one whose update rolled back and will never state the target (A1). Optional:
   * a caller that passes none leaves the queue to its wall clock and its run bound.
   */
  readonly leadRun?: () => Pick<UpdateRun, "state" | "runId" | "to" | "reason"> | null;
  /** The in-memory queue. Never persisted — a lead restart re-derives it and re-grants. */
  readonly turns: UpdateTurns;
  /** `enrolledAt` per member, the trust store's own ordering. Read through the store each sweep. */
  readonly enrolledAt: (memberId: string) => number;
}

/**
 * The two things the sweep needs in order to keep every member's warrant current, injected for the
 * reason `snapshot` and `hello` are: the decision logic must be exercisable without a socket or a
 * disk.
 */
export interface WarrantDistribution {
  /**
   * The warrant this lead currently issues, **re-signed first when the refresh interval has elapsed**
   * (RFC §4.5), with the deputy's certificate beside it. `null` when no deputy has been named.
   *
   * Awaited on the tick, and that is deliberate: it is a local read that writes at most once an hour,
   * never a dial, so it costs the poll's budget nothing. The dial is {@link WarrantDistribution.push}
   * and that one is never awaited.
   */
  current(now: number): Promise<WarrantPush | null>;
  /** Deliver it to one member. Failure is a value here as everywhere else in the crew client. */
  push(link: CrewLink, payload: WarrantPush): Promise<PeerOutcome<unknown>>;
  /**
   * Members this lead took over from that have **not yet been told** (RFC §7.1's partial success,
   * §9's reconciliation). Read through the store each sweep, never captured.
   *
   * They are the one class of member that is pushed to even when they did NOT answer the sweep — the
   * ordinary rule is "a member that said nothing is skipped", and the ordinary rule is right, but a
   * pending member has told us something already: it is behind, and the push IS how it finds out. It
   * is also the only way to reach a machine that still believes it leads, whose listener answers
   * nothing else this lead can authenticate to.
   */
  pending?(): ReadonlySet<string>;
  /** A pending member took the proof. Clears its flag, so this costs one round trip once, ever. */
  confirm?(memberId: string): Promise<void>;
}

/**
 * The lead runtime. Built only when this collie is in `lead` mode (≥1 enrolled peer, no lead of its
 * own — `bridge/crew/mode.ts`), so an instance with a trust store but nobody enrolled builds none and
 * keeps emitting a solo body: `servers` present ⇔ a crew with peers exists.
 */
export class CrewLead {
  private readonly memory = new Map<string, PeerMemory>();
  /**
   * What each member last said its own multiplexer can do (M22/03), for `/api/config?host=<member>`.
   *
   * Beside the peer memory rather than in the registry, for the memory's own reason: the registry
   * owns HEALTH, and this is the other kind of per-member fact, the last thing a member said about
   * itself. A member with no entry is a member that has published nothing, and that reads as **"use
   * the lead's answer"** — exactly the reading the phone gives every pane today.
   *
   * **REPLACED on every successful hello, never merged into.** A restart or an adapter change is a
   * whole new declaration, so folding the new answer into the old one could leave a key alive that
   * the member no longer answers for. A successful hello that carried NO block drops the entry, for
   * the same reason: the member's current answer is "nothing", and "nothing" means the lead's.
   */
  private readonly muxBlocks = new Map<string, MuxConfig>();
  /**
   * What each member said about its sessions on its last hello (M55), assigned like {@link muxBlocks}.
   * Present only for a member that runs a durable program; a member without an entry answers every
   * `&session=` with its block.
   */
  private readonly sessionCards = new Map<string, readonly SessionCard[]>();
  /** The Surface reader version each member sent on its last hello (M56 spec 09), assigned like {@link muxBlocks}. */
  private readonly surfaceVersions = new Map<string, number>();
  /** The client path's version each member sent on its last hello (M109 spec 04b), assigned like {@link surfaceVersions}. */
  private readonly clientForwards = new Map<string, number>();
  /** The `place` grammar each member sent on its last hello (M110), assigned like {@link surfaceVersions}. */
  private readonly launchPlaces = new Map<string, number>();
  private readonly suggestionVersions = new Map<string, number>();
  /** The file-mention number each member sent on its last hello (ADR 0203), assigned like {@link suggestionVersions}. */
  private readonly mentionVersions = new Map<string, number>();
  /** The seen route's number each member's last hello announced (ADR 0201). */
  private readonly paneSeens = new Map<string, number>();
  /** The order route's number each member's last hello announced (ADR 0202). */
  private readonly orders = new Map<string, number>();
  /** The relation contract's number each member's last hello announced (ADR 0204). */
  private readonly paneRelations = new Map<string, number>();
  /**
   * Members whose CURRENT link has already answered a hello, so their block is as fresh as the link.
   *
   * The sweep dials `snapshot`, not `hello`, so without this the lead would only ever learn a block
   * from the §10.4 verdict probe, which fires when a sweep times out. That is the wrong moment and
   * for most crews it is never. So a member that answers a sweep while this set does not hold it
   * earns ONE hello, off the tick and un-awaited, exactly as the verdict probe is (no new timer,
   * §10.1). Any failed dial forgets it, so a reconnect re-asks and a stale block is never served
   * past one.
   */
  private readonly muxAsked = new Set<string>();
  /**
   * The release each member's last sweep answer named, so a change between two sweeps can be seen.
   *
   * A member's hello is asked once per link ({@link muxAsked}), and a member that updates restarts so
   * fast that no sweep may fail in between. Its old hello then stayed the lead's whole answer: on
   * 2026-10-17 a lead restarted at 1.22.1 while its member still ran 1.21.3, the member followed 28 s
   * later, and the lead kept "no Surface reader" and refused every text to it until the lead itself
   * restarted. A changed version forgets the hello, so the same sweep asks once more, and a member
   * that rolled back is learned the same way.
   */
  private readonly sweptVersions = new Map<string, string>();
  /**
   * The state each member's last journal line named. A line is written when this string changes and
   * never otherwise, so the sweep's 1.5 s cadence cannot turn a down peer into a stream.
   */
  private readonly loggedState = new Map<string, string>();
  private readonly log: (line: string) => void;
  private readonly paneReads: MemberPaneReads;
  private readonly now: () => number;
  private sweeping = false;
  /** Members with a verdict probe in flight. At most one per member, ever — see {@link probe}. */
  private readonly probing = new Set<string>();
  /** Members with a warrant push in flight. At most one per member — see {@link pushWarrant}. */
  private readonly pushingWarrant = new Set<string>();
  /** At most one pairing sync in flight. **Nothing about what landed is remembered** — §18.14. */
  private pushingPairing = false;
  /** At most one launcher copy in flight. What landed is the deputy's own report, not a memory here. */
  private pushingCopy = false;
  /**
   * Deputies that answered the launcher copy with a 404: a build before the route. Nothing is sent to
   * them until the next connect, which is a failed sweep answer or a new version on one (ADR 0127).
   */
  private readonly copyRouteMissing = new Set<string>();
  /** §25: `<name>:<member>` of a copy whose route that deputy lacks, until it reconnects. */
  private readonly carryRouteMissing = new Set<string>();
  /** §25: the copies with a sync in flight, by name. One at a time each. */
  private readonly carrying = new Set<string>();
  /** Per member: when its backoff was last cleared by contact, and how many times running (M20/02). */
  private readonly contactResets = new Map<string, { at: number; count: number }>();
  /**
   * Per member: the dial this lead is currently waiting on. Bumped on EVERY re-dial (M22/05).
   *
   * ── THE FENCE, AND THE FAILURE IT PREVENTS ────────────────────────────────
   * The pattern already exists one level up: {@link CrewLead.sweep} reads `runAtStart` before the
   * dials, because a run that begins while dials are in flight has a roster this sweep never asked
   * about. A LINK deserves the same fence. Two calls about one member can be in flight at once — the
   * sweep's `snapshot` and the verdict `hello` of {@link CrewLead.probe}, which is deliberately not
   * awaited — so a slow answer from an older dial can land after a newer one and overwrite it. The
   * registry would then hold an older world, and the fold would report it as the current one: a peer
   * that is answering reads slow-linked, or a peer that has come back reads away.
   *
   * It is a COUNTER and not a timestamp, because two dials in the same millisecond are ordinary and a
   * clock cannot separate them. Named `dialGeneration` and never `generation`: the warrant already
   * owns that word (`registry.ts`, `warrant.ts`), and these two must never be read as the same thing.
   */
  private readonly dialGenerations = new Map<string, number>();
  /** Per member: when {@link staleDial} last wrote its line. See {@link STALE_DIAL_LOG_REPEAT_MS}. */
  private readonly staleLogged = new Map<string, number>();
  /**
   * Per member, per non-primary session: when a request last named it (issue 785). Written only by
   * {@link CrewLead.merge}, read by the sweep, and bounded by the sessions the member publishes.
   */
  private readonly topologyAsked = new Map<string, Map<string, number>>();
  /** Per member, per non-primary session: its own spaces and tabs, last good. See {@link SessionTopology}. */
  private readonly topologies = new Map<string, Map<string, SessionTopology>>();
  /** Per member: the sessions whose last topology fetch failed, so the journal gets one line per change. */
  private readonly topologyFailing = new Map<string, Set<string>>();

  constructor(private readonly deps: CrewLeadDeps) {
    this.now = deps.now ?? Date.now;
    this.log = deps.log ?? ((line) => console.log(line));
    this.paneReads = new MemberPaneReads((line) => this.log(line));
  }

  /**
   * Claim the next dial generation for a member, just before it is dialled. Every re-dial bumps.
   */
  private nextDialGeneration(memberId: string): number {
    const next = (this.dialGenerations.get(memberId) ?? 0) + 1;
    this.dialGenerations.set(memberId, next);
    return next;
  }

  /**
   * Whether a reply from `dialGeneration` has been overtaken — i.e. this member was re-dialled while
   * that call was in flight.
   *
   * **The drop is a VALUE, not an error.** Nothing throws, nothing empties a member's rows, and the
   * registry keeps exactly what the newer dial taught it. The line names both numbers, because the
   * gap between them is the fact worth reading in a journal.
   */
  private staleDial(memberId: string, dialGeneration: number, what: string): boolean {
    const current = this.dialGenerations.get(memberId) ?? 0;
    if (dialGeneration >= current) return false;
    // A patient hello overtaken by the next sweep is routine under host load, so the LINE is
    // rate-limited per member. The drop above it is not.
    const now = this.now();
    const last = this.staleLogged.get(memberId);
    if (last !== undefined && now - last < STALE_DIAL_LOG_REPEAT_MS) return true;
    this.staleLogged.set(memberId, now);
    this.log(`[crew] ${memberId}: dropped a stale ${what} reply, dial ${dialGeneration} of ${current}`);
    return true;
  }

  /**
   * One pass over every peer, concurrently (§10.1: "N peers must not add N round trips of latency"),
   * each bounded by the timeout budget baked into the client.
   *
   * Re-entrancy is refused rather than queued, mirroring `StateEngine.poll`'s own guard: against a
   * slow peer, back-to-back ticks would otherwise stack overlapping sweeps, and the freshest answer
   * is the only one that matters.
   *
   * Never throws. A throw here would surface inside the lead's poll tick, and §10.2's "unreachable is
   * a value, never an error" has to hold at the call site too, not just in the client.
   */
  async sweep(opts: { readonly freshPreflight?: boolean } = {}): Promise<void> {
    if (this.sweeping) return;
    this.sweeping = true;
    try {
      // A member dropped by `leave`/revocation/rotation stops existing rather than lingering as a
      // stale row — the registry's contract, and its body goes with it.
      for (const id of this.deps.registry.prune()) {
        this.memory.delete(id);
        // A member that left takes its declaration with it, so nothing can answer `?host=` for a
        // machine this lead no longer knows.
        this.muxBlocks.delete(id);
        this.sessionCards.delete(id);
        this.surfaceVersions.delete(id);
        this.clientForwards.delete(id);
        this.launchPlaces.delete(id);
        this.suggestionVersions.delete(id);
        this.mentionVersions.delete(id);
        this.paneSeens.delete(id);
        this.orders.delete(id);
        this.paneRelations.delete(id);
        this.sweptVersions.delete(id);
        this.muxAsked.delete(id);
        this.loggedState.delete(id);
        this.contactResets.delete(id);
        this.dialGenerations.delete(id);
        this.staleLogged.delete(id);
        this.topologyAsked.delete(id);
        this.topologies.delete(id);
        this.topologyFailing.delete(id);
        this.deps.onPeerGone?.(id);
      }

      // §20: what this lead may state, computed ONCE per sweep. The turn is per member — at most
      // one member holds it — so it is read inside the loop below. Read before `due`, because the
      // run's open legs are half of what makes a member due.
      const follow = this.deps.follow;
      const now = this.now();
      // The run this sweep is ABOUT, read before the dials. `due` is computed from it and cannot be
      // recomputed halfway: a run that begins while the dials are in flight (the operator's confirm,
      // or the boot-time gate) has a roster this sweep never asked about, and folding it would settle
      // that run on a list of members it has not looked at once. See the guard below the dials.
      const runAtStart = follow?.turns.current()?.runId ?? null;
      const due = this.deps.registry
        .links()
        .filter((l) => dueForProbe(this.memory.get(l.memberId), now, follow?.turns.hasOpenLeg(l.memberId) ?? false));
      // A QUIET SWEEP IS NOT A STILL ONE. Nobody is due, so nobody is dialled — but the fold and the
      // settle check still run, because a leg that has aged past the wall clock can end on the
      // evidence already in hand. Returning before them is what let the drill's run sit open with
      // every fact needed to close it already banked.
      if (due.length === 0) {
        this.foldTurns(follow, [], new Map());
        return;
      }

      const leadRelease = follow?.leadRelease() ?? null;
      const leadLine = leadRelease === null ? null : (follow?.leadLine?.() ?? null);
      // The dial each member is about to make, claimed BEFORE the call and carried beside the answer
      // — the link's `runAtStart`. See {@link CrewLead.dialGenerations}.
      const dialled = new Map(due.map((link) => [link.memberId, this.nextDialGeneration(link.memberId)]));
      // Issue 785: a non-primary session a phone is looking at gets its own spaces and tabs, dialled
      // BESIDE the member's own dial and awaited with it, so the member's share of the sweep still ends
      // within one call budget. Empty for a member with one session and for every unwatched one. The
      // member's own dial is issued FIRST, so on a cold link it is the one that takes the bootstrap
      // credit (§10.5) and the topology dial runs on the strict budget.
      const topologyAsks = new Map(due.map((link) => [link.memberId, this.topologyWanted(link.memberId, now)]));
      const outcomes = await sweepPeers(due, async (link) => {
        const [outcome] = await Promise.all([
          this.deps.snapshot(link, SWEEP_VIEW, opts.freshPreflight === true || this.verdictMissing(link.memberId, follow), {
            leadRelease,
            leadLine,
            turn: follow?.turns.turnFor(link.memberId) ?? null,
            walkyAck: this.deps.walkyAck?.(link.memberId) ?? null,
          }),
          this.fetchTopologies(link, topologyAsks.get(link.memberId) ?? []),
        ]);
        return outcome;
      });
      // Every member whose answer survived the fence. The dropped ones are removed from `outcomes`
      // too, so nothing downstream — the leg fold, the warrant push, the pairing sync — can reach an
      // answer this lead has already decided not to believe.
      const folded: CrewLink[] = [];
      for (const link of due) {
        const outcome = outcomes.get(link.memberId);
        if (outcome === undefined) continue;
        const memberId = link.memberId;
        // THE FENCE. A reply from a dial this lead has already re-made is dropped here, before the
        // registry, before `foldPeerMemory` and before the merge can see it.
        if (this.staleDial(memberId, dialled.get(memberId) ?? 0, "snapshot")) {
          outcomes.delete(memberId);
          continue;
        }
        folded.push(link);
        // §5/§19's version sibling, read off the very answer this sweep already has. An OBSERVATION
        // is passed only when one was actually carried: `parsePeerVersion` answering `null` means
        // this answer said nothing (a peer older than the amendment, or a body without the field),
        // and the registry's absent-observation branch then keeps what `hello` last taught it.
        // Erasing on silence would trade "never learned" for "unlearned once a sweep", which is worse.
        //
        // SAFETY: `value` is a peer's HTTP body after `res.json()` — a JsonValue by construction,
        // the same cast and the same reason as `foldPeerMemory`'s below.
        const seen = outcome.ok ? parsePeerVersion(outcome.value as JsonValue) : null;
        const recorded = this.deps.registry.record(memberId, outcome, seen === null ? undefined : { version: seen });
        // A sweep that died on its OWN clock has learned nothing about the machine (§10.4). Re-ask on
        // the patient budget, off this tick — never awaited, so the strict budget still bounds the
        // poll exactly as §10.1 requires. A refusal, a reset or a DNS failure is skipped: those are
        // answers from the world, and re-asking them slowly would only be slower.
        if (!outcome.ok && outcome.state === "unreachable" && outcome.timedOut === true) this.probe(link);
        // M22/03: the member answered, so the lead may ask it ONCE what its multiplexer can do. It
        // goes through the same seam the verdict probe uses, so it arms no timer (§10.1) and at most
        // one hello per member is ever in flight. Any other outcome forgets the answer instead, so
        // the next return re-asks rather than serving a block from before the link dropped.
        // A member that now names another release than its last sweep did has restarted on it, and
        // its hello may say something else (its reader version above all). Forget the old one, so the
        // line below asks once. The next sweep names the same release and asks nothing.
        if (seen !== null) this.noteSweptVersion(memberId, seen);
        if (outcome.ok) this.learnCapabilities(link);
        else this.muxAsked.delete(memberId);
        // A dropped link ends the connect a launcher copy's 404 was learned on: the next one asks again.
        if (!outcome.ok) this.copyRouteMissing.delete(memberId);
        if (!outcome.ok) this.forgetCarryRoutes(memberId);
        // §18.10: this member follows somebody else. Handed straight over — a lead that has been
        // deposed stops sweeping, so there is nothing here to back off or remember.
        if (!outcome.ok && outcome.state === "conflicted") {
          this.deps.onLeadConflict?.(memberId, outcome.warrant);
        }
        // §19: what that member says about its OWN checkout, banked beside its version. Only off a
        // successful answer, and never re-fetched on a read — the card composes from this bank, and
        // `status-wire.ts`'s purity argument is why (a surface the phone polls must not be able to
        // make the lead dial a member).
        if (outcome.ok) {
          // SAFETY: `value` is a peer's HTTP body after `res.json()` — a JsonValue by construction,
          // the same cast and the same reason as `foldPeerMemory`'s. `parsePeerPreflight` re-checks
          // every field, and anything half-formed reads as `null`, which is unknown and blocks.
          this.deps.registry.recordPreflight(memberId, parsePeerPreflight(outcome.value as JsonValue));
          // M76 spec 04: its multiplexer name and pane count, off the same answer and for the same reason.
          // SAFETY: the same cast and the same reason as the line above; `parsePeerStatus` re-checks
          // both fields and answers `null` for anything it cannot trust.
          this.deps.registry.recordStatus(memberId, parsePeerStatus(outcome.value as JsonValue));
          // ADR 0084: that member's own load, off the same answer, stamped on THIS lead's clock.
          // SAFETY: the same cast and the same reason as the line above; `parsePeerMachineStats`
          // re-checks every field and answers `null` for anything it cannot trust.
          const load = this.deps.onMachineStats === undefined ? null : parsePeerMachineStats(outcome.value as JsonValue);
          if (load !== null) this.deps.onMachineStats?.(memberId, load, this.now());
          // §21: that member's walky report, off the same answer. SAFETY: the same cast and reason.
          const walky = this.deps.onWalkyReceipts === undefined ? null : readWalkyReport(outcome.value as JsonValue, WALKY_REPORT_FIELD);
          if (walky !== null && walky.receipts.length > 0) this.deps.onWalkyReceipts?.(memberId, walky.receipts, walky.cursor);
        }
        const previous = this.memory.get(memberId);
        // ADR 0206: a member's port links are built from the host this lead dials for it, never from the member's text.
        const next = foldPeerMemory(previous, outcome, this.now(), linkHostOf(link.address));
        this.memory.set(memberId, next);
        // The question the reset counter exists to ask is now settled for this member: it answered a
        // real dial. Whatever it took to get here, the ladder starts from zero again (M20/02).
        if (outcome.ok) this.contactResets.delete(memberId);
        this.logVerdict(memberId, outcome, previous, next, recorded.health);
        // Identity, not equality: `parsePeerSnapshot` mints a fresh object on every success and the
        // fold RETAINS the old one on every failure, so `!==` is exactly "this poll produced a body".
        // An unchanged peer still yields a new object each poll — a diff of nothing, which is what
        // makes the notifier's dedupe cheap rather than a second cache to keep honest.
        if (next.body !== null && next.body !== previous?.body) {
          this.deps.onPeerSnapshot?.(memberId, next.body);
        }
      }
      // §21: every member that answered may take its walky outcomes now. Handed over, never awaited.
      this.deps.onWalkySwept?.(folded.filter((link) => outcomes.get(link.memberId)?.ok === true).map((link) => link.memberId));
      // §20's fold, after every member's answer is banked: who is behind, who is moving, who fell
      // back, and who has now missed three sweeps. A turn RELEASED here earns an immediate re-sweep
      // — the third of the three triggers — so the next member starts within one sweep of its turn
      // rather than within the periodic cadence.
      // A DIFFERENT run now, or none: everything above was banked for the old one. The registry
      // keeps what the peers said, which is true whatever run is live, and the fold is skipped —
      // the immediate re-sweep below asks the new run's own question, with its own `due`.
        if ((follow?.turns.current()?.runId ?? null) !== runAtStart) {
        this.resweep();
        return;
      }
      this.foldTurns(follow, folded, outcomes);

      // ── TWO INDEPENDENT DISTRIBUTIONS, TWO INDEPENDENT GUARDS ─────────────
      // They used to share this try, and a live drill showed what that costs: the warrant half awaits
      // a store write (the hourly refresh), so any failure there took the pairing half down with it
      // for every sweep thereafter — silently, since the outer catch logs one line about "the sweep".
      // Neither is the other's precondition, so neither may be the other's single point of failure.
      await this.guarded("warrant distribution", () => this.distributeWarrant(folded, outcomes));
      await this.guarded("pairing sync", async () => this.distributePairing(folded, outcomes));
      await this.guarded("launcher copy", async () => this.distributeLaunchersCopy(folded, outcomes));
      for (const distribution of this.deps.carry ?? []) {
        await this.guarded(distribution.name, async () => this.distributeCarry(distribution, folded, outcomes));
      }
    } catch (err) {
      // Defensive: nothing above is supposed to reject. If something does, the crew degrades to
      // "stale" rather than taking the lead's poll loop down with it.
      console.warn(`[crew] sweep failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      this.sweeping = false;
    }
  }

  /**
   * §20's fold, after every member's answer is banked: who is behind, who is moving, who fell back,
   * and who has now missed three sweeps.
   *
   * Called on EVERY sweep tick, including one where nobody was due — the leg fold, the wall clock
   * and the settle check are the run's only way to end, so a tick that skips them is a tick a frozen
   * run survives. A turn RELEASED here earns an immediate re-sweep, the third of the three triggers,
   * so the next member starts within one sweep of its turn rather than within the periodic cadence.
   */
  private foldTurns(
    follow: CrewLeadDeps["follow"],
    due: readonly CrewLink[],
    outcomes: ReadonlyMap<string, PeerOutcome<unknown>>,
  ): void {
    if (follow === undefined) return;
    const members = due.map((link): TurnMember => {
      const outcome = outcomes.get(link.memberId);
      const state = this.deps.registry.state(link.memberId);
      const turnMember: TurnMember = {
        memberId: link.memberId,
        enrolledAt: follow.enrolledAt(link.memberId),
        version: state.version,
        verdict: state.preflight?.verdict ?? null,
        answered: outcome?.ok === true,
        // SAFETY: `value` is a peer's HTTP body after `res.json()` — a JsonValue by
        // construction, the same cast and the same reason as `parsePeerPreflight`'s above.
        run: outcome?.ok === true ? parsePeerRun(outcome.value as JsonValue) : null,
      };
      // §19's field, banked with the rest of that member's own report. Assigned only when the
      // member named a kind: absent is what "this member named no kind" has to look like, and
      // absent counts as not packaged.
      const kind = state.preflight?.installKind;
      return kind === undefined ? turnMember : { ...turnMember, installKind: kind };
    });
    // What this lead states about itself gates every grant: a turn is handed out only while that is
    // the run's own target, so a member can never be sent to an intermediate release (§20).
    const lead = { release: follow.leadRelease(), run: follow.leadRun?.() ?? null };
    if (follow.turns.observe(members, this.now(), lead).released) this.resweep();
  }

  /**
   * Whether this dial must carry `X-Crew-Preflight: fresh` because the RUN is blocked without it.
   *
   * ── THE STALL THIS CLOSES (2026-09-20) ──────────────────────────────────────
   * {@link import("./follow.ts").UpdateTurns} hands a member the turn only on a green or amber
   * verdict, and unknown is refused. This lead banks that verdict from the member's snapshot body,
   * and the member serves whatever its own six-hourly cache happens to hold — so a lead that has just
   * RESTARTED, which is every lead that has just updated itself, holds nothing for anybody.
   *
   * Until now the only thing that re-read it was a phone on `GET /api/update/check`, which fires the
   * fresh sweep. On the 1.11.0 run the lead's own record reached `done` in six seconds, the phone
   * stopped asking there, and the member sat on `waiting` for two minutes twenty five seconds. It
   * then took the release in four. A run must not need a phone watching it to finish.
   *
   * So the run asks for itself, and only when it is actually stuck on the answer: an OPEN leg with no
   * banked verdict at all. A red or amber one is a real answer and is left alone. The cost is bounded
   * on the member's side, not here, by its own `PREFLIGHT_TTL_MS` gate, so a sweep at 1.5 s cannot
   * make a peer shell out to git more than once a minute.
   */
  private verdictMissing(memberId: string, follow: CrewLeadDeps["follow"]): boolean {
    if (follow === undefined) return false;
    if (!follow.turns.hasOpenLeg(memberId)) return false;
    return this.deps.registry.state(memberId).preflight === null;
  }

  /**
   * Name one member's verdict in the journal, **once per transition**.
   *
   * The 2026-09-07 drill is the whole argument: a run sat on the incompatible ladder for fifteen
   * minutes and the journal held not one line about it, so the cause had to be inferred from the
   * arithmetic. The key is the state the line named, so a member repeating itself writes nothing and
   * an advance of the backoff writes exactly one line.
   */
  private logVerdict(
    memberId: string,
    outcome: PeerOutcome<unknown>,
    previous: PeerMemory | undefined,
    next: PeerMemory,
    health: PeerHealth,
  ): void {
    // A miss the registry HELD (UNREACHABLE_AFTER_SWEEPS) is not a transition: the verdict is still
    // `reachable`, so it writes nothing and leaves the key alone. A blip and its recovery are then
    // silent, and a real outage still writes one pair, on its second miss and on its return.
    if (!outcome.ok && health === "reachable") return;
    // The runs count is part of the key: each step of the ladder is its own transition, and the
    // operator needs the step it reached, not just that it is on one.
    const key = outcome.ok
      ? "ok"
      : outcome.state === "incompatible"
        ? `incompatible:${next.incompatibleRuns}`
        : outcome.state;
    if (this.loggedState.get(memberId) === key) return;
    const first = this.loggedState.get(memberId) === undefined;
    this.loggedState.set(memberId, key);
    if (outcome.ok) {
      // A member's first answer is not a recovery, so it says nothing — the crew page already
      // renders a healthy peer, and a line per member per boot would be noise.
      if (first) return;
      const runs = previous?.incompatibleRuns ?? 0;
      this.log(
        runs > 0
          ? `[crew] ${memberId}: reachable again after ${runs} incompatible verdict(s)`
          : `[crew] ${memberId}: reachable again`,
      );
      return;
    }
    if (outcome.state === "incompatible") {
      const seconds = Math.round(incompatibleBackoffMs(next.incompatibleRuns) / 1000);
      this.log(`[crew] ${memberId}: incompatible (${outcome.reason}), next dial in ${seconds}s`);
      return;
    }
    this.log(`[crew] ${memberId}: ${outcome.state} (${outcome.reason})`);
  }

  /**
   * Bring every member that just answered up to the warrant this lead currently issues (§18, RFC §5).
   *
   * **NO NEW TIMER, and no new dial to decide.** The comparison rides the `snapshot` answer this
   * sweep already collected — two optional fields on a body that was fetched anyway — so a crew whose
   * members are current costs exactly nothing here. Only a member genuinely behind is dialled, which
   * makes this three things at once: the peer that was offline when the deputy was named, the peer
   * that has never heard of warrants, and every member once an hour when the signature is refreshed.
   *
   * A member that did NOT answer is skipped rather than pushed to blind: it has told us nothing about
   * what it holds, and a second dial into a dead link is a second failure per tick for no information.
   */
  /** Run one distribution so its failure is its own. Named, so the journal says WHICH half broke. */
  private async guarded(what: string, run: () => Promise<void>): Promise<void> {
    try {
      await run();
    } catch (err) {
      console.warn(`[crew] ${what} failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  private async distributeWarrant(due: readonly CrewLink[], outcomes: Map<string, PeerOutcome<unknown>>): Promise<void> {
    const distribution = this.deps.warrant;
    if (distribution === undefined) return;
    const payload = await distribution.current(this.now());
    if (payload === null) return;
    const pending = distribution.pending?.() ?? EMPTY_PENDING;
    for (const link of due) {
      const outcome = outcomes.get(link.memberId);
      if (outcome === undefined) continue;
      if (!outcome.ok) {
        // RFC §9: a member that has not yet been told the crown moved is pushed to BLIND, because
        // being told is the whole point and because the machine most likely to be in this state — a
        // lead that was deposed while it was down — cannot answer a snapshot to this collie at all.
        if (pending.has(link.memberId)) this.pushWarrant(distribution, link, payload, true);
        continue;
      }
      // SAFETY: `value` is a peer's HTTP body after `res.json()` — a JsonValue by construction, the
      // same cast and the same reason as `foldPeerMemory`'s. `parseWarrantReport` re-checks both
      // fields, and an absent or half-formed pair reads as "unknown", which pushes.
      const reported = parseWarrantReport(outcome.value as JsonValue);
      const reconcile = pending.has(link.memberId);
      // A pending member that ALREADY reports this generation has been told — by its own boot gate,
      // by a `lead_conflict` it answered, or by the commit round of the takeover itself. Pushing the
      // proof again would be refused as `foreign` (its lead is this collie now, and the warrant was
      // signed by the previous one), so the flag would never clear and the dial would repeat every
      // sweep forever. Reading the answer that is already in hand is the whole of §9's "and never
      // again".
      if (reconcile && reported !== null && reported.generation >= payload.warrant.generation) {
        void distribution.confirm?.(link.memberId);
        continue;
      }
      if (!reconcile && !warrantPushNeeded(payload.warrant, reported)) continue;
      this.pushWarrant(distribution, link, payload, reconcile);
    }
  }

  /**
   * Keep the deputy's copy of the paired-device registry current (RFC §6.5).
   *
   * **To the deputy and to nobody else**, and only when what would be sent differs from what this
   * process last delivered. Off the tick and never awaited, exactly as the warrant push is, so a
   * sweep still costs one strict budget (§10.1).
   */
  private distributePairing(due: readonly CrewLink[], outcomes: Map<string, PeerOutcome<unknown>>): void {
    const distribution = this.deps.pairing;
    if (distribution === undefined || this.pushingPairing) return;
    const deputy = distribution.deputy();
    if (deputy === null) return;
    const link = due.find((l) => l.memberId === deputy);
    const outcome = outcomes.get(deputy);
    if (link === undefined || outcome === undefined || !outcome.ok) return;
    const payload = distribution.current();
    if (payload === null) return;
    // THE DEPUTY'S OWN ANSWER decides this, not something this process remembers (§18.14).
    // SAFETY: `value` is that member's HTTP body after `res.json()` — a JsonValue by construction, the
    // same cast and the same reason as `foldPeerMemory`'s. `parsePairingReport` re-checks it, and
    // anything that is not a digest reads as "nothing synced", which pushes.
    const reported = parsePairingReport(outcome.value as JsonValue);
    // §18.14's finding, read off the SAME answer and on EVERY sweep — never off the push, which only
    // happens when the two copies differ. That is what makes it visible while true and gone when
    // fixed; carrying it on the push made it flicker for one sweep and then vanish.
    // SAFETY: `value` is that member's HTTP body after `res.json()` — a JsonValue by construction,
    // the same cast and the same reason as `parsePairingReport`'s above; `parseCollisionReport`
    // re-checks every element before any of it reaches a surface.
    distribution.collision?.(parseCollisionReport(outcome.value as JsonValue));
    if (!pairingPushNeeded(payload.digest, reported)) return;
    this.pushingPairing = true;
    void (async () => {
      try {
        const pushed = await distribution.push(link, payload.sync);
        // Nothing is remembered here on purpose — the next sweep re-reads the deputy's own report, so
        // a push that half-landed, a process that restarted and a registry that changed underneath all
        // converge without this class holding an opinion. A refused sync (a label collision, RFC §16
        // decision 6) is simply re-offered, which is what makes the operator's rename take effect
        // without a restart.
        if (!pushed.ok && pushed.state === "refused" && pushed.code === PAIRING_LABEL_COLLISION) {
          // A PRE-AMENDMENT deputy, which REFUSED the sync outright instead of applying it and
          // reporting. Read so the operator still sees the finding — but that build's copy is frozen
          // until it is updated, and a frozen copy is a revoked credential still live at its door.
          // This lead cannot close that from here; naming it is all it can do.
          distribution.collision?.(pushed.labels ?? []);
        }
      } catch (err) {
        console.warn(`[crew] pairing sync failed: ${err instanceof Error ? err.message : String(err)}`);
      } finally {
        this.pushingPairing = false;
      }
    })();
  }

  /**
   * Keep the deputy's copy of the crew's launcher rows current (ADR 0127 point 5, §18.14).
   *
   * To the deputy and to nobody else, and only when the deputy's own report differs from what this lead
   * would send. Off the tick and never awaited, as the pairing sync is: reading the rows may touch the
   * disk, and a sweep still costs one strict budget (§10.1).
   */
  private distributeLaunchersCopy(due: readonly CrewLink[], outcomes: Map<string, PeerOutcome<unknown>>): void {
    const distribution = this.deps.launchersCopy;
    if (distribution === undefined || this.pushingCopy) return;
    const deputy = distribution.deputy();
    if (deputy === null || this.copyRouteMissing.has(deputy)) return;
    const link = due.find((l) => l.memberId === deputy);
    const outcome = outcomes.get(deputy);
    if (link === undefined || outcome === undefined || !outcome.ok) return;
    // SAFETY: `value` is that member's HTTP body after `res.json()`, a JsonValue by construction, the
    // same cast and the same reason as `parsePairingReport`'s; `parseCopyReport` re-checks it.
    const reported = parseCopyReport(outcome.value as JsonValue);
    this.pushingCopy = true;
    void (async () => {
      try {
        const payload = await distribution.current();
        if (payload === null || !copyPushNeeded(payload.digest, reported)) return;
        const answer = await distribution.push(link, payload.rows);
        if (answer !== "no_route") return;
        this.copyRouteMissing.add(deputy);
        this.log(`[crew] ${deputy}: keeps no copy of the launcher rows (an older Collie), not sent again until it reconnects`);
      } catch (err) {
        console.warn(`[crew] launcher copy failed: ${err instanceof Error ? err.message : String(err)}`);
      } finally {
        this.pushingCopy = false;
      }
    })();
  }

  /** Forget every §25 404 learned from `memberId`: a new connect or a new build asks again. */
  private forgetCarryRoutes(memberId: string): void {
    for (const key of this.carryRouteMissing) if (key.endsWith(`:${memberId}`)) this.carryRouteMissing.delete(key);
  }

  /**
   * Keep one §25 copy on the deputy current (CREW_PROTOCOL §25). To the deputy and to nobody else, off
   * the tick and never awaited, one sync in flight per copy. Whether anything is sent is the
   * distribution's own decision, read off the deputy's report in this very answer.
   */
  private distributeCarry(distribution: CarryDistribution, due: readonly CrewLink[], outcomes: Map<string, PeerOutcome<unknown>>): void {
    if (this.carrying.has(distribution.name)) return;
    const deputy = distribution.deputy();
    if (deputy === null || this.carryRouteMissing.has(`${distribution.name}:${deputy}`)) return;
    const link = due.find((l) => l.memberId === deputy);
    const outcome = outcomes.get(deputy);
    if (link === undefined || outcome === undefined || !outcome.ok) return;
    this.carrying.add(distribution.name);
    void (async () => {
      try {
        // SAFETY: `value` is that member's HTTP body after `res.json()`, a JsonValue by construction, the
        // same cast and the same reason as `parsePairingReport`'s; the distribution re-checks every field.
        const answer = await distribution.sync(link, outcome.value as JsonValue);
        if (answer !== "no_route") return;
        this.carryRouteMissing.add(`${distribution.name}:${deputy}`);
        this.log(`[crew] ${deputy}: keeps no ${distribution.name} (an older Collie), so it cannot resume them after a takeover; not sent again until it reconnects`);
      } catch (err) {
        console.warn(`[crew] ${distribution.name} failed: ${err instanceof Error ? err.message : String(err)}`);
      } finally {
        this.carrying.delete(distribution.name);
      }
    })();
  }

  /**
   * Deliver one warrant, off the tick and never awaited — the same discipline {@link probe} follows,
   * for the same reason: a sweep must cost one strict budget no matter what else it decided to do.
   *
   * At most one push per member is in flight. A push that lands after the member has been pruned is
   * simply a failed dial; nothing here writes to this lead's store, so a `leave` mid-flight cannot be
   * undone by it.
   */
  private pushWarrant(
    distribution: WarrantDistribution,
    link: CrewLink,
    payload: WarrantPush,
    reconcile = false,
  ): void {
    if (this.pushingWarrant.has(link.memberId)) return;
    this.pushingWarrant.add(link.memberId);
    void this.runWarrantPush(distribution, link, payload, reconcile);
  }

  /** The push's body. Separate so {@link pushWarrant} can start it without awaiting it. */
  private async runWarrantPush(
    distribution: WarrantDistribution,
    link: CrewLink,
    payload: WarrantPush,
    reconcile: boolean,
  ): Promise<void> {
    try {
      const outcome = await distribution.push(link, payload);
      // The member took the proof: it either re-pinned to this collie or deposed itself to a peer of
      // it, and either way it never needs telling again. Clearing the flag is what makes §9's "one
      // extra round trip, once per member, and never again" true rather than aspirational.
      if (reconcile && outcome.ok) await distribution.confirm?.(link.memberId);
    } catch (err) {
      // Defensive, exactly as `sweep` and `probe` are: failure is a value everywhere in the crew
      // client, so a throw here is a bug in an injected transport — and it must not become an
      // unhandled rejection that takes the bridge down.
      console.warn(`[crew] warrant push failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      this.pushingWarrant.delete(link.memberId);
    }
  }

  /**
   * Ask one member the verdict question, patiently, off the poll's hot path (§10.4).
   *
   * **Not a second timer** (§10.1, §11): nothing here arms a clock. The probe is started by a sweep
   * that just timed out and is never awaited by it, so a tick still costs one strict budget. At most
   * one probe per member is in flight — the patient budget outlasts several polls, and stacking one
   * probe per tick would turn a slow peer into a fan-out of dials at exactly the wrong moment.
   *
   * A probe that lands after the member has been pruned is dropped: a `leave` mid-flight must not
   * resurrect a row the registry has already forgotten.
   */
  private probe(link: CrewLink): void {
    const hello = this.deps.hello;
    if (hello === undefined || this.probing.has(link.memberId)) return;
    this.probing.add(link.memberId);
    void this.runProbe(hello, link);
  }

  /** The probe's body. Separate so {@link probe} can start it without awaiting it. */
  private async runProbe(
    hello: NonNullable<CrewLeadDeps["hello"]>,
    link: CrewLink,
  ): Promise<void> {
    // The probe is a DIAL, so it takes a generation like any other. It is also the reply most likely
    // to be overtaken: it runs on the patient budget, off the tick and un-awaited, so the next sweep
    // can easily answer first.
    const dialGeneration = this.nextDialGeneration(link.memberId);
    try {
      const outcome = await hello(link);
      if (this.staleDial(link.memberId, dialGeneration, "hello")) return;
      if (this.deps.registry.links().some((l) => l.memberId === link.memberId)) {
        this.deps.registry.recordProbe(link.memberId, outcome, { version: outcome.ok ? outcome.value.version : null });
        // A probe that ANSWERED is the same evidence an inbound dial is: this machine is reachable,
        // whatever the ladder says (M20/02). It goes through the same seam, so it obeys the same two
        // floors, and it dials nothing of its own — the next sweep tick does.
        if (outcome.ok) this.noteAdmittedContact(link.memberId);
        // M22/03: ASSIGNED, never merged. Whatever this hello said about that member's multiplexer
        // is now the whole answer for it, and a hello that said nothing drops the entry — which
        // reads as "use the lead's", not as "every capability present". See {@link muxBlocks}.
        if (outcome.ok) this.setCapabilities(link.memberId, outcome.value.mux ?? null, outcome.value.sessions ?? null);
        // M56 spec 09: ASSIGNED too. A member that stops sending the field has no reader version here.
        if (outcome.ok) this.setSurfaceVersion(link.memberId, outcome.value.surfaceVersion ?? null);
        // M109 spec 04b: ASSIGNED too. A member that stops sending it takes no client token's write any more.
        if (outcome.ok) this.setClientForward(link.memberId, outcome.value.clientForward ?? null);
        // M110: ASSIGNED too. A member that stops sending it takes no launch with `place` any more.
        if (outcome.ok) this.setLaunchPlace(link.memberId, outcome.value.launchPlace ?? null);
        // ADR 0200: ASSIGNED too. A member that stops sending it has no suggested prompts for the phone.
        if (outcome.ok) this.setSuggestionsVersion(link.memberId, outcome.value.suggestions ?? null);
        // ADR 0203: ASSIGNED too. A member that stops sending it offers no files for its panes.
        if (outcome.ok) this.setMentionVersion(link.memberId, outcome.value.mention ?? null);
        // ADR 0201: ASSIGNED too. A member that stops sending it has no seen route for a phone to offer.
        if (outcome.ok) this.setPaneSeen(link.memberId, outcome.value.paneSeen ?? null);
        // ADR 0202: ASSIGNED too. A member that stops sending it takes no move any more.
        if (outcome.ok) this.setOrder(link.memberId, outcome.value.order ?? null);
        // ADR 0204: ASSIGNED too. A member that stops sending it answers flat rows.
        if (outcome.ok) this.setPaneRelation(link.memberId, outcome.value.paneRelation ?? null);
      }
    } catch (err) {
      // Defensive, exactly as `sweep` is: failure is a value everywhere in the crew client, so a
      // throw here is a bug in an injected transport — and it must not become an unhandled rejection
      // that takes the bridge down.
      console.warn(`[crew] probe failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      this.probing.delete(link.memberId);
    }
  }

  /**
   * Ask a member what its multiplexer can do, at most once per link (M22/03). See {@link muxAsked}.
   */
  private learnCapabilities(link: CrewLink): void {
    if (this.muxAsked.has(link.memberId)) return;
    this.probe(link);
  }

  /** Bank the release one sweep answer named, and forget the member's hello when it changed. See {@link sweptVersions}. */
  private noteSweptVersion(memberId: string, version: string): void {
    const before = this.sweptVersions.get(memberId);
    this.sweptVersions.set(memberId, version);
    if (before === undefined || before === version) return;
    this.muxAsked.delete(memberId);
    // A new build may have the launcher-copy route a 404 said it lacked (ADR 0127 point 5).
    this.copyRouteMissing.delete(memberId);
    this.forgetCarryRoutes(memberId);
    this.log(`[crew] ${memberId}: now runs ${version} (was ${before}), asking its hello again`);
  }

  /** Record the Surface reader version one hello carried, or drop the entry when it carried none. */
  private setSurfaceVersion(memberId: string, version: number | null): void {
    if (version === null) this.surfaceVersions.delete(memberId);
    else this.surfaceVersions.set(memberId, version);
  }

  /** Record the client path's version one hello carried, or drop the entry when it carried none. */
  private setClientForward(memberId: string, version: number | null): void {
    if (version === null) this.clientForwards.delete(memberId);
    else this.clientForwards.set(memberId, version);
  }

  /**
   * Whether this member's current link has answered a hello (M110 round 2). {@link muxAsked} holds exactly
   * that: a successful hello adds the member, and any failed dial forgets it. It dials nobody.
   */
  helloAnswered(memberId: string): boolean {
    return this.muxAsked.has(memberId);
  }

  /** Record the placement grammar one hello carried, or drop the entry when it carried none. */
  private setLaunchPlace(memberId: string, version: number | null): void {
    if (version === null) this.launchPlaces.delete(memberId);
    else this.launchPlaces.set(memberId, version);
  }

  /** Record the suggested-prompts number one hello carried, or drop the entry when it carried none. */
  private setSuggestionsVersion(memberId: string, version: number | null): void {
    if (version === null) this.suggestionVersions.delete(memberId);
    else this.suggestionVersions.set(memberId, version);
  }

  /** The suggested-prompts number a member's last hello announced (ADR 0200), or `null`. It dials nobody. */
  suggestionsFor(memberId: string): number | null {
    return this.suggestionVersions.get(memberId) ?? null;
  }

  /** Record the file-mention number one hello carried, or drop the entry when it carried none. */
  private setMentionVersion(memberId: string, version: number | null): void {
    if (version === null) this.mentionVersions.delete(memberId);
    else this.mentionVersions.set(memberId, version);
  }

  /** The file-mention number a member's last hello announced (ADR 0203), or `null`. It dials nobody. */
  mentionFor(memberId: string): number | null {
    return this.mentionVersions.get(memberId) ?? null;
  }

  /**
   * The `place` grammar a member's last hello announced (M110), or `null` for an older build or a member this
   * lead has not managed a hello with yet. It dials nobody: `/api/config?host=` reads it on every page load.
   */
  launchPlaceFor(memberId: string): number | null {
    return this.launchPlaces.get(memberId) ?? null;
  }

  /** Record the seen route's number one hello carried, or drop the entry when it carried none. */
  private setPaneSeen(memberId: string, version: number | null): void {
    if (version === null) this.paneSeens.delete(memberId);
    else this.paneSeens.set(memberId, version);
  }

  /** The seen route's number a member's last hello announced (ADR 0201), or `null` for an older build. It dials nobody. */
  paneSeenFor(memberId: string): number | null {
    return this.paneSeens.get(memberId) ?? null;
  }

  /** Record the order route's number one hello carried, or drop the entry when it carried none. */
  private setOrder(memberId: string, version: number | null): void {
    if (version === null) this.orders.delete(memberId);
    else this.orders.set(memberId, version);
  }

  /** The order route's number a member's last hello announced (ADR 0202), or `null` for an older build. It dials nobody. */
  orderFor(memberId: string): number | null {
    return this.orders.get(memberId) ?? null;
  }

  /** Record the relation contract's number one hello carried, or drop the entry when it carried none. */
  private setPaneRelation(memberId: string, version: number | null): void {
    if (version === null) this.paneRelations.delete(memberId);
    else this.paneRelations.set(memberId, version);
  }

  /** The relation contract's number a member's last hello announced (ADR 0204), or `null` for an older build. It dials nobody. */
  paneRelationFor(memberId: string): number | null {
    return this.paneRelations.get(memberId) ?? null;
  }

  /** Whether a member's last hello announced the client path this build sends (M109 spec 04b). It dials nobody. */
  takesClientForward(memberId: string): boolean {
    return (this.clientForwards.get(memberId) ?? 0) >= CLIENT_FORWARD_WRITES;
  }

  /** Whether a member's last hello announced client path version 2, a program's message (M109 spec 04). It dials nobody. */
  takesClientMessage(memberId: string): boolean {
    return (this.clientForwards.get(memberId) ?? 0) >= CLIENT_FORWARD_MESSAGE;
  }

  /** The Surface reader version a member sent on its last hello, or `null` (M56 spec 09). It dials nobody. */
  surfaceVersionFor(memberId: string): number | null {
    return this.surfaceVersions.get(memberId) ?? null;
  }

  /** Record one hello's whole answer about a member's multiplexer. See {@link muxBlocks}. */
  private setCapabilities(memberId: string, block: MuxConfig | null, cards: readonly SessionCard[] | null = null): void {
    this.muxAsked.add(memberId);
    if (block === null) this.muxBlocks.delete(memberId);
    else this.muxBlocks.set(memberId, block);
    if (cards === null) this.sessionCards.delete(memberId);
    else this.sessionCards.set(memberId, cards);
  }

  /**
   * One member session's block, built from the card that member sent (M55), or `null` when it sent no
   * card by that name. The route then answers with the member's block, which is its primary's. A card
   * carries the capability answers and the multiplexer's name; the key spellings and the notes are the
   * member block's when the card's multiplexer is the block's own, and empty otherwise.
   */
  sessionMuxFor(memberId: string, session: string): MuxConfig | null {
    const card = this.sessionCards.get(memberId)?.find((c) => c.name === session);
    if (card === undefined) return null;
    const block = this.muxBlocks.get(memberId);
    const same = block !== undefined && block.name === card.mux;
    // SAFETY: `caps` was read key by key as booleans (peer-client.ts `parseSessionCards`), and the
    // nominal key type is the capability names THIS build knows, for the reason `parseMuxReport` keeps
    // a newer member's extra key.
    const capabilities = { ...card.caps } as MuxConfig["capabilities"];
    return { name: card.mux, capabilities, unsupportedKeys: same ? [...block.unsupportedKeys] : [], notes: same ? { ...block.notes } : {} };
  }

  /** The block that answers for one member session: its card when it sent one by that name, else its block. */
  private memberMuxOf(memberId: string, session: string | null): MuxConfig | null {
    return (session === null ? null : this.sessionMuxFor(memberId, session)) ?? this.muxFor(memberId);
  }

  /**
   * What one member said its multiplexer can do, or `null` when it has said nothing (M22/03).
   *
   * `null` is the answer for a member that publishes no block, for one this lead has not managed a
   * hello with yet, and for a member id nobody holds. The `/api/config` route reads all three the
   * same way and answers with the LEAD's own block, which is byte for byte the reading the phone
   * gives every pane today. It dials nobody, for the reason {@link CrewLead.updateRows} does not: a
   * surface the phone polls must not be able to make the lead reach a machine.
   */
  muxFor(memberId: string): MuxConfig | null {
    return this.muxBlocks.get(memberId) ?? null;
  }

  /**
   * `(host, session)` resolution for the routes, delegated verbatim to the registry (M4/03) — this
   * class adds nothing, so there is one implementation of "which machine is `?h=` naming" and the
   * rule that a host is only ever a registry key lives in exactly one file.
   */
  resolve(host: HostSelector, session?: string): HostResolution | undefined {
    return this.deps.registry.resolve(host, session);
  }

  /**
   * Forward one session-scoped request to the peer that owns it and answer with what the peer said
   * (§5, §9.1, §10.3). Delegates wholesale to {@link forwardToPeer}, which is pure but for this
   * transport — the class contributes the link and nothing else, so the forwarding rules have one
   * home and it is not a runtime object.
   */
  forward(
    req: Request,
    url: URL,
    resolved: { readonly link: CrewLink; readonly state: PeerState },
    opts: {
      readonly audit?: ForwardDeps["audit"];
      readonly device?: string | null;
      readonly mask?: ForwardDeps["mask"];
      readonly leadRow?: ForwardDeps["leadRow"];
      readonly client?: ForwardDeps["client"];
    } = {},
  ): Promise<Response> {
    return forwardToPeer(req, url, {
      link: resolved.link,
      state: resolved.state,
      transport: this.deps.proxy,
      // What this member's last hello said about its Surface reader: `null` for an older build, which
      // makes the forward refuse a text reply instead of letting that build type it blind.
      surfaceVersion: this.surfaceVersionFor(resolved.link.memberId),
      // Whether this member's last hello announced the client path: without it a client token's write is refused.
      clientForward: this.takesClientForward(resolved.link.memberId),
      // Whether it announced version 2: without it a program's message is refused before any dial (M109 spec 04).
      clientMessage: this.takesClientMessage(resolved.link.memberId),
      // M110: the `place` grammar it reads (`null` for an older build) and what it said its multiplexer can do,
      // for the session the request names, so a launch with `place` it cannot read is refused before any dial.
      launchPlace: this.launchPlaceFor(resolved.link.memberId),
      // ADR 0202: the order route's number it reads (`null` for an older build), so a move it cannot take is
      // refused before any dial.
      order: this.orderFor(resolved.link.memberId),
      // ADR 0205: the relation contract's number it reads (`null` for an older build), so a person's parent choice
      // it cannot keep is refused before any dial.
      paneRelation: this.paneRelationFor(resolved.link.memberId),
      memberMux: this.memberMuxOf(resolved.link.memberId, url.searchParams.get("session")),
      // Whether its current link has answered a hello yet: no answer is "try again", never "too old".
      helloAnswered: this.helloAnswered(resolved.link.memberId),
      // This lead's own cap, for §13's refuse-before-forward. The peer enforces its own on arrival.
      maxUploadBytes: this.deps.maxUploadBytes,
      // Every landed forward refreshes this member's receipt, so a watched peer's freshness tracks
      // the phone's cadence rather than the sweep's idle one. The registry owns the rules (successes
      // only, reachable members only, monotone) — this class just supplies the member id.
      onExchange: (receivedAt) => void this.deps.registry.recordExchange(resolved.link.memberId, receivedAt),
      // A member pane the lead could not read for the phone leaves a line, once while it keeps failing.
      paneReads: this.paneReads,
      ...opts,
    });
  }

  /** What {@link mergeSnapshot} consumes: registry health + this class's last-good bodies. */
  contributions(): PeerContribution[] {
    return this.deps.registry.list().map((state) => ({
      state,
      // The member id IS the operator's label, slugified at `join` (§8.2) — the trust store keeps no
      // separate display name, so inventing one here would be inventing a second identity.
      name: state.memberId,
      body: this.memory.get(state.memberId)?.body ?? null,
    }));
  }

  /**
   * Every member's update row, composed from what the sweep BANKED and from nothing else (§19).
   *
   * The card's `crew` array. It dials nobody — the same guarantee `crewStatusBody` makes and for the
   * same reason: a surface the phone polls must not be able to make the lead reach a machine.
   */
  /**
   * Every peer's LEG of the run this lead is driving (§20, M16/04), from what the sweep banked.
   *
   * Empty when no run is being driven, which is every ordinary minute of a crew's life. It dials
   * nobody, for the reason {@link CrewLead.updateRows} does not.
   */
  updatePeers(): PeerLeg[] {
    return this.deps.follow?.turns.peerLegs() ?? [];
  }

  /** The run those legs describe, live or over, or null. The composer checks it before it attaches. */
  updateLegsRun(): string | null {
    return this.deps.follow?.turns.legsRun() ?? null;
  }

  /**
   * The version those legs' run levels the members to, live or over, or null. The composer sends it
   * beside legs that ride the status, so the phone can tell a peers-only run (target = this lead's
   * own version) from a full run whose own record has not landed yet. It dials nobody.
   */
  updateLegsTo(): string | null {
    return this.deps.follow?.turns.legsTo() ?? null;
  }

  /**
   * When the run this lead drove last reached a terminal state on every leg, or null while one is
   * still open (M20/01).
   *
   * The band and the Updates card both read this one value, so neither can claim the crew is moving
   * after the other has gone quiet. It dials nobody.
   */
  updateSettledAt(): number | null {
    return this.deps.follow?.turns.settledAt() ?? null;
  }

  /**
   * Whether the crew run this lead drives is still open, which refuses a second confirm (A5). It
   * dials nobody.
   */
  updateRunOpen(): boolean {
    return this.deps.follow?.turns.open(this.now()) ?? false;
  }

  /**
   * An admitted peer reached this lead, so the backoff this lead is holding against it is stale
   * (M20/02). Mark it due now and return.
   *
   * **This never dials.** It writes `probeAfter = 0` and the next sweep tick, 1.5 s away, does the
   * dial — which keeps one dialler in this process and keeps `this.probing` meaningful. A handler
   * that dialled would let an inbound request make this lead reach a machine, which is the thing
   * `updateRows` and `updatePeers` are careful never to allow either.
   *
   * **Admitted is the caller's word and it is granted by POSITION**, exactly as the peer-check
   * exemption is (`bridge/server.ts`): the one caller sits in `bridge/crew/router.ts` after
   * `admitCrewRequest` has passed both factors, the pin and the secret, and after the deputy is
   * refused. No browser route can reach it, because no browser route is on that side of the check.
   *
   * Two floors bound it, {@link CONTACT_RESET_FLOOR_MS} and {@link MAX_CONTACT_RESETS}.
   */
  noteAdmittedContact(memberId: string): void {
    // A caller this lead does not lead is not a member whose schedule this owns.
    if (!this.deps.registry.links().some((l) => l.memberId === memberId)) return;
    const memory = this.memory.get(memberId);
    // No entry is already due, and a zero `probeAfter` is already due. Neither spends a reset: the
    // counter must count resets that actually changed something, or an ordinary healthy peer's
    // traffic would exhaust its own allowance and take the shortcut away when it finally needed it.
    if (memory === undefined || memory.probeAfter === 0) return;
    const now = this.now();
    const seen = this.contactResets.get(memberId);
    if (seen !== undefined) {
      if (now - seen.at < CONTACT_RESET_FLOOR_MS) return;
      if (seen.count >= MAX_CONTACT_RESETS) return;
    }
    const cleared = clearPeerBackoff(memory);
    if (cleared === undefined) return;
    this.memory.set(memberId, cleared);
    this.contactResets.set(memberId, { at: now, count: (seen?.count ?? 0) + 1 });
  }

  /**
   * One immediate sweep, off this tick.
   *
   * **Not a timer** (§10.1, §11): a microtask, fired at most once per turn release, so the member
   * next in line starts within one sweep of its turn instead of waiting out the idle cadence. The
   * re-entrancy guard in {@link CrewLead.sweep} is what keeps it from stacking.
   */
  resweep(): void {
    queueMicrotask(() => void this.sweep());
  }

  updateRows(): CrewUpdateRow[] {
    return crewUpdateRows(
      // `health` rides along so `mergedUpdateVerdict` can tell an ABSENT member from a merely
      // uninspected one: the bank is in memory, so after any restart every member is `unknown`, and
      // only the health says which of them the lead simply cannot reach (ADR 0050).
      this.contributions().map((c) => ({
        name: c.name,
        version: c.state.version,
        preflight: c.state.preflight,
        health: c.state.health,
      })),
    );
  }

  /** This lead's id and label, plus the multiplexer it drives and its host name when it names them. */
  private selfWithMux(): MergeContext["self"] {
    const mux = this.deps.selfMux?.() ?? null;
    const host = this.deps.selfHost?.() ?? null;
    const withMux = mux === null || mux === "" ? this.deps.self : { ...this.deps.self, mux };
    return host === null || host === "" ? withMux : { ...withMux, host };
  }

  /**
   * Fold the lead's own body into the merged one. The only re-serialisation on a crew link (§9.2).
   *
   * `plan` is the request's own "how much of which machine" (M22/06), and it is REQUIRED rather than
   * defaulted: every cached body here is a widened one, so a caller that could forget the plan would
   * be a caller that hands the phone every session of every member. The narrowing is one function,
   * `narrowPeerBody`, and this is its only call site — the merge narrows, nothing else does.
   */
  merge(local: SnapshotResponse, plan: SnapshotPlan): SnapshotResponse {
    const now = this.now();
    // The session each machine's untagged panes live in, so a parent on another machine is addressed in
    // full whichever machine the request widened (ADR 0204, `PaneRelationParent`).
    const ctx: MergeContext = {
      self: this.selfWithMux(),
      peers: this.contributions().map((c) => {
        const view = plan.peer(c.state.memberId);
        const topology = this.sessionTopology(c.state.memberId, c.body, view, now);
        const narrowed: PeerContribution = Object.assign({}, c, { body: withSessionTopology(narrowPeerBody(c.body, view), topology) });
        const session = c.body === null ? undefined : narrowedSessionOf(c.body.sessions, view);
        const tabsSession = topology !== undefined ? topologySessionOf(c.body, view) : undefined;
        const withSession = session === undefined ? narrowed : Object.assign(narrowed, { session });
        return tabsSession === undefined ? withSession : Object.assign(withSession, { tabsSession });
      }),
      now,
    };
    const selfSession = narrowedSessionOf(local.sessions, plan.local);
    const selfTabsSession = plan.local.session !== undefined && plan.local.session !== "" ? plan.local.session : undefined;
    const withSelfSession = selfSession === undefined ? ctx : Object.assign(ctx, { selfSession });
    return mergeSnapshot(local, selfTabsSession === undefined ? withSelfSession : Object.assign(withSelfSession, { selfTabsSession }));
  }

  /**
   * The named session's own spaces and tabs for one member, if this lead holds them fresh, and a note
   * that a phone is looking at that session (issue 785). **It never dials:** the note is read by the
   * next sweep, see {@link SESSION_TOPOLOGY_DEMAND_MS}. `undefined` is today's answer, the primary's
   * lists from the sweep body, which is what the first poll after a switch and a failed fetch get.
   */
  private sessionTopology(
    memberId: string,
    body: PeerSnapshotBody | null,
    view: SnapshotView,
    now: number,
  ): SessionTopology | undefined {
    const session = topologySessionOf(body, view);
    if (session === undefined) return undefined;
    const asked = this.topologyAsked.get(memberId) ?? new Map<string, number>();
    asked.set(session, now);
    this.topologyAsked.set(memberId, asked);
    const held = this.topologies.get(memberId)?.get(session);
    if (held === undefined || now - held.at > SESSION_TOPOLOGY_MAX_AGE_MS) return undefined;
    return held;
  }

  /**
   * The sessions of one member whose topology this sweep fetches, and the cleanup of what no longer
   * counts: a note older than {@link SESSION_TOPOLOGY_DEMAND_MS}, lists older than
   * {@link SESSION_TOPOLOGY_MAX_AGE_MS}, and anything about a session the member no longer publishes
   * as a reachable non-primary one. Checked against the body this lead holds now, so a session that
   * went away is not dialled into a 404.
   */
  private topologyWanted(memberId: string, now: number): string[] {
    const body = this.memory.get(memberId)?.body ?? null;
    const stillOne = (session: string) => topologySessionOf(body, { session, widen: false }) === session;
    const held = this.topologies.get(memberId);
    for (const [session, topology] of held ?? []) {
      if (now - topology.at > SESSION_TOPOLOGY_MAX_AGE_MS || !stillOne(session)) held?.delete(session);
    }
    if (held?.size === 0) this.topologies.delete(memberId);
    const asked = this.topologyAsked.get(memberId);
    if (asked === undefined) return [];
    const wanted: string[] = [];
    for (const [session, at] of asked) {
      if (now - at > SESSION_TOPOLOGY_DEMAND_MS || !stillOne(session)) {
        asked.delete(session);
        this.topologyFailing.get(memberId)?.delete(session);
        continue;
      }
      wanted.push(session);
    }
    if (asked.size === 0) this.topologyAsked.delete(memberId);
    return wanted;
  }

  /**
   * Fetch each named session's own spaces and tabs from one member, concurrently, on the ordinary
   * per-call budget (issue 785). **Never throws and never touches the member's health:** this is a
   * second look at a machine the sweep's own dial already judges, so only that dial reaches the
   * registry, the backoff and the notifier.
   *
   * No follow header and no walky ack ride it. A dial without them is one the member already reads as
   * "nothing is being asked" (the lead drops its release header during its own run, §20), so the
   * update turn and the walky report keep exactly one carrier, the sweep's own dial.
   *
   * A failed or unparseable answer keeps the last good lists (up to their age) and writes one journal
   * line when the session starts failing and one when it answers again, never one per sweep.
   */
  private async fetchTopologies(link: CrewLink, sessions: readonly string[]): Promise<void> {
    if (sessions.length === 0) return;
    const memberId = link.memberId;
    await Promise.all(
      sessions.map(async (session) => {
        this.noteTopologyResult(memberId, session, await this.fetchTopology(link, session));
      }),
    );
  }

  /** One session's fetch, banked on success. Answers `null` on success and the reason otherwise. */
  private async fetchTopology(link: CrewLink, session: string): Promise<string | null> {
    try {
      const outcome = await this.deps.snapshot(link, { session, widen: false });
      if (!outcome.ok) return outcome.reason;
      // SAFETY: a peer's HTTP body after `res.json()`, a JsonValue by construction — the same cast
      // and reason as `foldPeerMemory`'s. `parsePeerSnapshot` re-checks and caps every list.
      const parsed = parsePeerSnapshot(outcome.value as JsonValue);
      if (parsed === null) return "the answer was not a snapshot";
      const held = this.topologies.get(link.memberId) ?? new Map<string, SessionTopology>();
      held.set(session, { workspaces: parsed.workspaces, tabs: parsed.tabs, at: this.now() });
      this.topologies.set(link.memberId, held);
      return null;
    } catch (err) {
      return err instanceof Error ? err.message : String(err);
    }
  }

  /** One journal line per change of a session's topology fetch, failing or answering again. */
  private noteTopologyResult(memberId: string, session: string, failure: string | null): void {
    const failing = this.topologyFailing.get(memberId) ?? new Set<string>();
    if (failure === null) {
      if (!failing.delete(session)) return;
      if (failing.size === 0) this.topologyFailing.delete(memberId);
      this.log(`[crew] ${memberId}: session "${session}" spaces and tabs answer again`);
      return;
    }
    if (failing.has(session)) return;
    failing.add(session);
    this.topologyFailing.set(memberId, failing);
    this.log(
      `[crew] ${memberId}: could not fetch session "${session}" spaces and tabs (${failure}); serving the last good ones, else the primary session's`,
    );
  }
}
