import type { JsonObject, JsonValue } from "../json.ts";
import { BODY_IDLE_MS, BodyRefused, bodyDeadlineMs, CREW_BODY_MAX, CREW_JSON_MAX, limitedResponse, STREAM_DEADLINE_MS, wholeDeadlineMs, type BodyLimit } from "./guarded-body.ts";
import { LAUNCH_BUDGET_MS } from "../create-confirm.ts";
import { CREW_PROTOCOL_VERSION } from "./enrollment.ts";
import {
  DEVICE_HEADER,
  encodeDeviceHeader,
  MEMBER_HEADER,
  PROTOCOL_HEADER,
  parseProtocolHeader,
} from "./admission.ts";
import {
  LEAD_CONFLICT,
  CREW_MUX_FIELD,
  CREW_PANES_FIELD,
  CREW_SESSIONS_FIELD,
  CREW_STATUS_HOST_FIELD,
  CREW_STATUS_MUX_FIELD,
  CREW_SURFACE_FIELD,
  CREW_CLIENT_FORWARD_FIELD,
  CREW_LAUNCH_PLACE_FIELD,
  CREW_SUGGESTIONS_FIELD,
  CREW_MENTION_FIELD,
  CREW_PREFIX,
  PAIRING_LABEL_COLLISION,
  PREFLIGHT_FRESH,
  PREFLIGHT_HEADER,
} from "./router.ts";
import { cleanHost } from "./machine-host.ts";
import { CREW_PANE_SEEN_FIELD } from "../pane-seen.ts";
import { CREW_ORDER_FIELD } from "../order-store.ts";
import { CREW_PANE_RELATION_FIELD } from "../pane-relation.ts";
import { LEAD_LINE_HEADER, LEAD_RELEASE_HEADER, UPDATE_TURN_HEADER } from "./follow.ts";
import { LEAD_READS_HEADER, leadReadsHeader } from "./lead-reads.ts";
import { DIAL_HEADER, SIGNATURE_HEADER, TIMESTAMP_HEADER, type DialParts } from "./signing.ts";
import type { CrewRequestInit, CrewTlsOptions } from "./transport.ts";
import type { Warrant } from "./trust-store.ts";
import { NARROW_VIEW, SESSIONS_ALL, SESSIONS_PARAM, SESSION_PARAM, type SnapshotView } from "../sessions.ts";
import type { MuxConfig, SessionCard, SessionState } from "../types.ts";
import type { CopiedRow } from "./standby-launchers.ts";
import type { CarryCall } from "./carry-sync.ts";
import { parseCollisionReport, parsePairingReport, type PairingSync } from "./standby-devices.ts";
import type { TakeoverBody } from "./takeover.ts";
import { parseWarrant, parseWarrantActiveReport, type WarrantPush } from "./warrant.ts";
import { CREW_VERSION_FIELD } from "../update-action.ts";
import { WALKY_ACK_HEADER, WALKY_OUTCOMES_ROUTE } from "../walky/crew.ts";
import { INPUT_CALL_MS, TRICKS_INPUTS_ROUTE } from "../tricks/inputs.ts";

// The LEAD side of a crew link: the client that dials a peer's `/crew/v1/*` surface.
//
// It is the mirror image of `bridge/crew/router.ts` and the sibling of `bridge/mux/herdr/client.ts`.
// That module is the only one that knows Herdr method names (ARCHITECTURE.md §5); this
// one knows **Collie's HTTP routes and no Herdr method at all** — that is the mux-driver seam
// (ADR 0011, CREW_PROTOCOL.md §2 rule 1), and it is mechanically checked by spec M4/03's grep for a
// dotted method literal in this file.
//
// Two properties shape every line below, and both come from `bridge/event-poker.ts`'s rule that a
// missed event costs one interval and never correctness:
//
//   • FAILURE IS A VALUE. Nothing here throws for a peer that is down, slow, skewed or refusing.
//     Every call answers with a {@link PeerOutcome}, so snapshot assembly upstream can never acquire
//     a `catch` that turns one unreachable laptop into a blank phone (§10.2).
//   • THE TRANSPORT IS INJECTED. `Bun.serve`/`Bun.connect`-dependent code cannot be unit-tested here
//     (CLAUDE.md), so the fetch is a parameter — the `bridge/dial.ts` precedent, applied one layer up.
//     peer-client.test.ts therefore exercises the real decision logic against a fake, not a socket.

/**
 * The request headers the sweep passes down per member: §20's two, and §21's walky ack. `null`/absent
 * for any ⇒ that header is simply not sent, which is the closed reading on the far end.
 */
export interface FollowHeaders {
  /** The lead's own settled release (`X-Crew-Lead-Release`), or null while it may state nothing. */
  readonly leadRelease?: string | null;
  /** The lead's line and step (`X-Crew-Lead-Line`, M60 spec 01), sent only beside the release. */
  readonly leadLine?: string | null;
  /** `<member-name>;<run-id>` (`X-Crew-Update-Turn`), for the ONE member holding the turn. */
  readonly turn?: string | null;
  /** The cursor of the last walky report this lead read from this member (`X-Crew-Walky-Ack`, §21). */
  readonly walkyAck?: string | null;
}

/** How long a peer has to answer before the poll gives up on it, by default (§10.1). */
export const DEFAULT_CREW_TIMEOUT_MS = 1200;
/** Operator override for the per-peer budget. A crew key, so it lives here and not on `Config`. */
export const CREW_TIMEOUT_ENV = "COLLIE_CREW_TIMEOUT_MS";
/**
 * The fraction of the lead's poll interval a peer may consume. 1200/1500 — the exact default pair
 * §10.1 names — is this ratio, which is why it is the ratio: a budget must leave the lead time to do
 * its own poll and serialise its own snapshot, or a slow peer stalls the phone by arithmetic.
 */
const BUDGET_FRACTION = 0.8;

/**
 * The per-peer timeout budget, **strictly below the lead's own poll interval** (§10.1).
 *
 * Clamped rather than trusted: an operator who sets `COLLIE_CREW_TIMEOUT_MS=9000` against a 1500 ms
 * poll has asked for a peer that can stall the lead's snapshot for six polls, which is precisely the
 * failure this budget exists to make impossible. A missed budget is an unreachable poll, not a
 * delayed one, so clamping loses nothing — it converts a stall into a `stale` badge.
 */
export function crewTimeoutBudget(
  pollMs: number,
  env: Record<string, string | undefined> = process.env,
): number {
  const { wanted, ceiling } = budgetParts(pollMs, env);
  return Math.min(wanted, ceiling);
}

/** The two halves {@link crewTimeoutBudget} compares, so the warning below reads the same arithmetic. */
function budgetParts(pollMs: number, env: Record<string, string | undefined>) {
  const raw = readBudgetEnv(env, CREW_TIMEOUT_ENV);
  const parsed = raw === undefined ? NaN : Number.parseInt(raw.trim(), 10);
  const asked = Number.isFinite(parsed) && parsed > 0;
  return {
    wanted: asked ? parsed : DEFAULT_CREW_TIMEOUT_MS,
    ceiling: Math.max(1, Math.floor(pollMs * BUDGET_FRACTION)),
    asked,
  };
}

/**
 * The sentence to print when the clamp above **bit** — i.e. the operator asked for a budget and got a
 * smaller one. `null` when they asked for nothing, or asked for something the poll can afford.
 *
 * The clamp itself stays (it is the arithmetic that keeps a slow peer from stalling the lead), but it
 * stops being SILENT: `COLLIE_CREW_TIMEOUT_MS=3000` at the default 1500 ms poll changes nothing at
 * all, and an operator who set it to chase a slow link deserves to be told which knob actually moves —
 * `COLLIE_POLL_MS`. Same posture as `startupWarnings` in `bridge/server.ts`: a pure function that
 * returns the line, and a caller that decides where it is printed.
 */
export function crewTimeoutClampWarning(
  pollMs: number,
  env: Record<string, string | undefined> = process.env,
): string | null {
  const { wanted, ceiling, asked } = budgetParts(pollMs, env);
  if (!asked || wanted <= ceiling) return null;
  const neededPoll = Math.ceil(wanted / BUDGET_FRACTION);
  return (
    `[crew] ${CREW_TIMEOUT_ENV}=${wanted} has no effect beyond ${ceiling}ms: a peer may use at most ` +
    `${BUDGET_FRACTION} of the ${pollMs}ms poll, or a slow peer stalls this lead's own snapshot. ` +
    `For the full ${wanted}ms, raise the poll too: COLLIE_POLL_MS=${neededPoll}.`
  );
}

/**
 * Read one crew budget key.
 *
 * 1.8.0 read a 1.7.0 `COLLIE_PACK_*` spelling here as a second source; 1.9.0 reads the crew spelling
 * and nothing else. An operator who never rewrote the old key now gets the default budget.
 */
function readBudgetEnv(env: Record<string, string | undefined>, key: string): string | undefined {
  return env[key];
}

/**
 * How long a **forwarded write** may take before the lead gives up on it (§10.1, §10.3).
 *
 * ── WHY A WRITE IS NOT A POLL (measured, 2026-09-08, VM lab) ─────────────────
 * A write forwarded to a member (`bridge/crew/forward.ts`) used to ride the poll budget of
 * {@link crewTimeoutBudget} — 1200 ms under a 1500 ms poll. That number is sized for a peer that
 * serialises a snapshot it already holds. A write does work: a launch onto a **zellij** member spawns
 * a process and asks the multiplexer to build a tab, which straddled 1200 ms in about two tries out
 * of three. The phone then read `write_outcome_unknown` over a tab that had in fact been created —
 * the one outcome §10.3 exists to keep rare, produced by arithmetic rather than by a fault.
 *
 * So a forwarded write gets its own budget and the sweep keeps the strict one. This is sound for the
 * same reason {@link crewHelloBudget} is: **the poll fraction bounds the SWEEP**, because a slow peer
 * there stalls the lead's own snapshot for every phone. A forwarded write is one operator's one
 * request, awaited on that request's own path, and it spends no bootstrap credit and no sweep
 * accounting — it is passed to `dial` as an explicit budget, which is the branch that bypasses
 * {@link takeDataBudget} entirely.
 *
 * 5000 ms: what a process-spawning multiplexer answers in comfortably, and well inside the phone's
 * own 20 s mutation budget (`web/src/lib/api.ts` `MUTATION_TIMEOUT_MS`), so the deadline that fires
 * first is still the lead's and the phone still gets §10.3's legible refusal rather than a dead
 * socket. A read is untouched: it keeps the poll budget exactly, bootstrap credit and all.
 *
 * Lead-local, never on the wire, so moving it needs no protocol bump.
 */
export const WRITE_BUDGET_MS = 5000;
/** A trick's inputs call (§23): 8 s, no retry, whatever the poll budget is. */
export const TRICKS_INPUTS_BUDGET_MS = INPUT_CALL_MS;

/**
 * How long a **forwarded read of a pane's screen** (`GET /api/pane/:id`) may take before the lead gives up
 * on it. The same arithmetic as {@link WRITE_BUDGET_MS}, from the other side: the member, not the lead's
 * sweep, decides how long that read takes.
 *
 * ── WHY (measured, 2026-10-30, M79 spec 04) ───────────────────────────────────
 * A read with scrollback on a member that runs herdr-core can take 2.4 s: hc 0.1.14 spends that long on
 * the FIRST history read of a pi terminal after its screen changed (`hc read t2 --lines 1`, 2.38 s; the
 * same read again, 0 s; a plain screen read and a shell terminal, 0 s). The member's adapter gives the
 * history read `HISTORY_READ_BUDGET_MS` (2 s) and then answers with the screen alone, marked
 * `truncated`. That answer arrives at about 2.1 s, so the lead's 1200 ms poll budget refused every
 * first read of a changed pane with `host_unreachable` (503, "pane/t2: timed out after 1200ms") over a
 * pane the member would have shown a moment later, and every read after it, inside the member's 30 s
 * screen-only window, answered. The crew leg's cases 13 and 21 read the pi pane once, so each stopped
 * on that 503.
 *
 * A pane read is one operator's one request, awaited on its own path: it stalls no sweep, and the phone's
 * poll deadline (6 s) still fires after this one. 5000 ms is the member's 2 s history budget plus a TLS
 * round trip with room to spare. It equals the default cold-link patient budget, so naming it loses the
 * bootstrap credit (an explicit budget spends none) without making a cold read less patient.
 *
 * Lead-local, never on the wire, so moving it needs no protocol bump.
 */
export const PANE_READ_BUDGET_MS = 5000;

