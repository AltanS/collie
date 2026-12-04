import { hostname } from "node:os";
import type { AuditLog } from "../audit.ts";
import type { JsonObject, JsonValue } from "../json.ts";
import {
  admitCrewRequest,
  factsFrom,
  MEMBER_HEADER,
  crewResponseHeaders,
  parseProtocolHeader,
  protocolMismatchResponse,
  PROTOCOL_HEADER,
  unauthorizedResponse,
  type RefusedFactor,
} from "./admission.ts";
import {
  CREW_PREFLIGHT_FIELD,
  CREW_RUN_FIELD,
  CREW_VERSION_FIELD,
  type PeerPreflight,
  type PeerRunReport,
} from "../update-action.ts";
import { CREW_MACHINE_FIELD } from "../machine-stats.ts";
import type { MachineSample } from "../types.ts";
import { LEAD_LINE_HEADER, LEAD_RELEASE_HEADER, UPDATE_TURN_HEADER } from "./follow.ts";
import { LEAD_READS_HEADER, parseLeadReads } from "./lead-reads.ts";
import type { ClientRecord } from "../client-mark.ts";
import { LAUNCH_PLACE_VERSION } from "../launch-place.ts";
import { SUGGESTIONS_VERSION } from "../suggestions.ts";
import { MENTION_VERSION } from "../mention.ts";
import { PANE_SEEN_VERSION } from "../pane-seen.ts";
import { ORDER_VERSION } from "../order-store.ts";
import { leadReadsRelations, paneRelationServed, withoutRelationFields } from "../pane-relation.ts";
import { leadReadsPaneSignals, withoutLeadUnsafeSignals } from "../pane-signals-wire.ts";
import { apiPathFor, CLIENT_FORWARD_VERSION, CLIENT_ROUTE_PREFIX, LEAD_CLIENT_HEADER, parseLeadClient } from "./forward.ts";
import { leadLabel } from "./merge.ts";
import { HOST_PARAM } from "./registry.ts";
import {
  adoptLead,
  adoptSecret,
  commitCrewChange,
  consumeInvite,
  demoteSelf,
  enrollPeer,
  isDemotionRefused,
  isLeading,
  isEnrollRefusal,
  parseEnrollRequest,
  parseRosterEntry,
  recordSignedRequest,
  removeMember,
  CREW_PROTOCOL_VERSION,
  type DemotionRefused,
  type EnrollRefusal,
} from "./enrollment.ts";
import { bearerToken, randomToken, secretEquals, type RandomSource } from "./identity.ts";
import {
  parseTimestamp,
  timestampVerdict,
  verifyDial,
  verifyRequestSignature,
  DIAL_HEADER,
  SIGNATURE_HEADER,
  TIMESTAMP_HEADER,
} from "./signing.ts";
import type { PinnedDeputy } from "./admission.ts";
import { parsePairingSync, type SyncedDevice, type PairingSync } from "./standby-devices.ts";
import { LAUNCHERS_DIGEST_FIELD, parseLaunchersCopy, type CopiedRow } from "./standby-launchers.ts";
import {
  checkTakeoverClaim,
  commitTakeover,
  parseTakeoverRequest,
  probeAnswer,
  LEAD_IS_ALIVE,
  type TakeoverRefusal,
  type TakeoverRequest,
} from "./takeover.ts";
import type { TrustedMember, TrustStore, TrustStoreData, Warrant } from "./trust-store.ts";
import { checkWarrantPush, currentWarrant, parseWarrant, storeWarrant, warrantReportOf, type WarrantRefusal } from "./warrant.ts";
import { deposedStateFrom, isDepositionProof, selfHeal, type DeposedState } from "./deposed.ts";
import { cleanHost } from "./machine-host.ts";
import { selectView, type SnapshotView } from "../sessions.ts";
import type { MuxConfig, SessionCard, SnapshotResponse } from "../types.ts";
import { WALKY_ACK_HEADER, WALKY_REPORT_FIELD, type CrewAnswer } from "../walky/crew.ts";
import type { HillCrewAnswer } from "../hill/crew.ts";
import { INPUT_REQUEST_MAX_BYTES } from "../tricks/inputs.ts";
import { PROPOSE_TOO_MANY_PARTS, proposalParseable } from "../tricks/propose-wire.ts";
import type { WalkyReportBody } from "../walky/parse.ts";

// The `/crew/v1/*` surface. This module exists **so that `bridge/server.ts` contains no crew route
// literal at all**: a solo instance's route table is asserted, by reading server.ts's source, to be
// exactly today's (`bridge/solo-baseline.test.ts` §4, including `not.toMatch(/"\/crew/)`). Keeping
// the prefix here means solo does not merely *skip* the crew routes — it never registers them, and
// the baseline can prove it by grepping the file that does the registering.
//
// server.ts takes an OPTIONAL handler and calls it before anything else; index.ts supplies one only
// when a trust store exists. With no trust store there is no handler, so `/crew/v1/anything` falls
// through to the ordinary 404 that any unknown path already gets — indistinguishable from a build
// that had never heard of federation.
//
// Everything decision-shaped lives in admission.ts and enrollment.ts as pure functions; what is left
// here is dispatch, body parsing and response assembly, thin enough to review by eye (the
// testability constraint in CLAUDE.md — but note this handler takes a plain `Request` and needs no
// `Bun.serve`, so router.test.ts does exercise it for real).

/** The crew prefix. Must never collide with `/auth`, `/auth/*` or `/cdn-cgi/` (§5) — it does not. */
export const CREW_PREFIX = "/crew/v1/";

export const CREW_ENROLL_PATH = "/crew/v1/enroll";
export const CREW_HELLO_PATH = "/crew/v1/hello";
export const CREW_SNAPSHOT_PATH = "/crew/v1/snapshot";

/**
 * The OPTIONAL field a `hello` answer carries its own multiplexer block on (§5, §7.1; M22/03).
 *
 * One spelling, read by the lead's client and written by the handler below, so the two halves cannot
 * drift. **Absent means "use the lead's answer"**, never "every capability present": a peer that
 * predates this field, or one whose bridge has no adapter in hand, keeps producing exactly the
 * reading the phone gives it today, which is the lead's own block applied to every pane.
 */
export const CREW_MUX_FIELD = "mux";

/**
 * The OPTIONAL field a `hello` answer carries this machine's session cards on (M55, §5's amendment of
 * 2026-10-13): one card per session, so a lead can answer `/api/config?host=&session=` for a program
 * session. Sent only by a machine that runs a durable program. **Absent means "use the member's `mux`
 * block for every session"**, which is what every lead read before the field existed.
 */
export const CREW_SESSIONS_FIELD = "sessions";

/**
 * The three OPTIONAL fields a `snapshot` answer carries beside the body (M76 spec 04, M77 spec 01,
 * 1.25.0): `mux`, the registry name of the multiplexer this member drives, `panes`, how many agent
 * panes it serves, and `host`, the machine's own host name. **Absent means "this answer said
 * nothing"**, never an empty multiplexer, never zero panes and never a machine with no name: a member
 * whose bridge has not read its multiplexer yet sends no `panes` at all.
 */
export const CREW_STATUS_MUX_FIELD = "mux";
export const CREW_PANES_FIELD = "panes";
export const CREW_STATUS_HOST_FIELD = "host";

/**
 * The OPTIONAL field a `hello` answer carries its Surface reader version on (M56 spec 09): one small
 * integer (`SURFACE_VERSION`), so a lead can show which reader judged a member's panes. **Absent means
 * "a build that computes no Surface"**, never version 0, and it refuses nothing.
 */
export const CREW_SURFACE_FIELD = "surfaceVersion";

/**
 * The OPTIONAL field a `hello` answer announces the client path on (M109 spec 04b): one small integer,
 * `CLIENT_FORWARD_VERSION` (bridge/crew/forward.ts). **Absent means "an older build"**: the lead then refuses
 * a client token's write to this member before any dial (`owner.member_too_old`).
 */
export const CREW_CLIENT_FORWARD_FIELD = "clientForward";

/**
 * The OPTIONAL field a `hello` answer announces the placement grammar on (M110): one small integer,
 * `LAUNCH_PLACE_VERSION` (bridge/launch-place.ts), the `place` object of `POST /api/launch` this build reads.
 * **Absent means "an older build"**: the lead then refuses a launch whose body holds `place` before any dial
 * (`launch.member_too_old`), so an older member never reads a wanted split as a new tab or a new space.
 * Every later addition inside `place` raises the number.
 */
export const CREW_LAUNCH_PLACE_FIELD = "launchPlace";

/**
 * The OPTIONAL field a `hello` answer announces the suggested-prompts list on (ADR 0200): one small integer,
 * `SUGGESTIONS_VERSION` (bridge/suggestions.ts). **Absent means "an older build"**: that member sends no
 * `suggestions` on its panes, and the lead publishes no `suggestions` for it in `/api/config?host=`.
 */
export const CREW_SUGGESTIONS_FIELD = "suggestions";

/**
 * The OPTIONAL field a `hello` answer announces the file mention on (ADR 0203): one small integer,
 * `MENTION_VERSION` (bridge/mention.ts). **Absent means "an older build"**: that member sends no `mention` on
 * its panes and no `cwdDir` on its Files listing, and the lead publishes no `mention` for it in `/api/config?host=`.
 */
export const CREW_MENTION_FIELD = "mention";

/**
 * The lead's REQUEST for a fresh preflight on the snapshot it is about to read (§19).
 *
 * `fresh` is the only value that means anything, and it is a request rather than an order: a peer
 * that ignores this header is a **correct peer** — its answer is then simply older, and `asOf` says
 * so. No new route, no new verb; one header on a dial the lead already makes.
 */
export const PREFLIGHT_HEADER = "X-Crew-Preflight";
/** The one value {@link PREFLIGHT_HEADER} carries. Anything else reads as an absent header. */
export const PREFLIGHT_FRESH = "fresh";

// ── The membership routes (M4/07) ────────────────────────────────────────────
// Three routes that exist because three operator verbs are otherwise undeliverable: §8.4's rotation
// "distributes to every reachable peer", §14's promotion "reachable peers are updated by the
// promotion itself", and §8.4's `collie leave` "revokes on both sides where reachable". Each is the
// receiving half of a verb in `cli/crew.ts`; none is reachable by a browser, and all three sit behind
// the same two factors as everything else on the prefix.
//
// They are NOT in §5's proxy table and never will be: that table is "the routes the phone already
// calls, re-exposed". These carry no pane data, take no `?session=`, and are addressed to the collie
// rather than to anything it fronts.

/** `POST` — the lead hands a peer the rotated crew secret (§8.4). */
export const CREW_SECRET_PATH = "/crew/v1/secret";
/** `POST` — "this member is the crew's lead now" (§14). Answered by the old lead and by every peer. */
export const CREW_LEAD_PATH = "/crew/v1/lead";
/** `POST` — the caller removes ITSELF from this collie's roster (§8.4, `collie leave`). */
export const CREW_LEAVE_PATH = "/crew/v1/leave";
/**
 * `POST` — this collie's own lead delivers or refreshes the warrant naming the crew's deputy (§18).
 *
 * **Storage only.** What arrives here lands on disk and is inert at the transport until this collie
 * restarts: `server.reload({tls})` does not swap a pinned `ca` list, so the second anchor a warrant
 * authorises is built at bind time or not at all (§8.1). That is the two-phase arming, and no route
 * can climb it.
 */
export const CREW_WARRANT_PATH = "/crew/v1/warrant";
/**
 * `POST` — the deputy asks a peer to witness, and then to re-pin (RFC §7, §18.16).
 *
 * **Two-phase, and the phase is additive-optional whose absent reading is `probe`** — the reading
 * that changes nothing anywhere. It is the one route a caller admitted **as the deputy** may use, and
 * it is also answerable by a collie that still believes it leads: there it is a deposition, exactly as
 * `/crew/v1/warrant` is, because it is the same proof arriving at a different kind of recipient.
 */
export const CREW_TAKEOVER_PATH = "/crew/v1/takeover";
/**
 * `POST` — the lead syncs its paired-device registry to the DEPUTY ONLY (RFC §6.5, §18.14).
 *
 * Hashes only. It lands in `standby-devices.json` and is **never** merged into this collie's own
 * `paired-devices.json`, so a merge would silently let the lead's phones into this machine's own
 * front door for its own operator (RFC §16, decision 5; pairing is always on, ADR 0086).
 */
export const CREW_PAIRING_PATH = "/crew/v1/pairing";
/**
 * `POST` — the lead sends the crew's launcher rows to the DEPUTY ONLY (ADR 0127 point 5, §18.14).
 *
 * They land in `standby-launchers.json`, a read-only copy, **never** merged into this collie's own
 * `launchers.toml` or `launchers-added.json`. The deputy serves them only while it leads.
 */
export const CREW_LAUNCHERS_COPY_PATH = "/crew/v1/launchers-copy";
/**
 * `POST` — the lead sends the DEPUTY ONLY an inert copy of the tricks it runs (CREW_PROTOCOL §25, added
 * in 1.29.0). The launchers copy's gate. What lands goes under `<stateDir>/standby-tricks/`, read by no
 * loader and run by nothing: only the person's tap on the deputy's own standby page adopts it
 * (`carry-adopt.ts`).
 */
export const CREW_TRICKS_COPY_PATH = "/crew/v1/tricks-copy";
/** `POST` — one part of one trick's code, in order (§25). */
export const CREW_TRICKS_COPY_CODE_PATH = "/crew/v1/tricks-copy/code";
/** `POST` — one trick's small state folder and pictures (§25). */
export const CREW_TRICKS_COPY_STATE_PATH = "/crew/v1/tricks-copy/state";
/** `POST` — the lead's open Decisions, its closed ids, its Hill switch and its trick map entries (§25). */
export const CREW_HILL_COPY_PATH = "/crew/v1/hill-copy";
/** `POST` — one picture of an open Decision (§25). */
export const CREW_HILL_COPY_MEDIA_PATH = "/crew/v1/hill-copy/media";

/**
 * The body caps of the §25 routes, read before a byte of the body is (they ride the pinned handshake,
 * so they are not in {@link SIGNED_BODY_CAPS}, which caps the signed member → lead routes).
 */
export const CARRY_BODY_CAPS: ReadonlyMap<string, number> = new Map([
  [CREW_TRICKS_COPY_PATH, 8 * 1024 * 1024],
  [CREW_TRICKS_COPY_CODE_PATH, 3 * 1024 * 1024],
  [CREW_TRICKS_COPY_STATE_PATH, 6 * 1024 * 1024],
  [CREW_HILL_COPY_PATH, 8 * 1024 * 1024],
  [CREW_HILL_COPY_MEDIA_PATH, 3 * 1024 * 1024],
]);
/** How many §25 bodies a deputy reads at once. The lead sends one at a time; one more is room. */
export const CARRY_READS_MAX = 2;
/** How long one §25 body may take to arrive. */
export const CARRY_READ_MS = 60_000;
/**
 * `POST` — a member hands its lead one walky talky message to deliver and route (§21). Signed per
 * §8.6, because it travels peer → lead, and answered only by a collie that leads.
 */
export const CREW_WALKY_PATH = "/crew/v1/walky";
/**
 * `POST` — the lead hands a member the outcomes of the messages that member sent to other machines
 * (§21, added 2026-10-18). Lead → peer, so it rides the pinned handshake and the dial attestation like
 * every such call, and it is answered only by a collie that has a lead, to that lead.
 */
export const CREW_WALKY_OUTCOMES_PATH = "/crew/v1/walky/outcomes";
/**
 * `POST` — a member asks its lead for the crew's agent panes (§21, added in 1.29.0, M98). Signed per
 * §8.6 like the message route, answered only by a collie that leads, and a read: it changes no roster
 * and advances no floor.
 */
export const CREW_WALKY_WHO_PATH = "/crew/v1/walky/who";
/**
 * `POST` — a member hands its lead one image of a Decision it is about to post (§22, added in 1.29.0).
 * Signed per §8.6, answered only by a collie that leads, held there by its hash for 15 minutes.
 */