/**
 * How long a **forwarded write to a pane** (`POST /api/pane/:id/reply`, `keys`, `abort`, `clear`, ...) may
 * take before the lead gives up on it and tells the phone `write_outcome_unknown`. {@link WRITE_BUDGET_MS}
 * still covers every write that is not addressed to a pane (a launch, a tab, a folder star).
 *
 * ── WHY (measured, 2026-10-30, M79 spec 04, crew case 19) ─────────────────────
 * A send on a member that runs herdr-core costs about 6.4 s: hc 0.1.14 answers a key press about 3 s after
 * a raw write to the same terminal, and a `reply` to a pi pane writes the text and then presses Enter, so it
 * waits for the core twice. The member delivered the reply and answered, but past the lead's 5 s, so the
 * phone read 504 `write_outcome_unknown` over a reply that had gone in.
 *
 * 15000 ms is two sends' worth on the core. The lead never dials a write twice (a second dial would be a
 * second key), so a short budget cannot be retried away; it has to be long enough the first time. It stays
 * inside the phone's own 20 s mutation budget (`web/src/lib/api.ts` `MUTATION_TIMEOUT_MS`), so the lead's
 * deadline still fires first and the phone still gets §10.3's legible refusal. A member that is truly gone
 * is not slower to report: the connect and handshake fail on their own, long before this deadline.
 *
 * Lead-local, never on the wire, so moving it needs no protocol bump.
 */
export const PANE_WRITE_BUDGET_MS = 15000;

/**
 * How long a **forwarded launch, tab or space create** (`POST /api/launch`, `/api/tab`, `/api/workspace`) may
 * take before the lead gives up on it and tells the phone `write_outcome_unknown`. {@link WRITE_BUDGET_MS}
 * covers every other write that is not addressed to a pane.
 *
 * ── WHY (M100 spec 04) ────────────────────────────────────────────────────────
 * These creates do more than one thing on the member: the multiplexer's create call (5 s of its own), a
 * look in the snapshot when that call timed out ({@link CONFIRM_BOUND_MS} in `bridge/create-confirm.ts`), and,
 * for a launch, the member's wait for the new shell to draw (5 s) before it types. A lead that dialled them on
 * the 5 s write budget gave up while the member was still inside its own wait, read 504 `write_outcome_unknown`
 * over a pane the member then made, and the next tap made a second agent. The budget is the member's own
 * bound, {@link LAUNCH_BUDGET_MS} (18 s), so the lead never gives up before the member's own deadline passes.
 * It stays inside the phone's 20 s mutation budget (`web/src/lib/api.ts` `MUTATION_TIMEOUT_MS`). The lead
 * still dials a write once, and the phone's request id makes the retry land on the member's receipt.
 *
 * Lead-local, never on the wire, so moving it needs no protocol bump.
 */
export const CREATE_WRITE_BUDGET_MS = LAUNCH_BUDGET_MS;

/**
 * How long a **forwarded worktree create** (`POST /api/worktree`, ADR 0126) may take before the lead gives up on
 * it and tells the phone `write_outcome_unknown`.
 *
 * A create runs `git worktree add` on the member, opens the checkout as a space and may type a launcher into
 * it: the member's own route holds its connection 90 s for that (`WORKTREE_ROUTE_BUDGET_S`, bridge/server.ts),
 * and the phone waits 75 s (`WORKTREE_TIMEOUT_MS`, web/src/lib/api.ts). 5 s would read most creates on a real
 * repo as unknown. 85 s stays inside the lead's own 90 s hold on the phone's connection, so the lead still
 * answers. A phone that gave up first retries with the SAME request id, and the member answers from its receipt
 * or joins the create in flight, so a long budget never makes two worktrees. The lead still dials it once.
 *
 * Lead-local, never on the wire, so moving it needs no protocol bump.
 */
export const WORKTREE_WRITE_BUDGET_MS = 85_000;

/** How long a `hello` PROBE may take before the lead calls a member gone (§10.4), by default. */
export const DEFAULT_CREW_HELLO_TIMEOUT_MS = 5000;
/** Operator override for the probe budget. A crew key, so it lives here and not on `Config`. */
export const CREW_HELLO_TIMEOUT_ENV = "COLLIE_CREW_HELLO_TIMEOUT_MS";
/**
 * A hard stop on the probe budget. It exists only so a typo (`50000000`) cannot wedge a one-shot verb
 * like `crew status` for the rest of the afternoon; nothing on the poll path waits on this budget, so
 * it is a usability bound and not a safety one.
 */
const HELLO_BUDGET_CEILING_MS = 60_000;

/**
 * The budget for a `hello` PROBE — the call that decides §10.2's **verdict**, and the one budget in
 * this file that the poll fraction does NOT clamp.
 *
 * ── WHY THIS EXISTS (measured, 2026-08-18) ───────────────────────────────────
 * A healthy peer behind a Tailscale DERP relay (≈350 ms RTT, TLS handshake measured at 1.9 s) read
 * `unreachable · hello: timed out after 1200ms` forever. The arithmetic, not the peer, was the fault:
 *
 *   • Bun's `fetch` DOES pool a pinned-TLS connection, even though `tls` rides each init and this
 *     module hands it a fresh object per dial — 5 sequential dials cost 1 TCP accept, measured
 *     through a counting proxy (`harness.test.ts`, "a cold handshake priced above the budget").
 *     Bun ≥1.4 pools that dial only while its `tls` carries NO `checkServerIdentity` callback, which
 *     is why `dialTls` pins the name via the certificate's own SAN instead — mechanism in
 *     `transport.ts`. Everything below assumes pooling holds; break it and the deadlock returns.
 *   • But an ABORTED attempt leaves no pooled connection behind. So when the cold handshake alone
 *     costs more than the whole per-request budget, every attempt aborts mid-handshake, the next one
 *     starts cold again, and the link never bootstraps. Four attempts, four accepts, four timeouts.
 *   • One patient call breaks the deadlock: it completes the handshake, and every strict-budget
 *     request after it rides the warm connection at one RTT.
 *
 * So the verdict gets its own budget and the poll keeps the strict one. A data request that misses
 * {@link crewTimeoutBudget} still means "stale this poll" — never "peer gone" — and the probe that
 * decides "gone" is allowed to pay for a handshake. Clamping it to the poll fraction would restore
 * the deadlock, which is precisely why it is not clamped.
 *
 * It is floored at the data budget so an operator cannot make the verdict MORE impatient than the
 * poll it is meant to outlast.
 */
export function crewHelloBudget(
  pollMs: number,
  env: Record<string, string | undefined> = process.env,
): number {
  const raw = readBudgetEnv(env, CREW_HELLO_TIMEOUT_ENV);
  const parsed = raw === undefined ? NaN : Number.parseInt(raw.trim(), 10);
  const wanted = Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_CREW_HELLO_TIMEOUT_MS;
  return Math.max(crewTimeoutBudget(pollMs, env), Math.min(wanted, HELLO_BUDGET_CEILING_MS));
}

// ── The bootstrap credit ─────────────────────────────────────────────────────
//
// The patient budget above fixed the VERDICT and left the DATA path in the same deadlock it was
// measured out of (2026-08-19, against a real DERP-relayed peer): hello cold 1.86 s → 200, snapshot
// cold **with the handshake** 1.22 s → 200, snapshot warm 0.12 s. Every data request carried the
// strict ~1200 ms budget, so a cold one aborted mid-handshake; an aborted attempt pools nothing, so
// the next one started cold as well, and the peer read `unreachable` with every pane read answering
// 503 after exactly one budget, forever.
//
// So a data request gets ONE patient attempt per cold link — the same medicine as `hello`, bounded so
// it can never become the steady-state budget:
//
//   • WARM (a dial reached the far side and nothing has failed since) ⇒ the strict budget, always.
//     Warm requests measured 0.11–0.12 s, so the strict budget is not what is broken.
//   • COLD with its credit unspent ⇒ the patient budget, and the credit is spent AT ISSUE. Concurrent
//     requests and later polls therefore do not stack patient dials: at most one is ever in flight.
//   • COLD with its credit spent ⇒ the strict budget. A host that is genuinely gone fails in one
//     strict budget per poll, which is the pre-existing behaviour and the point of the bound.
//   • A warm link that fails is granted a fresh credit, because that is exactly the shape of a pool
//     the far side (or an idle timer) tore down: one strict miss, then one patient re-bootstrap.
//
// It is deliberately small, pure and exported so `peer-client.test.ts` can pin the matrix without a
// socket. Only a DATA dial spends a credit — `hello` already carries the patient budget of its own.

/** What a {@link PeerClient} remembers about one link, for budget selection and nothing else. */
export interface LinkWarmth {
  /** A dial reached the far side and nothing has failed since. */
  readonly warm: boolean;
  /** The one patient attempt a cold link is allowed has already been issued. */
  readonly bootstrapSpent: boolean;
}

/** A link nothing is known about yet: cold, and owed its one patient attempt. */
export const COLD_LINK: LinkWarmth = { warm: false, bootstrapSpent: false };

/**
 * How long a member may answer with NO `X-Crew-Protocol` header before the lead stops calling it
 * merely unreachable and puts it on the incompatible ladder (§7, §10.2).
 *
 * A DURATION, and not a count of answers, on counsel of 2026-09-08. A count was written first and it
 * measures the wrong thing. The lead's cadence moves between 1500 ms and 12 000 ms, and this same
 * client also carries `hello`, the phone's proxied reads, warrant push and pairing push, so an
 * operator with the phone open spends five answers in seven seconds while an idle lead takes a
 * minute. The bound would then be tightest exactly when the operator is watching, which is the
 * shape of the incident this milestone exists for. A restart takes the seconds it takes whatever
 * anybody is polling at, so the bound is in seconds too.
 *
 * Sixty of them: enough for a service restart and a proxy reload, which is the case the patience is
 * for. A peer being levelled is covered for longer than this by spec 01 anyway, since a member in a
 * live run is dialled every sweep whatever ladder it is on. A stranger that never sends the header
 * costs 240 tiny dials at the fastest legal cadence before it lands on the ladder.
 *
 * Lead-local. It is never on the wire, so moving it needs no protocol bump.
 */
export const HEADERLESS_PATIENCE_MS = 60_000;

/** The budget for one data dial, and the warmth to remember while it is in flight. */
export interface TakenBudget {
  readonly budgetMs: number;
  readonly next: LinkWarmth;
}

/**
 * Pick a data request's budget and consume a bootstrap credit if it takes one.
 *
 * `patientMs` is floored at `strictMs` here as well as in {@link crewHelloBudget}, so a hand-wired
 * client can never make its bootstrap attempt MORE impatient than its steady state.
 */
export function takeDataBudget(state: LinkWarmth, strictMs: number, patientMs: number): TakenBudget {
  if (state.warm || state.bootstrapSpent) return { budgetMs: strictMs, next: state };
  return { budgetMs: Math.max(strictMs, patientMs), next: { warm: false, bootstrapSpent: true } };
}

/**
 * Fold one dial's TRANSPORT result back in. `reached` is "the far side answered at all" — a 401, a 409
 * and a 404 all reached it, and all leave a usable pooled connection behind, so all of them are warm.
 * Only a throw (timeout, refusal, DNS, TLS) is a failure here.
 */
export function foldWarmth(state: LinkWarmth, reached: boolean): LinkWarmth {
  if (reached) return { warm: true, bootstrapSpent: false };
  return { warm: false, bootstrapSpent: state.warm ? false : state.bootstrapSpent };
}

/** Where a member is dialled. `address` is the trust store's hint — never a client-supplied value. */
export interface CrewLink {
  readonly memberId: string;
  readonly address: string;
}

/**
 * The injected transport. Deliberately the `fetch` shape and not a Collie-specific interface: the
 * production value is the platform's `fetch` (with the pinned-TLS agent, when M4/08 wires one), and
 * a test's value is a function. Anything richer would be a seam only the tests use.
 */
export type CrewFetch = (url: string, init: CrewRequestInit) => Promise<Response>;

/** Why a peer is not answering usefully. The three states of §10.2, minus `reachable`. */
export type PeerFailure =
  /** Timeout, connection refused, TLS failure, auth failure — retried on the poll cadence. */
  | {
      readonly state: "unreachable";
      readonly reason: string;
      /**
       * Whether the request reached the transport at all.
       *
       * Only ever `false` when this module can PROVE nothing was sent (no crew secret, an address it
       * refuses to dial). Absent or `true` means it may have been written to a socket, which for a
       * write is the difference between "refused" and "outcome unknown" (§10.3) — and the absence of
       * proof has to read as "possibly sent", or an ambiguous send gets reported as a clean failure
       * and the operator sends it twice. Reads ignore this field; nothing changed either way.
       */
      readonly attempted?: boolean;
      /**
       * `true` when the caller's own signal ended the dial (a phone that went away, a caller that
       * stopped waiting): it says nothing about the link, so it neither cools it nor reads as lost.
       */
      readonly callerLeft?: boolean;
      /**
       * `true` when this call died on its own budget rather than on the network — the difference
       * between "the link is slow" and "the host is not there".
       *
       * It is the one distinction §10.4 can make CHEAPLY: the abort is this process's own doing, so
       * no extra probe, no extra socket and no guess is involved. A refused connection, a DNS
       * failure and a TLS refusal all leave it absent, because those are answers from the world.
       * `CrewLead` reads it to decide which failures deserve a patient re-probe.
       */
      readonly timedOut?: boolean;
      /**
       * `true` when the peer ANSWERED and the answer was a bare `401` (§8.5) — a rotated secret or a
       * dropped pin, not a machine that is away.
       *
       * It rides here rather than becoming a fifth state because §10.2's word does not change: this
       * is still `unreachable` on the wire, and every released phone reads it as one. What it buys is
       * the presentation split (§10.2's Reconnecting / Attention note): retrying cannot fix a wrong
       * secret, so the lead may say so instead of implying the operator should wait.
       *
       * Absent means "not that", exactly as `timedOut`'s absence does.
       */
      readonly authRefused?: boolean;
    }
  /** `X-Crew-Protocol` skew (§7) — NOT retried on the cadence; probed on a slow backoff. */
  | {
      readonly state: "incompatible";
      readonly reason: string;
      readonly expected: number;
      readonly received: number | null;
    }
  /**
   * The far side is there, admitted us, and **said no** — §14.3's `403` with a machine-readable
   * `code` (today: an unapproved promotion).
   *
   * Its own state because collapsing it into `unreachable` is how `collie promote` came to aim the
   * operator at `--force`, the destructive remedy, for what is actually a missing consent on the
   * lead. A refusal is an *answer*: the verb prints it verbatim and stops, and nothing retries it.
   */
  | {
      readonly state: "refused";
      /** The far side's own `error` string, surfaced verbatim — never paraphrased. */
      readonly reason: string;
      readonly code: string;
      readonly status: number;
      /**
       * The labels the refusal named, when it named any — today only `pairing_label_collision`
       * (§18.14), where the far side's own device labels are the fact its operator's counterpart has
       * to act on. Absent everywhere else, and **absent means none**: a refusal that names no label
       * is not a refusal about labels.
       */
      readonly labels?: readonly string[];
    }
  /**
   * **The far side follows a different lead** — §18.10's named `409`, with `code: "lead_conflict"`.
   *
   * Its own state, and §10.2's fourth, because the three it is NOT are each wrong in a different
   * way: it is not `unreachable` (the member answered, and answered precisely), it is not
   * `incompatible` (§7 reserves that for a protocol mismatch, and this build reads that member's
   * protocol perfectly well), and it is not `refused` (that is a member declining an action, not one
   * declining the caller's whole premise about who leads).
   *
   * `warrant` is the proof that deposed the caller, when the answering member sent one. It is
   * verified by the reader against its OWN certificate before anything acts on it
   * (`deposed.ts` — `isDepositionProof`), so nothing here trusts it; this is transport, and it hands
   * the bytes over unchanged.
   */
  | {
      readonly state: "conflicted";
      readonly reason: string;
      readonly leadMemberId: string;
      /** The generation the answering member holds, or `null` when it reported none. */
      readonly warrantGeneration: number | null;
      readonly warrant: Warrant | null;
    };

/**
 * The answer to any crew call. `receivedAt` is stamped from the **lead's** clock on every branch,
 * success or failure — a peer's clock is never trusted for freshness, which is also why no timestamp
 * header rides a crew response (§6, §10.2).
 */
export type PeerOutcome<T> =
  | {
      readonly ok: true;
      readonly value: T;
      readonly status: number;
      readonly member: string | null;
      readonly receivedAt: number;
      /**
       * The far side's HTTP `Date`, in epoch ms, or `null` when it sent none or an unparseable one.
       *
       * **Not a protocol field and not a freshness signal** — §6's "no timestamp header rides a crew
       * response" is untouched, because nothing here adds one: `Date` is what every HTTP server
       * already writes, and reading it costs no route, no field and no exchange. Its one consumer is
       * `collie doctor`'s clock check, which compares it against `receivedAt` (this collie's own
       * clock) to catch the skew that breaks §8.6 signatures as a uniform 401. Nothing on the poll
       * path reads it, and it is never persisted.
       */
      readonly date: number | null;
    }
  | (PeerFailure & { readonly ok: false; readonly receivedAt: number });

/** How long one §25 call to the deputy may take: a 3 MiB body over a slow relayed link, and room. */
export const CARRY_CALL_MS = 30_000;

/** How a launcher copy ended (ADR 0127 point 5): landed, a deputy without the route, or anything else. */
export type LaunchersCopyAnswer = "applied" | "no_route" | "failed";

/** What a `hello` reports about the member that answered it (§5). */
export interface HelloResult {
  readonly protocol: number;
  readonly member: string;
  /** The answering build's own version, or `null` when it did not report one — §7.1's pre-amendment. */
  readonly version: string | null;
  /**
   * The warrant generation that member holds, or `null` (§18.7).
   *
   * **Absent means "holds no warrant, or is a build that does not know about warrants" — never "up
   * to date".** The boot gate (`boot-gate.ts`) reads it as evidence in exactly one direction: a
   * member reporting a generation HIGHER than this machine's own has been told something by somebody
   * else. Nothing reads a lower or absent one as agreement.
   */
  readonly warrantGeneration: number | null;
  /**
   * The warrant generation that member's LISTENER activated at bind, or `null` (§18.17).
   *
   * The other half of RFC §5's two phases, and the half a lead cannot observe: storage is a file the
   * peer reports, activation is what its process came up holding. **Absent means "nothing active
   * there, or a build that cannot say" — never "armed"**, so the lead falls back to the lower bound
   * in its own `crew-ops.json` and keeps naming the remedy, which is today's reading unchanged.
   */
  readonly warrantActiveGeneration: number | null;
  /**
   * The digest of the synced pairing registry that member holds, or `null` (§18.14).
   *
   * **Absent means "nothing synced there", never "up to date"** — the same reading the warrant
   * generation beside it carries, and both make the lead push. `collie crew deputy` renders it so the
   * operator can see a deputy whose door has no credential to check against.
   */
  readonly pairingDigest: string | null;
  /**
   * Labels that member's OWN paired devices share with the registry it was synced (§18.14), or `null`.
   *
   * A finding for the operator on THIS machine — the one who can rename or revoke one of the two —
   * and never a refusal: the sync itself always lands, or a device revoked here would stay valid at
   * that machine's standby door.
   */
  readonly pairingCollision: readonly string[] | null;
  /**
   * That member's own multiplexer block, or `null` (M22/03).
   *
   * **Absent means "use the lead's answer" — never "every capability present".** That is the reading
   * the phone already gives every pane on every host: it reads the lead's `/api/config` once and
   * applies it everywhere. So a peer that publishes nothing keeps producing exactly today's answer,
   * and no old peer regresses.
   *
   * Parsed, never trusted: {@link parseMuxReport} re-checks every field, and anything half-formed
   * reads as `null`, which is the same "said nothing" the absent field carries.
   */
  readonly mux: MuxConfig | null;
  /**
   * That member's session cards (M55). Sent only by a machine that runs a durable program, and set
   * here only when it was. **Absent means "the `mux` block answers for every session"**, the reading
   * every lead had before. Parsed like {@link mux}: bounded, and a card that is not whole is left out.
   */
  readonly sessions?: readonly SessionCard[];
  /**
   * That member's Surface reader version (M56 spec 09). Set only when it sent a whole number. **Absent
   * means "a build that computes no Surface"**, never version 0.
   */
  readonly surfaceVersion?: number;
  /**
   * The client path's version that member takes (M109 spec 04b, `clientForward`). Set only when it sent a
   * whole number. **Absent means "an older build"**: the lead then refuses a client token's write to it.
   */
  readonly clientForward?: number;
  /**
   * The `place` grammar that member's launch route reads (M110, `launchPlace`). Set only when it sent a whole
   * number. **Absent means "an older build"**: the lead then refuses a launch with `place` to it.
   */
  readonly launchPlace?: number;
  /**
   * The suggested-prompts list that member sends on its panes (ADR 0200, `suggestions`). Set only when it
   * sent a whole number. **Absent means "an older build"**: no `suggestions` for it in `/api/config?host=`.
   */
  readonly suggestions?: number;
  /**
   * The file-mention contract that member serves (ADR 0203, `mention`). Set only when it sent a whole number.
   * **Absent means "an older build"**: no `mention` for it in `/api/config?host=`.
   */
  readonly mention?: number;
  /**
   * The seen route's number that member reads (ADR 0201, `paneSeen`). Set only when it sent a whole number.
   * **Absent means "an older build"**: the lead publishes no `paneSeen` for it, so a phone hides "Mark seen".
   */
  readonly paneSeen?: number;
  /**
   * The order route's number that member reads (ADR 0202, `order`). Set only when it sent a whole number.
   * **Absent means "an older build"**: the lead publishes no `order` for it and refuses a move to it.
   */
  readonly order?: number;
  /**
   * The relation contract's number that member serves (ADR 0204, `paneRelation`). Set only when it sent a whole
   * number. **Absent means "an older build"**: the lead publishes no `paneRelation` for it.
   */
  readonly paneRelation?: number;
}

export interface PeerClientDeps {
  /** The lead's own member id — sent as `X-Crew-Member` (informational only, §6). */
  readonly self: string;
  /**
   * The crew-wide bearer secret, read at call time.
   *
   * A **function**, not a string, for two reasons: `crew rotate` replaces it mid-process and a client
   * holding a copy would keep presenting the old one, and §8.3 keeps secrets out of argv and out of a
   * long-lived process's environment — this one is read from the 0600 trust store into memory and
   * handed over on demand. `null` means "not in a crew": no request is sent at all.
   */
  readonly secret: () => string | null;
  /** Per-peer budget in ms. Build it with {@link crewTimeoutBudget}, never by hand. */
  readonly timeoutMs: number;
  /**
   * The patient budget: {@link PeerClient.hello}'s, and a cold link's one bootstrap data attempt
   * ({@link takeDataBudget}). Build it with {@link crewHelloBudget}, never by hand.
   *
   * It is still built from `COLLIE_CREW_HELLO_TIMEOUT_MS` because it is the same budget the verdict
   * probe named on 2026-08-18 and an operator-facing key does not churn for a second caller. Absent ⇒
   * every call shares the strict data budget, which is the pre-2026-08-18 behaviour and the deadlock
   * the two docs above describe — so every production wiring supplies it.
   */
  readonly patientTimeoutMs?: number;
  /** The total limit of a streamed download ({@link STREAM_DEADLINE_MS}); a test sets a short one. */
  readonly streamDeadlineMs?: number;
  readonly fetch: CrewFetch;
  readonly now?: () => number;
  /** The operator's device id, forwarded for the peer's audit trail (§6, §12). Off ⇒ `null`. */
  readonly device?: () => string | null;
  /**
   * The pinned TLS material for dialling this member (§8.1, `bridge/crew/transport.ts`). A function
   * of the link rather than a value, for the same reason `secret` is: pins change under a running
   * process. `undefined` means "no material" — the far side's own listener then refuses the
   * handshake, which is exactly the refusal we want and not a quiet downgrade.
   */
  readonly tls?: (link: CrewLink) => CrewTlsOptions | undefined;
  /**
   * Sign every request with this collie's own identity key (§8.6). Supplied by the CLI, which is the
   * only caller that runs in the **peer → lead** direction; the bridge's lead-side client leaves it
   * unset, because that direction is pinned at the handshake and hashing a body to sign it would
   * pull a streamed upload into memory on the security path.
   */
  readonly sign?: (parts: { method: string; path: string; body: string; timestamp: number }) => string;
  /**
   * Attest **every** dial with this collie's own identity key (§8.6's dial attestation) — the
   * lead → peer direction's answer to "which of my two anchors is calling?".
   *
   * Unlike {@link PeerClientDeps.sign} it never touches the body, so a streamed upload (§13) stays a
   * stream: what it binds is the method, the path, the timestamp and **the member being dialled**.
   * That last field is what stops a lead-signed dial the deputy legitimately received being presented
   * at a sibling peer (`signing.ts` → `canonicalDial`).
   *
   * **Every production wiring supplies it**, on both sides of the CLI/bridge split, because a peer
   * that has anchored a deputy refuses a dial without one. Absent ⇒ the header is simply not sent,
   * which a single-anchor peer reads exactly as it always has.
   */
  readonly dialSign?: (parts: DialParts) => string;
}

/**
 * Build the absolute URL for a crew call, from a member's stored address and a route under the crew
 * prefix.
 *
 * **An address is a host, never a URL with anything else in it.** A stored address that carries a
 * path, a query, or credentials is refused rather than dialled: the address is a hint the operator
 * typed at `join` time, and the only thing it is allowed to decide is *which machine*. The final URL
 * is then re-checked to still sit under the crew prefix, so no route segment can escape it.
 *
 * Returns `null` when either check fails — the caller reports it as unreachable, because a member the
 * lead cannot form a URL for is, from the phone's point of view, exactly a member that is not there.
 */