export const CREW_HILL_MEDIA_PATH = "/crew/v1/hill/media";
/** `POST` — a member posts a Decision for one of its own sessions on its lead's Hill (§22, added in 1.29.0). */
export const CREW_HILL_POST_PATH = "/crew/v1/hill/post";
/** `POST` — a member asks its lead for a Decision's status, withdraws one, or lists its own (§22, added in 1.29.0). */
export const CREW_HILL_OP_PATH = "/crew/v1/hill/op";
/**
 * `POST` — the lead asks a member for the files a trick's `inputs` globs match in that member's agent
 * sessions' folders (§23, added in 1.29.0, M99). Lead → peer, so it rides the pinned handshake and the
 * dial attestation like the walky outcomes push, is answered only by a collie that has a lead, to that
 * lead, and only while the member's trick reads are on. A read: it writes nothing on the member.
 */
export const CREW_TRICKS_INPUTS_PATH = "/crew/v1/tricks/inputs";
/**
 * `POST`: a member hands its lead a trick an agent or a terminal there proposed with `collie trick
 * propose` (§24, added in 1.29.0, crew slice 8). Member → lead and signed per §8.6 like the Hill's routes;
 * answered only by a collie that leads. The lead stores it inert and asks the person on its Hill.
 */
export const CREW_TRICKS_PROPOSE_PATH = "/crew/v1/tricks/propose";

/**
 * The machine-readable `code` on §14.3's refusal of an unapproved leadership claim.
 *
 * It exists so `collie promote` can tell "the lead said no" from "the lead did not answer" without
 * parsing prose — the difference between an operator running one more verb on the lead and an
 * operator reaching for `--force`, which strands every peer (§14.4).
 */
export const HANDOVER_NOT_APPROVED = "handover_not_approved";

/**
 * The machine-readable `code` on §18.10's named refusal: **this collie follows a different lead.**
 *
 * One answer, one code, read by two features. Today: a lead that was deposed while it was down comes
 * back up and dials a member that has already re-pinned — and gets a sentence naming the member that
 * leads now, plus the warrant that proves it, instead of a request served against a roster that
 * silently disagrees with it. The dialling side renders it as a state, never as a generic failure
 * (§10.2's fourth state, `conflicted`), and `boot-gate.ts` reads it as the evidence that deposes.
 */
export const LEAD_CONFLICT = "lead_conflict";

/**
 * The machine-readable `code` on a refused pairing sync: **a label already exists here** (RFC §6.5).
 *
 * Refuse and report, never namespace-and-merge (RFC §16, decision 6). It is a `code` rather than
 * prose because the LEAD is the machine whose operator can fix it, and `crew status` there has to
 * name the labels rather than parse a sentence.
 */
export const PAIRING_LABEL_COLLISION = "pairing_label_collision";

/**
 * The routes a caller may authenticate with a §8.6 signature — deliberately a closed set.
 *
 * These are exactly the routes that travel **peer → lead**, which is the one direction where the
 * transport cannot pin (the lead's front door terminates TLS, `bridge/crew/transport.ts`). The two
 * membership routes are why the mechanism exists; `hello` is on the list because `collie crew status`
 * and `collie reconnect` run on a peer and must be able to probe their lead — a diagnostic that could
 * not authenticate would report every healthy lead as refusing.
 *
 * **The proxy surface is not on this list and must not be**: those calls run lead → peer over a
 * pinned handshake, and admitting a signature there would mean reading a request body to hash it,
 * turning a streamed upload (§13) into a buffered one on the security path. `enroll` is not on it
 * either — at that instant the joiner is pinned by nobody (§8.2).
 */
const SIGNABLE_PATHS: ReadonlySet<string> = new Set([
  CREW_LEAVE_PATH,
  CREW_LEAD_PATH,
  CREW_HELLO_PATH,
  // §18.12's delivery path, and the reason it joins this closed set: a warrant travels lead → peer on
  // a pinned handshake, EXCEPT for the one delivery that matters most — a new lead telling the old
  // one that the crown has moved. That call runs peer → lead, into a listener that pins nothing
  // (§8.1), so without a signature the deposed machine could not admit the one member that can prove
  // its deposition. Idempotent by construction (supersession is monotone on both axes, §18.3), which
  // is what makes it safe to add to `MEMBERSHIP_PATHS` below alongside `leave` and `lead`.
  CREW_WARRANT_PATH,
  // §18.16's takeover, on the same reasoning as the warrant above and for the same one delivery: a
  // takeover travels deputy → peer over a pinned handshake, EXCEPT when the recipient is a collie
  // that still believes it leads. That listener pins nothing inbound (§8.1), so without a signature
  // the deposed machine could not admit the very member that can prove its deposition. Idempotent by
  // construction — a doubled deposition lands the same store — which is what makes it safe beside
  // `leave` and `lead` in `MEMBERSHIP_PATHS`.
  CREW_TAKEOVER_PATH,
  // §21's walky talky message, member → lead (added 2026-10-17). It travels the one direction where
  // the transport cannot pin, so the signature is what names the member that sent it. It is NOT in
  // `MEMBERSHIP_PATHS`: it changes no roster, the message id is its replay key, and a replay returns
  // the stored receipts and types nothing, so it never advances the monotonic floor.
  CREW_WALKY_PATH,
  // §21's pane list, member → lead (added in 1.29.0). The same direction and the same reasoning as the
  // message route above; not in `MEMBERSHIP_PATHS` either, because it is a read.
  CREW_WALKY_WHO_PATH,
  // §22's Decisions from a member, member → lead (added in 1.29.0). The same direction and reasoning as
  // the walky routes: the signature is what names the member, and the lead takes the poster's machine
  // from it, never from the body. Not in `MEMBERSHIP_PATHS`: they change no roster, and a post's request
  // id (an image's hash) is its replay key.
  CREW_HILL_MEDIA_PATH,
  CREW_HILL_POST_PATH,
  CREW_HILL_OP_PATH,
  // §24's trick proposal, member → lead (added in 1.29.0). The same direction and reasoning as the Hill's
  // routes; not in `MEMBERSHIP_PATHS`: it changes no roster, and its request id is its replay key.
  CREW_TRICKS_PROPOSE_PATH,
]);

/**
 * The most bytes a signed body may carry, per route of {@link SIGNABLE_PATHS} — the one table, read
 * before the body is (§8.6, added in 1.29.0).
 *
 * The body of a signed request is read whole, BEFORE the two factors are known, because its digest is
 * part of what was signed. Without a cap any caller that sends the signature header could make this
 * collie buffer up to the server's own request limit. So a declared `Content-Length` over the cap is
 * refused without reading a byte, and a body with no declared length is read only up to the cap.
 *
 * The caps of the routes that existed before are generous on purpose, many times what they send
 * today, so the cap can never refuse a real call: `leave` and `hello` send nothing or a few hundred
 * bytes; `lead`, `warrant` and `takeover` carry a roster with one certificate per member (about 1.5 KB
 * each); a walky talky message is at most 4,000 characters of body plus its envelope and its space
 * (each key and label at most 1,024 characters), under 40 KiB written as JSON at its worst.
 */
export const SIGNED_BODY_CAPS: ReadonlyMap<string, number> = new Map([
  [CREW_LEAVE_PATH, 64 * 1024],
  [CREW_HELLO_PATH, 64 * 1024],
  [CREW_LEAD_PATH, 1024 * 1024],
  [CREW_WARRANT_PATH, 1024 * 1024],
  [CREW_TAKEOVER_PATH, 1024 * 1024],
  [CREW_WALKY_PATH, 256 * 1024],
  [CREW_WALKY_WHO_PATH, 64 * 1024],
  // §22: one image, base64, at most 2 MiB of bytes (about 2.7 MiB written), plus its hash.
  [CREW_HILL_MEDIA_PATH, 3 * 1024 * 1024],
  [CREW_HILL_POST_PATH, 64 * 1024],
  [CREW_HILL_OP_PATH, 4 * 1024],
  // §24: a trick's files, at most 5 MB, written as base64 (5 MiB × 4/3, about 6.7 MiB), plus up to 300
  // paths of at most 256 characters each with their JSON frame (under 0.2 MiB). 8 MiB leaves room and no
  // more; a body past it is refused unread.
  [CREW_TRICKS_PROPOSE_PATH, 8 * 1024 * 1024],
]);

/** The machine-readable `code` on a signed body refused for its size before it was read. */
export const BODY_TOO_LARGE = "body_too_large";

/**
 * How many signed bodies with a large cap (over {@link SIGNED_READS_LARGE_CAP}: `lead`, `warrant`,
 * `takeover`) are read at once, before their signature is known (§8.6, added in 1.29.0). One more is
 * answered `503` with `Retry-After` and no byte read; the routes with a small cap (`walky`, `hello`,
 * `hill/post`, ...) are not counted. `hill/media` has its own count, {@link SIGNED_MEDIA_READS_MAX}, so a
 * member's uploads, stalled or not, can never turn away the crew's own lead, warrant or takeover calls.
 * At most 4 × 1 MiB plus 4 × 3 MiB unverified in memory.
 */
export const SIGNED_READS_MAX = 4;
/** How many `hill/media` bodies are read at once, counted apart from {@link SIGNED_READS_MAX}. */
export const SIGNED_MEDIA_READS_MAX = 4;
/** A cap above this is a large one, counted against {@link SIGNED_READS_MAX}. */
export const SIGNED_READS_LARGE_CAP = 256 * 1024;
/**
 * How many `tricks/propose` bodies are read at once (§24), counted apart from the others, so proposals
 * never turn away the crew's own calls or a member's images. At most 2 × 8 MiB unverified in memory.
 */
export const SIGNED_PROPOSE_READS_MAX = 2;
/**
 * How long one `tricks/propose` body may take to arrive (§24): a stalled upload gives its slot back. Five
 * megabytes over a slow relayed link fit in it many times over.
 */
export const PROPOSE_READ_MS = 60_000;
/** The machine-readable `code` on a signed body not read because its count was full. */
export const SIGNED_READS_BUSY = "signed_reads_busy";
/** The machine-readable `code` on a signed body whose stream broke off before its end. */
export const BODY_UNREAD = "body_unread";

/** The 400 for a signed body whose stream broke off. Said before the signature is known. */
function bodyUnreadResponse(): Response {
  return new Response(JSON.stringify({ error: "the body broke off before its end; send it again", code: BODY_UNREAD }), {
    status: 400,
    headers: {
      "content-type": "application/json; charset=utf-8",
      [PROTOCOL_HEADER]: String(CREW_PROTOCOL_VERSION),
    },
  });
}

/** The 503 for a large signed body while its count is full. Said before the signature is known. */
function signedReadsBusyResponse(): Response {
  return new Response(JSON.stringify({ error: "the lead is reading other uploads; try again", code: SIGNED_READS_BUSY }), {
    status: 503,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "retry-after": "1",
      [PROTOCOL_HEADER]: String(CREW_PROTOCOL_VERSION),
    },
  });
}

/**
 * A signed request's body as text, read only up to `cap` bytes, or null when it is larger. A declared
 * `Content-Length` over the cap is refused before a byte is read; a stream that passes the cap is
 * cancelled at the chunk that passes it.
 */