/**
 * A crew call's query. A key the phone (or the lead, ADR 0127's `?cwd=`) repeats is a list, sent as
 * the same key once per value, so a member's `searchParams.getAll` reads every one of them.
 */
export type CrewParams = Readonly<Record<string, string | readonly string[]>>;

export function crewUrl(address: string, route: string, params?: CrewParams): string | null {
  const withScheme = /^https?:\/\//i.test(address) ? address : `https://${address}`;
  let base: URL;
  try {
    base = new URL(withScheme);
  } catch {
    return null;
  }
  if (base.username !== "" || base.password !== "" || base.search !== "" || base.hash !== "") return null;
  if (base.pathname !== "/" || base.host === "") return null;

  let url: URL;
  try {
    url = new URL(`${CREW_PREFIX}${route.replace(/^\/+/, "")}`, base);
  } catch {
    return null;
  }
  // Defence in depth against a route assembled from anything but a literal upstream: `..` segments
  // are normalised by `new URL`, so this catches an escape after normalisation rather than before it.
  if (!url.pathname.startsWith(CREW_PREFIX)) return null;
  for (const [k, v] of Object.entries(params ?? {})) {
    if (typeof v === "string") {
      url.searchParams.set(k, v);
      continue;
    }
    for (const each of v) url.searchParams.append(k, each);
  }
  return url.toString();
}

/**
 * The lead's client for one crew. It holds no timers, no cache and no belief about a peer: "what the
 * lead believes about peer X" lives in the registry (bridge/crew/registry.ts) and there is exactly one
 * place to look for it.
 *
 * It remembers two things, both small and both about the wire rather than the member. First,
 * {@link LinkWarmth} — whether a dial to an address has ever
 * succeeded — because the budget for the NEXT request depends on whether a handshake has already been
 * paid for, and nothing outside this class knows that. It is transport bookkeeping, not state about a
 * member: it decides a timeout and never a verdict, it is never persisted, and losing it costs one
 * patient dial. Keyed by address, which is what the connection pool is keyed by; a member that moved
 * (`collie reconnect`) is a different connection and correctly starts cold again. Bounded by the
 * roster, since an address only ever comes from the trust store.
 *
 * Second, when a member's current run of answers carrying NO protocol header began, keyed by member
 * id. That one does reach a verdict, which is why it is documented on the field itself, bounded by
 * {@link HEADERLESS_PATIENCE_MS}, and dropped by {@link PeerClient.forget} when a member leaves.
 *
 * Zero tax otherwise — constructing one arms nothing, and a solo lead never constructs one because it
 * has no peers to hand it.
 */
export class PeerClient {
  private readonly now: () => number;
  private readonly warmth = new Map<string, LinkWarmth>();
  /**
   * When a member's current run of headerless answers STARTED, keyed by member id.
   *
   * This is the ONE memory here that reaches a verdict, and it is here rather than in the registry
   * because it is a fact about the ANSWERS this client has read, not a belief about the member:
   * nothing outside this class ever sees a header. It is never persisted, and losing it on a restart
   * costs at most one more patient minute, which is the safe direction to fail in. Bounded by the
   * roster, cleared by {@link PeerClient.forget} when a member leaves, and cleared by any answer that
   * names a version. See {@link HEADERLESS_PATIENCE_MS}.
   */
  private readonly headerless = new Map<string, number>();

  constructor(private readonly deps: PeerClientDeps) {
    this.now = deps.now ?? Date.now;
  }

  /**
   * `GET /crew/v1/hello` — liveness, version and the peer's member id (§5).
   *
   * **The call that ALWAYS runs on the patient budget** ({@link crewHelloBudget}), where a data
   * request gets one such attempt per cold link ({@link takeDataBudget}) and the strict budget
   * thereafter. It is the verdict probe: `crew status` renders it, `reconnect` confirms with it, and
   * the lead re-probes a timed-out peer with it. It is never on the poll's hot path, so paying for a
   * cold handshake here costs the phone nothing — and the connection it warms is the one the next
   * strict-budget snapshot rides.
   */
  async hello(link: CrewLink): Promise<PeerOutcome<HelloResult>> {
    const outcome = await this.json(link, "hello", undefined, {}, this.deps.patientTimeoutMs);
    if (!outcome.ok) return outcome;
    const body = asRecord(outcome.value);
    const member = typeof body?.member === "string" ? body.member : null;
    const protocol = typeof body?.protocol === "number" ? body.protocol : null;
    if (member === null || protocol === null) {
      return this.fail({ state: "unreachable", reason: "hello: malformed response body" });
    }
    // `version` is OPTIONAL (§5, amended 2026-08-12) and read with absent-means-closed semantics
    // (§7.1): absent means "a build older than this amendment", NEVER an error and never a reason to
    // refuse — the protocol integer is the only thing that refuses. Anything that is not a string is
    // absent too: a malformed sibling on an otherwise well-formed body is one member reporting
    // nothing, not a broken link, and it must not turn a reachable peer unreachable.
    const version = typeof body?.version === "string" && body.version !== "" ? body.version : null;
    // The warrant generation (§18.7), read the same absent-means-closed way `version` is: anything
    // that is not a safe integer is "reported nothing", which never refuses a link and never reads as
    // agreement. The refresh timestamp is deliberately not read here — the lead's re-push decision
    // rides the `snapshot` answer (`warrant.ts` → `parseWarrantReport`), and a second reader of the
    // same pair would be a second place for "is this member behind?" to be answered.
    const generation = body?.warrantGeneration;
    const warrantGeneration = typeof generation === "number" && Number.isSafeInteger(generation) ? generation : null;
    // §18.14's report, read the same absent-means-closed way: anything that is not a digest is
    // "nothing synced", which never refuses a link and never reads as agreement.
    // §18.17's activation report, read the same absent-means-closed way: anything that is not a safe
    // integer is "nothing active there", which never refuses a link and never reads as armed.
    const warrantActiveGeneration = parseWarrantActiveReport(outcome.value);
    const pairingDigest = parsePairingReport(outcome.value);
    // §18.14's finding, read the same way: absent or empty is "no finding", which is the closed
    // reading — a lead that invented one would send the operator chasing a device that is not there.
    const pairingCollision = parseCollisionReport(outcome.value);
    // M22/03's optional block, read the same absent-means-the-lead's way. It rides `hello` rather
    // than `snapshot` because it changes only when the far side's bridge restarts, and the snapshot
    // is polled every 1500 ms (§10.1).
    const mux = parseMuxReport(outcome.value);
    // M55's optional cards, read the same absent-means-the-block's way.
    const sessions = parseSessionCards(outcome.value);
    // M56 spec 09's reader version, read the same absent-means-closed way as `version`.
    const surfaceVersion = parseSurfaceVersion(outcome.value);
    // M109 spec 04b's client path, read the same absent-means-closed way.
    const clientForward = parseClientForward(outcome.value);
    // M110's placement grammar, read the same absent-means-closed way.
    const launchPlace = parseLaunchPlace(outcome.value);
    // ADR 0200's suggested prompts, read the same absent-means-closed way.
    const suggestions = parseSuggestionsVersion(outcome.value);
    // ADR 0203's file mention, read the same absent-means-closed way.
    const mention = parseMentionVersion(outcome.value);
    // ADR 0201's seen route number, read the same absent-means-closed way.
    const paneSeen = parsePaneSeen(outcome.value);
    // ADR 0202's order route number, read the same absent-means-closed way.
    const order = parseOrder(outcome.value);
    // ADR 0204's relation contract number, read the same absent-means-closed way.
    const paneRelation = parsePaneRelation(outcome.value);
    const value: HelloResult = {
      protocol,
      member,
      version,
      warrantGeneration,
      warrantActiveGeneration,
      pairingDigest,
      pairingCollision,
      mux,
    };
    // Assigned only when sent, so a member that sends none reads exactly as it did before M55.
    const withCards = sessions === null ? value : { ...value, sessions };
    const withSurface = surfaceVersion === null ? withCards : { ...withCards, surfaceVersion };
    const withClient = clientForward === null ? withSurface : { ...withSurface, clientForward };
    const withPlace = launchPlace === null ? withClient : { ...withClient, launchPlace };
    const withSuggestions = suggestions === null ? withPlace : { ...withPlace, suggestions };
    const withMention = mention === null ? withSuggestions : { ...withSuggestions, mention };
    const withSeen = paneSeen === null ? withMention : { ...withMention, paneSeen };
    const withOrder = order === null ? withSeen : { ...withSeen, order };
    return { ...outcome, value: paneRelation === null ? withOrder : { ...withOrder, paneRelation } };
  }

  /**
   * `POST /crew/v1/warrant` — deliver or refresh the warrant naming the crew's deputy (§18).
   *
   * An ordinary **data** dial, on the same budget every other one gets: the strict per-poll budget,
   * plus the single bootstrap credit a cold link is owed ({@link takeDataBudget}). It is deliberately
   * NOT given `hello`'s standing patient budget — that one belongs to the verdict, and a member that
   * is behind on its warrant is simply behind until the next sweep asks again.
   *
   * A **404 is the answer, not a fault**: it is a pre-amendment member, which is not warrant-capable
   * and therefore not takeover-capable (§7.1's absent-means-closed). It surfaces here as the ordinary
   * `unreachable` outcome the caller already handles, and re-asking costs one small body per sweep.
   */
  warrant(link: CrewLink, payload: WarrantPush): Promise<PeerOutcome<JsonValue>> {
    return this.json(link, "warrant", undefined, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    });
  }

  /**
   * `POST /crew/v1/launchers-copy` — the crew's launcher rows to the DEPUTY (ADR 0127 point 5, §18.14).
   *
   * A passthrough dial, so the deputy's own status is kept: a 404 is a build before the route, and the
   * lead stops sending to it until the next connect. Signed as the pairing sync is. Any other answer
   * that is not a 2xx, or no answer, is `failed`, and the next sweep's report decides again.
   */
  async launchersCopy(link: CrewLink, rows: readonly CopiedRow[]): Promise<LaunchersCopyAnswer> {
    const outcome = await this.proxy(
      link,
      "launchers-copy",
      undefined,
      { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ rows }), bodyMax: CREW_JSON_MAX },
      undefined,
      true,
    );
    if (!outcome.ok) return "failed";
    const status = outcome.value.status;
    await outcome.value.body?.cancel().catch(() => {});
    if (status === 404) return "no_route";
    return status >= 200 && status < 300 ? "applied" : "failed";
  }

  /**
   * One §25 call to the DEPUTY (`tricks-copy`, `tricks-copy/code`, `tricks-copy/state`, `hill-copy`,
   * `hill-copy/media`): the launchers copy's dial, with its status and JSON body handed back. A 404 is a
   * deputy before the routes. The body is read only up to 64 KiB: every answer is a few ids.
   */
  async carryPost(link: CrewLink, route: string, body: JsonObject): Promise<CarryCall> {
    const outcome = await this.proxy(
      link,
      route,
      undefined,
      { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), bodyMax: CREW_JSON_MAX, bodyDeadlineMs: wholeDeadlineMs(CARRY_CALL_MS) },
      CARRY_CALL_MS,
      true,
    );
    if (!outcome.ok) return { kind: "failed" };
    const status = outcome.value.status;
    const text = await outcome.value.text().catch(() => "");
    let parsed: JsonValue | null = null;
    if (text.length <= 64 * 1024) {
      try {
        // SAFETY: `JSON.parse` output IS a JsonValue by construction; the caller reads it field by field.
        parsed = JSON.parse(text) as JsonValue;
      } catch {
        parsed = null;
      }
    }
    return { kind: "answer", status, body: parsed };
  }

  /**
   * `POST /crew/v1/pairing` — sync the lead's paired-device registry to the DEPUTY (RFC §6.5, §18.14).
   *
   * An ordinary data dial on the ordinary budget. A `404` or a `401` is the answer, not a fault: a
   * pre-amendment member has no route, and a member that is not the deputy refuses the role — both
   * surface as the `unreachable` outcome the caller already handles, and neither is retried faster.
   */
  pairing(link: CrewLink, payload: PairingSync): Promise<PeerOutcome<JsonValue>> {
    return this.json(link, "pairing", undefined, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    });
  }

  /**
   * `POST /crew/v1/takeover` — the witness question, then the re-pin (RFC §7).
   *
   * **Never §8.6-signed, and that is not an omission.** The caller here is the DEPUTY, which is not in
   * the receiving peer's roster at all — so a signature could only ever fail to verify against it, and
   * a failed signature is the uniform 401 before the deputy path is reached. What authenticates this
   * dial is the pinned handshake against the anchored certificate plus the dial attestation that says
   * which of the two anchors is calling (§8.1's 2026-08-20 amendment), which is strictly the same key.
   */
  takeover(link: CrewLink, payload: TakeoverBody): Promise<PeerOutcome<JsonValue>> {
    return this.json(
      link,
      "takeover",
      undefined,
      { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) },
      undefined,
      false,
    );
  }

  /**
   * `GET /crew/v1/snapshot` — the one merged route (§5). Shape is spec M4/04's business.
   *
   * `view` is how much of that machine to ask for (M22/06): `session=` as always, plus
   * `sessions=all` when the caller wants every session the peer runs. Both are additive and optional
   * — a peer too old to read either answers with its primary session and CREW_PROTOCOL_VERSION does
   * not move (§7.1). It defaults to {@link NARROW_VIEW}, the ask this method made before the
   * parameter existed.
   *
   * `freshPreflight` adds §19's one header and, with it, the PATIENT budget — the only data dial
   * that ever takes one by name. It is not a widening of the poll: the sweep that carries it is the
   * one the phone's own on-demand read fires (`GET /api/update/check`), which is bounded at the
   * route by `UPDATE_ON_DEMAND_POLL_TIMEOUT_MS` and answers with what it has past that. The periodic
   * sweep never sets it and keeps the strict budget §10.1 requires, unchanged.
   */
  snapshot(
    link: CrewLink,
    view: SnapshotView = NARROW_VIEW,
    freshPreflight = false,
    follow: FollowHeaders = {},
  ): Promise<PeerOutcome<JsonValue>> {
    const query: Record<string, string> = {};
    if (view.session !== undefined && view.session !== "") query[SESSION_PARAM] = view.session;
    // The widening switch, and only in its one exact spelling — the peer reads it the same way
    // `/api/snapshot` does (`bridge/sessions.ts`).
    if (view.widen) query[SESSIONS_PARAM] = SESSIONS_ALL;
    // No params at all is `undefined`, not an empty object: a narrow ask must put the same bytes on
    // the wire it has always put.
    const params = Object.keys(query).length === 0 ? undefined : query;
    // ADR 0204: the lead's own capability numbers, on every sweep, so a member holds back what this lead
    // cannot read (bridge/crew/lead-reads.ts). Not a release: a dev build states it too.
    const headers: Record<string, string> = {};
    headers[LEAD_READS_HEADER] = leadReadsHeader();
    if (freshPreflight) headers[PREFLIGHT_HEADER] = PREFLIGHT_FRESH;
    // §20's two, both additive-optional and both absent-means-closed. They are set on the sweep the
    // lead already makes because a running peer never dials its lead — there is no peer-side poll to
    // hang them on — and they never change the budget: a lead that has something to state must not
    // become a lead that polls more slowly.
    if (follow.leadRelease !== undefined && follow.leadRelease !== null) {
      headers[LEAD_RELEASE_HEADER] = follow.leadRelease;
      if (follow.leadLine !== undefined && follow.leadLine !== null) headers[LEAD_LINE_HEADER] = follow.leadLine;
    }
    if (follow.turn !== undefined && follow.turn !== null) headers[UPDATE_TURN_HEADER] = follow.turn;
    // §21's ack, on the same dial and for the same reason: the member drops what this lead has read.
    if (follow.walkyAck !== undefined && follow.walkyAck !== null) headers[WALKY_ACK_HEADER] = follow.walkyAck;
    return this.json(
      link,
      "snapshot",
      params,
      { headers },
      freshPreflight ? this.deps.patientTimeoutMs : undefined,
    );
  }

  /**
   * `POST /crew/v1/walky/outcomes` — the lead hands a member the outcomes of the messages that member
   * sent to other machines (§21, added 2026-10-18).
   *
   * A forwarded write in every way but the forward: the pinned handshake and the dial attestation,
   * {@link WRITE_BUDGET_MS}, no §8.6 signature (lead → peer pins), and every status the member chose
   * kept, because its 404 is the answer of a member before the push and not a broken link.
   */
  walkyOutcomes(link: CrewLink, payload: string): Promise<PeerOutcome<Response>> {
    return this.proxy(
      link,
      WALKY_OUTCOMES_ROUTE,
      undefined,
      { method: "POST", headers: { "content-type": "application/json" }, body: payload, bodyMax: CREW_JSON_MAX, bodyDeadlineMs: wholeDeadlineMs(WRITE_BUDGET_MS) },
      WRITE_BUDGET_MS,
      false,
    );
  }

  /**
   * `POST /crew/v1/tricks/inputs` — the lead asks a member for a trick's inputs (§23, added in 1.29.0).
   *
   * Like the walky outcomes push: the pinned handshake and the dial attestation, no §8.6 signature, and
   * every status the member chose kept (its 403 is "trick reads are off", its 404 an older member). The
   * budget is the route's own, {@link TRICKS_INPUTS_BUDGET_MS}, and the call is never retried. The body is
   * not read here: the caller reads it up to its own cap.
   */
  tricksInputs(link: CrewLink, payload: string): Promise<PeerOutcome<Response>> {
    return this.proxy(
      link,
      TRICKS_INPUTS_ROUTE,
      undefined,
      { method: "POST", headers: { "content-type": "application/json" }, body: payload, bodyDeadlineMs: wholeDeadlineMs(TRICKS_INPUTS_BUDGET_MS) },
      TRICKS_INPUTS_BUDGET_MS,
      false,
    );
  }

  /** A crew call whose JSON body the lead consumes. */
  async json(
    link: CrewLink,
    route: string,
    params?: Record<string, string>,
    init: CrewRequestInit = {},
    budgetMs?: number,
    sign = true,
  ): Promise<PeerOutcome<JsonValue>> {
    const outcome = await this.raw(link, route, params, init, budgetMs, sign);
    if (!outcome.ok) return outcome;
    try {
      const value: JsonValue = await outcome.value.json();
      return { ...outcome, value };
    } catch (err) {
      // A body cut off by the lead's own limits (guarded-body.ts) is a member out of reach this time, in
      // the same shape as a dial that timed out; a cut on the clock is this process's own, so §10.4 may
      // re-ask on the patient budget, as it does after a header timeout.
      if (err instanceof BodyRefused) return this.fail({ state: "unreachable", reason: `${route}: ${err.message}`, timedOut: err.idle });
      // A body that will not parse, from a peer whose version header matched, is a broken peer — not
      // a version problem. §7's rule runs the other way (a version mismatch is never *reported* as a
      // parse error) and is already applied in `raw()`, before a byte of body is read.
      return this.fail({ state: "unreachable", reason: `${route}: malformed response body` });
    }
  }

  /**
   * A crew call whose `Response` the lead hands on untouched, with **every status the peer chose
   * preserved** — the proxied reads and forwarded writes of §9.1/§5.
   *
   * This is {@link PeerClient.raw} minus its `!res.ok ⇒ unreachable` rule, and the difference is the
   * entire point: `raw` is for bodies the lead consumes, where a 404 is a broken peer; `proxy` is for
   * responses the phone consumes, where the peer's `304`, `404`, `405`, `409`-from-a-handler and
   * `413` are the *answer* and flattening them into "unreachable" would destroy exactly the fidelity
   * §9.1 asks for — most sharply the `304`, which is the whole conditional-GET win.
   *
   * The link's own refusals are still failures, not answers: an unadmitted 401 carries no crew
   * headers by construction (§8.5), so it never reaches the phone as a 401 the operator would read as
   * *their* credentials failing. A peer's own gate refuses with crew headers attached and is passed
   * through, because that refusal is the peer's write-level check doing its job (§12).
   *
   * The body is never read here, so an ETag and a byte-for-byte mirror survive the hop.
   *
   * `budgetMs` is how a forwarded WRITE takes {@link WRITE_BUDGET_MS} instead of the poll budget
   * (§10.1). Absent — every forwarded read — is the poll budget plus a cold link's bootstrap credit,
   * exactly as before. `forward.ts` is the only caller that passes it, and it passes it on the same
   * read/write split §5 and §10.3 are already written in terms of.
   *
   * `sign` is false for every forward, whose body is a stream (§8.6). One caller passes true: a
   * member's walky talky message to its lead (§21), whose body is a small JSON string and whose route
   * is in the signed set, and which reads the lead's own status (a 404 is an older lead).
   */
  async proxy(
    link: CrewLink,
    route: string,
    params?: CrewParams,
    init: CrewRequestInit = {},
    budgetMs?: number,
    sign = false,
  ): Promise<PeerOutcome<Response>> {
    return this.dial(link, route, params, init, "passthrough", budgetMs, sign);
  }

  /**
   * A crew call whose `Response` the lead hands on untouched, refusing any non-2xx.
   *
   * The body is not read here, so an ETag and a byte-for-byte mirror survive the hop.
   */
  async raw(
    link: CrewLink,
    route: string,
    params?: Record<string, string>,
    init: CrewRequestInit = {},
    budgetMs?: number,
    sign = true,
  ): Promise<PeerOutcome<Response>> {
    return this.dial(link, route, params, init, "consumed", budgetMs, sign);
  }

  /**
   * The one dial, and there is one prefix on it: `/crew/v1/*`, always.
   *
   * 1.8.0 held a fallback to 1.7.0's old prefix for one release, so a member could follow a lead that
   * was still on 1.7.0 (CREW_PROTOCOL.md §0.1, ADR 0039). 1.9.0 removed it. A lead that does not answer a
   * crew protocol header now lands on the headerless ladder below, which reaches `incompatible`
   * naming the version this build speaks, and the remedy is named by the lead's own preflight
   * (`PROTOCOL_FLOOR_VERSION` in `cli/update-check.ts`, ADR 0045).
   *
   * `mode` decides only what a non-2xx status means — everything before that (the credential, the
   * URL, the budget, the version check, §7's 409) is identical by construction, because two dial
   * paths would be two places for a crew request to forget its `Authorization`.
   */
  private async dial(
    link: CrewLink,
    route: string,
    params: CrewParams | undefined,
    init: CrewRequestInit,
    mode: "consumed" | "passthrough",
    // The one knob a caller may widen, and three callers do: the verdict probe's patient budget
    // (§10.4), §19's fresh preflight, and a forwarded WRITE on WRITE_BUDGET_MS (§10.1's 2026-09-08
    // amendment). Everything else runs on the strict per-poll one — except for the single bootstrap
    // attempt a cold link is owed, which is chosen below and can never repeat while the link stays
    // down. An explicit budget bypasses `takeDataBudget` outright, so a widened call spends no
    // bootstrap credit and never shows up in the sweep's budget accounting. Nothing on the SWEEP may
    // widen itself by hand; that rule is what keeps a slow peer from stalling the lead's snapshot
    // every poll.
    budgetMs?: number,
    // Whether a §8.6 REQUEST signature may ride this call, when this client holds a key. Two callers
    // say no, and for two different reasons: `proxy` streams its body (a signature over a stream
    // cannot be computed without buffering it, §8.6's own trade), and `takeover` is dialled by a
    // machine that is not in the receiver's roster, where a signature could only ever be a refusal.
    sign = true,
  ): Promise<PeerOutcome<Response>> {
    const secret = this.deps.secret();
    if (secret === null || secret === "") {
      // Never send an unauthenticated crew request. A missing secret is a local fault (not in a crew,
      // or a store that failed to load), and probing a peer without a credential would teach an
      // operator's logs nothing while looking exactly like an attack.
      return this.fail({ state: "unreachable", reason: "no crew secret", attempted: false });
    }
    const built = crewUrl(link.address, route, params);
    if (built === null) {
      return this.fail({ state: "unreachable", reason: `unusable address: ${link.address}`, attempted: false });
    }
    const url = built;
    // Chosen AFTER the two pre-flight refusals above, so a missing secret or an unusable address —
    // neither of which touches a socket — can never spend a link's one bootstrap credit.
    const timeoutMs = budgetMs ?? this.takeBudget(link);

    const device = this.deps.device?.() ?? null;
    const headers = new Headers(init.headers);
    headers.set("authorization", `Bearer ${secret}`);
    headers.set(PROTOCOL_HEADER, String(CREW_PROTOCOL_VERSION));
    headers.set(MEMBER_HEADER, this.deps.self);
    // A member answers in gzip (CREW_PROTOCOL.md §9.1, ADR 0161), and the runtime inflates it as a
    // stream; the size limit below counts the inflated bytes. Set for EVERY dial, so the phone's own
    // `accept-encoding` never reaches the member hop.
    headers.set("accept-encoding", "gzip");
    // A per-call device (a forwarded phone request, §12) wins over the client-wide one: it is the
    // operator the LEAD authenticated for *this* action, where the client-level source is a process
    // default with no request behind it. Authorization/protocol/member are NOT negotiable this way —
    // they are set unconditionally above, so nothing a caller passes can shape the link's own claims.
    if (!headers.has(DEVICE_HEADER) && device !== null && device !== "") {
      headers.set(DEVICE_HEADER, encodeDeviceHeader(device));
    }

    // §8.6's signature, when this client holds an identity key. Signed over the body **as it will be
    // sent** — hence the requirement that `init.body` be a string here: a stream could not be hashed
    // without consuming it, and a signature over bytes other than the ones on the wire is worse than
    // none. Every signed route's body is a small JSON literal built by a verb, so this costs nothing.
    // Both signatures share ONE timestamp, because they share the header that carries it and a
    // second stamp would be a second freshness claim about one request.
    const stampedAt = this.now();
    const method = init.method ?? "GET";
    const path = new URL(url).pathname;
    if (this.deps.sign !== undefined && sign) {
      const body = typeof init.body === "string" ? init.body : "";
      headers.set(TIMESTAMP_HEADER, String(stampedAt));
      headers.set(SIGNATURE_HEADER, this.deps.sign({ method, path, body, timestamp: stampedAt }));
    }
    // The dial attestation rides EVERY call, not a closed set: it hashes no body, so there is no
    // streamed upload to pull into memory and therefore no reason to confine it (§8.6).
    if (this.deps.dialSign !== undefined) {
      headers.set(TIMESTAMP_HEADER, String(stampedAt));
      headers.set(DIAL_HEADER, this.deps.dialSign({ method, path, timestamp: stampedAt, to: link.memberId }));
    }

    // `controller` is the header budget and the limits' own stop; the dial also ends on the caller's signal
    // (a phone that went away) and, for a body read in full, on its total deadline from here. A download
    // that streams on has its long total limit in the body's own reader (`endsAt` below), whose timer ends
    // with the body: a 10-minute `AbortSignal.timeout` cannot be cleared and would outlive every download.
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const deadlineMs = mode === "consumed" ? bodyDeadlineMs(timeoutMs) : init.bodyDeadlineMs;
    const deadline = deadlineMs === undefined ? undefined : AbortSignal.timeout(deadlineMs);
    const streamEndsAt = performance.now() + (this.deps.streamDeadlineMs ?? STREAM_DEADLINE_MS);
    const outer = init.signal ?? undefined;
    const signals = [controller.signal, deadline, outer].filter((signal): signal is AbortSignal => signal !== undefined);
    // Never pass a signal that outlives the dial (one shared across dials): `any` keeps it joined.
    const signal = AbortSignal.any(signals);
    let res: Response;
    try {
      // `tls` rides the init: Bun's fetch takes the pinned material per request, so there is no agent
      // to construct, cache or invalidate — the pin is read fresh on every dial, from the store.
      const tls = this.deps.tls?.(link);
      const { bodyMax: _cap, bodyDeadlineMs: _deadline, signal: _outer, ...sent } = init;
      // `redirect` is set AFTER the caller's init, so no caller can turn following back on. A crew dial
      // never follows a redirect: a followed hop would carry this request, its body, the member and
      // device headers and the dial attestation to an address the far side picked, and hand that
      // address's answer back as the peer's (§9.1). `manual` rather than `error`, because the 3xx is
      // then handed back and its target can be named in the reason below.
      const dialInit: CrewRequestInit = { ...sent, headers, signal, redirect: "manual" };
      // Assigned, never conditionally spread: an unpinned link must carry NO `tls` key at all.
      if (tls) dialInit.tls = tls;
      res = await this.deps.fetch(url, dialInit);
      // A response — ANY response — means the handshake completed and the pool holds a connection the
      // next strict-budget request can ride. Status is irrelevant here; it is read further down.
      this.settle(link, true);
    } catch (err) {
      // A caller that went away says nothing about the link, so it does not cool it.
      const callerLeft = outer?.aborted === true;
      if (!callerLeft) this.settle(link, false);
      // Timeout, connection refused, DNS, TLS — one state, because the phone's answer is the same in
      // all of them: last-good state, marked stale (§10.2). The peer's address is named; the secret
      // never appears in a reason string, and nothing here interpolates one.
      const aborted = !callerLeft && (controller.signal.aborted || deadline?.aborted === true);
      const reason = callerLeft ? "the caller went away" : aborted ? `timed out after ${timeoutMs}ms` : errorReason(err);
      // `attempted` is left absent, i.e. "possibly sent". The runtime does not tell us whether the
      // request had already been written when the socket died, and §10.3 is explicit that an
      // unresolvable ambiguity is surfaced rather than guessed.
      //
      // `timedOut` is NOT the same ambiguity: the abort is this process's own clock firing, so it is
      // known rather than guessed, and it is what lets §10.4 tell a slow link from a dead host.
      if (callerLeft) return this.fail({ state: "unreachable", reason: `${route}: ${reason}`, timedOut: false, callerLeft: true });
      return this.fail({ state: "unreachable", reason: `${route}: ${reason}`, timedOut: aborted });
    } finally {
      clearTimeout(timer);
    }

    // ── A redirect is a failed dial, before anything else is read ────────────
    // No collie answers a crew route with a redirect, so a 3xx is a peer that answers wrongly: the
    // same `unreachable` a non-2xx is, whatever version it claims and in either mode, so a forwarded
    // answer can never hand the phone a `Location`. Its body is not read, only cancelled.
    if (isRedirectAnswer(res)) {
      void res.body?.cancel().catch(() => undefined);
      return this.fail({ state: "unreachable", reason: `${route}: ${redirectReason(res, url)}` });
    }
    // ── Every body under the limits of guarded-body.ts ──────────────────────
    // The header budget ended above. From here the bytes the lead reads (inflated by the runtime) are
    // counted against the size limit; a body read in full ends by its deadline, and only a download that
    // streams on keeps an idle limit and its long end time.
    const cut: BodyLimit = {
      max: init.bodyMax ?? (mode === "consumed" ? CREW_JSON_MAX : CREW_BODY_MAX),
      onStop: () => controller.abort(),
      late: () => deadline?.aborted === true,
    };
    const limit: BodyLimit = deadline === undefined ? { ...cut, idleMs: Math.max(timeoutMs, BODY_IDLE_MS), endsAt: streamEndsAt } : cut;
    res = limitedResponse(res, limit);

    // ── Version first, before status and before the body ─────────────────────
    // §7: "The lead applies the same rule to a peer's RESPONSE header: a reply with a version it
    // cannot read is a mismatch, not a parse error." Reading the body first would turn a v2 peer's
    // perfectly well-formed answer into a parse failure and hide the real cause.
    const received = parseProtocolHeader(res.headers.get(PROTOCOL_HEADER));

    // An answer that NAMES a version tells us the peer is speaking, whatever it said. That ends any
    // headerless run, so a peer that restarts behind a proxy starts from zero the next time.
    if (received !== null) this.headerless.delete(link.memberId);
    if (received === null && res.status === 401) {
      // An unadmitted caller gets a bare 401 with NO version banner (§8.5, `unauthorizedResponse`).
      // That is the shape of a rotated secret or a dropped pin, and §10.2 files an auth failure under
      // `unreachable` — not `incompatible`, which would put it on the slow backoff and leave the
      // operator waiting ten minutes after fixing the very thing `crew status` told them to fix.
      //
      // It does NOT count as a headerless run. This branch already names the cause the operator can
      // act on, and a run counted here would put a wrong secret on the ten minute ladder, which is
      // the exact cost the branch above was written to avoid.
      // `authRefused` is what lets the operator-facing split call this Attention rather than
      // Reconnecting (§10.2): the peer answered, so there is nothing to wait for.
      return this.fail({
        state: "unreachable",
        reason: `${route}: refused by the peer (unauthorized)`,
        authRefused: true,
      });
    }
    if (received === null) {
      // MISSING is not FOREIGN (§7). A missing header says we learned NOTHING about this peer's
      // version: a proxy in front of a peer that is restarting, a 502 from a reverse proxy, a 404
      // from a wrong path, a solo collie that answers no crew route at all (§11). None of them is a
      // skew, and filing them as `incompatible` puts a peer that will be back in seconds on the
      // 30/120/600 s ladder.
      //
      // The MECHANISM is proved on the dev crew, 2026-09-08: a peer's port fronted by a plain 200
      // that carries no header made a 1.6.0 lead log `incompatible (snapshot: peer answered protocol
      // none, this build speaks 1), next dial in 30s`, then `in 120s`. That reproduction is induced.
      // It says what this branch does; it does NOT say this is what happened on 2026-09-07, and the
      // spec keeps the competing story open. See `.tracker/M20-crew-keeps-sight/03-*.md` → Evidence.
      //
      // The rule is BOUNDED by {@link HEADERLESS_PATIENCE_MS}, in seconds and not in answers: past
      // that the member falls onto the incompatible ladder, so a peer that is truly foreign is not
      // dialled at the poll rate for ever.
      const since = this.headerless.get(link.memberId) ?? this.now();
      this.headerless.set(link.memberId, since);
      const waited = this.now() - since;
      if (waited < HEADERLESS_PATIENCE_MS) {
        // The STATUS rides the reason: a 502 and a 503 are the same verdict and not the same story,
        // and the operator is the one who can tell a proxy from a peer. So does the time already
        // spent, once there is any, so the move onto the ladder is not a surprise when it comes.
        const seconds = Math.floor(waited / 1000);
        const plain = `${route}: peer answered ${res.status} with no crew protocol header`;
        return this.fail({
          state: "unreachable",
          reason: seconds < 1 ? plain : `${plain}, ${seconds}s so far`,
        });
      }
      return this.fail({
        state: "incompatible",
        reason: `${route}: peer answered ${res.status} with no crew protocol header for over ${Math.round(HEADERLESS_PATIENCE_MS / 1000)}s, this build speaks ${CREW_PROTOCOL_VERSION}`,
        expected: CREW_PROTOCOL_VERSION,
        received: null,
      });
    }
    if (received !== null && received !== CREW_PROTOCOL_VERSION) {
      const mismatch = this.fail({
        state: "incompatible",
        reason: `${route}: peer answered protocol ${received}, this build speaks ${CREW_PROTOCOL_VERSION}`,
        expected: CREW_PROTOCOL_VERSION,
        received,
      });
      return mismatch;
    }
    if (res.status === 409) {
      // TWO answers share this status, and the body's `code` is what tells them apart (§18.10). The
      // body is read ONCE and both readings come off that one record: a second `res.json()` would
      // throw on a consumed stream, and re-reading is how two answers to one question drift apart.
      const body = await read409(res);
      const conflict = leadConflictOf(body);
      if (conflict !== null) {
        // Not a version skew and not a refusal: this member answered precisely, and what it said is
        // that the caller's whole premise about who leads is out of date (§10.2's fourth state).
        return this.fail({
          state: "conflicted",
          reason: `${route}: ${conflict.error}`,
          leadMemberId: conflict.leadMemberId,
          warrantGeneration: conflict.warrantGeneration,
          warrant: conflict.warrant,
        });
      }
      // §18.14's label collision, and it is a REFUSAL rather than a skew. The receiver read this body
      // perfectly and declined it for a reason on its own disk, so classifying it as `incompatible`
      // would blame the protocol for a duplicate device label — and would leave the lead unable to
      // name the labels, which is the one thing its operator can act on.
      const collision = pairingCollisionOf(body);
      if (collision !== null) {
        return this.fail({
          state: "refused",
          reason: `${route}: ${collision.error}`,
          code: PAIRING_LABEL_COLLISION,
          status: res.status,
          labels: collision.labels,
        });
      }
      // The peer refused *us* for skew (§7). It already named both sides; the body is the reason
      // string the operator sees verbatim in `crew status`, so it is read rather than paraphrased.
      // NOT a fallback trigger, and deliberately not: reaching this branch means the far side stamped
      // THIS build's version in the header (the mismatch above returned otherwise), so whatever its
      // body says about versions, it is not a 1.7.0 collie. The overlap reads the header and the
      // status, never a body (§0.1).
      const mismatch = readMismatch(body);
      return this.fail({
        state: "incompatible",
        reason: `${route}: ${mismatch.reason}`,
        expected: mismatch.expected,
        received: mismatch.received,
      });
    }
    if (mode === "consumed" && res.status === 403) {
      // An honest post-admission refusal (§14.3), if it carries a `code`. A bare 403 without one is
      // left to the rule below: this branch classifies only what the protocol defined, so a fronting
      // proxy's own 403 never masquerades as a considered answer from a member.
      const refusal = await readRefusal(res);
      if (refusal !== null) {
        return this.fail({ state: "refused", reason: refusal.error, code: refusal.code, status: res.status });
      }
    }
    if (mode === "consumed" && !res.ok) {
      // Includes 401 — an auth failure is `unreachable`, per §10.2's table, and not a distinct state:
      // a rotated secret and a pulled cable both mean "the lead cannot see this member right now".
      return this.fail({ state: "unreachable", reason: `${route}: HTTP ${res.status}` });
    }

    return {
      ok: true,
      value: res,
      status: res.status,
      member: res.headers.get(MEMBER_HEADER),
      receivedAt: this.now(),
      date: httpDate(res.headers.get("date")),
    };
  }

  /**
   * The budget for one data dial, spending this link's bootstrap credit if it is owed one.
   *
   * With no patient budget wired there is nothing to spend and nothing to remember, so the strict
   * budget is returned untouched — the pre-2026-08-19 behaviour, exactly.
   */
  private takeBudget(link: CrewLink): number {
    const patient = this.deps.patientTimeoutMs;
    if (patient === undefined) return this.deps.timeoutMs;
    const taken = takeDataBudget(this.warmth.get(link.address) ?? COLD_LINK, this.deps.timeoutMs, patient);
    this.warmth.set(link.address, taken.next);
    return taken.budgetMs;
  }

  /**
   * A member has left the roster: drop what this client remembers about it.
   *
   * Both maps are bounded by the ids and addresses this process has seen, so leaving them would be
   * untidy rather than a leak. It is the VERDICT that makes this worth a call: a member pruned while
   * its headerless run was nearly spent, then enrolled again under the same id, would inherit that
   * run and land on the ladder on its first headerless answer. The lead calls this where it prunes
   * its other per-member memory, so there is one place that forgets a member.
   */
  forget(memberId: string, address?: string): void {
    this.headerless.delete(memberId);
    if (address !== undefined) this.warmth.delete(address);
  }

  /** Remember whether this link's transport reached the far side. See {@link foldWarmth}. */
  private settle(link: CrewLink, reached: boolean): void {
    this.warmth.set(link.address, foldWarmth(this.warmth.get(link.address) ?? COLD_LINK, reached));
  }

  private fail(failure: PeerFailure): PeerOutcome<never> {
    return { ok: false, ...failure, receivedAt: this.now() };
  }
}