async function readSignedBody(req: Request, cap: number, timeoutMs?: number): Promise<string | null> {
  const declared = req.headers.get("content-length");
  if (declared !== null) {
    const length = Number(declared.trim());
    if (!Number.isSafeInteger(length) || length < 0 || length > cap) return null;
  }
  if (req.body === null) return "";
  const reader = req.body.getReader();
  // A read past its time is cancelled and throws, which the caller answers as a body that broke off.
  let late = false;
  const timer =
    timeoutMs === undefined
      ? null
      : setTimeout(() => {
          late = true;
          void reader.cancel().catch(() => undefined);
        }, timeoutMs);
  timer?.unref?.();
  try {
    const text = await readChunks(reader, cap);
    if (late) throw new Error("the body took too long");
    return text;
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}

/** The body's chunks up to `cap`, as text, or null past it. Throws when the stream breaks. */
async function readChunks(reader: ReadableStreamDefaultReader<Uint8Array>, cap: number): Promise<string | null> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const chunk = await reader.read();
    if (chunk.done) break;
    size += chunk.value.byteLength;
    if (size > cap) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(chunk.value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/** The 413 for a signed body over its cap. Said before admission, so it names no member and no secret. */
function bodyTooLargeResponse(cap: number): Response {
  return new Response(JSON.stringify({ error: `the body is larger than this route takes (${String(cap)} bytes)`, code: BODY_TOO_LARGE }), {
    status: 413,
    headers: {
      "content-type": "application/json; charset=utf-8",
      [PROTOCOL_HEADER]: String(CREW_PROTOCOL_VERSION),
    },
  });
}

/** The subset of {@link SIGNABLE_PATHS} that CHANGES STATE, and therefore advances the replay floor. */
const MEMBERSHIP_PATHS: ReadonlySet<string> = new Set([
  CREW_LEAVE_PATH,
  CREW_LEAD_PATH,
  CREW_WARRANT_PATH,
  CREW_TAKEOVER_PATH,
]);

/**
 * The routes that accept a caller admitted **as the deputy** rather than as a roster member.
 *
 * **Exactly two, and the deputy reaches nothing else** — not the snapshot, not the proxied pane
 * family, not `hello`, not the membership routes. A second anchor buys a completed TLS handshake and
 * these two routes, both of which refuse anything but the warrant this peer's own lead signed:
 *
 *   • {@link CREW_TAKEOVER_PATH} — the witness question and the re-pin (RFC §7);
 *   • {@link CREW_WARRANT_PATH} — RFC §9's reconciliation, and it is the SAME decision as a commit.
 *     A peer that was down during the takeover still pins the old lead, and the new lead's first
 *     contact carries the warrant; the peer verifies it, checks the caller against the warrant's
 *     `deputyFingerprint`, and re-pins. One round trip, once per member, never again.
 *
 * It is a declaration rather than an `if` so that both routes ask "is this the deputy?" in one place
 * instead of each re-deriving it — which is how one route ends up deriving it differently from
 * the next.
 */
const DEPUTY_ROUTES: ReadonlySet<string> = new Set<string>([CREW_TAKEOVER_PATH, CREW_WARRANT_PATH]);

/**
 * This collie's own snapshot body, for the one merged route (§9.2). `undefined` ⇒ the `?session=`
 * named does not exist here, which is the peer's own 404 and not the lead's.
 *
 * Injected from `bridge/server.ts`, which hands over the very closure it serves browsers from —
 * a peer therefore cannot answer its lead with a body that differs from its own `/api/snapshot`.
 *
 * It takes the whole {@link SnapshotView} — which session, and whether to widen to all of them —
 * because a lead may ask a member for every session it runs (M22/06). The view is READ OFF THE
 * REQUEST here, exactly as `/api/snapshot` reads it; it is never a constant at the injection site,
 * which is how this surface came to be permanently narrow before that spec.
 */
export type SnapshotSource = (view: SnapshotView) => SnapshotResponse | undefined;

/**
 * Run one session-scoped route — the pane family, tabs, workspaces — as this collie would for its
 * own operator (§5). `from` is the admitted member that forwarded it, for the peer's audit line.
 *
 * Injected from `bridge/server.ts` for the same reason {@link SnapshotSource} is: it hands over the
 * very block the browser routes dispatch through, so "the peer runs the same handler" is a fact about
 * the wiring rather than a claim about two implementations.
 */
export type ApiDispatch = (req: Request, url: URL, from: string, client?: ClientRecord) => Promise<Response>;

/**
 * This collie's own multiplexer block, exactly as its `/api/config` publishes it, or `null` when it
 * has no adapter in hand (M22/03).
 *
 * A FUNCTION, and injected from `bridge/server.ts` for {@link SnapshotSource}'s reason: the answer
 * comes off the same session registry the browser route reads, so a peer cannot report capabilities
 * that differ from the ones it serves its own operator. Absent on this surface ⇒ the field is simply
 * omitted from `hello`, which the lead reads as "use the lead's answer".
 */
export type MuxSource = () => MuxConfig | null;

/** This collie's session cards, for `hello` (M55), or `null` on a machine that runs no program. */
export type SessionCardSource = () => SessionCard[] | null;

/** What this collie exposes to an admitted lead. Absent ⇒ that half of §5's table simply 404s. */
export interface CrewSurface {
  readonly snapshot?: SnapshotSource;
  readonly dispatch?: ApiDispatch;
  /** This collie's own capability declaration, for `hello`. See {@link MuxSource}. */
  readonly mux?: MuxSource;
  /** This collie's session cards, for `hello`. See {@link SessionCardSource}. */
  readonly sessions?: SessionCardSource;
  /** This collie's Surface reader version, for `hello` (M56 spec 09). Absent on a build that computes no Surface. */
  readonly surfaceVersion?: number | undefined;
  /**
   * Whether `POST /api/order` can be served here, the one predicate bridge/server.ts also answers `/api/config`'s `order`
   * with (ADR 0202). `false` ⇒ `hello` carries no `order`. Absent ⇒ served whenever `dispatch` is, as before.
   */
  readonly orderServed?: boolean | undefined;
  /**
   * Whether `POST /api/pane/<id>/parent` can be served here (ADR 0205), the one predicate bridge/server.ts also
   * answers `/api/config`'s `paneRelation` with. `false` ⇒ `hello` carries `paneRelation: 1`. Absent ⇒ served
   * whenever `dispatch` is.
   */
  readonly parentsServed?: boolean | undefined;
  /** The agent panes this machine serves, for its `snapshot` answer (M76 spec 04). See {@link CrewRouterDeps.panes}. */
  readonly panes?: () => number | null;
  /** This machine's own host name, for its `snapshot` answer (M77 spec 01). See {@link CrewRouterDeps.host}. */
  readonly host?: () => string | null;
}

/**
 * What the two standby-shaped routes need from the process, injected rather than reached for — the
 * silence lives in memory (`lead-contact.ts`), the synced registry lives in its own file
 * (`standby-devices.ts`), and neither is a decision this module should be making.
 */
export interface StandbySurface {
  /** A verified warrant names THIS machine as deputy. Read from the same place the listener's second anchor is. */
  readonly warrantsSelf: () => boolean;
  /** Gap A's silence, in ms — **the same number** `crew status` and the door read (RFC §10.1). */
  readonly silentForMs: () => number;
  /** The arming threshold this collie was started with (`standby.ts` → `armThresholdMs`). */
  readonly armMs: number;
  /** Which of the incoming labels already exist in this machine's OWN paired-device registry. */
  readonly collidingLabels: (devices: readonly SyncedDevice[]) => readonly string[];
  /** Replace `standby-devices.json` wholesale. A sync is never a merge. */
  readonly applySync: (sync: PairingSync) => Promise<void>;
  /**
   * The digest of the synced registry this collie actually holds, or `null` when it holds none
   * (§18.14). Reported on `hello` and `snapshot` so the lead's re-push decision is a fact rather than
   * something a restarted process has forgotten.
   */
  readonly syncedDigest: () => string | null;
  /**
   * The labels this collie's OWN paired devices share with the synced registry it holds (§18.14).
   *
   * Empty for the ordinary case. Reported on the exchange rather than answered once by the sync, so
   * `crew status` on the LEAD — the machine whose operator can rename the device — sees it the moment
   * it is true and stops seeing it the moment they fix it.
   */
  readonly syncedCollision: () => readonly string[];
  /**
   * The digest of the launcher-row copy this collie holds, or `null` when it holds none (ADR 0127
   * point 5). Reported on `hello` and `snapshot` beside `pairingDigest`, for the same reason. Optional:
   * absent, this collie keeps no copy and `POST /crew/v1/launchers-copy` refuses.
   */
  readonly copyDigest?: () => string | null;
  /** Replace `standby-launchers.json` wholesale with what `from`, this collie's lead, sent. */
  readonly applyCopy?: (copy: { from: string; crewId: string; rows: readonly CopiedRow[] }) => Promise<void>;
  /**
   * The §25 copy of the lead's tricks and open Decisions. Optional: absent, the routes refuse like any
   * other non-deputy, and `hello` and `snapshot` carry no `tricksDigest` or `hillDigest`.
   */
  readonly carry?: StandbyCarrySurface;
}

/** One §25 call, answered: a status and a JSON body. */
export interface CarryAnswer {
  readonly status: number;
  readonly body: JsonObject;
}

/** What the deputy does with the §25 routes (`index.ts` wires the stores). */
export interface StandbyCarrySurface {
  /** The fields to put on `hello` and `snapshot`: `tricksDigest`, `tricksSeq`, `tricksNeed`, `hillDigest`, ... */
  report(): JsonObject;
  /** Answer one §25 route, by its path, for `from` (this collie's lead) in `crewId`. */
  handle(path: string, ctx: { readonly from: string; readonly crewId: string }, body: JsonValue): Promise<CarryAnswer>;
}

export interface CrewRouterDeps {
  readonly store: TrustStore;
  readonly audit: AuditLog | null;
  /** This machine's hostname, for the lead's own display name when a joiner asks for it. Absent: `os.hostname`. */
  readonly hostname?: () => string;
  /** Absent ⇒ `/crew/v1/snapshot` 404s like any unimplemented route. */
  readonly snapshot?: SnapshotSource;
  /** Absent ⇒ the per-pane/tab/workspace half of §5's table 404s. */
  readonly dispatch?: ApiDispatch;
  /** Absent ⇒ `hello` carries no capability block, which reads as "use the lead's" (M22/03). */
  readonly mux?: MuxSource;
  /** Absent, or answering null ⇒ `hello` carries no session cards (M55). */
  readonly sessions?: SessionCardSource;
  /** Absent ⇒ `hello` carries no `surfaceVersion` (M56 spec 09). */
  readonly surfaceVersion?: number | undefined;
  /** `false` ⇒ `hello` carries no `order`: the machine has no order store, so the route cannot serve it (ADR 0202). */
  readonly orderServed?: boolean | undefined;
  /** `false` ⇒ `hello` carries `paneRelation: 1`: the machine keeps no parents, so the route cannot serve it (ADR 0205). */
  readonly parentsServed?: boolean | undefined;
  /**
   * Whether the listener this handler is mounted on was built pin-enforcing
   * (`bridge/crew/transport.ts`). **Defaults to `false`, which admits nothing but a signed request.**
   *
   * Not a configuration key and not readable from a request: it is set by the same code that
   * constructed the TLS options, so "pinned" cannot be claimed by anything that did not do the
   * pinning. A peer whose pin could not be built passes `false` and is down rather than single-factor.
   */
  readonly transportPinned?: boolean;
  /**
   * The **second TLS anchor's** identity, when this handler is mounted on a listener that was built
   * with one (`bridge/crew/transport.ts` → `deputyAnchorOf`). Absent on every single-anchor peer, on
   * every lead, and on solo.
   *
   * Not a configuration key and not readable from a request, for `transportPinned`'s reason: it is
   * supplied by the same code that constructed the TLS options, so "this listener anchors two
   * members" cannot be claimed by anything that did not do the anchoring. **Its presence makes a dial
   * attestation mandatory** — see §8.1's 2026-08-20 amendment.
   */
  readonly deputyAnchor?: PinnedDeputy;
  /**
   * Called after a membership change this handler wrote — an enrollment, a demotion, an adopted lead.
   *
   * The trust store is read once per process (bridge/index.ts), so a change arriving over the wire is
   * persisted and NOT wired: the lead that just enrolled its first peer is still merging nothing, and
   * the lead that just demoted itself is still listening as a lead. Re-wiring in place is refused —
   * mode, pinned `ca` and sweep are startup-shaped, and `server.reload({tls})` does not swap a pinned
   * `ca` at all — so what this hook buys is the process SAYING so (bridge/crew/staleness.ts). It is a
   * notification, never a control: it takes nothing and it is not awaited.
   */
  readonly onMembershipChange?: () => void;
  /**
   * Gap A (RFC §10.1): **an admitted request from this collie's own lead just landed**, stamped on
   * this collie's clock. Every admitted request refreshes it — a poll, a proxied read, a forwarded
   * write — mirroring §10.2's "every landed call is a receipt".
   *
   * A notification, never a control: it takes nothing back and it is not awaited. In memory on the
   * far side and deliberately never persisted (`bridge/crew/lead-contact.ts` says why).
   */
  readonly onLeadDialled?: (at: number) => void;
  /**
   * **An admitted request from a member of THIS collie's roster just landed** (M20/02) — the lead's
   * mirror of {@link CrewRouterDeps.onLeadDialled}, and the evidence that any backoff this lead holds
   * against that member is a guess about a machine that is plainly reachable.
   *
   * Fired here and nowhere else, which is what makes "admitted" mean the two `/crew/v1` factors and
   * nothing weaker: it sits after `admitCrewRequest` and after the deputy refusal, so a browser route
   * cannot reach it by any spelling. Every admitted route counts, exactly as `onLeadDialled` counts a
   * poll and a proxied read alike.
   *
   * A notification, never a control. It takes nothing back, it is not awaited, and the far side is
   * forbidden to dial from it — the next sweep tick does that (`CrewLead.noteAdmittedContact`).
   */
  readonly onMemberDialled?: (memberId: string) => void;
  /**
   * The pinned lead was **identified and refused on the crew secret** — §8.4's rotation, seen from
   * the side that was dropped. Recorded so RFC §8.3's *stranded by a rotation* can be named rather
   * than mistaken for silence; see `lead-contact.ts`.
   */
  readonly onLeadRefused?: (at: number) => void;
  /**
   * This collie has been **deposed**: a member it leads delivered a warrant of at least its own
   * generation, naming a deputy, signed by this collie's own key (§18.12). The store has already been
   * rewritten as a peer's when this fires with a `healed` state.
   *
   * A notification, exactly like {@link CrewRouterDeps.onMembershipChange} — the bridge does not
   * restart itself (the supervision tier is the CLI's knowledge), so what this buys is the process
   * SAYING so and serving the one page a deposed machine serves until it is restarted.
   */
  readonly onDeposed?: (state: DeposedState) => void;
  /**
   * The standby half (RFC §6, §7), supplied **only** by a peer that holds a verified warrant naming
   * itself. Absent everywhere else, and its absence is what makes `/crew/v1/pairing` refuse and a
   * takeover probe read as maximally silent — both of which are the closed readings.
   */
  readonly standby?: StandbySurface;
  /**
   * This build's own version string, for `hello` **and for every `snapshot` answer** (§5, §7.1,
   * §19) — bare, as `collie version` names it without its parenthetical (`bridge/version.ts`'s
   * `collieVersionBare`).
   *
   * Two routes carry one fact, and that is the 2026-09-04 amendment: the lead's poll dials
   * `snapshot`, never `hello`, so a version that rides only `hello` is a version the lead learns
   * only from a verdict probe — which a healthy crew never fires.
   *
   * **Threaded in once, at boot, by whoever constructs the router** (`bridge/index.ts`). It is not
   * read per request: the answer cannot change without a restart, and `hello` is the crew's most
   * frequent route, so a per-request disk read would be a cost with no truth behind it.
   *
   * Absent ⇒ the field is simply omitted from the response, which the other side reads as
   * "older than this amendment" (§7.1's absent-means-closed). Optional so a test constructing a
   * router for some other route need not care; the boot path always supplies it.
   */
  readonly version?: string;
  /**
   * **The warrant generation this process ACTIVATED when it bound its listener** — `bridge/index.ts`'s
   * `activatedGeneration`, and the second half of RFC §5's two phases, told by the only machine that
   * can honestly tell it (§18.17).
   *
   * Threaded in once, at boot, for `version`'s reason and a stronger one: the answer is *defined* as
   * what this listener came up holding, so a value re-read per request would be answering a different
   * question. Activation happens at bind or not at all — `server.reload({tls})` does not swap a
   * pinned `ca`.
   *
   * `undefined`/`null` ⇒ the field is omitted, which the lead reads as "pre-amendment build, or
   * nothing active here" and falls back to its own `crew-ops.json` lower bound — today's reading,
   * unchanged (§7.1's absent-means-closed).
   */
  readonly warrantActiveGeneration?: number | null;
  /**
   * **This machine's own `collie update --check --local` verdict** (§19), published beside the
   * snapshot body so one confirm on the phone can cover the whole crew (M16/03).
   *
   * `fresh` is the lead's `X-Crew-Preflight: fresh` reaching through: a REQUEST to re-read, which
   * the wiring honours at most once per `PREFLIGHT_TTL_MS` and bounds on its own clock. Nothing here
   * decides that — the router passes the request on and serialises whatever comes back.
   *
   * Absent ⇒ the field is simply omitted, which the lead reads as **unknown, never green** (§7.1).
   * Optional so a test constructing a router for some other route need not care.
   */
  readonly updatePreflight?: (fresh: boolean) => Promise<PeerPreflight | null>;
  /**
   * **This machine's own update run**, published beside the snapshot body (§20, M16/04).
   *
   * The lead cannot otherwise tell "moving" from "still behind", nor "rolled back" from "not
   * started" — the version alone says neither. Absent ⇒ the field is omitted, which the lead reads
   * as "nothing to report" and never as success.
   */
  readonly updateRun?: () => PeerRunReport | null;
  /**
   * **This machine's own last load sample**, published beside the snapshot body (§5, §7.1, ADR 0084).
   *
   * The sample the sampler already HOLDS, never a fresh read: the sampler reads on the engine tick,
   * and this answer must not wait on a file. Absent, or `null` before the second reading, ⇒ the field
   * is omitted, which the lead reads as **not reported**, never as an idle machine.
   */
  readonly machineStats?: () => MachineSample | null;
  /**
   * **How many agent panes this machine serves**, published beside the snapshot body (M76 spec 04).
   *
   * `null` ⇒ the machine cannot count right now (its bridge has not read the multiplexer yet), and
   * the field is omitted. It is never sent as `0`: a lead reads absence as "not reported", and zero
   * as "reported, and nothing is running".
   */
  readonly panes?: () => number | null;
  /**
   * **This machine's own host name**, published beside the snapshot body (M77 spec 01), so the lead
   * can tell which members run on one machine. `null` or absent ⇒ the field is omitted, which the
   * lead reads as "this member did not say" and groups nothing on.
   */
  readonly host?: () => string | null;
  /**
   * §20's two REQUEST headers reaching through: the lead's own settled release, and the turn.
   *
   * A **notification**, not a route: this collie decides for itself whether any of it means
   * anything (`bridge/crew/follow.ts` holds all eight guards), and a build that supplies no
   * `onFollow` simply ignores both headers — which is a correct peer. Nothing here awaits it, so a
   * follow decision can never cost this snapshot its answer.
   */
  readonly onFollow?: (a: {
    readonly leadRelease: string | null;
    readonly turn: string | null;
    readonly leadLine?: string | null;
  }) => void;
  /**
   * Walky talky across the crew (§21). `fromMember` answers `POST /crew/v1/walky` on a LEAD, for the
   * member §8.6's signature named. `report` is a MEMBER's outcome report for the `walky` sibling of
   * each snapshot answer, handed the lead's `X-Crew-Walky-Ack` first (null when absent), so what the
   * lead already read is gone before the report is built. `outcomes` answers the lead's
   * `POST /crew/v1/walky/outcomes` on a MEMBER. Absent ⇒ the route 404s and the snapshot carries no
   * report, which is what a build before §21 does.
   */
  readonly walky?: {
    readonly fromMember?: (body: JsonValue | undefined, member: TrustedMember) => Promise<CrewAnswer>;
    readonly report?: (ack: string | null) => WalkyReportBody | null;
    readonly outcomes?: (body: JsonValue | undefined, from: string) => CrewAnswer;
    /** `POST /crew/v1/walky/who` on a LEAD (added in 1.29.0, M98): the crew's agent panes, for a signed member. */
    readonly who?: () => CrewAnswer;
  };
  /**
   * A trick's inputs (§23, added in 1.29.0), on a MEMBER: the lead's `POST /crew/v1/tricks/inputs`. The
   * handler holds the member's gate (`COLLIE_CREW_TRICK_READS`) and answers 403 when it is off. Absent ⇒
   * the route 404s, which is what a member before 1.29.0 answers and the lead reads as `older`.
   */
  readonly tricks?: {
    readonly inputs: (body: JsonValue | undefined) => Promise<{ readonly status: number; readonly body: JsonValue }>;
  };
  /**
   * The Hill across the crew (§22, added in 1.29.0), on a LEAD: a member's image, post and follow-up
   * call, each for the member §8.6's signature named. A handler's 401 is the uniform 401. Absent ⇒ the
   * three routes 404, which is what a lead before 1.29.0 answers.
   */
  /**
   * A trick proposal from a member (§24, added in 1.29.0, crew slice 8), on a LEAD, for the member §8.6's
   * signature named. A handler's 401 is the uniform 401. Absent ⇒ the route 404s, as before 1.29.0.
   */
  readonly proposals?: {
    readonly propose: (body: JsonValue | undefined, member: TrustedMember) => Promise<HillCrewAnswer>;
  };
  readonly hill?: {
    readonly media: (body: JsonValue | undefined, member: TrustedMember) => HillCrewAnswer;
    readonly post: (body: JsonValue | undefined, member: TrustedMember) => HillCrewAnswer | Promise<HillCrewAnswer>;
    readonly op: (body: JsonValue | undefined, member: TrustedMember) => HillCrewAnswer | Promise<HillCrewAnswer>;
  };
  readonly now?: () => number;
  readonly random?: RandomSource;
}

/** A request header, trimmed, or `null` for absent and blank alike — §7.1's absent-means-closed. */
function headerValue(req: Request, name: string): string | null {
  const raw = req.headers.get(name)?.trim() ?? "";
  return raw === "" ? null : raw;
}

/** Answers a crew request, or `null` when the path is not ours (so the normal router continues). */
export type CrewHandler = (req: Request, url: URL) => Promise<Response | null>;

/** The outcome of checking a §8.6 signature: who signed, when, or which factor to refuse on. */
interface SignedCaller {
  readonly member: string | null;
  readonly timestamp?: number;
  readonly refusal?: RefusedFactor;
}

/**
 * Read this request's `X-Crew-Timestamp` and say whether it is inside §8.6's skew window.
 *
 * `signedAt: 0` — the window only. The monotonic floor is per ROSTER MEMBER (`TrustedMember.signedAt`)
 * and there is no such record for a caller that is not one, which is the deputy's case below.
 */
function withinSkew(req: Request, now: number): boolean {
  const timestamp = parseTimestamp(req.headers.get(TIMESTAMP_HEADER));
  return timestamp !== null && timestampVerdict(timestamp, now, 0) === "ok";
}

/**
 * Verify a §8.6 signature against a **pinned** member's certificate.
 *
 * Order is the rule: the signature is checked before the timestamp, so a caller who cannot sign
 * learns nothing about clock skew or about which timestamps this collie has already seen. Every
 * failure returns the same `certificate` factor, which the caller sees as the same uniform 401 as an
 * unpinned certificate — because that is exactly what it is.
 *
 * The candidate set is the pinned roster, narrowed by `X-Crew-Member` when it is present. That header
 * is a **hint that saves verifications, never an identity** (§6): if it names a member whose key does
 * not verify the signature, nothing is admitted, and the fallback tries the rest of the roster rather
 * than trusting the claim.
 */
function verifySigned(
  data: TrustStoreData,
  req: Request,
  url: URL,
  signature: string,
  body: string,
  now: number,
): SignedCaller {
  const timestamp = parseTimestamp(req.headers.get(TIMESTAMP_HEADER));
  if (timestamp === null) return { member: null, refusal: "certificate" };
  const parts = { method: req.method, path: url.pathname, body, timestamp };

  const claimed = req.headers.get(MEMBER_HEADER);
  const roster = [...(data.lead === null ? [] : [data.lead]), ...data.peers].filter((m) => m.status === "enrolled");
  const ordered = claimed === null ? roster : [...roster.filter((m) => m.memberId === claimed), ...roster];
  const signer = ordered.find((m) => verifyRequestSignature(m.certPem, signature, parts));
  if (signer === undefined) return { member: null, refusal: "certificate" };

  const verdict = timestampVerdict(timestamp, now, signer.signedAt);
  if (verdict !== "ok") return { member: null, refusal: "certificate" };
  return { member: signer.memberId, timestamp };
}

/**
 * Build the crew handler.
 *
 * **Registered on the existence of a trust store, not on the mode.** The distinction is load-bearing
 * and easy to get wrong: a lead that has minted its first invite still has zero peers, so
 * `deriveMode` correctly calls it `solo` (bridge/crew/mode.ts) — yet it must be able to *answer* that
 * invite or a crew can never form. Tying registration to `mode !== "solo"` would make the first
 * enrollment unanswerable. The zero-tax contract is untouched by this, because it is a promise to an
 * instance that never enrolled, and such an instance has no trust store to register on.
 */
/**
 * `GET /crew/v1/hello`'s body. `version` is the OPTIONAL field of the 2026-08-12 amendment (§7.1);
 * the two warrant fields are the OPTIONAL fields of §18's, read the same way — **absent means "no
 * warrant, or a build that does not know about warrants", never "up to date"** (RFC §11.2).
 */
type HelloBody = {
  protocol: number;
  member: string;
  version?: string;
  warrantGeneration?: number;
  warrantRefreshedAt?: number;
  warrantActiveGeneration?: number;
  pairingDigest?: string;
  pairingCollision?: string[];
  /** The digest of the launcher-row copy this peer holds (ADR 0127 point 5). See {@link LAUNCHERS_DIGEST_FIELD}. */
  [LAUNCHERS_DIGEST_FIELD]?: string;
  /** This peer's own capability declaration (§7.1's amendment of 2026-09-08). See {@link CREW_MUX_FIELD}. */
  mux?: MuxConfig;
  /** This peer's session cards (M55, 2026-10-13). See {@link CREW_SESSIONS_FIELD}. */
  sessions?: SessionCard[];
  /** This peer's Surface reader version (M56 spec 09). See {@link CREW_SURFACE_FIELD}. */
  surfaceVersion?: number;
  /** The client path's version this peer takes (M109 spec 04b). See {@link CREW_CLIENT_FORWARD_FIELD}. */
  clientForward?: number;
  /** The `place` grammar this peer's launch route reads (M110). See {@link CREW_LAUNCH_PLACE_FIELD}. */
  launchPlace?: number;
  /** The suggested-prompts list this peer sends on its panes (ADR 0200). See {@link CREW_SUGGESTIONS_FIELD}. */
  suggestions?: number;
  /** The file mention this peer serves (ADR 0203). See {@link CREW_MENTION_FIELD}. */
  mention?: number;
  /** The seen route's number this peer reads (ADR 0201, `bridge/pane-seen.ts`). */
  paneSeen?: number;
  /** The order route's number this peer reads (ADR 0202, `bridge/order-store.ts`). */
  order?: number;
  /** The relation contract's number this peer serves (ADR 0204, `bridge/pane-relation.ts`). */
  paneRelation?: number;
};

/**
 * This machine's block as it may travel to a lead: everything the browser gets, minus `logoUrl`.
 *
 * The mark is a PATH, and a path only answers on the machine that serves it. A lead republishing this
 * member's block would hand the phone its OWN `/api/mux/logo.svg`, so the member's name would arrive
 * beside the lead's picture. Absent means "no picture for you", which the header already renders as
 * text alone, so the honest answer costs nothing.
 */
function portableMuxBlock(declared: MuxConfig): MuxConfig {
  const portable: MuxConfig = {
    name: declared.name,
    capabilities: declared.capabilities,
    unsupportedKeys: declared.unsupportedKeys,
    notes: declared.notes,
  };
  // Assigned, never conditionally spread: an absent value must carry NO key rather than a null one,
  // which is the rule every optional field on this surface follows (§11).
  if (declared.spaces !== undefined) portable.spaces = declared.spaces;
  if (declared.topologyLatency !== undefined) portable.topologyLatency = declared.topologyLatency;
  return portable;
}

/**
 * A box rather than a bare `let`, so a refusal decided inside `commitCrewChange`'s callback survives
 * with its type intact: TypeScript's flow analysis does not follow an assignment made in a closure.
 */
type DemotionGate = { refused: DemotionRefused | null };

/** The record inside a parsed JSON body, or null when the body isn't one (a scalar, an array). */
function asRecord(value: JsonValue | undefined): JsonObject | null {
  if (value === null || value === undefined || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  return value;
}

/**
 * A JSON body, or `null` when it will not parse. Every membership route answers `null` with a 400.
 *
 * `cached` is the body text already read to verify a §8.6 signature. Re-reading `req` after that
 * would throw on a consumed stream — and, worse, parsing a *second* read would mean the bytes that
 * were signed and the bytes that are acted on could differ. One read, one meaning.
 */
async function readJson(req: Request, cached: string | null): Promise<JsonValue> {
  try {
    // SAFETY: both branches are JSON.parse output (`Request.json()` is one too), which IS a
    // JsonValue by construction. Every field read off it below is checked before it is used.
    return cached === null ? await req.json() : (JSON.parse(cached) as JsonValue);
  } catch {
    return null;
  }
}

/** A 400 on an admitted link. Free to say why — the caller already passed both factors (§8.5). */
function badRequest(self: string, reason: string): Response {
  return new Response(JSON.stringify({ error: reason }), {
    status: 400,
    headers: crewResponseHeaders(self),
  });
}

/**
 * §18.10's named answer, or `null` when this caller and this collie agree about who leads.
 *
 * **The question is asked of the caller's CLAIMED identity, and that is sound here.** A verified §8.6
 * signature names the member outright; absent one, `X-Crew-Member` is a hint the transport cannot
 * corroborate (§6) — but a hint is enough to *refuse* on. The worst a forged header buys is a 409
 * that names this collie's own lead and hands over a public object, which is exactly what an admitted
 * caller may already learn (§5), and any caller reaching this line has already cleared both factors.
 * A hint is never enough to *admit*, and nothing here admits anything.
 *
 * Only a collie that HAS a lead can answer it: a lead pins its members individually and each of them
 * is a legitimate caller, so the same comparison there would refuse the whole roster.
 *
 * It names the new lead's member id, its generation, and the warrant — **and nothing else**. Not an
 * address, not a certificate: the answering member is not a directory. The warrant is deliberately a
 * public object (RFC §12, F6) and it is the whole point of the answer, because it is the proof that
 * lets a stale lead depose itself and self-heal in the same breath (§18.12) instead of parking.
 */
function leadConflict(
  data: TrustStoreData,
  req: Request,
  signedMember: string | null,
  self: string,
): Response | null {
  const lead = data.lead;
  if (lead === null || lead.status !== "enrolled") return null;
  const claimed = signedMember ?? req.headers.get(MEMBER_HEADER);
  if (claimed === null || claimed === "" || claimed === lead.memberId) return null;

  const stored = currentWarrant(data);
  const generation = stored?.warrant.generation ?? 0;
  const body: JsonObject = {
    error: `this collie follows lead "${lead.memberId}" since warrant generation ${generation}`,
    code: LEAD_CONFLICT,
    leadMemberId: lead.memberId,
    warrantGeneration: generation,
  };
  // The proof rides along only when it IS the proof: a warrant naming the member this collie now
  // follows is what deposed the caller. A revocation, or a warrant naming somebody else entirely,
  // proves nothing about this conflict and is not evidence to hand over.
  if (stored !== null && stored.warrant.deputyMemberId === lead.memberId) {
    body.warrant = { ...stored.warrant };
  }
  return new Response(JSON.stringify(body), { status: 409, headers: crewResponseHeaders(self) });
}

/**
 * RFC §9's reconciliation body, read as a takeover COMMIT.
 *
 * It arrives on `/crew/v1/warrant` because that is the route §9 names, and it is a commit because
 * that is what §9 describes it doing ("checks the caller's identity against the warrant's
 * `deputyFingerprint`, and re-pins"). The phase is not negotiable here: a deputy-admitted warrant
 * push is only ever a new lead telling a member that was down what it missed.
 */
function rePinRequestOf(body: JsonObject | null): TakeoverRequest | null {
  const proof = parseWarrant(body?.warrant);
  if (proof === null) return null;
  const address = typeof body?.address === "string" && body.address !== "" ? body.address : null;
  return { phase: "commit", warrant: proof, address };
}

/** What a refused takeover claim is TOLD. The signature failure is NOT here — that is the 401. */
function takeoverRefusalText(reason: Exclude<TakeoverRefusal, "bad-signature">): string {
  if (reason === "not-a-peer") return "this collie is not a peer of the lead that signed this warrant";
  if (reason === "foreign") return "this warrant is not from this collie's own lead, or not for this crew";
  if (reason === "not-the-deputy") return "this warrant names a different machine, or a different key";
  if (reason === "generation") return "this warrant is older than the one this collie already holds";
  return "this warrant is past its validity on this collie's clock — re-run `collie crew deputy`";
}

/** The one body `/crew/v1/warrant` answers with. `applied: false` is a success, not a refusal. */
function warrantAnswer(self: string, generation: number, applied: boolean): Response {
  return new Response(JSON.stringify({ generation, applied }), {
    status: 200,
    headers: crewResponseHeaders(self),
  });
}

/**
 * What a refused warrant push is TOLD, which is deliberately less than what is known.
 *
 * The caller here is this collie's own pinned lead, so §8.1's uniform-401 rule does not apply and a
 * useful sentence is owed: every one of these is an operator-fixable fault on the *lead's* side, and
 * a lead that cannot tell "your clock says this expired" from "your certificate did not match" has
 * to guess at a two-machine problem. The signature failure is NOT in this table — it is answered as
 * the uniform 401, because that is the one refusal an attacker could also provoke.
 */
function warrantRefusalText(reason: Exclude<WarrantRefusal, "bad-signature">): string {
  if (reason === "malformed") return "a warrant push needs a well-formed `warrant`";
  if (reason === "foreign") return "this warrant is not from this collie's own lead, or not for this crew";
  if (reason === "expired") return "this warrant is past its validity on this collie's clock — re-run `collie crew deputy`";
  return "the certificate that rode with this warrant is not the one its fingerprint names";
}

/**
 * Resolve a **dial attestation** to the member whose anchored certificate verified it, or `null`.
 *
 * The candidates are exactly the certificates this listener anchored — the pinned lead, and the
 * deputy a verified warrant named (§18.5) — because those are exactly the two that could have
 * completed the handshake. Nothing else is tried: this is not a roster search, and the answer is only
 * ever "which of the two", which is the one question the transport cannot answer for itself.
 *
 * **Freshness is the skew window and the receiver binding, not the replay floor** — see `signing.ts`'s
 * header for why a monotonic floor cannot go here (the lead dials several members concurrently within
 * one millisecond) and why it does not need to (the only party positioned to capture a dial is its
 * receiver, and the receiver is the only collie it verifies at).
 *
 * Every failure is the same `null`: a missing header, a missing or malformed timestamp, a skewed
 * clock and a signature that does not verify are indistinguishable to the caller, which is §8.1's
 * uniform-refusal rule holding one layer down.
 */
function resolveDial(
  data: TrustStoreData | null,
  req: Request,
  url: URL,
  deputy: PinnedDeputy | undefined,
  now: number,
): { memberId: string; isDeputy: boolean } | null {
  const signature = req.headers.get(DIAL_HEADER);
  if (signature === null || data === null) return null;
  const timestamp = parseTimestamp(req.headers.get(TIMESTAMP_HEADER));
  if (timestamp === null) return null;
  // `signedAt: 0` — the window only. The floor belongs to signed MEMBERSHIP calls and stays there.
  if (timestampVerdict(timestamp, now, 0) !== "ok") return null;

  const parts = { method: req.method, path: url.pathname, timestamp, to: data.self.memberId };
  const lead = data.lead;
  if (lead !== null && lead.status === "enrolled" && verifyDial(lead.certPem, signature, parts)) {
    return { memberId: lead.memberId, isDeputy: false };
  }
  if (deputy !== undefined && verifyDial(deputy.certPem, signature, parts)) {
    return { memberId: deputy.memberId, isDeputy: true };
  }
  return null;
}

/** The lead refuses a joiner's name (CREW_PROTOCOL.md §8.2, 1.25.0): 422, never 409, which old joiners read as a protocol mismatch. */
function enrollLabelRefusedResponse(refusal: EnrollRefusal): Response {
  return new Response(
    JSON.stringify({ error: refusal.message, code: refusal.refused, label: refusal.label, takenBy: refusal.takenBy }),
    {
      status: 422,
      headers: {
        "content-type": "application/json; charset=utf-8",
        [PROTOCOL_HEADER]: String(CREW_PROTOCOL_VERSION),
      },
    },
  );
}

export function createCrewRouter(deps: CrewRouterDeps): CrewHandler {
  const transportPinned = deps.transportPinned ?? false;
  const membershipChanged = (): void => deps.onMembershipChange?.();
  const now = deps.now ?? Date.now;
  const random = deps.random ?? randomToken;

  // The large signed bodies being read now, before their signature is known: `hill/media` uploads
  // (SIGNED_MEDIA_READS_MAX) and the crew's own large routes (SIGNED_READS_MAX), counted apart.
  const reads = { media: 0, large: 0, propose: 0, carry: 0 };

  const refuse = (path: string, factor: RefusedFactor): Response => {
    // Audited locally with the real cause; the caller is told only "unauthorized" (§8.1). The two
    // are not in tension: the log is the peer operator's own record on their own disk (§12).
    deps.audit?.record({ action: "crew.refused", detail: { path, factor } });
    return unauthorizedResponse();
  };

  // ── One prefix, one version ────────────────────────────────────────────────
  // A request on `/crew/v1/*` is the only thing this router answers, and it must carry
  // `X-Crew-Protocol: 2` — an absent header is a refusal, never a default (`admission.ts` →
  // `parseProtocolHeader`). 1.8.0's one release of overlap on 1.7.0's old prefix was removed in 1.9.0
  // (CREW_PROTOCOL.md §0.1, ADR 0039), so there is no second prefix and no second version to state.
  return async (req, url) => answerCrew(req, url, url.pathname);

  /**
   * One request, answered. `pathname` is the `/crew/v1/*` path this request routes as, and `url` is
   * what was actually dialled. The two are the same path now that the overlap is gone, and the split
   * is kept because it is load-bearing: the §8.6 request signature and the dial attestation hash the
   * dialled path, so routing may be normalised and signing may not.
   */
  async function answerCrew(req: Request, url: URL, pathname: string): Promise<Response | null> {
    if (!pathname.startsWith(CREW_PREFIX)) return null;

    if (pathname === CREW_ENROLL_PATH) return enroll(req);

    // Everything else on the prefix passes the two factors first, before routing — ADR 0013's "two
    // independent factors, both, always, before routing". An admitted caller asking for a route this
    // build does not implement gets a 404; an unadmitted one cannot tell which routes exist.
    const data = await deps.store.load();

    // §8.6's signature, when one is offered. The BODY is read here — and only here, and only when the
    // header is present — because the digest is part of what was signed. A request without the header
    // (every lead→peer call: those ride the pinned handshake) never has its body touched, which is
    // what keeps a proxied upload a stream rather than a buffer.
    const signature = SIGNABLE_PATHS.has(pathname) ? req.headers.get(SIGNATURE_HEADER) : null;
    let signedBody: string | null = null;
    let signed: SignedCaller = { member: null };
    if (signature !== null && data !== null && data.crew !== null) {
      // What can be checked without the body is checked before it is read (added in 1.29.0). The crew
      // secret travels beside the signature, and admission refuses every request without it whatever
      // the signature says, so a caller without it is refused here and nothing is read: a tailnet caller
      // with a junk signature can no longer make this collie buffer megabytes. The answer is the same
      // uniform 401. What it does tell apart (read or not) is only whether a guessed 256-bit secret is
      // right, which is no oracle. A timestamp that is no timestamp is refused here too; its window is
      // still checked after the signature, so a caller who cannot sign learns nothing about the clock.
      if (!secretEquals(bearerToken(req.headers.get("authorization")), data.crew.secret)) return refuse(pathname, "secret");
      if (parseTimestamp(req.headers.get(TIMESTAMP_HEADER)) === null) return refuse(pathname, "certificate");
      // Capped per route (SIGNED_BODY_CAPS): a body over its cap is refused before it is read, so an
      // unadmitted caller cannot make this collie buffer it. A signable path with no row is a bug, and
      // reads as the smallest cap rather than none.
      const cap = SIGNED_BODY_CAPS.get(pathname) ?? 0;
      const bodied = req.method !== "GET" && req.method !== "HEAD";
      // At most SIGNED_MEDIA_READS_MAX uploads and SIGNED_READS_MAX other large bodies are read at once,
      // each in its own count; one more is turned away unread. The slot is given back however the read
      // ends, and a stream that breaks off is a 400, not a throw.
      const slot: keyof typeof reads | null = !bodied || cap <= SIGNED_READS_LARGE_CAP ? null : pathname === CREW_HILL_MEDIA_PATH ? "media" : pathname === CREW_TRICKS_PROPOSE_PATH ? "propose" : "large";
      const slotMax = slot === "media" ? SIGNED_MEDIA_READS_MAX : slot === "propose" ? SIGNED_PROPOSE_READS_MAX : SIGNED_READS_MAX;
      if (slot !== null && reads[slot] >= slotMax) {
        deps.audit?.record({ action: "crew.refused", detail: { path: pathname, factor: "signed-reads-busy" } });
        return signedReadsBusyResponse();
      }
      if (slot !== null) reads[slot] += 1;
      let read: string | null;
      try {
        read = bodied ? await readSignedBody(req, cap, pathname === CREW_TRICKS_PROPOSE_PATH ? PROPOSE_READ_MS : undefined) : "";
      } catch {
        deps.audit?.record({ action: "crew.refused", detail: { path: pathname, factor: "body-unread" } });
        return bodyUnreadResponse();
      } finally {
        if (slot !== null) reads[slot] -= 1;
      }
      if (read === null) {
        deps.audit?.record({ action: "crew.refused", detail: { path: pathname, factor: "body-too-large", cap } });
        return bodyTooLargeResponse(cap);
      }
      signedBody = read;
      signed = verifySigned(data, req, url, signature, signedBody, now());
      // A signature the ROSTER cannot account for is normally the uniform 401. One caller is exempt,
      // and only from the refusal: the DEPUTY this listener anchored. RFC §9's reconciliation is a
      // signed warrant push from a machine that has just become the lead, and it is signed because
      // the OTHER recipient of that same dial — a collie that still believes it leads — pins nothing
      // inbound and could not otherwise admit it. A peer must therefore not refuse the identical
      // request just because the signer is not in its one-entry roster.
      //
      // **Nothing is GRANTED here.** The signature is only prevented from being a refusal; identity
      // still comes from the dial attestation (`resolveDial` → `admitCrewRequest`), which is the same
      // key and the same certificate, and the skew window is still enforced.
      const deputySigned =
        deps.deputyAnchor !== undefined &&
        verifyRequestSignature(deps.deputyAnchor.certPem, signature, {
          method: req.method,
          path: url.pathname,
          body: signedBody,
          timestamp: parseTimestamp(req.headers.get(TIMESTAMP_HEADER)) ?? 0,
        }) &&
        withinSkew(req, now());
      if (signed.refusal !== undefined && !deputySigned) return refuse(pathname, signed.refusal);
      if (deputySigned) signed = { member: null };
    }

    // The dial attestation (§8.6, §8.1's 2026-08-20 amendment). Read on EVERY path — unlike the §8.6
    // request signature, which is confined to a closed set because it hashes a body. This one never
    // touches the body, so a streamed upload stays a stream and the identity question is still
    // answered. On a single-anchor peer the answer changes nothing; on a two-anchored one it is the
    // only thing that can answer it.
    const dial = resolveDial(data, req, url, deps.deputyAnchor, now());

    const verdict = admitCrewRequest(
      data,
      factsFrom(req, { transportPinned, signedMember: signed.member, deputy: deps.deputyAnchor, dial }),
    );
    if (!verdict.ok) {
      if (verdict.refusal === "protocol_mismatch") return protocolMismatchResponse(verdict.received);
      // §8.4's rotation, seen from the side that was dropped. A `secret` factor means identity was
      // fine — and on a peer the only identity the transport can attest is its lead's — so this is
      // precisely "my lead is calling me and I no longer hold the crew secret". Recorded, never acted
      // on: the request is still refused, exactly as before (`lead-contact.ts` says what reads it).
      if (verdict.factor === "secret" && data?.lead !== null) deps.onLeadRefused?.(now());
      return refuse(pathname, verdict.factor);
    }

    // ZERO REACH FOR THE DEPUTY, in one place (see {@link DEPUTY_ROUTES}). A caller admitted as the
    // second anchor is refused on every route this build has, and it is refused HERE — before the
    // receipt below, before the conflict answer, before dispatch — so no route can forget to ask.
    if (verdict.caller === "deputy") {
      return deputyAnswer(req, pathname, signedBody, verdict.deputy, verdict.self, data);
    }

    // Gap A (RFC §10.1): every landed call from the lead is a receipt. Stamped here, once, after both
    // factors and before any route runs, so a proxied pane read counts exactly as a poll does.
    if (data !== null && data.lead !== null && verdict.member.memberId === data.lead.memberId) {
      deps.onLeadDialled?.(now());
    }

    // M20/02, and the lead's half of the same receipt: a member of this collie's own roster spoke to
    // it, so it is due. Stamped in the same place and for the same reason — after both factors and
    // before any route runs, so a `leave`, a `hello` and a warrant delivery all count as contact.
    deps.onMemberDialled?.(verdict.member.memberId);

    // §18.10, and it runs before dispatch because it is an answer about the CALLER rather than about
    // the route: a member that follows somebody else has nothing useful to say on any of them.
    const conflict = data === null ? null : leadConflict(data, req, signed.member, verdict.self);
    if (conflict !== null) return conflict;

    // The replay floor moves BEFORE the request is handled, so a captured request replayed against a
    // slow handler cannot land twice (§8.6). Only for a signed MEMBERSHIP call: `hello` changes
    // nothing, so a replay of it is bounded by the skew window alone and does not earn a disk write —
    // and an unsigned call rode a pinned handshake, where replay is the transport's problem.
    // TOCTOU, noted and today harmless: the freshness verdict read `signer.signedAt` back in
    // `verifySigned` (the admission read), while THIS commit advances the replay floor a step later and
    // is serialized behind that read — so two signed requests interleaving could both clear admission
    // before either has committed the new floor. It costs nothing because the only signed state-changing
    // routes are `leave` and `lead` (`MEMBERSHIP_PATHS`), and both are idempotent — a doubled leave or a
    // doubled self-claim lands the same roster. A future NON-idempotent signed membership route must
    // close the window (read-and-advance the floor in one serialized step) rather than inherit this note.
    const signedAt = signed.timestamp;
    if (signed.member !== null && signedAt !== undefined && MEMBERSHIP_PATHS.has(pathname)) {
      await commitCrewChange(deps.store, deps.audit, (current) =>
        current === null ? null : recordSignedRequest(current, verdict.member.memberId, signedAt),
      );
    }

    if (pathname === CREW_HELLO_PATH && req.method === "GET") {
      // Liveness + version + member id (§5). Nothing else: `hello` is what an admitted lead uses to
      // confirm a link, so it must not become a place to learn anything an unadmitted caller wants.
      // A version is admissible here for the same reason `member` is — it is already knowable to
      // anyone who has cleared both factors.
      //
      // `version` is the OPTIONAL field of the 2026-08-12 amendment (§7.1) and it is additive: an
      // older parser reads `protocol` and `member` by name and passes the sibling over untouched, so
      // this build answering an older prober costs nothing and needs no coordination.
      const hello: HelloBody = { protocol: CREW_PROTOCOL_VERSION, member: verdict.self };
      if (deps.version !== undefined) hello.version = deps.version;
      // What warrant this member holds (§18). Admissible here for the same reason `member` is: it is
      // already knowable to anyone who cleared both factors, and it names no secret — a generation
      // integer and a timestamp. Omitted entirely when there is no warrant, which is the closed read.
      const report = warrantReportOf(data);
      if (report !== null) {
        hello.warrantGeneration = report.generation;
        hello.warrantRefreshedAt = report.refreshedAt;
      }
      // §18.14's report, read exactly as the warrant pair above is: **absent means "nothing synced
      // here", never "up to date"**, and both readings make the lead push. It names no secret — a
      // SHA-256 over label + token-hash + creation, which is a digest of digests — and it is
      // admissible here for `member`'s reason: already knowable to anyone who cleared both factors.
      // §18.17's report: what this listener ACTIVATED, which is the half the lead cannot observe. It
      // names no secret — one integer, and one the caller already sent us — and it is admissible here
      // for the warrant pair's reason. Omitted when nothing is active, which is the closed read: the
      // lead then falls back to its own record and prints the remedy, exactly as it did before.
      const active = deps.warrantActiveGeneration ?? null;
      if (active !== null) hello.warrantActiveGeneration = active;
      const synced = deps.standby?.syncedDigest() ?? null;
      if (synced !== null) hello.pairingDigest = synced;
      // §18.14's finding, beside the digest and read the same absent-means-closed way: an empty list
      // is omitted, and an omitted field is "no finding". It names labels the operator chose and
      // nothing else — no hash, no token, no device count.
      const clash = deps.standby?.syncedCollision() ?? [];
      if (clash.length > 0) hello.pairingCollision = [...clash];
      // ADR 0127 point 5: the launcher copy's digest, read the same absent-means-nothing-held way.
      const copy = deps.standby?.copyDigest?.() ?? null;
      if (copy !== null) hello[LAUNCHERS_DIGEST_FIELD] = copy;
      // §25: the tricks and Hill copies' report, read the same absent-means-nothing-held way.
      Object.assign(hello, deps.standby?.carry?.report() ?? {});
      // M22/03: what THIS machine's multiplexer can do, so the lead can answer `/api/config?host=`
      // for this member without forwarding a config read (ADR 0011 keeps the crew link the only
      // cross-machine transport, and `forward.ts` keeps `config` off the forwarded list).
      //
      // Admissible here for `member`'s reason: it is the same block this peer already publishes to
      // every read client of its own `/api/config`, and it names no secret. It rides `hello` rather
      // than `snapshot` because it changes only when this bridge restarts, and the snapshot is
      // polled every 1500 ms (§10.1) — a total capability block on every poll would be bytes spent
      // on a value that cannot move.
      //
      // `logoUrl` is deliberately NOT carried. It is a path, and the path is only meaningful on the
      // machine that serves it: the lead answering its own `/api/mux/logo.svg` for a member's block
      // would put the LEAD's mark beside the MEMBER's name. Absent means "no picture for you", which
      // the header already renders as text alone.
      const declared = deps.mux?.() ?? null;
      if (declared !== null) hello.mux = portableMuxBlock(declared);
      // M55: one card per session, only from a machine that runs a durable program, so a terminal-only
      // peer's `hello` is byte for byte what it was. A card carries no path and no secret: a name, a
      // kind, a multiplexer name, the capability answers and two states.
      const cards = deps.sessions?.() ?? null;
      if (cards !== null && cards.length > 0) hello.sessions = cards;
      // M56 spec 09: the reader version, one integer, so a lead can show a member's. Absent on a build
      // that computes no Surface; a number names no secret and is admissible for `version`'s reason.
      if (deps.surfaceVersion !== undefined) hello.surfaceVersion = deps.surfaceVersion;
      // M109 spec 04b: this build takes a client token's write on the client path, whenever it serves the
      // 1:1 routes at all. One integer, no secret.
      if (deps.dispatch !== undefined) hello.clientForward = CLIENT_FORWARD_VERSION;
      // M110: the `place` grammar this build's launch route reads, whenever it serves the 1:1 routes at all.
      // One integer, no secret.
      if (deps.dispatch !== undefined) hello.launchPlace = LAUNCH_PLACE_VERSION;
      // ADR 0200: this build sends `suggestions` on its panes, whenever it serves the 1:1 routes at all. One
      // integer, no secret.
      if (deps.dispatch !== undefined) hello.suggestions = SUGGESTIONS_VERSION;
      // ADR 0203: this build sends `mention` on its panes, by the same rule. One integer, no secret.
      if (deps.dispatch !== undefined) hello.mention = MENTION_VERSION;
      // ADR 0201: the seen route's number, on the same terms. One integer, no secret.
      if (deps.dispatch !== undefined) hello.paneSeen = PANE_SEEN_VERSION;
      // ADR 0202: the order route's number, on the same terms, and only where the route can serve it (a machine with
      // no order store answers `order.unavailable`, so it must not announce it). One integer, no secret.
      if (deps.dispatch !== undefined && deps.orderServed !== false) hello.order = ORDER_VERSION;
      // ADR 0204: the relation contract's number, on the same terms. One integer, no secret. `2` only where the
      // person's route can serve it (ADR 0205): a machine with no store answers `relation.unavailable`.
      if (deps.dispatch !== undefined) hello.paneRelation = paneRelationServed(deps.parentsServed !== false);
      return new Response(JSON.stringify(hello), {
        status: 200,
        headers: crewResponseHeaders(verdict.self),
      });
    }

    if (pathname === CREW_SECRET_PATH && req.method === "POST") {
      return secret(req, signedBody, verdict.member, verdict.self);
    }
    if (pathname === CREW_WARRANT_PATH && req.method === "POST") {
      return warrant(req, signedBody, verdict.member, verdict.self);
    }
    if (pathname === CREW_PAIRING_PATH && req.method === "POST") {
      return pairingSync(req, signedBody, verdict.member, verdict.self, data);
    }
    if (pathname === CREW_LAUNCHERS_COPY_PATH && req.method === "POST") {
      return launchersCopy(req, signedBody, verdict.member, verdict.self, data);
    }
    if (CARRY_BODY_CAPS.has(pathname) && req.method === "POST") {
      return carryCopy(req, pathname, verdict.member, verdict.self, data);
    }
    if (pathname === CREW_TAKEOVER_PATH && req.method === "POST") {
      // A takeover arriving at a collie that still believes it LEADS is a deposition, not a witness
      // question — the same proof, at a different kind of recipient, exactly as `/crew/v1/warrant`
      // is. Any other member reaching this route is a member exceeding its role.
      if (data !== null && isLeading(data)) {
        return takeoverAtLead(req, signedBody, verdict.member, verdict.self, data);
      }
      return refuse(CREW_TAKEOVER_PATH, "not-a-crew-member");
    }
    if (pathname === CREW_LEAD_PATH && req.method === "POST") {
      return newLead(req, signedBody, verdict.member, verdict.self);
    }
    if (pathname === CREW_WALKY_PATH && req.method === "POST" && deps.walky?.fromMember !== undefined && data !== null && isLeading(data)) {
      // §21: only a collie that leads routes a message, and only a SIGNED caller reaches it — the
      // signature named the member, and the message must name that member as sender and signer.
      // Every verification failure is the uniform 401, audited with its route like any refusal.
      if (signed.member === null) return refuse(pathname, "certificate");
      const answer = await deps.walky.fromMember(await readJson(req, signedBody), verdict.member);
      if (answer.status === 401) return refuse(pathname, "certificate");
      return new Response(JSON.stringify(answer.body), { status: answer.status, headers: crewResponseHeaders(verdict.self) });
    }
    if (pathname === CREW_WALKY_WHO_PATH && req.method === "POST" && deps.walky?.who !== undefined && data !== null && isLeading(data)) {
      // §21 (added in 1.29.0): the pane list, to a SIGNED member of this lead's roster only.
      if (signed.member === null) return refuse(pathname, "certificate");
      const answer = deps.walky.who();
      return new Response(JSON.stringify(answer.body), { status: answer.status, headers: crewResponseHeaders(verdict.self) });
    }
    if (
      (pathname === CREW_HILL_MEDIA_PATH || pathname === CREW_HILL_POST_PATH || pathname === CREW_HILL_OP_PATH) &&
      req.method === "POST" &&
      deps.hill !== undefined &&
      data !== null &&
      isLeading(data)
    ) {
      // §22 (added in 1.29.0): only a collie that leads takes a member's Decision, and only from a SIGNED
      // member of its roster. The handler takes the member from here and refuses a body that names a
      // session of another machine with its 401, which is the uniform 401, audited like any refusal.
      if (signed.member === null) return refuse(pathname, "certificate");
      const body = await readJson(req, signedBody);
      const handle = pathname === CREW_HILL_MEDIA_PATH ? deps.hill.media : pathname === CREW_HILL_POST_PATH ? deps.hill.post : deps.hill.op;
      const answer = await handle(body, verdict.member);
      if (answer.status === 401) return refuse(pathname, "certificate");
      return new Response(JSON.stringify(answer.body), { status: answer.status, headers: crewResponseHeaders(verdict.self) });
    }
    if (pathname === CREW_TRICKS_PROPOSE_PATH && req.method === "POST" && deps.proposals !== undefined && data !== null && isLeading(data)) {
      // §24 (added in 1.29.0): only a collie that leads takes a proposal, and only from a SIGNED member of
      // its roster; the handler takes the member from here, and its 401 is the uniform 401.
      if (signed.member === null) return refuse(pathname, "certificate");
      // The body is counted before `JSON.parse` builds it (review S3): a 400 with the plain line.
      if (signedBody !== null && !proposalParseable(signedBody)) return badRequest(verdict.self, PROPOSE_TOO_MANY_PARTS);
      const answer = await deps.proposals.propose(await readJson(req, signedBody), verdict.member);
      if (answer.status === 401) return refuse(pathname, "certificate");
      return new Response(JSON.stringify(answer.body), { status: answer.status, headers: crewResponseHeaders(verdict.self) });
    }
    if (
      pathname === CREW_WALKY_OUTCOMES_PATH &&
      req.method === "POST" &&
      deps.walky?.outcomes !== undefined &&
      data !== null &&
      data.lead !== null &&
      data.lead.status === "enrolled"
    ) {
      // §21 (added 2026-10-18): only a collie that HAS a lead takes the push, and only from that lead.
      // The caller rode the pinned handshake and the dial attestation; anyone else is the uniform 401.
      if (verdict.member.memberId !== data.lead.memberId) return refuse(pathname, "certificate");
      const answer = deps.walky.outcomes(await readJson(req, signedBody), verdict.member.memberId);
      if (answer.status === 401) return refuse(pathname, "certificate");
      return new Response(JSON.stringify(answer.body), { status: answer.status, headers: crewResponseHeaders(verdict.self) });
    }
    if (
      pathname === CREW_TRICKS_INPUTS_PATH &&
      req.method === "POST" &&
      deps.tricks !== undefined &&
      data !== null &&
      data.lead !== null &&
      data.lead.status === "enrolled"
    ) {
      // §23 (added in 1.29.0): only a collie that HAS a lead answers, and only to that lead, as the walky
      // outcomes push above. A deputy's second anchor, any other member and a stranger are the uniform 401.
      if (verdict.member.memberId !== data.lead.memberId) return refuse(pathname, "certificate");
      // The body is read only up to its cap, never whole: the request is a few globs and pane ids.
      const text = await readSignedBody(req, INPUT_REQUEST_MAX_BYTES);
      if (text === null) return bodyTooLargeResponse(INPUT_REQUEST_MAX_BYTES);
      const answer = await deps.tricks.inputs(await readJson(req, text));
      return new Response(JSON.stringify(answer.body), { status: answer.status, headers: crewResponseHeaders(verdict.self) });
    }
    if (pathname === CREW_LEAVE_PATH && req.method === "POST") {
      // The caller drops ITSELF, and can drop nothing else — the member id is the admitted one, never
      // a body field. Removal is idempotent: a second `leave` from a member already gone answers 200
      // rather than 404, because the operator's question ("am I still listed there?") is answered the
      // same way either time and a 404 would read as a broken link.
      await commitCrewChange(deps.store, deps.audit, (current) =>
        current === null ? null : removeMember(current, verdict.member.memberId),
      );
      return new Response(JSON.stringify({ removed: verdict.member.memberId }), {
        status: 200,
        headers: crewResponseHeaders(verdict.self),
      });
    }

    if (pathname === CREW_SNAPSHOT_PATH && req.method === "GET" && deps.snapshot !== undefined) {
      // The only merged route (§9.2), and the peer's half of it: it answers with its OWN view,
      // never a merged one — a crew link never forwards a `host=`, because a peer has no peers (§4).
      // `?session=` is honoured with the identical semantics the browser API has: absent ⇒ primary,
      // unknown ⇒ 404, and the name is only ever a registry key.
      //
      // `?sessions=all` widens the answer to every session on THIS machine (M22/06), read by the same
      // function `/api/snapshot` reads it with and additive-optional under §7.1: a lead that does not
      // send it gets the primary session, which is every lead built before that spec.
      // **WIDENING NEVER TRAVELS AS A HOST.** It is a second dimension of one machine, so a widened
      // ask says `sessions=all` and never a `host=`, and the refusal below still stands for the
      // dispatched routes.
      const answer = deps.snapshot(selectView(url));
      if (answer === undefined) {
        return new Response(JSON.stringify({ error: "unknown session" }), {
          status: 404,
          headers: crewResponseHeaders(verdict.self),
        });
      }
      // ADR 0204: the raw relation claims and this member's own resolution go only to a lead that reads
      // them, known by the numbers its sweep states (`X-Crew-Lead-Reads`). An older lead would pass them
      // through to its phone and a read token unmasked; it sends no such header and gets rows with no
      // trace of the feature.
      const leadReads = parseLeadReads(headerValue(req, LEAD_READS_HEADER));
      const related = leadReadsRelations(leadReads) ? answer : withoutRelationFields(answer);
      // ADR 0206: a copy mark and a port link go only to a lead that reads the pane signals again; an older lead
      // would pass them to its phone and its client tokens as the member wrote them.
      const body = leadReadsPaneSignals(leadReads) ? related : withoutLeadUnsafeSignals(related);
      // No `etag` and no conditional handling: the lead re-serialises this body into its merged
      // snapshot, so a 304 here would save a transfer the lead cannot pass on and would leave it
      // with nothing to merge. Proxied reads (§9.1, M4/05) are the opposite case and keep theirs.
      //
      // The warrant report rides ALONG the body rather than inside it (§18, RFC §11.2): `body` is the
      // very object this collie serves its own browser, and a crew-only field has no business in the
      // browser's snapshot type. `mergeSnapshot` whitelists what it reads, so the siblings reach the
      // lead's sweep and never the phone.
      const report = warrantReportOf(data);
      const synced = deps.standby?.syncedDigest() ?? null;
      const active = deps.warrantActiveGeneration ?? null;
      // All three reports ride ALONGSIDE the body, never inside it, for the reason the warrant's pair
      // does: `body` is the very object this collie serves its own browser, and a crew-only fact has
      // no business in the browser's snapshot type. `mergeSnapshot` whitelists what it reads.
      const withWarrant =
        report === null
          ? body
          : { ...body, warrantGeneration: report.generation, warrantRefreshedAt: report.refreshedAt };
      const withActive = active === null ? withWarrant : { ...withWarrant, warrantActiveGeneration: active };
      const withDigest = synced === null ? withActive : { ...withActive, pairingDigest: synced };
      // §18.14's finding, beside the digest: which of THIS collie's own paired devices share a label
      // with the registry it was synced. An empty list is OMITTED, and an omitted field is "no
      // finding" — the closed reading. It rides the sweep's own answer rather than the sync's, so the
      // lead sees it while it is true instead of for the one sweep a push happened to land on.
      const clash = deps.standby?.syncedCollision() ?? [];
      const withClash = clash.length === 0 ? withDigest : { ...withDigest, pairingCollision: [...clash] };
      // ADR 0127 point 5: the launcher copy's digest, in the same seat and for the same reason.
      const copy = deps.standby?.copyDigest?.() ?? null;
      const withCopy = copy === null ? withClash : { ...withClash, [LAUNCHERS_DIGEST_FIELD]: copy };
      // §25: the tricks and Hill copies' report, in the same seat and for the same reason.
      const withReport = { ...withCopy, ...deps.standby?.carry?.report() };
      // §19: this machine's own update preflight, in the same seat, for the same reason. The lead's
      // `X-Crew-Preflight: fresh` is passed on as a REQUEST — a peer that honours it answers with a
      // freshly-run report, and one that does not answers with an older one and an `asOf` saying so.
      // Absent means unknown at the far end, never green, so a member that cannot check itself
      // blocks the phone's confirm by name instead of passing silently.
      const askedFresh = req.headers.get(PREFLIGHT_HEADER)?.trim().toLowerCase() === PREFLIGHT_FRESH;
      const preflight = (await deps.updatePreflight?.(askedFresh)) ?? null;
      const withPreflight =
        preflight === null ? withReport : { ...withReport, [CREW_PREFLIGHT_FIELD]: preflight };
      // §20: this machine's own run, in the same seat and for the same reason. It is what lets the
      // lead's page say "updating" and "rolled back" about a member instead of "still behind".
      const ownRun = deps.updateRun?.() ?? null;
      const withRun = ownRun === null ? withPreflight : { ...withPreflight, [CREW_RUN_FIELD]: ownRun };
      // §5/§19: this machine's own running version, in that same seat — the 2026-09-04 amendment
      // §5 itself named as the road ("an additive-optional field on `snapshot`'s response, not a
      // second dial"). The lead's poll dials `snapshot` and never `hello`, so without this the lead
      // learns a member's version only from a verdict probe after a sweep has already timed out —
      // which in steady state is never. Absent ⇒ omitted, which the lead reads as "this answer said
      // nothing" and keeps what it had; it is never read as "no version".
      const withVersion =
        deps.version === undefined ? withRun : { ...withRun, [CREW_VERSION_FIELD]: deps.version };
      // ADR 0084: this machine's own last load sample, in that same seat and for that same reason.
      // The one the sampler already holds — this answer reads nothing — and omitted until there is
      // one, which the lead reads as "not reported", never as an idle machine (§7.1).
      const load = deps.machineStats?.() ?? null;
      const withLoad = load === null ? withVersion : { ...withVersion, [CREW_MACHINE_FIELD]: load };
      // M76 spec 04: the multiplexer's registry name and the agent pane count, in that same seat. The
      // name is the one `hello`'s block already carries (`deps.mux`), so the two cannot disagree; the
      // count is omitted while the machine cannot count, which the lead reads as "not reported".
      const muxName = deps.mux?.()?.name ?? "";
      const paneCount = deps.panes?.() ?? null;
      const withMux = muxName === "" ? withLoad : { ...withLoad, [CREW_STATUS_MUX_FIELD]: muxName };
      const withPanes = paneCount === null ? withMux : { ...withMux, [CREW_PANES_FIELD]: paneCount };
      // M77 spec 01: the machine's own name, in that same seat. Cleaned by the one reading the lead
      // applies on receipt, so what leaves here is what the lead would bank.
      const hostName = cleanHost(deps.host?.() ?? null);
      const withHost = hostName === null ? withPanes : { ...withPanes, [CREW_STATUS_HOST_FIELD]: hostName };
      // §21: the receipts this member wrote for messages from elsewhere that its lead has not acked,
      // in that same seat, with the cursor of the newest. The lead's ack (a REQUEST header, lower-case
      // lookup) is applied first, so what it already read is gone. Omitted when nothing is held, which
      // the lead reads as "nothing to report" (§7.1). A report on the exchange, never a stored state.
      const walkyReport = deps.walky?.report?.(headerValue(req, WALKY_ACK_HEADER.toLowerCase())) ?? null;
      const withWalky = walkyReport === null ? withHost : { ...withHost, [WALKY_REPORT_FIELD]: walkyReport };
      // §20's two REQUEST headers, read LAST and answered with nothing. They are additive-optional
      // and absent-means-closed: a build with no `onFollow` ignores both, which is a correct peer,
      // and a peer that reads them still decides for itself. Handed over synchronously and never
      // awaited — the snapshot this request came for is not the follow's to delay.
      deps.onFollow?.({
        leadRelease: headerValue(req, LEAD_RELEASE_HEADER),
        leadLine: headerValue(req, LEAD_LINE_HEADER),
        turn: headerValue(req, UPDATE_TURN_HEADER),
      });
      return new Response(JSON.stringify(withWalky), {
        status: 200,
        headers: crewResponseHeaders(verdict.self),
      });
    }

    // ── The 1:1 half of §5's table ───────────────────────────────────────────
    // Pane read/history/reply/keys/upload/close/rename, tab create/rename/close, workspace create —
    // dispatched into the SAME handlers the browser routes use, with the same `?session=` semantics.
    //
    // Three rules hold this together, and each is one line below:
    //   1. The route must be on the allowlist (`apiPathFor`), so a route §5 excludes — subscribe,
    //      notifications, update/check — is not reachable across a link merely because it exists.
    //      It takes the method, so a GET-only route (the accounts list) dispatches nothing else.
    //   2. `host=` is REFUSED, never forwarded. A peer has no peers (§4); accepting one would be the
    //      first hop of a chain this protocol does not have.
    //   3. The dispatched response is stamped with the crew headers §6 requires. That is not
    //      cosmetic: the lead checks the version before it reads a byte (§7), and an unstamped
    //      response would read as a version skew.
    // The client path (M109 spec 04b, bridge/crew/forward.ts `CLIENT_ROUTE_PREFIX`): a client token's write
    // that the lead's rights table allowed, with the client the lead names. Only here, behind this dial's
    // admission, does the label mean anything; a label that does not read is refused before any dispatch.
    const full = pathname.slice(CREW_PREFIX.length);
    const lent = full.startsWith(CLIENT_ROUTE_PREFIX);
    const route = lent ? full.slice(CLIENT_ROUTE_PREFIX.length) : full;
    // Only from THIS machine's own lead. Admission already admits no one else here (a lead's listener pins nothing,
    // and a signature is read on SIGNABLE_PATHS only; a member's listener pins its lead and at most the deputy,
    // which `deputyAnswer` stops above), and this line says so on its own: any other admitted caller is a 403.
    if (lent && (data === null || data.lead === null || verdict.member.memberId !== data.lead.memberId)) {
      return new Response(JSON.stringify({ error: "the client path is taken only from this machine's own lead" }), {
        status: 403,
        headers: crewResponseHeaders(verdict.self),
      });
    }
    const client = lent ? parseLeadClient(req.headers.get(LEAD_CLIENT_HEADER)) : null;
    if (lent && client === null) {
      return new Response(JSON.stringify({ error: "a client request names no client its lead vouched for" }), {
        status: 400,
        headers: crewResponseHeaders(verdict.self),
      });
    }
    const apiPath = apiPathFor(route, req.method);
    if (apiPath !== null && deps.dispatch !== undefined) {
      if (url.searchParams.has(HOST_PARAM)) {
        return new Response(JSON.stringify({ error: "a crew request may not name a host" }), {
          status: 400,
          headers: crewResponseHeaders(verdict.self),
        });
      }
      const local = new URL(url.toString());
      local.pathname = apiPath;
      const answer = client === null ? await deps.dispatch(req, local, verdict.member.memberId) : await deps.dispatch(req, local, verdict.member.memberId, client);
      const headers = new Headers(answer.headers);
      headers.set(PROTOCOL_HEADER, String(CREW_PROTOCOL_VERSION));
      headers.set(MEMBER_HEADER, verdict.self);
      const bodyless = answer.status === 304 || answer.status === 204;
      return new Response(bodyless ? null : answer.body, { status: answer.status, headers });
    }

    return new Response(JSON.stringify({ error: "not found" }), {
      status: 404,
      headers: crewResponseHeaders(verdict.self),
    });
  }

  /**
   * What a caller admitted **as the deputy** gets: the two routes of {@link DEPUTY_ROUTES}, and the
   * uniform 401 on every other path this build serves.
   *
   * A route outside the set is audited as a refused factor, like `secret`'s role check — this is a
   * machine the operator deliberately anchored, exceeding what an anchor grants. That is not a
   * stranger, and the peer's own log should be able to tell the difference even though the wire
   * deliberately cannot.
   */
  async function deputyAnswer(
    req: Request,
    /** The CANONICAL `/crew/v1/*` path, as everywhere else that routes rather than signs. */
    pathname: string,
    cached: string | null,
    deputy: PinnedDeputy,
    self: string,
    data: TrustStoreData | null,
  ): Promise<Response> {
    if (!DEPUTY_ROUTES.has(pathname) || req.method !== "POST") return refuse(pathname, "not-a-crew-member");
    if (data === null) return refuse(pathname, "not-a-crew-member");
    const body = asRecord(await readJson(req, cached));
    // Both routes carry the SAME proof and are answered by the SAME decision (`takeover.ts`); what
    // differs is only which of them a caller has reason to use — the standby door's exchange runs on
    // `/crew/v1/takeover`, and RFC §9's reconciliation on `/crew/v1/warrant`, which is the route that
    // sentence names. Two doors, one implementation, so they cannot drift apart.
    const request =
      pathname === CREW_TAKEOVER_PATH
        ? parseTakeoverRequest(body)
        : rePinRequestOf(body);
    if (request === null) return badRequest(self, "a takeover needs a well-formed `warrant`");

    const claim = checkTakeoverClaim(data, request.warrant, deputy, now());
    if (claim.kind === "refuse") {
      // A signature that does not verify is the uniform 401 for the reason it is on every other
      // receiving path: it is the one refusal an attacker could also provoke. Everything else is a
      // fixable fault on the DEPUTY's side and is owed a sentence — the caller cleared both factors.
      if (claim.reason === "bad-signature") return refuse(pathname, "certificate");
      return badRequest(self, takeoverRefusalText(claim.reason));
    }
    if (request.phase === "probe") {
      // CHANGES NOTHING, ANYWHERE. That is the whole contract of the probe round, and it is why the
      // exchange is two-phase: a peer whose lead called it inside the arming window is evidence the
      // deputy is the one that is cut off, and the deputy must be able to learn that before it writes.
      const silent = deps.standby?.silentForMs() ?? Number.POSITIVE_INFINITY;
      const armMs = deps.standby?.armMs ?? 0;
      return new Response(JSON.stringify(probeAnswer(silent, armMs)), {
        status: 200,
        headers: crewResponseHeaders(self),
      });
    }

    if (request.address === null) {
      return badRequest(self, "a takeover commit needs `address` — where this peer should dial its new lead");
    }
    const applied = await commitCrewChange(deps.store, deps.audit, (current) =>
      current === null ? null : commitTakeover(current, claim, request.address ?? "", now()),
    );
    // A redelivery applies nothing and is still a success: the deputy's question is "does this member
    // follow me now?", and it does. Reporting that is what stops the reconciliation re-dialling.
    if (applied !== null) membershipChanged();
    return new Response(
      JSON.stringify({
        ok: true,
        adopted: applied !== null,
        restartRequired: true,
        generation: applied?.generation ?? currentWarrant(data)?.warrant.generation ?? claim.warrant.generation,
      }),
      { status: 200, headers: crewResponseHeaders(self) },
    );
  }

  /**
   * `POST /crew/v1/takeover` **at a collie that still believes it leads** — the deposition, reached by
   * the second of its two doors.
   *
   * It is deliberately the *same* function `/crew/v1/warrant` uses: one proof, one set of clauses, one
   * self-heal. A `probe` is answered honestly rather than specially — this collie IS the lead and it
   * IS answering, which is exactly the `lead_is_alive` the deputy must abort on.
   */
  async function takeoverAtLead(
    req: Request,
    cached: string | null,
    from: TrustedMember,
    self: string,
    data: TrustStoreData,
  ): Promise<Response> {
    const body = asRecord(await readJson(req, cached));
    const request = parseTakeoverRequest(body);
    if (request === null) return badRequest(self, "a takeover needs a well-formed `warrant`");
    if (request.phase === "probe") {
      // The most honest witness answer there is: the lead is not merely reachable, it is the one
      // reading this request. `lastDialledAgoMs: 0` is literally true.
      return new Response(JSON.stringify({ ok: false, code: LEAD_IS_ALIVE, lastDialledAgoMs: 0 }), {
        status: 200,
        headers: crewResponseHeaders(self),
      });
    }
    return depose(request.warrant, from, self, data);
  }

  /**
   * §14.3's refusal: **403, and free to say why**. The caller passed both factors and §8.6, so
   * §8.1's uniform-401 rule does not apply — that rule exists to tell an *unauthenticated* caller
   * nothing. This is one status up from `badRequest` because the caller is *admitted but not
   * permitted*: §5's "admitted and allowed to do this are different questions", answered on the wire.
   *
   * **Byte-identical for every clause.** No approval at all, an approval naming somebody else, and a
   * fingerprint that does not match the pinned member all produce this exact body: who *is* approved
   * is the operator's business on the lead, not a fact the wire owes an unsuccessful claimant. The
   * only variable is the claimant's own id, which it obviously already knows.
   */
  function handoverNotApproved(self: string, claimant: string): Response {
    return new Response(
      JSON.stringify({
        error:
          `this lead has not approved "${claimant}" to take over — run \`collie crew approve-promote ${claimant}\` ` +
          "here, then re-run `collie promote` on that machine within 10 minutes",
        code: HANDOVER_NOT_APPROVED,
      }),
      { status: 403, headers: crewResponseHeaders(self) },
    );
  }

  /**
   * `POST /crew/v1/secret` — the peer side of rotation (§8.4).
   *
   * **Only this collie's own lead may rotate it.** A crew secret is crew-wide, so without that check
   * any admitted member could hand every other member a value of its own choosing and lock the lead
   * out of its own crew — a compromised peer escalating to crew-wide denial (§8.5 is explicit that a
   * compromised peer must not reach past its own machine).
   *
   * The request is authenticated by the OUTGOING secret and carries the incoming one; there is no
   * window in which both are accepted (§8.4), so the lead dials with the superseded value it still
   * holds in memory and the peer's very next request already needs the new one.
   */
  async function secret(req: Request, cached: string | null, from: TrustedMember, self: string): Promise<Response> {
    const body = asRecord(await readJson(req, cached));
    const value = typeof body?.secret === "string" ? body.secret : null;
    const generation = typeof body?.generation === "number" ? body.generation : null;
    if (value === null || value === "" || generation === null || !Number.isSafeInteger(generation)) {
      return badRequest(self, "a secret handover needs `secret` and `generation`");
    }
    const data = await deps.store.load();
    if (data === null || data.lead === null || data.lead.memberId !== from.memberId) {
      // Not our lead. Audited as a refused factor: the member is pinned and holds the secret, so this
      // is a member exceeding its role rather than a stranger, and that distinction belongs in the log.
      return refuse(CREW_SECRET_PATH, "not-a-crew-member");
    }
    const applied = await commitCrewChange(deps.store, deps.audit, (current) =>
      current === null ? null : adoptSecret(current, { secret: value, generation }, now()),
    );
    // A redelivery applies nothing and is still a success: the lead's question is "does this member
    // hold generation N?", and it does.
    return new Response(
      JSON.stringify({ generation: applied?.secretGeneration ?? generation, applied: applied !== null }),
      { status: 200, headers: crewResponseHeaders(self) },
    );
  }

  /**
   * `POST /crew/v1/warrant` — the lead delivers or refreshes the warrant naming the deputy (§18).
   *
   * **Only this collie's own lead may push one**, the same role check `/crew/v1/secret` carries and
   * for the same reason: a warrant is a crew-wide statement about who may take the crown, so an
   * admitted *peer* minting one would be a compromised member reaching past its own machine (§8.5).
   * The check is doubled — the caller must be the pinned lead, and the warrant must claim to come
   * from that same member — because they are two different questions and only both close the gap.
   *
   * **A refusal costs no write.** Every branch below either answers without touching the store or
   * hands one transition to `commitCrewChange`; a warrant that does not verify leaves this collie
   * holding exactly what it held before, which is the fail-closed reading of every failure mode.
   */
  async function warrant(req: Request, cached: string | null, from: TrustedMember, self: string): Promise<Response> {
    const data = await deps.store.load();
    // §18.12's delivery path 1: this collie still believes it leads, and a member of its OWN roster is
    // handing back a warrant this collie signed. That is not a push to store — it is a deposition, and
    // it is answered here rather than on a route of its own because it is the same object arriving at
    // a different kind of recipient, exactly as `/crew/v1/lead` is (§14).
    if (data !== null && isLeading(data)) {
      const proof = parseWarrant(asRecord(await readJson(req, cached))?.warrant);
      if (proof === null) return badRequest(self, "a warrant push needs a well-formed `warrant`");
      return depose(proof, from, self, data);
    }
    if (data === null || data.lead === null || data.lead.memberId !== from.memberId) {
      // Not our lead. Audited as a refused factor for the reason `secret` gives: this is a pinned
      // member exceeding its role rather than a stranger, and that distinction belongs in the log.
      return refuse(CREW_WARRANT_PATH, "not-a-crew-member");
    }
    const verdict = checkWarrantPush(data, await readJson(req, cached), now());
    if (verdict.kind === "refuse") {
      if (verdict.reason === "bad-signature") {
        // A signature that does not verify is answered exactly like an unpinned certificate, because
        // that is what it is: the uniform 401, and the real cause only in this operator's own log.
        return refuse(CREW_WARRANT_PATH, "certificate");
      }
      return badRequest(self, warrantRefusalText(verdict.reason));
    }
    if (verdict.kind === "stale") {
      // A redelivery applies nothing and is still a success — the lead's question is "does this
      // member hold generation N?", and reporting what IS held is what stops the lead re-pushing.
      return warrantAnswer(self, verdict.generation, false);
    }
    const applied = await commitCrewChange(deps.store, deps.audit, (current) =>
      // The roster rides along ONLY when this collie is the deputy the warrant names (RFC §7.4), and
      // `checkWarrantPush` is what decided that — a peer never stores pins for machines it must never
      // dial (§4), and a deputy without one could not lead the crew it is about to inherit.
      current === null ? null : storeWarrant(current, verdict.stored, verdict.roster),
    );
    // Stored on disk, INERT at the transport: this process pinned its `ca` list at bind time and
    // `server.reload({tls})` does not swap it (§8.1), so the second anchor the warrant authorises
    // exists only after a restart. Saying so is the whole of what this hook buys (staleness.ts) —
    // and it is exactly the "warrant stored, anchor INACTIVE" state §18 asks the operator to see.
    if (applied !== null) membershipChanged();
    return warrantAnswer(self, applied?.generation ?? verdict.stored.warrant.generation, applied !== null);
  }

  /**
   * `POST /crew/v1/pairing` — the lead syncs its paired-device registry to the DEPUTY (RFC §6.5).
   *
   * Three questions, and all three must answer yes:
   *
   *   1. **the caller is this collie's own lead** — the same role check `/crew/v1/secret` carries and
   *      for the same reason (§5: *admitted* and *allowed to do this* are different questions);
   *   2. **this collie holds a verified warrant naming ITSELF.** Every other peer that ever receives
   *      one refuses it. A registry on a machine that is not the deputy is a credential store nobody
   *      asked for, on a machine with no door to check it at;
   *   3. **no label collides with this machine's own paired devices.** Refuse and report, never
   *      namespace-and-merge (RFC §16, decision 6): labels are the revoke handle, and a silently
   *      renamed device is one the operator cannot revoke by the name they know it by.
   *
   * What lands is `standby-devices.json`, its own file, **never** merged into `paired-devices.json` —
   * a merge would silently let the lead's phones into this machine's own front door for its own
   * operator (`standby-devices.ts` says it at length).
   */
  async function pairingSync(
    req: Request,
    cached: string | null,
    from: TrustedMember,
    self: string,
    data: TrustStoreData | null,
  ): Promise<Response> {
    const standby = deps.standby;
    if (data === null || data.lead === null || data.lead.memberId !== from.memberId) {
      // Not our lead. Audited as a refused factor for `secret`'s reason: a pinned member exceeding
      // its role is not a stranger, and the log should say which it was.
      return refuse(CREW_PAIRING_PATH, "not-a-crew-member");
    }
    if (standby === undefined || !standby.warrantsSelf()) {
      return refuse(CREW_PAIRING_PATH, "not-a-crew-member");
    }
    const sync = parsePairingSync(await readJson(req, cached));
    if (sync === null) return badRequest(self, "a pairing sync needs `crewId`, `leadMemberId` and `devices`");
    if (data.crew === null || sync.crewId !== data.crew.crewId || sync.leadMemberId !== from.memberId) {
      return badRequest(self, "this pairing sync is not from this collie's own lead, or not for this crew");
    }
    // ── THE SYNC ALWAYS LANDS. A COLLISION IS REPORTED, NOT A REFUSAL ─────────
    // This used to `return` a `409` before applying, and a live drill found what that costs: the
    // deputy's copy FREEZES at whatever it held when the collision first appeared, so a device
    // revoked on the lead stays valid at this machine's standby door **for ever**. That is a revoked
    // credential surviving revocation, which is the one thing this file may not allow.
    //
    // The refusal protected nothing, and that is the actual error rather than the wording: **a sync
    // never touches this collie's own registry.** It replaces `standby-devices.json`, a separate file
    // holding hashes the DOOR checks against — and RFC §16 decision 6's reason ("a silently renamed
    // device is one the operator cannot revoke by the name they know it by") is about the moment
    // entries ENTER `paired-devices.json` under a name. That moment is the takeover commit, and it is
    // already guarded twice: `performTakeover`'s pre-flight and `PairingStore.adopt`'s own re-check,
    // either of which refuses the whole takeover and writes nothing.
    //
    // So decision 6 is intact — refuse and report, never namespace-and-merge — with the refusal at
    // the adoption where it belongs, and the REPORT riding the sync so `crew status` on the lead names
    // the labels early, while the operator still has a healthy crew to rename them in.
    // The finding is NOT answered here. It rides `hello`/`snapshot` instead (`syncedCollision`),
    // because a finding delivered once — on the push that happened to land — is one the operator
    // cannot see: the next sweep finds the copies level, has nothing to push, and no way to say the
    // collision is still there. Reported on the exchange it appears when true and clears when fixed.
    await standby.applySync(sync);
    return new Response(JSON.stringify({ devices: sync.devices.length, applied: true }), {
      status: 200,
      headers: crewResponseHeaders(self),
    });
  }

  /**
   * `POST /crew/v1/launchers-copy` — the lead sends the crew's launcher rows to the DEPUTY (ADR 0127
   * point 5, §18.14).
   *
   * The pairing sync's two role questions, both of which must answer yes: the caller is this collie's
   * own lead, and this collie holds a verified warrant naming itself. What lands is
   * `standby-launchers.json`, a copy this collie serves only while it leads, never merged into its own
   * lists. A collie that keeps no copy (no `applyCopy`) refuses it like any other non-deputy.
   */
  async function launchersCopy(
    req: Request,
    cached: string | null,
    from: TrustedMember,
    self: string,
    data: TrustStoreData | null,
  ): Promise<Response> {
    const standby = deps.standby;
    if (data === null || data.crew === null || data.lead === null || data.lead.memberId !== from.memberId) {
      return refuse(CREW_LAUNCHERS_COPY_PATH, "not-a-crew-member");
    }
    if (standby?.applyCopy === undefined || !standby.warrantsSelf()) {
      return refuse(CREW_LAUNCHERS_COPY_PATH, "not-a-crew-member");
    }
    const rows = parseLaunchersCopy(await readJson(req, cached));
    if (rows === null) return badRequest(self, "a launcher copy needs `rows`, each a clean launcher row");
    await standby.applyCopy({ from: from.memberId, crewId: data.crew.crewId, rows });
    return new Response(JSON.stringify({ rows: rows.length, applied: true }), {
      status: 200,
      headers: crewResponseHeaders(self),
    });
  }

  /**
   * The §25 routes: the lead sends the DEPUTY an inert copy of its tricks and of its open Decisions.
   *
   * The launchers copy's two role questions, both of which must answer yes: the caller is this collie's
   * own lead, and this collie holds a verified warrant naming itself. Only then is the body read, and
   * only up to its route's cap ({@link CARRY_BODY_CAPS}), at most {@link CARRY_READS_MAX} at once and
   * within {@link CARRY_READ_MS}. A member, the deputy's second anchor or a stranger never gets as far.
   */
  async function carryCopy(req: Request, path: string, from: TrustedMember, self: string, data: TrustStoreData | null): Promise<Response> {
    const carry = deps.standby?.carry;
    if (data === null || data.crew === null || data.lead === null || data.lead.memberId !== from.memberId) {
      return refuse(path, "not-a-crew-member");
    }
    if (carry === undefined || deps.standby?.warrantsSelf() !== true) return refuse(path, "not-a-crew-member");
    const cap = CARRY_BODY_CAPS.get(path) ?? 0;
    if (reads.carry >= CARRY_READS_MAX) return signedReadsBusyResponse();
    reads.carry += 1;
    let text: string | null;
    try {
      text = await readSignedBody(req, cap, CARRY_READ_MS);
    } catch {
      return bodyUnreadResponse();
    } finally {
      reads.carry -= 1;
    }
    if (text === null) return bodyTooLargeResponse(cap);
    let body: JsonValue;
    try {
      // SAFETY: `JSON.parse` output IS a JsonValue by construction; every field is a checked read.
      body = JSON.parse(text) as JsonValue;
    } catch {
      return badRequest(self, "the body is not JSON");
    }
    const answer = await carry.handle(path, { from: from.memberId, crewId: data.crew.crewId }, body);
    return new Response(JSON.stringify(answer.body), { status: answer.status, headers: crewResponseHeaders(self) });
  }

  /**
   * `POST /crew/v1/warrant` **at a collie that still believes it leads** — §18.12's deposition.
   *
   * Four clauses, and every one of them is a question about material this collie already holds:
   *
   *   1. the caller must be the member the warrant NAMES as deputy. A warrant is public (RFC §12,
   *      F6), so anyone who ever held one could replay it; requiring the presenter to be the named
   *      one means a replay by a third member proves nothing. The caller is the admitted, pinned,
   *      §8.6-signed member — the transport cannot pin here (§8.1), which is exactly why this route
   *      is signable;
   *   2. the warrant must be for this crew, name a deputy, and carry a generation at least this
   *      collie's own (`isDepositionProof`);
   *   3. it must verify against **this collie's own certificate**. A lead can verify its own
   *      signature, and that is the whole reason the warrant is signed by the lead rather than
   *      attested by the claimant: what deposes a machine is its own past consent handed back to it,
   *      never a conclusion it drew or a claim it chose to believe (ADR 0026's rule 3);
   *   4. the self-heal resolves the new lead out of this collie's **own roster** and refuses if the
   *      fingerprint does not match a certificate it already pinned — so no trust is created here.
   *
   * A refusal costs no write, exactly as a warrant push's does. A failed signature is the uniform 401
   * for the same reason it is on the storing path: it is the one refusal an attacker could provoke.
   */
  async function depose(
    proof: Warrant,
    from: TrustedMember,
    self: string,
    data: TrustStoreData,
  ): Promise<Response> {
    if (proof.deputyMemberId !== from.memberId) {
      // Not the member this warrant names. Audited as a refused factor for the reason `secret` gives:
      // a pinned member exceeding its role is not a stranger, and the log should say which it was.
      return refuse(CREW_WARRANT_PATH, "not-a-crew-member");
    }
    if (!isDepositionProof(data, proof)) return refuse(CREW_WARRANT_PATH, "certificate");

    const heal = selfHeal(data, proof);
    const state = deposedStateFrom(data, proof, heal, now());
    if (heal.outcome === "healed") {
      await commitCrewChange(deps.store, deps.audit, (current) => (current === null ? null : heal.change));
    } else {
      // Terminal, and it earns its own line: the store is untouched, so what the operator has to
      // read is *why* — a warrant this machine signed that names a deputy it cannot resolve out of
      // its own roster is a hand-edited store or a crew it does not belong to (RFC §8.3).
      deps.audit?.record({
        action: "crew.deposed",
        detail: { lead: state.leadMemberId, generation: state.generation, outcome: "parked", reason: heal.reason },
      });
    }
    // Announced, never silent (RFC §12, F11): a machine rejoining a crew by itself must be a thing
    // the operator reads about rather than discovers. This process is still a lead in memory —
    // nothing here restarts it, for `newLead`'s reason — so what the hook buys is the deposed page,
    // the failing health check, and the sentence in this machine's own journal.
    deps.onDeposed?.(state);
    return new Response(JSON.stringify({ deposed: self, lead: state.leadMemberId, outcome: state.outcome }), {
      status: 200,
      headers: crewResponseHeaders(self),
    });
  }

  /**
   * `POST /crew/v1/lead` — "the member calling you is the crew's lead now" (§14).
   *
   * One route, two roles, because it is one fact arriving at two kinds of recipient:
   *   • **the old lead** demotes itself and answers with its roster, which is the only way the new
   *     lead can pin members it has never spoken to;
   *   • **a peer** re-pins and starts dialling the new address, keeping its member id and the crew
   *     secret — §14's role change rather than a re-enrollment.
   *
   * **A member may only claim leadership for itself.** The claimed id must be the admitted one, so
   * nobody can nominate a third party, and the fingerprint travels in the body only so a peer that has
   * never pinned this member can pin it now.
   */
  async function newLead(req: Request, cached: string | null, from: TrustedMember, self: string): Promise<Response> {
    const body = asRecord(await readJson(req, cached));
    const claim = parseRosterEntry(body?.lead);
    if (claim === null) return badRequest(self, "a leadership claim needs `lead`");
    if (claim.memberId !== from.memberId) {
      return badRequest(self, "a member may only claim leadership for itself");
    }
    const data = await deps.store.load();
    if (data === null) return refuse(CREW_LEAD_PATH, "not-a-crew-member");

    if (isLeading(data)) {
      // The demotion is gated on a live operator approval minted HERE (§14, ADR 0014) — the claim
      // authenticates a member, never an operator's will. The check runs INSIDE the single serialised
      // store write, so reading the approval and spending it cannot be split by an expiry or a race.
      // A box rather than a bare `let`, so the refusal survives the closure with its type intact:
      // TypeScript's flow analysis does not follow an assignment made inside a callback.
      const gate: DemotionGate = { refused: null };
      const handover = await commitCrewChange(deps.store, deps.audit, (current) => {
        if (current === null) return null;
        const outcome = demoteSelf(current, claim, from, now());
        if (isDemotionRefused(outcome)) {
          // Carried out, not written: a refusal must add NO store write. The replay floor for this
          // membership route already committed before this handler ran (§8.6) and gate 1 must not
          // compound it — so the transition returns "no change" and `update` writes nothing.
          gate.refused = outcome;
          return null;
        }
        return outcome;
      });
      if (gate.refused !== null) {
        // Audited with the failing clause, on the machine being taken from — the audit log is this
        // operator's own record (§12), so it may say what the wire deliberately does not.
        deps.audit?.record({
          action: "crew.lead.refused",
          detail: { member: claim.memberId, clause: gate.refused.clause },
        });
        return handoverNotApproved(self, claim.memberId);
      }
      if (handover === null) return badRequest(self, "not the lead of this crew");
      // Demoted on disk, still a lead in memory: this process keeps its lead-mode listener — and
      // pins nothing — until it restarts (§14's note). Nothing here restarts it: the supervision
      // tier is the CLI's knowledge, not the bridge's, and an unsupervised bridge that exited to be
      // restarted would simply be gone. So it says so, loudly, in its own journal.
      membershipChanged();
      // The front door is NOT torn down here: publishing and unpublishing `tailscale serve` is
      // `collie serve`/`unserve`'s business (ADR 0001's ownership record lives beside the CLI, not in
      // the bridge), and no process may shell out to a tailnet on another operator's say-so. The new
      // lead prints the exact command the demoted machine's operator must run.
      return new Response(JSON.stringify({ demoted: self, roster: handover.roster }), {
        status: 200,
        headers: crewResponseHeaders(self),
      });
    }

    const changed = await commitCrewChange(deps.store, deps.audit, (current) =>
      current === null ? null : adoptLead(current, claim, now()),
    );
    if (changed !== null) membershipChanged();
    return new Response(JSON.stringify({ lead: claim.memberId, applied: changed !== null, roster: [] }), {
      status: 200,
      headers: crewResponseHeaders(self),
    });
  }

  /**
   * `POST /crew/v1/enroll` — the lead side of §8.2.
   *
   * Admitted by the **token**, not by the two factors: at this instant the joining peer holds neither
   * the crew secret nor a pin, which is the entire reason an enrollment exchange exists. The token
   * authenticates the exchange and nothing after it.
   */
  async function enroll(req: Request): Promise<Response> {
    if (req.method !== "POST") return refuse(CREW_ENROLL_PATH, "token");

    let body: JsonValue;
    try {
      // SAFETY: `Request.json()` output IS a JsonValue by construction; `parseEnrollRequest` below
      // re-checks every field before any of it is used.
      body = (await req.json()) as JsonValue;
    } catch {
      // A malformed body is answered exactly like a bad token. Splitting it into a 400 would tell an
      // unauthenticated caller that this endpoint parses enrollment requests.
      return refuse(CREW_ENROLL_PATH, "token");
    }
    const parsed = parseEnrollRequest(body);

    // SPEND FIRST. The token is consumed whether or not the rest of the exchange succeeds, so a
    // stolen token cannot be replayed against a second failure mode until one sticks. This is a
    // persisted write that happens before any validation of what the token was spent on.
    const invite = await commitCrewChange(deps.store, deps.audit, (data) =>
      data === null ? null : consumeInvite(data, parsed?.token ?? null, now()),
    );
    if (invite === null || parsed === null) return refuse(CREW_ENROLL_PATH, "token");

    // Version is negotiated only after the token proved good — same ordering, same reason, as the
    // two-factor path above (§7 vs §8.5).
    const version = parseProtocolHeader(req.headers.get("x-crew-protocol")) ?? parsed.protocol;
    if (version !== CREW_PROTOCOL_VERSION) {
      return protocolMismatchResponse(Number.isFinite(version) ? version : null);
    }

    // THE CERTIFICATE ARRIVES IN THE PAYLOAD, AND THAT IS THE WHOLE TRUST STORY HERE (§8.2).
    // There is no transport cross-check to make: enrollment is answered by the LEAD, whose surface
    // sits behind a TLS-terminating front door, so a client certificate cannot reach this process
    // under any design (`bridge/crew/transport.ts`). What vouches for the certificate is the
    // single-use token the operator carried out of band, and the pin is trust-on-first-use at this
    // instant — `parseEnrollRequest` has already refused a payload whose certificate and fingerprint
    // are not the same certificate, so what is pinned is what the joiner will actually present.
    // A refused name writes nothing, so it travels out of the commit in a variable: the store's
    // `update` takes a change or null, and null already means "not a crew member" below.
    let refusal: EnrollRefusal | null = null;
    const response = await commitCrewChange(deps.store, deps.audit, (data) => {
      if (data === null) return null;
      const outcome = enrollPeer(
        data,
        {
          fingerprint: parsed.fingerprint,
          certPem: parsed.certPem,
          address: parsed.address,
          label: parsed.label ?? invite.label,
        },
        now(),
        random,
        leadLabel((deps.hostname ?? hostname)(), data.self.memberId),
      );
      if (!isEnrollRefusal(outcome)) return outcome;
      refusal = outcome;
      return null;
    });
    // The token proved good above, so this answer is not an oracle for an unauthenticated caller.
    // 422, not 409: a pre-1.25.0 `crew join` reads every 409 as a protocol mismatch.
    if (refusal !== null) return enrollLabelRefusedResponse(refusal);
    if (response === null) return refuse(CREW_ENROLL_PATH, "not-a-crew-member");

    // The peer is in the roster on disk; this process still holds the one it booted with (§8.2's
    // note). The joiner is told to restart the lead too — this is the lead's own record of it.
    membershipChanged();
    return new Response(JSON.stringify(response), {
      status: 200,
      headers: crewResponseHeaders(response.leadMemberId),
    });
  }
}