/**
 * Run one call against every member, **concurrently** (§10.1: "N peers must not add N round trips of
 * latency"). Bounded by each call's own budget, so the whole sweep finishes within one budget rather
 * than N of them.
 *
 * `Promise.all` over already-failure-valued calls is safe by construction: nothing in this module
 * rejects, so the sweep cannot lose a healthy peer's answer to a sick peer's throw. A caller passing
 * a `run` that *does* throw gets the throw — that is its bug, not a state to invent here.
 */
export async function sweepPeers<T>(
  links: readonly CrewLink[],
  run: (link: CrewLink) => Promise<T>,
): Promise<Map<string, T>> {
  const results = await Promise.all(links.map(async (link) => [link.memberId, await run(link)] as const));
  return new Map(results);
}

/**
 * An HTTP `Date` header as epoch ms. Tolerant by construction: absent, empty or unparseable all read
 * as `null`, because a diagnostic that guesses a timestamp is worse than one that says it cannot tell.
 */
function httpDate(raw: string | null): number | null {
  if (raw === null || raw.trim() === "") return null;
  const ms = Date.parse(raw);
  return Number.isFinite(ms) ? ms : null;
}

/** The longest redirect target a reason names: the `Location` is the far side's text, so it is cut. */
export const REDIRECT_TARGET_MAX = 80;

/**
 * Whether a crew answer is a redirect, in either shape a runtime with `redirect: "manual"` reports it:
 * an `opaqueredirect` (the browser shape) or the 3xx itself (Bun's). A `304` is NOT one: it is the
 * peer's honest answer to a passed-on `If-None-Match` (§9.1), and refusing it would cost every poll a
 * full body.
 */
export function isRedirectAnswer(res: Response): boolean {
  if (res.type === "opaqueredirect") return true;
  return res.status >= 300 && res.status < 400 && res.status !== 304;
}

/**
 * The reason for a refused redirect, as `crew status` and the logs print it.
 *
 * It names the target's ORIGIN only (scheme, host, port), resolved against the dialled URL so a
 * relative `Location` names the peer's own origin. Never the path or the query, which can carry
 * anything, and never the credentials of a `user:pass@` (the URL's `host` holds none). The far side
 * wrote the `Location`, so what is left is cut to printable ASCII and {@link REDIRECT_TARGET_MAX}.
 */
export function redirectReason(res: Response, dialled: string): string {
  const status = res.type === "opaqueredirect" ? "a redirect" : `a redirect (${String(res.status)})`;
  const target = redirectTarget(res.headers.get("location"), dialled);
  return `the peer answered ${status} ${target}, and a crew dial never follows one`;
}

/** `to <origin>` for a redirect's `Location`, bounded as {@link redirectReason} says. Exported for `crew join`. */
export function redirectTarget(location: string | null, dialled: string): string {
  if (location === null || location === "") return "with no target";
  let parsed: URL;
  try {
    parsed = new URL(location, dialled);
  } catch {
    return "to an address that does not parse";
  }
  if (parsed.host === "") return "to an address with no host";
  const origin = `${parsed.protocol}//${parsed.host}`.replace(/[^\x21-\x7e]/g, "?");
  const cut = origin.length > REDIRECT_TARGET_MAX ? `${origin.slice(0, REDIRECT_TARGET_MAX - 3)}...` : origin;
  return `to ${cut}`;
}

/** The record inside a parsed JSON body, or null when the body isn't one (a scalar, an array). */
function asRecord(value: JsonValue | undefined): JsonObject | null {
  if (value === null || value === undefined || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  return value;
}

/**
 * The reason string for a transport throw, with no secret and no stack in it — and in Collie's
 * voice rather than the runtime's.
 *
 * **Why the translation lives here.** Bun's connection error is written for a browser console:
 * "Unable to connect. Is the computer able to access the url?" — *the* computer, *the* url, a
 * question rather than a statement. It reached three surfaces verbatim: `crew status`'s link line,
 * the 503 body a phone reads, and `collie leave`'s warning. All three read this one field, so this
 * is the single funnel where a caught transport error becomes a Collie sentence; wrapping it at any
 * one of the three would have left the other two speaking browser.
 *
 * The raw string is NOT kept beside the translation. There is no debug channel in this process to
 * put it on, and inventing one to hold a string this table already names would be a worse trade
 * than losing it. An error the table does not recognise is passed through UNCHANGED — an unknown
 * failure the operator can search for beats a confident sentence that describes the wrong thing.
 */
function errorReason<T>(err: T): string {
  if (!(err instanceof Error)) return "request failed";
  // Node's TLS errors and Bun's say WHICH way a handshake failed in `code` (`DEPTH_ZERO_SELF_SIGNED_CERT`,
  // `ERR_TLS_CERT_ALTNAME_INVALID`, `CERT_HAS_EXPIRED`), and the message is often the same short phrase
  // for all of them. Only the three TLS rows read it; every other row, and the pass-through, see the
  // message alone, because Bun's own codes (`FailedToOpenSocket`) say nothing the message does not.
  const code = "code" in err && typeof err.code === "string" ? err.code : undefined;
  return operatorReason(err.message === "" ? err.name : err.message, code);
}

/**
 * One runtime failure string as an operator reads it. Exported for its own test, and pure.
 *
 * Each entry says what the far side DID, in the fewest words that still distinguish it from the
 * others — because that distinction is the whole diagnostic value of this line. "Nothing accepted a
 * connection" sends the operator to the service; "does not resolve" sends them to the address;
 * "certificate was not accepted" sends them to the pin or the front door (what is left of it once the
 * three sharper TLS rows have had their turn). Deliberately none of them
 * guesses a remedy: this string is rendered under a member row that already carries the address, the
 * role and the pin, and the surfaces that own a remedy print their own.
 */
export function operatorReason(raw: string, code?: string): string {
  // The code is offered to the TLS rows ONLY. Offered to the rest, Bun's `FailedToOpenSocket` (an
  // address it cannot use at all) would match /socket/ and be reported as a closed connection.
  const withCode = `${code ?? ""} ${raw}`.toLowerCase();
  for (const [pattern, reason] of TLS_REASONS) {
    if (pattern.test(withCode)) return reason;
  }
  const text = raw.toLowerCase();
  for (const [pattern, reason] of TRANSPORT_REASONS) {
    if (pattern.test(text)) return reason;
  }
  return raw;
}

const TLS_REASONS: readonly (readonly [RegExp, string])[] = [
  // The three TLS failures that used to share one sentence, read FIRST, against code plus
  // message. The altname row has to sit above the DNS row of {@link TRANSPORT_REASONS}: Node's message
  // for it lists the certificate's names as "DNS:host", and the lowercased text would otherwise be read
  // as a resolution failure. None of the three can match the "unknown certificate verification"
  // catch-all there, which says nothing about a certificate.
  //
  // A dial pins the member's own certificate as its only trust anchor (§8.1). So a certificate that
  // does not chain to it, whether self-signed, issued by nobody the dial knows, or simply not the one
  // pinned, reads the same: what answered was not the pinned member. That is the symptom of a wrong
  // port (issue 334: a portless address dials :443) as much as of a member whose certificate changed.
  [
    /err_tls_cert_altname_invalid|altnames?|does not match certificate/,
    "the certificate does not match the name dialled",
  ],
  [
    /cert_has_expired|cert_not_yet_valid|certificate has expired|not yet valid/,
    "the certificate is expired or not yet valid, check the clocks on both machines",
  ],
  [
    /depth_zero_self_signed_cert|self.signed certificate|unable to verify the first certificate|unable to get local issuer certificate/,
    "something other than the pinned member answered at this address (wrong port, another service, or a changed certificate)",
  ],
];

const TRANSPORT_REASONS: readonly (readonly [RegExp, string])[] = [
  // Bun's browser-voiced default, plus the platform spellings of the same event.
  [/unable to connect|connection refused|econnrefused|connectionrefused/, "nothing accepted a connection at this address"],
  [/unable to resolve|enotfound|getaddrinfo|dns/, "this address does not resolve"],
  [/econnreset|epipe|socket|closed unexpectedly|connection closed/, "the connection closed before an answer arrived"],
  // Bun's CATCH-ALL, and it must be read before the row below it. `UNKNOWN_CERTIFICATE_VERIFICATION_
  // ERROR` / "unknown certificate verification error" is what Bun throws when the far side answered
  // the ClientHello with something that is not TLS at all — the case being a member that came up
  // SOLO and therefore built no pinned listener, while the lead still dialled it `https://`
  // (`crewUrl`'s default scheme). Confirmed 2026-09-13 on the dev crew, and reproduced against a
  // plain `Bun.serve` with a real pinned `ca`.
  //
  // The generic row below matched it on the word "certificate" and said "the TLS certificate was not
  // accepted", which sent the operator to the pin. There was no certificate and no handshake: the
  // remedy was to re-enrol the member, and the pin was the one thing that was fine. So this row
  // names the observable fact instead, and leaves the pin out of it.
  //
  // `cli/crew.ts` reads the SAME event off `join`'s dial (`looksLikePlaintextListener`) and already
  // tells the operator the host "answers over plain HTTP, not HTTPS". One event, one sentence.
  [/unknown.certificate.verification/, "this address answers over plain HTTP, not HTTPS"],
  // Anything the TLS layer refused: an unmatched pin, an expired or untrusted certificate, a front
  // door presenting one this member was never told to expect (§8.1).
  [/certificate|self.signed|tls|ssl|handshake/, "the TLS certificate was not accepted"],
  [/ehostunreach|enetunreach|network is unreachable|no route to host/, "there is no route to this address"],
  // ETIMEDOUT only. A message that already carries a DURATION ("timed out after 1200ms" — this
  // client's own abort, and the OS's own wording where it gives one) is passed through: the number
  // is the diagnostic, and §10.4's budget conversation cannot be had without it.
  [/etimedout/, "the connection timed out"],
];

/**
 * Read a `403` body as §14.3's refusal — `{ error, code }` — or `null` when it is not one.
 *
 * Both fields are required: the `code` is what makes this a refusal the protocol defined rather than
 * an opaque 403 from something in front of the member, and the `error` is the sentence the operator
 * will read verbatim. Anything else falls through to the ordinary "HTTP 403 ⇒ unreachable" rule.
 */
async function readRefusal(res: Response): Promise<{ error: string; code: string } | null> {
  try {
    const raw: JsonValue = await res.json();
    const body = asRecord(raw);
    const error = typeof body?.error === "string" ? body.error : null;
    const code = typeof body?.code === "string" ? body.code : null;
    return error === null || code === null || code === "" ? null : { error, code };
  } catch {
    return null;
  }
}

/** The longest registry name this reader will republish. Every shipped adapter name is far shorter. */
const MUX_NAME_MAX = 64;

/** The most capability answers, refused key spellings and notes one member's block may carry. */
const MUX_ROWS_MAX = 256;

/** The longest single string inside a block: one refused key spelling, or one adapter note. */
const MUX_TEXT_MAX = 1024;

/**
 * One member's own multiplexer block off a `hello` answer, or `null` when that answer said nothing
 * about it (M22/03).
 *
 * `null` for every shape this build cannot read as a block, and `null` means **"use the lead's
 * answer"** — never "every capability present". A peer older than this amendment omits the field, a
 * peer whose bridge holds no adapter omits it too, and both keep producing exactly the reading the
 * phone gives them today.
 *
 * **Bounded, and re-checked field by field, because the lead REPUBLISHES this** to a phone on
 * `/api/config?host=<member>`. Every string is length-capped and every collection is row-capped, so
 * a member cannot make the lead serve an unbounded body on a route the phone polls on every page
 * load.
 *
 * **Unknown capability keys are KEPT, deliberately.** `capabilities` is total for the version of the
 * bridge that built it, not for every version a client may know (`bridge/types.ts`), so a key this
 * lead has never heard of is a NEWER member answering honestly. Filtering it out would erase an
 * answer for a phone that does know the key, and the whole module is built on an absent key reading
 * as capable. `logoUrl` is the one field dropped, and the peer already omits it: a path only answers
 * on the machine that serves it.
 */
export function parseMuxReport(value: JsonValue): MuxConfig | null {
  const rec = asRecord(value);
  if (rec === null) return null;
  const block = asRecord(rec[CREW_MUX_FIELD]);
  if (block === null) return null;
  const name = typeof block.name === "string" ? block.name.trim() : "";
  if (name === "" || name.length > MUX_NAME_MAX) return null;
  const declared = asRecord(block.capabilities);
  if (declared === null) return null;
  const capabilities: Record<string, boolean> = {};
  for (const [key, answer] of Object.entries(declared).slice(0, MUX_ROWS_MAX)) {
    if (typeof answer === "boolean") capabilities[key] = answer;
  }
  const notes: Record<string, string> = {};
  for (const [key, note] of Object.entries(asRecord(block.notes) ?? {}).slice(0, MUX_ROWS_MAX)) {
    if (typeof note === "string" && note.length <= MUX_TEXT_MAX) notes[key] = note;
  }
  const unsupportedKeys = (Array.isArray(block.unsupportedKeys) ? block.unsupportedKeys : [])
    .filter((k): k is string => typeof k === "string" && k.length <= MUX_TEXT_MAX)
    .slice(0, MUX_ROWS_MAX);
  // SAFETY: both records are string-keyed collections of the value type the wire field declares,
  // checked entry by entry above. The nominal key type is a union of the capability names THIS build
  // knows, and the cast is what lets a newer member's extra key survive — see the note above.
  const wire: MuxConfig = {
    name,
    capabilities: capabilities as MuxConfig["capabilities"],
    unsupportedKeys,
    notes: notes as MuxConfig["notes"],
  };
  // Assigned, never conditionally spread: an unreadable value must leave NO key, so the phone's own
  // absent-means rule answers it rather than a null this reader invented.
  const spaces = block.spaces;
  if (spaces === "one" || spaces === "many") wire.spaces = spaces;
  const latency = asRecord(block.topologyLatency);
  if (latency?.kind === "push") wire.topologyLatency = { kind: "push" };
  if (latency?.kind === "bounded" && typeof latency.ms === "number" && Number.isFinite(latency.ms)) {
    wire.topologyLatency = { kind: "bounded", ms: latency.ms };
  }
  return wire;
}

/**
 * One member's Surface reader version off a `hello` answer, or `null` when it sent none (M56 spec 09).
 * Only a positive safe integer counts; every other shape reads as "said nothing", which refuses no
 * link and is never read as version 0.
 */
export function parseSurfaceVersion(value: JsonValue): number | null {
  const version = asRecord(value)?.[CREW_SURFACE_FIELD];
  return typeof version === "number" && Number.isSafeInteger(version) && version > 0 ? version : null;
}

/**
 * The client path's version off a `hello` answer (M109 spec 04b), or `null` when it sent none. Read like
 * {@link parseSurfaceVersion}: only a positive safe integer counts.
 */
export function parseClientForward(value: JsonValue): number | null {
  const version = asRecord(value)?.[CREW_CLIENT_FORWARD_FIELD];
  return typeof version === "number" && Number.isSafeInteger(version) && version > 0 ? version : null;
}

/**
 * The placement grammar off a `hello` answer (M110), or `null` when it sent none. Read like
 * {@link parseSurfaceVersion}: only a positive safe integer counts.
 */
export function parseLaunchPlace(value: JsonValue): number | null {
  const version = asRecord(value)?.[CREW_LAUNCH_PLACE_FIELD];
  return typeof version === "number" && Number.isSafeInteger(version) && version > 0 ? version : null;
}

/**
 * The suggested-prompts list's number off a `hello` answer (ADR 0200), or `null` when it sent none. Read
 * like {@link parseSurfaceVersion}: only a positive safe integer counts.
 */
export function parseSuggestionsVersion(value: JsonValue): number | null {
  const version = asRecord(value)?.[CREW_SUGGESTIONS_FIELD];
  return typeof version === "number" && Number.isSafeInteger(version) && version > 0 ? version : null;
}

/**
 * The file mention's number off a `hello` answer (ADR 0203), or `null` when it sent none. Read like
 * {@link parseSurfaceVersion}: only a positive safe integer counts.
 */
export function parseMentionVersion(value: JsonValue): number | null {
  const version = asRecord(value)?.[CREW_MENTION_FIELD];
  return typeof version === "number" && Number.isSafeInteger(version) && version > 0 ? version : null;
}

/**
 * The seen route's number off a `hello` answer (ADR 0201), or `null` when it sent none. Read like
 * {@link parseLaunchPlace}: only a positive safe integer counts.
 */
export function parsePaneSeen(value: JsonValue): number | null {
  const version = asRecord(value)?.[CREW_PANE_SEEN_FIELD];
  return typeof version === "number" && Number.isSafeInteger(version) && version > 0 ? version : null;
}

/** The order route's number off a `hello` answer (ADR 0202), or `null` when it sent none. Read like {@link parsePaneSeen}. */
export function parseOrder(value: JsonValue): number | null {
  const version = asRecord(value)?.[CREW_ORDER_FIELD];
  return typeof version === "number" && Number.isSafeInteger(version) && version > 0 ? version : null;
}

/** The relation contract's number off a `hello` answer (ADR 0204), or `null` when it sent none. Read like {@link parsePaneSeen}. */
export function parsePaneRelation(value: JsonValue): number | null {
  const version = asRecord(value)?.[CREW_PANE_RELATION_FIELD];
  return typeof version === "number" && Number.isSafeInteger(version) && version > 0 ? version : null;
}

/** The most session cards one member's hello may carry. */
const SESSION_CARDS_MAX = 64;

const SESSION_STATES: ReadonlySet<string> = new Set<SessionState>(["ready", "starting", "unreachable"]);

/**
 * One member's session cards off a `hello` answer, or `null` when it sent none (M55).
 *
 * Bounded and re-checked like {@link parseMuxReport}, because the lead republishes a card's answers on
 * `/api/config?host=&session=`. A card missing a field, or with one of the wrong shape, is left out;
 * unknown capability keys are kept, for `parseMuxReport`'s reason.
 */
export function parseSessionCards(value: JsonValue): SessionCard[] | null {
  const list = asRecord(value)?.[CREW_SESSIONS_FIELD];
  if (!Array.isArray(list)) return null;
  const cards: SessionCard[] = [];
  for (const raw of list.slice(0, SESSION_CARDS_MAX)) {
    const card = asRecord(raw);
    if (card === null) continue;
    const { name, kind, mux, where, state, experimental } = card;
    if (typeof name !== "string" || name === "" || name.length > MUX_NAME_MAX) continue;
    if (kind !== "terminal" && kind !== "program") continue;
    if (typeof mux !== "string" || mux === "" || mux.length > MUX_NAME_MAX) continue;
    if (where !== "local" && where !== "remote") continue;
    if (typeof state !== "string" || !SESSION_STATES.has(state)) continue;
    if (typeof experimental !== "boolean") continue;
    const declared = asRecord(card.caps);
    if (declared === null) continue;
    const caps: Record<string, boolean> = {};
    for (const [key, answer] of Object.entries(declared).slice(0, MUX_ROWS_MAX)) {
      if (typeof answer === "boolean") caps[key] = answer;
    }
    // SAFETY: `state` was checked against the three values of SessionState one line up.
    cards.push({ name, kind, mux, caps, where, state: state as SessionState, experimental });
  }
  return cards;
}

/**
 * Read a member's own running version off the answer its `snapshot` rode on (§5, §19).
 *
 * `null` for every shape this build cannot read as a version — absent, blank, not a string — and
 * `null` means **"this answer said nothing about the version"**, never "this member has none". A
 * peer older than the 2026-09-04 amendment simply omits the field, and a sweep must not erase what
 * a `hello` already taught the lead. The caller is what makes that true: it passes a
 * `PeerObservation` only when this returns non-`null`, and the registry's absent-observation branch
 * then keeps the previous value (`bridge/crew/lead.ts`, `bridge/crew/registry.ts`).
 *
 * Nothing is re-derived here. The string is that machine's own spelling of its own build, passed
 * through untouched, exactly as `hello`'s is.
 */
export function parsePeerVersion(value: JsonValue): string | null {
  const rec = asRecord(value);
  if (rec === null) return null;
  const raw = rec[CREW_VERSION_FIELD];
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  return trimmed === "" ? null : trimmed;
}

/** What a member's `snapshot` answer says about its multiplexer, its panes and its host (M76 spec 04, M77 spec 01). */
export interface PeerStatusReport {
  /** The multiplexer's registry name, or `null` when the answer carried none. */
  readonly mux: string | null;
  /** The agent pane count, or `null` when the answer carried none (a member that could not count). */
  readonly panes: number | null;
  /** The machine's own host name (M77 spec 01), or `null` when the answer carried none. */
  readonly host: string | null;
}

/**
 * Read a member's `mux`, `panes` and `host` off the answer its `snapshot` rode on.
 *
 * Each is `null` on every shape this build cannot trust (absent, blank, wrong type, a negative or
 * fractional count). `null` means **"this answer said nothing"**, not "no multiplexer" and never
 * "zero panes": an older member omits both, and a member still starting omits `panes`.
 */
export function parsePeerStatus(value: JsonValue): PeerStatusReport {
  const rec = asRecord(value);
  const mux = rec?.[CREW_STATUS_MUX_FIELD];
  const panes = rec?.[CREW_PANES_FIELD];
  return {
    host: cleanHost(rec?.[CREW_STATUS_HOST_FIELD]),
    mux: typeof mux === "string" && mux.trim() !== "" && mux.length <= MUX_NAME_MAX ? mux.trim() : null,
    panes: typeof panes === "number" && Number.isSafeInteger(panes) && panes >= 0 ? panes : null,
  };
}

/**
 * The one read of a `409` body. `null` for a body that will not parse, which both readers below
 * treat as "said nothing" — the tolerant reading, because a member that answered 409 has told us the
 * important half already and a parse failure must not upgrade a refusal into something else.
 */
async function read409(res: Response): Promise<JsonObject | null> {
  try {
    const raw: JsonValue = await res.json();
    return asRecord(raw);
  } catch {
    return null;
  }
}

/** The lead-conflict reading (§18.10), or `null` when this 409 is not one. */
function leadConflictOf(body: JsonObject | null) {
  if (body === null || body.code !== LEAD_CONFLICT) return null;
  // The member id is REQUIRED: without it the answer names nothing, and a conflict with no named
  // lead is indistinguishable from a 409 that happened to carry the code. That falls through to the
  // skew reading, which is the closed one.
  const leadMemberId = typeof body.leadMemberId === "string" && body.leadMemberId !== "" ? body.leadMemberId : null;
  if (leadMemberId === null) return null;
  const generation = body.warrantGeneration;
  const error = typeof body.error === "string" ? body.error : `this member follows lead "${leadMemberId}"`;
  return {
    error,
    leadMemberId,
    warrantGeneration: typeof generation === "number" && Number.isSafeInteger(generation) ? generation : null,
    // Optional, and absent means "no proof came with this answer" — which still deposes a stale lead
    // (§18.11) but can no longer self-heal it (§18.12). Parsed, never trusted: the reader verifies it
    // against its own certificate before a byte of it is acted on.
    warrant: parseWarrant(body.warrant),
  };
}

/**
 * The pairing-collision reading (§18.14), or `null` when this 409 is not one.
 *
 * The labels are read but never re-derived: they are that member's own device names, which only that
 * member can know, and the lead's `crew status` prints them as it received them.
 */
function pairingCollisionOf(body: JsonObject | null) {
  if (body === null || body.code !== PAIRING_LABEL_COLLISION) return null;
  const labels = Array.isArray(body.labels) ? body.labels.filter((l): l is string => typeof l === "string") : [];
  const error = typeof body.error === "string" ? body.error : "a device with that label already exists there";
  return { error, labels };
}

/** §7's `expected`/`received` reading, tolerating a peer that sends neither. */
function readMismatch(body: JsonObject | null) {
  const error = typeof body?.error === "string" ? body.error : "crew protocol mismatch";
  const expected = typeof body?.expected === "number" ? body.expected : CREW_PROTOCOL_VERSION;
  const received = typeof body?.received === "number" ? body.received : null;
  return { reason: error, expected, received };
}
