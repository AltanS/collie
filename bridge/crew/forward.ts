import { apiError, launchStatus, ORDER_STATUS, RELATION_REFUSALS, type ApiErrorDetail } from "../error-codes.ts";
import { PANE_RELATION_PERSON } from "../pane-relation.ts";
import type { JsonObject, JsonValue } from "../json.ts";
import { MASK_VERSION } from "../redact.ts";
import { REASON_HEADER, REFUSED_BY_HEADER, isRefusalReason, withRefusal, type RefusalReason } from "../refusal.ts";
import { MAX_UPLOAD_OVERHEAD, uploadTooLarge } from "../uploads.ts";
import type { ClientRecord } from "../client-mark.ts";
import { ownerRefusal } from "../owner-client.ts";
import { parsePlacement, placeVersionNeeded } from "../launch-place.ts";
import type { MuxConfig } from "../types.ts";
import { DEVICE_HEADER, encodeDeviceHeader } from "./admission.ts";
import { LEAD_ROW_HEADER, LEAD_ROW_MARK } from "./launcher-rows.ts";
import {
  type CrewLink,
  type CrewParams,
  type PeerFailure,
  type PeerOutcome,
  CREATE_WRITE_BUDGET_MS,
  PANE_READ_BUDGET_MS,
  PANE_WRITE_BUDGET_MS,
  WORKTREE_WRITE_BUDGET_MS,
  WRITE_BUDGET_MS,
} from "./peer-client.ts";
import { HOST_PARAM, type PeerState } from "./registry.ts";
import { BodyRefused, wholeDeadlineMs } from "./guarded-body.ts";
import type { CrewRequestInit } from "./transport.ts";

// The LEAD side of a per-pane request: `?host=laptop` came in, the pane lives on the laptop, so the
// request is forwarded over the crew link and the laptop's answer is handed back (CREW_PROTOCOL.md
// §5, §9.1, §10.3, §12, §13).
//
// ── ONE PATH, NOT SEVEN ──────────────────────────────────────────────────────
// Every forwarded route goes through {@link forwardToPeer}. There is deliberately no per-route
// federation branch: `reply` does not know it can be remote, `upload` has no peer variant, and
// `history` does not gain a host parameter. Route matching stays exactly where it was in server.ts;
// this module is reached from the ONE place that resolves `(host, session)`.
//
// ── WHAT MAKES IT A PROXY AND NOT A RE-IMPLEMENTATION ────────────────────────
// The lead does not recompute an ETag (a masked answer's is only salted, {@link saltTag}), does not touch a disk on a peer's behalf, and does not
// interpret a send/verify sequence (.adr/0010 lives client-side and on the OWNING host — §9.1).
// Everything here is request-shaping in, response-classification out; the transport is the injected
// peer client, so all of it is unit-testable without a socket.
//
// ── THE ONE BODY IT READS: TEXT THE PHONE WILL SHOW ──────────────────────────
// A member masks secrets in its own text before it answers (bridge/redact.ts), but a member one
// release behind does not, and the phone must not get a key in clear because of a member's version.
// So five answers are masked again on the lead, with the injected {@link AnswerMask} (the same
// functions the local routes use, through `bridge/crew/mask.ts`): the mirror, History, Chat, a
// Changes diff and a Files body ({@link textAnswerOf}). The mask is idempotent, so an answer a member
// already masked comes back byte for byte. Every other route, a picture and a blob included, still
// streams unread. An answer that should be masked and cannot be read is refused, never passed on raw.
//
// ── AND THE ONE THING IT REFUSES TO GUESS ────────────────────────────────────
// §10.3: an attempted write whose outcome is unknown is SURFACED, never retried and never reported
// as success. A crew link is `.adr/0010`'s problem over a lossier wire — a retry types the bytes into
// a real terminal twice.

/**
 * The crew route for a local `/api/...` pathname, or `null` when this route is not forwardable.
 *
 * The mapping is the identity minus the `/api/` prefix — `/api/pane/w1:p1/reply` →
 * `pane/w1:p1/reply` — because §5's peer table IS the phone's route table re-exposed 1:1. The
 * allowlist below, with its GET-only half ({@link FORWARDABLE_GET_ONLY}, which needs `method`), is
 * therefore the whole of the federation-visible surface, and everything §5 excludes (`subscribe`,
 * `notifications/*`, `update/check`, `config`, `snapshot`) is excluded here by simply not appearing: push subscriptions live on the lead, notification policy is one crew-wide
 * setting, update checking is per-machine, and `snapshot` is merged rather than proxied.
 *
 * The pane id is carried through **verbatim, still percent-encoded**: it is a Herdr pane id on the
 * peer's registry and never a path on anybody's disk, and re-encoding it here is how `w1:p1` on the
 * lead would quietly become something else on the peer.
 */
export function crewRouteFor(pathname: string, method?: string): string | null {
  if (!pathname.startsWith("/api/")) return null;
  const route = pathname.slice("/api/".length);
  return crosses(route, method) ? route : null;
}

/**
 * Whether `route` crosses the link for `method`: any route of {@link FORWARDABLE}, and a route of
 * {@link FORWARDABLE_GET_ONLY} for a GET only. No method (a caller that does not say) is never a GET,
 * so the GET-only routes stay closed to it.
 */
function crosses(route: string, method: string | undefined): boolean {
  if (FORWARDABLE.some((re) => re.test(route))) return true;
  return method === "GET" && FORWARDABLE_GET_ONLY.some((re) => re.test(route));
}

/** `pane/<id>/message`: a program's message to one session, on the client path only (M109 spec 04). */
export const CLIENT_MESSAGE_CREW_ROUTE = /^pane\/[^/]+\/message$/;

/**
 * The routes that cross the link for a GET and for nothing else, on both sides: the lead forwards no
 * other method on them ({@link crewRouteFor}), and the member's peer surface dispatches no other method
 * on them ({@link apiPathFor}). The same local path also takes writes the crew link must never carry.
 */
const FORWARDABLE_GET_ONLY: readonly RegExp[] = [
  // Accounts (M101 spec 06): `GET /api/accounts` is the list of the member's OWN accounts, read where the
  // folders are, so the pick in New shows the chosen machine's accounts. Only the list crosses. The add
  // (`POST /api/accounts`) and the remove (`POST /api/accounts/remove`) stay on the machine that answers
  // the phone: the lead refuses them `route_not_federated`, and a member's surface answers them 404. A
  // member that predates it (1.28.x) answers 404 too, which the phone reads as "no accounts here" and
  // hides the pick, as on a Windows member, which answers its own 404 `accounts.unavailable`.
  /^accounts$/,
];

/**
 * The route grammars, mirroring `PANE_ROUTE` / `TAB_ACTION_ROUTE` in bridge/server.ts one-for-one.
 * `forward.test.ts` pins that correspondence by reading server.ts's source — two grammars that
 * "agree" would be two grammars that drift, and a drift here is a route the phone can call locally
 * but not across a link (or, worse, the reverse).
 */
const FORWARDABLE: readonly RegExp[] = [
  // `answer` (ADR 0100): an answer to an ask by id, a WRITE that reaches the member that owns the
  // pane, where its receipt lives. Additive-optional (§7.1): a member that predates it answers 404.
  // `send` and `abort` (ADR 0101): a control that names the turn the phone saw, a WRITE to the member
  // that owns the pane, where its receipt lives. Additive-optional the same way.
  // `clear` (ADR 0116, the Clear paragraph): the same, for the receipt of a Clear of the box on a pane with a screen.
  // `action` (M53 spec 07): a tap on one of the program's belt buttons, a WRITE to the member that owns the
  // pane, where its receipt lives. Additive-optional the same way.
  // `pins` (M90): the pins of the pane's session live on the machine that owns the pane. A GET lists them
  // (a read), a POST pins a block and a DELETE drops one (writes). Additive-optional the same way.
  // `held` (issue 740): the Cancel or Dismiss on a queued row, a WRITE (`DELETE`) to the member whose hold
  // queue keeps the row. Additive-optional the same way: a member that predates it answers 404.
  // `arrived` (M102), the person's "It arrived" on a send Collie cannot tell, a WRITE to the member whose store
  // keeps the receipt; additive-optional, a member that predates it answers 404.
  // `seen`: manual mark-seen / mark-unseen (`{ seen: boolean }`), a WRITE to the member whose
  // `activity.json` owns the pane's shared seen mark (ADR 0003). Additive-optional (§7.1).
  // `parent` (ADR 0205): a person puts the pane under another one, a WRITE to the member whose `pane-parents.json`
  // keeps the choice. A member below `paneRelation: 2` is refused before any dial (`relation.member_too_old`).
  // `clipboard` (ADR 0206): the text of a program's copy, a WRITE-gated read to the member that holds the copy in
  // memory. The lead masks the answer's `text` like a screen it forwards. Additive-optional: an older member answers 404.
  /^pane\/[^/]+(?:\/(?:reply|keys|upload|close|rename|history|chat|changes|files|focus|seen|parent|answer|send|abort|clear|dequeue|action|pins|held|arrived|clipboard))?$/,
  // One picture under the Files root, as bytes (ADR 0090): off the disk of the member that owns the
  // pane or the space, like the Files read it sits beside. Mirrors `PANE_FILES_IMAGE_ROUTE` and
  // `WORKSPACE_FILES_IMAGE_ROUTE` in bridge/server.ts one-for-one. Additive-optional (§7.1).
  /^pane\/[^/]+\/files\/image$/,
  /^workspace\/[^/]+\/files\/image$/,
  // Walky talky on the pane that owns the messages (CREW_PROTOCOL.md §21), `pane/<id>/walky`. Mirrors
  // `WALKY_PANE_ROUTE` in bridge/server.ts one-for-one, and carries two requests:
  //   - the POST: a message the LEAD routes to the member that owns the pane, or `pane/all/walky` for
  //     every agent pane there. A WRITE, sent by the lead itself and never by a phone: the browser path
  //     refuses a POST there, and the member answers it only from its lead, with the lead's attestation
  //     in the body;
  //   - the GET: the pane's list of messages, a READ the phone makes with `?host=` (added 2026-10-18),
  //     answered from the member's own log ({@link forwardKind} tells the two apart by method).
  // Additive-optional (§7.1): a member that predates either answers 404.
  /^pane\/[^/]+\/walky$/,
  // A program's message to one session (M109 spec 04): a WRITE the lead sends on the client path only, with the
  // client's label, to a member at client path version 2 or later. Mirrors `CLIENT_MESSAGE_ROUTE` in
  // bridge/server.ts. A member below version 2 is refused before any dial (`send.member_too_old`).
  CLIENT_MESSAGE_CREW_ROUTE,
  /^tab$/,
  /^tab\/[^/]+\/(?:rename|close)$/,
  // A move of a row (ADR 0202): a WRITE to the member that owns the multiplexer and the order store. Mirrors
  // `/api/order` in bridge/server.ts. A member that does not announce `order` is refused before any dial.
  /^order$/,
  // A space's rename (M53 spec 05): a WRITE to the member that owns the space. Mirrors `SPACE_ACTION_ROUTE` in
  // bridge/server.ts. Additive-optional (§7.1): a member that predates it answers 404.
  /^space\/[^/]+\/rename$/,
  /^workspace$/,
  // A worktree (ADR 0126 point 6): git runs where the checkout lives, so the plan and the create go to
  // the addressed member like `workspace`, which runs its own `planWorktree` and `createWorktreeAt`. The
  // plan is a read; the create is a write whose body, `requestId` included, rides through unchanged, so
  // a retry lands on the member's own receipt and is still one create. Additive-optional (§7.1): a
  // member that predates them answers 404, and a member whose multiplexer cannot open a space answers
  // `unsupported` through its own route, as a launch does.
  /^worktree$/,
  /^worktree\/plan$/,
  // The "Worktree folder" setting (ADR 0093, note of 2026-11-13): one per machine, so a `?host=` read or
  // write reaches the member whose disk the folder is on. Additive-optional (§7.1): a member that
  // predates it answers 404.
  /^worktree\/folder$/,
  /^worktree\/folder\/set$/,
  // The Changes view asked by workspace (ADR 0065): read-only git over the folder of a space that
  // lives on ONE member, so a `?host=` call is proxied like `pane/:id/changes`. Mirrors
  // `WORKSPACE_CHANGES_ROUTE` in bridge/server.ts one-for-one.
  /^workspace\/[^/]+\/changes$/,
  // The Files view asked by workspace (ADR 0083): one folder or one file under the same root, read
  // off the disk of the member that owns the space. Mirrors `WORKSPACE_FILES_ROUTE` one-for-one.
  /^workspace\/[^/]+\/files$/,
  // Rows must come from the host that runs them: a launch (and the rows a launch button reads)
  // addressed at a peer via `?host=` has to reach THAT machine's `launchers.toml`, never the
  // lead's. Both ride the crew link exactly like `workspace` does.
  /^launch$/,
  /^launchers$/,
  // The rows a phone adds, removes and renames (ADR 0094, amended by ADR 0127 point 4) are answered on
  // the lead whatever `?host=` says, so the three are NOT listed: the row lands in the lead's own
  // `launchers-added.json` and joins the crew's rows. Only `forget-device` crosses the link. It is the
  // lead's own call when it revokes a device, and members may still hold rows added through the link
  // before 0127. The lead's browser path refuses it, so only an admitted lead's request reaches a member.
  /^launchers\/added\/forget-device$/,
  // The one-off command history (ADR 0095): one per machine, so a `?host=` remove or clear changes
  // THAT member's `commands-recent.json`, and nothing is copied. A run itself rides `launch` above.
  /^launch\/recent\/(?:remove|clear)$/,
  // Check one typed line before it runs (ADR 0095, amendment): a read that runs and stores nothing, so
  // a `?host=` check is the member's own scan, and a member that predates it answers 404.
  /^launch\/check$/,
  // Sent (ADR 0107): one record of shell lines per machine, so a `?host=` read answers from THAT
  // member's own `sent.jsonl`, and a remove or a clear changes that file and nothing else. A lead's
  // `scope=all` asks each member this same read with `scope=here`. Additive-optional (§7.1): a member
  // that predates it answers 404, which the lead reports as `old_version`.
  /^sent(?:\/(?:remove|clear))?$/,
  // The new-space sheet's folder list (#289): folders exist on ONE machine, so the list is that
  // machine's own `folders.json`, read and starred on the member that holds it — the lead keeps no
  // copy. Additive-optional (CREW_PROTOCOL.md §7.1): a member that predates it answers 404, and the
  // phone reads that as "no list", never as an error.
  /^folders$/,
  /^folders\/star$/,
  // The New page's folder browser (#467): the sub-folders of one folder under THAT member's home,
  // read off its own disk with the Files view's bound and gate (ADR 0083). Additive-optional
  // (§7.1): a member that predates it answers 404, which the phone reads as "update this machine".
  /^folders\/browse$/,
  // The Folder field's completion while a person types: the browser's bound, gate and trust, names only
  // (bridge/folder-browse.ts `completeFolders`). Additive-optional (§7.1): a member that predates it
  // answers 404, which the phone reads as no list, and the field works as it did.
  /^folders\/complete$/,
  // A blob is bytes on ONE machine's disk: the journal that named it is that member's journal, and
  // the lead holds no copy. So a `?host=` blob read is proxied byte for byte exactly like
  // `history` (CREW_PROTOCOL.md §9.1). The hash is matched as an opaque segment, mirroring
  // `BLOB_ROUTE` in bridge/server.ts one-for-one — `forward.test.ts` pins that correspondence.
  /^blobs\/[^/]+$/,
  // A project picture (ADR 0160) is bytes on ONE machine's disk, named by a `collie.toml` there, so a
  // `?host=` read is proxied byte for byte like a blob. Mirrors `PROJECT_PICTURE_ROUTE` in
  // bridge/server.ts one-for-one. Additive-optional (§7.1): a member that predates it answers 404, and
  // an older member sends no `picture` on its panes at all, so the phone never asks it.
  /^project-picture\/[^/]+$/,
  // A durable program's own history (M53 spec 11): the program runs on ONE member, so its conversation list,
  // the items of one and a reopen are asked of that member. The list and the items are reads; a reopen is a
  // WRITE. Mirrors `DURABLE_CONVERSATIONS_ROUTE` and `DURABLE_CONVERSATION_ROUTE` in bridge/server.ts
  // one-for-one. Additive-optional (§7.1): a member that predates them answers 404.
  /^durable\/conversations$/,
  /^durable\/conversation\/[^/]+\/(?:items|reopen)$/,
  // A session's walky talky off switch (M89 spec 04): the flag lives on the member that owns the pane,
  // which is the one that enforces it (§21), so a `?host=` set goes there. A WRITE: an idempotent set,
  // and the pane rides in the body as `pane`. Additive-optional (§7.1): a member that predates it answers 404.
  /^walky\/off$/,
  // A tap on the hook hold card of a member's pane (M56 spec 12): one Answer to that member's ask, by id.
  // A WRITE to the member whose ask book minted the id, which answers it through its own `/api/ask/<id>`
  // with its own gate, audit and hash check; the pane rides in the body as `pane`. Mirrors `ASK_ROUTE` in
  // bridge/server.ts one-for-one. Additive-optional (§7.1): a member that predates it answers 404.
  /^ask\/[^/]+$/,
];

/**
 * The answers that carry text a pane or an agent wrote, which the lead masks before the phone reads
 * them (§9.1): the mirror (`pane`), a History page, a Chat body, and a Changes or Files answer, asked
 * by pane or by space. A picture (`files/image`) and a blob are bytes, never text, and stay byte for
 * byte, and so does every write's answer.
 */
export type TextAnswer = "pane" | "history" | "chat" | "changes" | "files" | "sent" | "pins" | "clipboard";

/** Which {@link TextAnswer} a crew route answers with, or `null` for a route whose answer is not text. */
export function textAnswerOf(route: string): TextAnswer | null {
  if (/^pane\/[^/]+$/.test(route)) return "pane";
  if (/^pane\/[^/]+\/history$/.test(route)) return "history";
  if (/^pane\/[^/]+\/chat$/.test(route)) return "chat";
  if (/^(?:pane|workspace)\/[^/]+\/changes$/.test(route)) return "changes";
  if (/^(?:pane|workspace)\/[^/]+\/files$/.test(route)) return "files";
  // The items of a durable conversation are History's own shape (`entries`), masked the same way.
  if (/^durable\/conversation\/[^/]+\/items$/.test(route)) return "history";
  // Sent's lines are what a person typed (ADR 0107): masked again on the lead, as every other text.
  if (route === "sent") return "sent";
  // A pin is a copy of what a session said (M90): its list and its one pin are masked again on the lead.
  if (/^pane\/[^/]+\/pins$/.test(route)) return "pins";
  // The text of a member's copy (ADR 0206): cleaned and masked again on the lead, as the member's screen is.
  if (/^pane\/[^/]+\/clipboard$/.test(route)) return "clipboard";
  return null;
}

/**
 * The lead's mask over one text answer: the member's body in, the body to send out, or `null` when
 * the body is not the answer it should be and so cannot be masked. Injected rather than imported, so
 * this module still reads no journal and touches no disk; absent when the lead's own `COLLIE_REDACT`
 * is off, which leaves every answer byte for byte.
 */
export type AnswerMask = (answer: TextAnswer, body: string) => string | null;

/** `workspace/<id>/changes`, `.../files` and `.../files/image` — the workspace routes that are reads. */
function isWorkspaceRead(route: string): boolean {
  return /^workspace\/[^/]+\/(?:changes|files|files\/image)$/.test(route);
}

/** The pane actions that only read, as bridge/server.ts's `isPaneReadAction` lists them. */
function isPaneRead(action: string | undefined): action is undefined | "history" | "chat" | "changes" | "files" {
  return action === undefined || action === "history" || action === "chat" || action === "changes" || action === "files";
}

/**
 * The inverse of {@link crewRouteFor}, for the peer dispatching a crew route into its own routes. The
 * peer passes the request's method, so a GET-only route ({@link FORWARDABLE_GET_ONLY}) is dispatched
 * for a GET alone, whatever the lead sent.
 */
export function apiPathFor(route: string, method?: string): string | null {
  return crosses(route, method) ? `/api/${route}` : null;
}

/**
 * How the lead merges its own data into one forwarded read before the phone gets it. One route passes one: `GET
 * /api/launchers`, whose answer for a member carries the lead's rows as well (ADR 0127,
 * `launcher-rows.ts`). Every other forward stays a proxy.
 *
 * `ask` builds the URL the member is asked from the phone's. `answer` takes the member's answer as
 * plain bytes (the lead asks for them, `accept-encoding` is the lead's, not the phone's) and makes
 * the answer the phone gets, compressed for the phone's hop by the route's own JSON writer.
 */
export interface LeadMerge {
  ask(url: URL): Promise<URL>;
  answer(member: Response): Promise<Response>;
}

/**
 * The request a {@link LeadMerge} asks the member with: a new GET on the merge's own URL that keeps the
 * phone's signal, so a phone that goes away aborts the member's read too (review round 9).
 */
export function mergeAskRequest(askUrl: URL, req: Request): Request {
  return new Request(askUrl, { method: req.method, signal: req.signal });
}

/** A forwarded read (proxied byte-for-byte, §9.1) or a forwarded write (§10.3, §12). */
export type ForwardKind = "read" | "write";

/** A pane's walky talky route: a GET there is the pane's list, a POST is a message (§21). */
const WALKY_ROUTE = /^pane\/[^/]+\/walky$/;

/** An answer to one ask by id (M56 spec 12): `ask/<id>`, a write whose pane rides in the body. */
const ASK_ROUTE = /^ask\/[^/]+$/;

/** The largest ask answer body the lead reads for its audit line's pane ({@link askPaneOf}). */
export const ASK_BODY_READ_MAX = 4096;

/** A pane's pins route: a GET is the list, a POST pins a block and a DELETE drops one (M90). */
const PINS_ROUTE = /^pane\/[^/]+\/pins$/;

/** Whether a request on `route` is the GET of a pane's pins, the one read on that route. */
function isPinsList(route: string, method: string | undefined): boolean {
  return method === "GET" && PINS_ROUTE.test(route);
}

/** Whether a request on `route` is the GET of a pane's walky talky list, the one read on that route. */
function isWalkyList(route: string, method: string | undefined): boolean {
  return method === "GET" && WALKY_ROUTE.test(route);
}

/**
 * Read or write, decided the way bridge/server.ts decides it and for the same reason: `history` is a
 * READ despite being an action segment — it only ever reads a log off disk — and everything else with
 * an action segment types into or restructures a terminal.
 *
 * `method` matters for two routes, `pane/<id>/walky` and `pane/<id>/pins`, where a GET is the pane's list
 * and anything else writes. Absent, the route is judged as the write it was first added as.
 */
export function forwardKind(route: string, method?: string): ForwardKind {
  // A pane's walky list changes nothing on the member (§21): a read like `chat`, on the poll path, so
  // it is attempted against a stale member too and never refused before it is tried (§10.3).
  if (isWalkyList(route, method)) return "read";
  // A pane's pins list changes nothing on the member (M90): a read, tried against a stale member too.
  // Pinning and unpinning write that member's pins file, so they stay writes.
  if (isPinsList(route, method)) return "read";
  // A GET that changes nothing, exactly like `pane/:id/history` — attempted even against a member
  // this lead has not heard from in a while, never refused before it is tried (§10.3's "a READ to a
  // dead member is still attempted").
  if (route === "launchers") return "read";
  // The member's accounts list (M101 spec 06) changes nothing there: a read, tried against a stale member too.
  if (route === "accounts") return "read";
  // The line check is a POST that changes nothing: attempted even against a stale member, never refused
  // before it is tried (§10.3).
  if (route === "launch/check") return "read";
  // Sent's list changes nothing on the member (ADR 0107): a read, tried against a stale member too.
  // Its remove and clear write that member's file, so they stay writes.
  if (route === "sent") return "read";
  // The folder list is a GET that changes nothing, read even from a stale member like the rows
  // above; a star writes that member's file, so it is a write and a member not taking writes
  // refuses it before it is tried (§10.3), as a read-only device does on the member itself.
  if (route === "folders") return "read";
  if (route === "folders/star") return "write";
  // The folder browser reads names off the member's disk and changes nothing: a read, like Files.
  if (route === "folders/browse") return "read";
  // Its completion is the same read, one folder and fewer names.
  if (route === "folders/complete") return "read";
  // The worktree plan reads git on the member and creates nothing (ADR 0126): a read, like the browser.
  if (route === "worktree/plan") return "read";
  // The setting's read changes nothing; its set writes that member's file.
  if (route === "worktree/folder") return "read";
  if (route === "worktree/folder/set") return "write";
  // A blob read serves a file off the owning member's disk and changes nothing there — the same
  // shape as `pane/:id/history`, and attempted against a stale member for the same reason (§10.3).
  if (route.startsWith("blobs/")) return "read";
  // A project picture is a file off the member's disk too, changed by nothing: a read like a blob.
  if (route.startsWith("project-picture/")) return "read";
  // A workspace's Changes list is the pane route's `changes`, asked by space: a read. Its Files view
  // too: it needs an authorised device on the member (ADR 0083), but it changes nothing, so it is
  // attempted against a stale member and rides the read budget like any other read.
  if (isWorkspaceRead(route)) return "read";
  // A durable program's list and the items of a conversation change nothing (M53 spec 11); a reopen does.
  if (route === "durable/conversations" || /^durable\/conversation\/[^/]+\/items$/.test(route)) return "read";
  if (!route.startsWith("pane/")) return "write";
  const action = route.split("/")[2];
  // `changes` is read-only git over the owning member's folder (ADR 0065): a read, like history.
  // `chat` is the same log `history` reads, asked for its newest end (journal/live.ts): a read too,
  // and the one on the poll path — so it must never be refused before it is tried (§10.3). `files`
  // reads one folder or file under that same root (ADR 0083): a read as well, and so is
  // `files/image`, whose third segment is `files` too (ADR 0090).
  return isPaneRead(action) ? "read" : "write";
}

/** `pane/<id>`: the read of one pane's screen, the one read whose member-side work can outlast a poll. */
const PANE_SCREEN_ROUTE = /^pane\/[^/]+$/;

/** The routes that make a pane: a launch, a tab, a space. Each carries its own request id. */
const CREATE_ROUTES: ReadonlySet<string> = new Set(["launch", "tab", "workspace"]);

/**
 * Whether a forwarded route's answer STREAMS on to the phone: a blob, a file's picture, a project picture.
 * Such a download has the idle limit and the long total one (guarded-body.ts, `STREAM_DEADLINE_MS`), as a
 * big honest file on a slow link must pass. Every other
 * forwarded answer is read in full before it is of any use (the lead masks or merges it, or the phone
 * parses it whole), and ends by a total deadline (guarded-body.ts, `wholeDeadlineMs`).
 */
export function streamsToPhone(route: string): boolean {
  return route.startsWith("blobs/") || route.startsWith("project-picture/") || /^(?:pane|workspace)\/[^/]+\/files\/image$/.test(route);
}

/**
 * The explicit budget a forwarded request dials on: {@link PANE_WRITE_BUDGET_MS} for a write to a pane (a send on a
 * herdr-core member costs about 6.4 s), {@link WORKTREE_WRITE_BUDGET_MS} for a worktree create (git and a new
 * space), {@link CREATE_WRITE_BUDGET_MS} for a launch, a tab or a space create (the member's own waits sum
 * to more than 5 s), {@link WRITE_BUDGET_MS} for every other write, {@link PANE_READ_BUDGET_MS}
 * for a pane's screen read, none for every other read (the transport's own poll budget and bootstrap credit).
 */
export function budgetOf(kind: ForwardKind, route: string): number | undefined {
  if (kind === "write" && route === "worktree") return WORKTREE_WRITE_BUDGET_MS;
  if (kind === "write" && CREATE_ROUTES.has(route)) return CREATE_WRITE_BUDGET_MS;
  // An ask answer may walk a dialog with keys on the member (ASK_LOCK_MS), so it dials on a pane write's budget.
  if (kind === "write") return route.startsWith("pane/") || ASK_ROUTE.test(route) ? PANE_WRITE_BUDGET_MS : WRITE_BUDGET_MS;
  return PANE_SCREEN_ROUTE.test(route) ? PANE_READ_BUDGET_MS : undefined;
}

/** The route of a person's parent choice (ADR 0205), `pane/<id>/parent`. */
const PARENT_ROUTE = /^pane\/[^/]+\/parent$/;

/** The pane id a route addresses, for the lead's own audit line. `undefined` for tab/workspace. */
export function forwardPaneId(route: string): string | undefined {
  if (!route.startsWith("pane/")) return undefined;
  const raw = route.split("/")[1];
  return raw === undefined ? undefined : decodeURIComponent(raw);
}

/**
 * The audit action a forwarded write is recorded under on the LEAD, matching what the PEER's handler
 * will write for the same event — §12 wants "one line, `action` unchanged, plus the target host", so
 * the two independent logs can be read against each other without a translation table.
 *
 * `null` ⇒ a read, which is not audited on either side today and does not become audited by crossing
 * a link — or a write neither side audits, which is one only: a star on the folder list. It is a
 * preference, like `notifications/prefs`, and the audit log records what reaches a terminal
 * (keystrokes, replies, uploads, pane and tab lifecycle), so the peer writes no line for it and the
 * lead's line would have nothing to be read against.
 */
export function forwardAuditAction(route: string, method?: string): string | null {
  // The pane's walky list is a read, audited on neither side (§21).
  if (isWalkyList(route, method)) return null;
  // The pins list is a read too (M90). A pin or an unpin is audited `pins` here, and the member writes
  // `pin.add` or `pin.remove` for the same event: the lead's line names the route, the member's the act.
  if (isPinsList(route, method)) return null;
  if (route === "tab") return "tab.create";
  if (route === "workspace") return "workspace.create";
  // The member's own create writes `worktree.create`; its plan is a read.
  if (route === "worktree") return "worktree.create";
  if (route === "worktree/plan") return null;
  // The member writes the same line for the setting's write; its read is a read.
  if (route === "worktree/folder") return null;
  if (route === "worktree/folder/set") return "worktree.folder";
  // `launch` writes `workspace.*`, `tab.*` or `pane.*` (`.create`, `.launch`, `.run`), decided by the body a
  // route string alone can't see — this generic name is the LEAD's own line about the forward (§12's "plus
  // the target host"), and the peer's own audit line is the accurate record of which one ran.
  if (route === "launch") return "launch";
  // A move (ADR 0202): the member writes the same name.
  if (route === "order") return "order.move";
  // The member writes the same two names for the history writes (ADR 0095).
  if (route === "launch/recent/remove") return "launch.recent.remove";
  if (route === "launch/recent/clear") return "launch.recent.clear";
  if (route === "launchers" || route === "launch/check") return null;
  // The accounts list is a read, audited on neither side, and its rows (an email among them) are the
  // member's: the lead writes no line about them (M101 spec 06).
  if (route === "accounts") return null;
  // The member writes the same two names for Sent's writes (ADR 0107); its list is a read.
  if (route === "sent/remove") return "sent.remove";
  if (route === "sent/clear") return "sent.clear";
  if (route === "sent") return null;
  if (route === "folders" || route === "folders/star" || route === "folders/browse" || route === "folders/complete") return null; // reads, and a preference
  if (route.startsWith("blobs/")) return null; // a read
  if (route.startsWith("project-picture/")) return null; // a read
  if (isWorkspaceRead(route)) return null; // a read
  if (route.startsWith("durable/")) return route.endsWith("/reopen") ? "durable.reopen" : null; // the list and the items are reads
  if (route.startsWith("tab/")) return route.endsWith("/close") ? "tab.close" : "tab.rename";
  if (route.startsWith("space/")) return "space.rename";
  // The member writes the same name for the switch (bridge/server.ts `walkyOffRoute`).
  if (route === "walky/off") return "walky.off";
  // The member writes `ask` for the answer (bridge/server.ts `askRoute`), so the lead's line names the same act.
  if (ASK_ROUTE.test(route)) return "ask";
  // The member writes `send-cancel` for the Cancel or Dismiss on a queued row (bridge/server.ts
  // `heldCancelRoute`, issue 740), so the lead's line names the same act. Only a DELETE is one.
  if (/^pane\/[^/]+\/held$/.test(route)) return method === undefined || method === "DELETE" ? "send-cancel" : null;
  // The member writes `send-arrived` for the person's "It arrived" (bridge/server.ts `arrivedRoute`, M102).
  if (/^pane\/[^/]+\/arrived$/.test(route)) return "send-arrived";
  const action = route.split("/")[2];
  if (isPaneRead(action)) return null; // reads, and a read is audited on neither side
  // close, rename, focus and seen namespace themselves on the peer's own handler; the rest stay bare.
  if (action === "close" || action === "rename" || action === "focus" || action === "seen" || action === "parent") return `pane.${action}`;
  // The member writes the same name for the message it takes (bridge/walky/crew.ts).
  if (action === "walky") return "walky.deliver";
  // The member writes `client.message` for a program's message (bridge/walky/client-send.ts, M109 spec 04).
  if (action === "message") return "client.message";
  return action; // reply | keys | upload
}

/**
 * The query the peer sees: everything the phone sent **except `host=`**.
 *
 * `session=` rides through untouched and is resolved by the PEER's own session registry (§5) — the
 * lead never maps one machine's session name onto another's. `host=` is dropped rather than rewritten
 * because a peer has no peers (§4): forwarding it would invite a peer to re-resolve a host, which is
 * the first step of a hop chain this protocol does not have.
 */
export function forwardParams(url: URL) {
  const params: Record<string, string | string[]> = {};
  for (const k of new Set(url.searchParams.keys())) {
    if (k === HOST_PARAM) continue;
    // A key asked once stays a string; a repeated one (ADR 0127's `?cwd=`) keeps every value, in order.
    const values = url.searchParams.getAll(k);
    params[k] = values.length === 1 ? values[0]! : values;
  }
  return params;
}

/** One audit row a forward writes. `paneId`/`session` are absent, never `undefined`, when unknown. */
export type ForwardAuditEntry = {
  action: string;
  host: string;
  paneId?: string;
  session?: string;
  outcome: string;
  /**
   * The refusal's reason code (bridge/refusal.ts, M102 spec 14), when the forward was refused or its
   * outcome is unknown: on the lead before or after the dial (`by: "lead"`), or the member's own code
   * from its `x-collie-reason` header (`by: "member"`). Absent for a write that went through.
   */
  reason?: RefusalReason;
  by?: "lead" | "member";
};

/** One forward row's detail: what the lead learned, and who refused and why. A type, so it is an `AuditDetail`. */
export type ForwardAuditDetail = {
  forwarded: string;
  by?: "lead" | "member";
  reason?: RefusalReason;
};

/** The audit detail of one forward row: what the lead learned, and who refused and why when one did. */
export function forwardAuditDetail(entry: ForwardAuditEntry): ForwardAuditDetail {
  const detail: ForwardAuditDetail = { forwarded: entry.outcome };
  if (entry.reason !== undefined) {
    detail.by = entry.by ?? "lead";
    detail.reason = entry.reason;
  }
  return detail;
}

/**
 * The version a member last reported, on the lead's refusals for its version (M102 spec 14 decision 4),
 * in the header the phone reads beside the reason. Absent when the member reported none.
 */
export const MEMBER_VERSION_HEADER = "x-collie-member-version";

/**
 * THE CLIENT PATH (M109 spec 04b, the owner's decision of 2026-11-26). A client token's WRITE that the lead's
 * rights table allowed is forwarded to `/crew/v1/client/<route>`, never to `/crew/v1/<route>`. The path is
 * the lead's mark: the member's router takes it only on an admitted crew dial (pinned certificate and crew
 * secret), and then runs the route on the lead's word, whatever its own device allowlist holds. A member
 * that predates it answers `404 not found` from its router and acts on nothing, so an older member can never
 * take such a write with a thin audit line (its device gate would read `token:<name>` as a device name).
 * Not kind-specific: every client the lead lets write takes this one path.
 */
export const CLIENT_ROUTE_PREFIX = "client/";

/**
 * The client the lead names on the client path: `kind=owner; name=<name>; id=<id>; claims=<label>`, the
 * kind and the claims only when present. Never the token or its hash. Every value is in a small ASCII set
 * (bridge/client-tokens.ts, `doorLabel`), so the form needs no encoding. A new key needs a new
 * {@link CLIENT_FORWARD_VERSION}: a member refuses a label with a key it does not know.
 */
export const LEAD_CLIENT_HEADER = "x-collie-lead-client";

/**
 * The client path's version, announced by a member in `hello` (`clientForward`, bridge/crew/router.ts). 1: a client
 * token's write on the routes of 04b. 2 (M109 spec 04): also a program's message, `pane/<id>/message`.
 */
export const CLIENT_FORWARD_VERSION = 2;
/** The lowest version that takes a client token's write of 04b: a member at 1 keeps taking the owner's writes. */
export const CLIENT_FORWARD_WRITES = 1;
/** The lowest version that takes a program's message (M109 spec 04). */
export const CLIENT_FORWARD_MESSAGE = 2;


const LABEL_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/u;
const LABEL_ID = /^[a-z2-7]{8}$/u;
const LABEL_CLAIMS = /^[A-Za-z0-9._/-]{1,40}$/u;

/** The {@link LEAD_CLIENT_HEADER} value for `client`. */
export function encodeLeadClient(client: ClientRecord): string {
  const parts = client.kind === undefined ? [] : [`kind=${client.kind}`];
  parts.push(`name=${client.name}`, `id=${client.id}`);
  if (client.claims !== undefined) parts.push(`claims=${client.claims}`);
  return parts.join("; ");
}

/**
 * A {@link LEAD_CLIENT_HEADER} value read back, every field checked, or null: a missing or extra key, a key
 * twice, or a value outside its set is no label. The member then refuses the request.
 */
export function parseLeadClient(raw: string | null): ClientRecord | null {
  if (raw === null || raw.length > 256) return null;
  const fields = new Map<string, string>();
  for (const part of raw.split(";")) {
    const at = part.indexOf("=");
    if (at < 1) return null;
    const key = part.slice(0, at).trim();
    if (fields.has(key) || !["kind", "name", "id", "claims"].includes(key)) return null;
    fields.set(key, part.slice(at + 1).trim());
  }
  const name = fields.get("name");
  const id = fields.get("id");
  const kind = fields.get("kind");
  const claims = fields.get("claims");
  if (name === undefined || !LABEL_NAME.test(name) || id === undefined || !LABEL_ID.test(id)) return null;
  if (kind !== undefined && kind !== "owner") return null;
  if (claims !== undefined && !LABEL_CLAIMS.test(claims)) return null;
  const base: ClientRecord = kind === "owner" ? { kind, name, id } : { name, id };
  return claims === undefined ? base : { ...base, claims };
}

/**
 * The headers a forwarded request carries. An allowlist, not a copy: a browser's `cookie`,
 * `origin`, `authorization` or device header must never reach a peer, where they would be a second,
 * unaudited basis for a decision the crew link has already made (§6, ADR 0013).
 *
 * - `if-none-match` — passed through so the peer can answer its own `304` (§9.1).
 * - `x-collie-seen` — the seen semantics travel unchanged, so "seen" is recorded ONCE, by the owning
 *   host's own ledger (.adr/0003). The lead marks nothing for a pane it does not own.
 * - `content-type` — carries the multipart boundary an upload cannot be re-assembled without (§13).
 *
 * **The phone's `accept-encoding` is never forwarded, and the member hop's own is the dial's.** The
 * dial (peer-client.ts) asks every member for gzip, and the runtime inflates it as a stream under the
 * lead's size limit (guarded-body.ts, ADR 0161), so the body the lead holds is plain bytes. Compression
 * is **hop-local**
 * (ADR 0144 rule 10): {@link proxiedResponse} compresses the lead→phone hop itself, on the phone's own
 * `accept-encoding`.
 *
 * Bun leaves `content-encoding: gzip` and the packed `content-length` on the bytes it has already
 * inflated. Before 0.32.0-beta.9 the lead re-emitted that header over plain bytes and every member pane
 * rendered "(no recent output)", so {@link PROXIED_RESPONSE_HEADERS} carries neither.
 * The ETag is unaffected either way: it is hashed over the pre-gzip body (`bridge/http-cache.ts`).
 *
 * `X-Crew-Device` is added here rather than on the client because it is a property of the PHONE's
 * request — the operator's device as the lead's own `deviceAuth()` resolved it (§12) — and the sweep
 * that polls a peer's snapshot has no phone behind it. Absent when the lead's device gate is off,
 * matching how the audit field is omitted rather than nulled today.
 *
 * `X-Collie-Lead-Row` is NOT on the list, and must never be: a member trusts a body `row` only with
 * it, so it is the lead's own word. {@link forwardToPeer} adds it after this list is built, and only
 * for a row the lead carried itself (`leadRowCarry`, ADR 0127 point 3).
 */
export function forwardHeaders(req: Request, device?: string | null): Headers {
  const headers = new Headers();
  for (const name of ["if-none-match", "x-collie-seen", "content-type"]) {
    const value = req.headers.get(name);
    if (value !== null) headers.set(name, value);
  }
  if (device !== null && device !== undefined && device !== "") {
    headers.set(DEVICE_HEADER, encodeDeviceHeader(device));
  }
  // No `accept-encoding` here: the dial sets it for every call (gzip, inflated by the runtime).
  return headers;
}

/**
 * Response headers a proxied answer keeps. Everything else is the peer's business, not the phone's.
 *
 * **The peer's `content-encoding` is NOT on this list, because it describes the peer hop and not this
 * one.** By the time a peer's response is in hand the lead holds identity bytes: the dial inflated a
 * gzip answer itself and dropped the member's `content-encoding` and `content-length` (see
 * {@link forwardHeaders}). Copying that header would describe bytes that no longer exist.
 *
 * Compression is not given up, it is **re-decided per hop** (.adr/0023): {@link proxiedResponse}
 * gzips the lead→phone hop itself, as a stream transform over the identity bytes, on the phone's own
 * `accept-encoding` — the same negotiation `bridge/http-cache.ts` makes for a local route, and the
 * same relationship to the ETag (hashed over the identity body, `vary: accept-encoding` declared).
 */
const PROXIED_RESPONSE_HEADERS = [
  "content-type",
  // A member's refusal code (bridge/refusal.ts): kept, so the phone reads the member's own reason.
  // Its author header is NOT copied: the lead sets `x-collie-by: member` itself (`forwardToPeer`).
  REASON_HEADER,
  "etag",
  "cache-control",
  "vary",
  // The picture's version, as plain data (ADR 0090): a file's size and mtime. Without them a member's
  // picture reaches the phone with no key to hold it under, so the phone would never keep it.
  "x-collie-file-size",
  "x-collie-file-mtime",
];

/** Content types worth a transform. Everything else (an image, an upload echo) streams through. */
function compressibleType(contentType: string | null): boolean {
  if (contentType === null) return false;
  const type = contentType.toLowerCase();
  return type.startsWith("application/json") || type.startsWith("text/");
}

/**
 * The peer's `vary` with `accept-encoding` MERGED in, never clobbered — the peer may vary on
 * something of its own, and dropping that would make a cache serve one variant for another.
 */
function varyWithAcceptEncoding(existing: string | null): string {
  if (existing === null) return "accept-encoding";
  const parts = existing.split(",").map((part) => part.trim()).filter((part) => part !== "");
  if (parts.length === 0) return "accept-encoding";
  if (parts.some((part) => part === "*" || part.toLowerCase() === "accept-encoding")) return parts.join(", ");
  return [...parts, "accept-encoding"].join(", ");
}

/**
 * The peer's answer, re-emitted for the phone **unmodified** — status, body bytes and, critically,
 * `etag` (§9.1) — and compressed for this hop when the phone asked for it. A text answer reaches
 * here already masked ({@link maskedAnswer}); the bytes this function sees are the ones it sends.
 *
 * ── COMPRESSION IS HOP-LOCAL, AND IT IS A TRANSFORM ──────────────────────────
 * The peer hop is identity so the lead's headers can describe the lead's bytes ({@link
 * forwardHeaders}). That left the lead→phone hop plain for *forwarded* routes only — ~136 KB per poll
 * where a local pane ships ~6 KB, which on cellular is the difference between usable and not. So the
 * lead compresses this hop itself, on the phone's own `accept-encoding`, via
 * `CompressionStream("gzip")`: the transform never buffers, so a body the lead does not mask is
 * transformed chunk by chunk rather than held whole. The peer's ETag rides through (salted on a masked
 * answer, {@link saltTag}) — it names the identity bytes, exactly as `gzipJsonResponse` intends it on a local route (.adr/0023).
 *
 * `content-length` is absent by construction in both branches: it is not copied, and a transform
 * cannot know it. A copied one would be the peer's pre-decompression length — the same lie as a
 * copied `content-encoding`, in a field the phone trusts even harder.
 *
 * A `304`/`204` carries no body at all, which the platform enforces, so neither can be compressed.
 *
 * `x-crew-*` headers are stripped. They are link-internal (§6) and a browser must never see them.
 */
export function proxiedResponse(res: Response, acceptEncoding: string | null): Response {
  const headers = new Headers();
  for (const name of PROXIED_RESPONSE_HEADERS) {
    const value = res.headers.get(name);
    if (value !== null) headers.set(name, value);
  }
  const body = res.status === 304 || res.status === 204 ? null : res.body;
  if (body === null) return new Response(null, { status: res.status, headers });

  const wantsGzip = acceptEncoding !== null && acceptEncoding.includes("gzip");
  if (!wantsGzip || !compressibleType(res.headers.get("content-type"))) {
    return new Response(body, { status: res.status, headers });
  }
  headers.set("content-encoding", "gzip");
  headers.set("vary", varyWithAcceptEncoding(headers.get("vary")));
  return new Response(body.pipeThrough(new CompressionStream("gzip")), { status: res.status, headers });
}

/** The machine-readable `code` on every refusal this module invents. The phone renders on these. */
export type ForwardErrorCode =
  | "host_unreachable"
  | "host_incompatible"
  | "write_outcome_unknown"
  | "upload_too_large"
  | "route_not_federated"
  | "answer_unmaskable";

/** A refusal the LEAD generated (as opposed to a peer's answer). Always JSON, never a bare 500. */
export function forwardError(
  code: ForwardErrorCode,
  error: string,
  status: number,
  extra: JsonObject = {},
): Response {
  return new Response(JSON.stringify({ ok: false, code, error, ...extra }), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}

/**
 * Whether this member is in a state that refuses a write **before it is attempted** (§10.3).
 *
 * The health here is what the lead's poll last observed (bridge/crew/registry.ts) — so the common
 * case, "the laptop is shut", is answered from knowledge rather than by discovering it mid-write.
 * That is the whole reason the refusal is legible: it names the member and when it was last seen,
 * and nothing was typed anywhere.
 *
 * A read is NOT refused this way. A stale mirror is still worth rendering, and the read has no
 * outcome to be ambiguous about — it either arrives or it does not.
 */
export function refuseWriteBeforeAttempt(state: PeerState): Response | null {
  if (state.health === "reachable") return null;
  if (state.health === "incompatible") {
    // The member's version, when it reported one, so the phone can say which Collie it runs (M102 spec 14).
    const runs = state.version === null ? "" : ` (it runs Collie ${state.version})`;
    const extra: JsonObject = { host: state.memberId, lastSeenAt: state.lastSeenAt };
    if (state.version !== null) extra.memberVersion = state.version;
    return withVersion(
      withRefusal(forwardError("host_incompatible", `host ${state.memberId} speaks a crew protocol this build cannot${runs}: ${state.reason ?? "version mismatch"}`, 503, extra), "lead", "member_incompatible"),
      state.version,
    );
  }
  return withRefusal(forwardError(
    "host_unreachable",
    `host ${state.memberId} is unreachable${state.lastSeenAt === null ? "" : ` (last seen ${new Date(state.lastSeenAt).toISOString()})`}` +
      `${state.reason === null ? "" : `: ${state.reason}`}`,
    503,
    { host: state.memberId, lastSeenAt: state.lastSeenAt },
  ), "lead", "member_unreachable");
}

/** The response with {@link MEMBER_VERSION_HEADER} set when the version is known. */
function withVersion(res: Response, version: string | null | undefined): Response {
  if (version !== null && version !== undefined && version !== "") res.headers.set(MEMBER_VERSION_HEADER, version);
  return res;
}

/**
 * The reason code of a dial that failed (M102 spec 14): what the lead learned, as one code. A time-out
 * is told apart from a broken link, so the record says whether the member was slow or gone.
 */
export function failureReason(failure: PeerFailure): RefusalReason {
  if (failure.state === "incompatible") return "member_incompatible";
  if (failure.state === "unreachable" && failure.attempted === false) return "link_refused";
  if (failure.state === "unreachable" && failure.callerLeft === true) return "caller_left";
  if (failure.state === "unreachable" && failure.timedOut === true) return "link_timeout";
  return "link_lost";
}

/**
 * How a failed call is reported once it HAS been dispatched.
 *
 * ── THE CONSERVATIVE DIRECTION IS THE ONLY SAFE ONE ──────────────────────────
 * For a read, every failure is just "unreachable": nothing happened, and the phone shows a stale
 * mirror.
 *
 * For a write, the question is whether the bytes reached a terminal, and `fetch` cannot answer it.
 * A timeout plainly cannot (the peer may be mid-`send_text` right now), and neither, in truth, can a
 * connection error — the runtime does not tell us whether the request had already been written when
 * the socket died. So anything that went to the transport at all is reported as **outcome unknown**:
 * not a failure, not a success, not retried, and explicitly re-checkable ("re-read the pane"). Only
 * a fault that provably never left this process (`attempted === false` — no crew secret, unusable
 * address) is a hard refusal, and only a *protocol mismatch* is a hard refusal after a round trip,
 * because a peer that answers 409 refused at admission, before its router ever saw the route (§7).
 *
 * Reporting an ambiguous write as failed would be worse than useless: the operator would re-send.
 */
export function classifyWriteFailure(failure: PeerFailure, memberId: string): Response {
  if (failure.state === "incompatible") {
    return forwardError("host_incompatible", `host ${memberId} refused: ${failure.reason}`, 503, { host: memberId });
  }
  // `attempted` lives on `unreachable` alone — the other states both imply a round trip. (A `refused`
  // cannot reach here at all: forwarding dials `proxy`, which passes a status through rather than
  // classifying it, so §14.3's 403 is not a shape this path produces.)
  if (failure.state === "unreachable" && failure.attempted === false) {
    return forwardError("host_unreachable", `host ${memberId} is unreachable: ${failure.reason}`, 503, {
      host: memberId,
    });
  }
  return forwardError(
    "write_outcome_unknown",
    `the action was sent to host ${memberId} but its outcome is unknown (${failure.reason}) — ` +
      `re-read the pane before sending it again; Collie will not retry it`,
    504,
    { host: memberId },
  );
}

/** A failed READ: always plain unreachable — nothing was changed, so nothing is ambiguous. */
export function classifyReadFailure(failure: PeerFailure, memberId: string): Response {
  const code: ForwardErrorCode = failure.state === "incompatible" ? "host_incompatible" : "host_unreachable";
  return forwardError(code, `host ${memberId}: ${failure.reason}`, 503, { host: memberId });
}

/** How many failing (member, pane) reads {@link MemberPaneReads} remembers; the oldest is forgotten first. */
const MAX_FAILING_READS = 256;

/**
 * The lead's log line for a member's pane that it could not read for the phone. A failed forwarded
 * read changed nothing, so the phone only redraws its last mirror; without a line the lead's log
 * said nothing at all (M78 spec 03, crew case 21: a member pane read answered 503). One line per
 * (member, pane) when a read starts failing or fails with another status, none per poll while it
 * keeps failing, and the next answered read clears it.
 */
export class MemberPaneReads {
  private readonly failing = new Map<string, number>();

  constructor(private readonly log: (line: string) => void = (line) => console.log(line)) {}

  /** One forwarded read of `paneId` on `memberId` ended with `status`; `why` says what the lead learned. */
  record(memberId: string, paneId: string, status: number, why: string): void {
    const key = `${memberId}\u0000${paneId}`;
    if (status < 400) {
      this.failing.delete(key);
      return;
    }
    if (this.failing.get(key) === status) return;
    this.failing.delete(key);
    this.failing.set(key, status);
    if (this.failing.size > MAX_FAILING_READS) this.failing.delete(this.failing.keys().next().value!);
    this.log(`[crew] ${memberId}: a read of pane ${paneId} through the lead failed, status ${String(status)} (${why})`);
  }
}

/**
 * The transport, narrowed to what forwarding needs — {@link CrewLead.forward} in production.
 *
 * `budgetMs` is the deadline for THIS dial, and it is present for two shapes of request: a
 * forwarded write, on {@link WRITE_BUDGET_MS} or {@link PANE_WRITE_BUDGET_MS} (§10.1), and a pane's screen read, on
 * {@link PANE_READ_BUDGET_MS}. Absent means "the transport's own default",
 * which for `PeerClient.proxy` is the poll budget plus a cold link's bootstrap credit — i.e. every
 * forwarded read keeps the budget it has always had.
 */
export type ForwardTransport = (
  link: CrewLink,
  route: string,
  params: CrewParams,
  init: CrewRequestInit,
  budgetMs?: number,
) => Promise<PeerOutcome<Response>>;

export interface ForwardDeps {
  readonly link: CrewLink;
  /** The lead's current belief about this member — the refuse-before-attempt input (§10.3). */
  readonly state: PeerState;
  readonly transport: ForwardTransport;
  /**
   * The lead's own record of the forward (§12). Called for writes only, after the outcome is known,
   * with the same `action` the peer will write plus `host`. Never called for a read: a read is not
   * audited locally today and does not become audited by crossing a link.
   */
  readonly audit?: ((entry: ForwardAuditEntry) => void) | undefined;
  /**
   * Called with the lead's receipt time whenever the peer **answered** — success only, whatever
   * status it answered with. A forward that landed is a receipt from that member exactly as a sweep's
   * is, and `CrewRegistry.recordExchange` folds it into `lastSeenAt` so the freshness a phone reads
   * tracks the cadence somebody is actually watching at, not the sweep's idle one.
   *
   * Deliberately NOT called on failure: how a failure is classified is the sweep's and the probe's
   * business (§10.2, §10.4), and this path runs on a different budget. See `recordExchange`'s doc.
   */
  readonly onExchange?: (receivedAt: number) => void;
  /** The operator's device, as the LEAD resolved it — forwarded as `X-Crew-Device` (§12). */
  readonly device?: string | null;
  /**
   * True when the LEAD set `row` on this body itself (`leadRowCarry`, ADR 0127 point 3): the forward
   * then adds `X-Collie-Lead-Row`, the one sign a member trusts that a `row` is its lead's. Absent or
   * false, the header is never sent, whatever the phone's request carried.
   */
  readonly leadRow?: boolean;
  /**
   * The LEAD's own upload cap in bytes (`cfg.maxUploadBytes`), for the §13 pre-check below. Passed
   * in rather than imported because it is no longer a constant — it is this host's setting, and a
   * peer with a different one enforces its own when the bytes arrive.
   */
  readonly maxUploadBytes: number;
  /**
   * The mask for the answers that carry text (§9.1), when the LEAD's `COLLIE_REDACT` is on. Absent
   * means every answer is re-emitted byte for byte, as before the lead masked anything.
   */
  readonly mask?: AnswerMask | undefined;
  /**
   * The Surface reader version this member sent on its last hello, `null` when it sent none (an older
   * build). Absent means the caller does not know, and nothing is refused. A `null` makes the lead refuse
   * a text submit to this member's reply route before any peer call ({@link REPLY_OLD_MEMBER_TEXT}).
   */
  readonly surfaceVersion?: number | null | undefined;
  /**
   * The client token whose request this is, when the lead's rights table let a client through (M109 spec
   * 04b). A WRITE then takes the client path ({@link CLIENT_ROUTE_PREFIX}) with the client's label. A read
   * takes the plain path, as before. Absent for a paired device and for the lead's own calls.
   */
  readonly client?: ClientRecord | null | undefined;
  /** Whether this member announced the client path in its last hello. Absent or false refuses a client's write. */
  readonly clientForward?: boolean | undefined;
  /** Whether this member announced client path version 2, a program's message (M109 spec 04). Absent or false refuses one. */
  readonly clientMessage?: boolean | undefined;
  /**
   * The `place` grammar this member announced in its last hello (M110), `null` when it announced none (an
   * older build). Absent means the caller does not know, which reads as `null`: a launch with `place` is
   * refused before the dial ({@link placeRefusal}). A launch with no `place` is never asked about it.
   */
  readonly launchPlace?: number | null | undefined;
  /**
   * The order route's number this member announced in its last hello (ADR 0202), `null` when it announced none
   * (an older build). Absent means the caller does not know, which reads as `null`: a move is refused before
   * the dial with `409 order.member_too_old`.
   */
  readonly order?: number | null | undefined;
  /**
   * The relation contract's number this member announced in its last hello (ADR 0204, ADR 0205), `null` when it
   * announced none (an older build). Absent means the caller does not know, which reads as `null`: a person's
   * parent choice is refused before the dial with `409 relation.member_too_old` unless it is 2 or more.
   */
  readonly paneRelation?: number | null | undefined;
  /**
   * What this member said its multiplexer can do, for the session the request names (M110), `null` when it
   * said nothing. Read FAIL CLOSED for a split: only a `splitPane` that is exactly `true` lets one through,
   * so a block from a build that predates the capability refuses it.
   */
  readonly memberMux?: MuxConfig | null | undefined;
  /**
   * Whether this member's CURRENT link has answered a hello (M110 round 2), so the lead knows what it announced.
   * `false` makes a launch with `place` answer the lead's "try again" refusal (`host_unreachable`), never
   * `launch.member_too_old`: no answer yet is not an old member. Absent means the caller does not know, and the
   * announced grammar is read as it stands.
   */
  readonly helloAnswered?: boolean | undefined;
  /** Where a pane read that fails is logged ({@link MemberPaneReads}). Absent, nothing is logged. */
  readonly paneReads?: MemberPaneReads | undefined;
  /**
   * The lead's log, for an answer its own bounds cut off after the phone already had the status (a
   * streamed body past its cap or silent past its idle limit). Absent, `console.log`.
   */
  readonly log?: ((line: string) => void) | undefined;
}

/**
 * A member's text answer, masked for the phone. Only a `2xx` with a body is read: a `304` has no
 * body, and an error body (`404 unknown-path`, `502 transcript read failed`) carries no session text
 * on either side, so it streams on as itself.
 *
 * ── FAIL CLOSED ──────────────────────────────────────────────────────────────
 * A body that is not the answer it should be (not JSON, or not the shape the route answers with) is
 * never passed on raw: it is a `502 answer_unmaskable` naming the member. Raw would be the one way a
 * member's key reached the phone through a lead that masks, and a failed read is a state the phone
 * already draws (the last mirror stays, Chat says it could not load). A body the transport lost
 * mid-read is a failed read like any other, `host_unreachable`.
 *
 * ── HEADERS ─────────────────────────────────────────────────────────────────
 * The member's ETag rides on, salted with the mask's version ({@link saltTag}). The mask is a function
 * of the member's bytes and that version alone, so the salted tag still names exactly one body the
 * phone can hold, and the member keeps answering the phone's `If-None-Match` with its own `304`. A tag
 * the lead hashed over the masked body would be one the member never recognises, and every Chat and
 * mirror poll would then cost a full body. No
 * `content-length` is copied ({@link proxiedResponse}), so the new body is framed by its own length.
 */
/**
 * `res` with its body watched: a body the lead's bounds cut off mid-stream (guarded-body.ts) calls `onCut`
 * with the reason, so the audit line says the phone's `200` broke off, and the error goes on to the phone.
 */
function watchedBody(res: Response, onCut: (why: string) => void): Response {
  if (res.body === null || res.body.locked) return res;
  const reader = res.body.getReader();
  const body = new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        try {
          const next = await reader.read();
          if (next.done) controller.close();
          else controller.enqueue(next.value);
        } catch (err) {
          onCut(err instanceof BodyRefused ? err.message : "the answer broke off");
          controller.error(err);
        }
      },
      cancel: (reason) => reader.cancel(reason),
    },
    { highWaterMark: 0 },
  );
  return new Response(body, { status: res.status, statusText: res.statusText, headers: res.headers });
}

// ── ONE LARGE MASKED READ AT A TIME (round 16) ──────────────────────────────────────────────────
// Masking a 32 MB answer peaks at about 390 MB (the parse is about 12 times the text). The mask itself
// is synchronous, so two masks never overlap; what piles up is the reads, each holding its text. So a
// masked answer that passes LARGE_MASKED_BYTES takes the lead's one large-read slot before it reads on,
// and keeps it until its mask is done. Ordinary answers (a screen, a diff, a file, most History pages)
// stay below it and never wait. A read that waits does so inside its own deadline and the phone's signal.

/** The size past which a masked answer needs the large-read slot: 4 MB, at most about 50 MB at its mask. */
export const LARGE_MASKED_BYTES = 4 * 1024 * 1024;
let largeReadTail: Promise<void> = Promise.resolve();

/** Wait for the large-read slot. Its release, or null when `wait` ended first (the slot is then given on). */
async function largeReadSlot(wait: AbortSignal): Promise<(() => void) | null> {
  const ahead = largeReadTail;
  const { promise, resolve: free } = Promise.withResolvers<void>();
  largeReadTail = promise;
  // Never before the read ahead is done, so a waiter that gives up never lets two large reads overlap.
  const release = () => void ahead.then(free);
  const gaveUp = new Promise<false>((resolve) => {
    if (wait.aborted) resolve(false);
    wait.addEventListener("abort", () => resolve(false), { once: true });
  });
  if (await Promise.race([ahead.then(() => true), gaveUp])) return release;
  release();
  return null;
}

async function maskedAnswer(res: Response, answer: TextAnswer, mask: AnswerMask, memberId: string, wait: AbortSignal): Promise<Response> {
  if (res.status < 200 || res.status >= 300 || res.status === 204 || res.body === null) return res;
  let release: (() => void) | null = null;
  try {
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let raw = "";
    let seen = 0;
    for (let next = await reader.read(); !next.done; next = await reader.read()) {
      seen += next.value.length;
      raw += decoder.decode(next.value, { stream: true });
      if (release !== null || seen <= LARGE_MASKED_BYTES) continue;
      release = await largeReadSlot(wait);
      if (release === null) {
        await reader.cancel("the lead was reading another large answer").catch(() => undefined);
        return forwardError("host_unreachable", `host ${memberId}: the answer did not end in time`, 503, { host: memberId });
      }
    }
    raw += decoder.decode();
    return maskedResponse(res, answer, mask, memberId, raw);
  } catch (err) {
    return forwardError("host_unreachable", `host ${memberId}: the answer broke off (${String(err)})`, 503, {
      host: memberId,
    });
  } finally {
    release?.();
  }
}

function maskedResponse(res: Response, answer: TextAnswer, mask: AnswerMask, memberId: string, raw: string): Response {
  // The mask parses the answer, and a parse costs about 90 bytes per value: a body of tiny values is
  // refused before it, as one the mask could not read.
  const masked = mask(answer, raw);
  if (masked === null) {
    return forwardError(
      "answer_unmaskable",
      `host ${memberId} sent an answer this collie could not read to mask its secrets, so it was not passed on`,
      502,
      { host: memberId },
    );
  }
  return new Response(masked, { status: res.status, headers: res.headers });
}

/**
 * ── A MASKED ANSWER'S TAG NAMES THE MASK AS WELL AS THE BODY ─────────────────────────────────
 * The member's ETag rides on ({@link maskedAnswer}), but the body the phone holds under it is the
 * member's bytes AFTER this lead's mask. A tag of the member's alone would let a `304` keep a copy
 * masked by an older pattern list, or not masked at all (a copy a 1.17 lead passed on raw), for as
 * long as the member's text stays the same. So the lead salts the tag with {@link MASK_VERSION} on
 * the way out, and on the way in passes the member only a tag carrying the CURRENT salt, unsalted.
 * Any other tag is dropped, the member answers in full, and the lead masks that.
 */
const MASK_SALT = `~m${MASK_VERSION}`;

/** `"abc"` → `"abc~m1"`, `W/"abc"` → `W/"abc~m1"`. A value that is not a quoted tag stays as it is. */
export function saltTag(etag: string): string {
  return etag.endsWith('"') && etag.length >= 2 ? `${etag.slice(0, -1)}${MASK_SALT}"` : etag;
}

/**
 * The phone's `If-None-Match`, as the member may see it: only the tags this lead salted under the
 * current {@link MASK_VERSION}, unsalted. `null` when none is left, and the header is then not sent.
 */
export function unsaltIfNoneMatch(value: string): string | null {
  const suffix = `${MASK_SALT}"`;
  const kept = value
    .split(",")
    .map((tag) => tag.trim())
    .filter((tag) => tag.endsWith(suffix))
    .map((tag) => `${tag.slice(0, -suffix.length)}"`);
  return kept.length === 0 ? null : kept.join(", ");
}

/** The answer with its tag salted. A `304` carries the tag too, and is salted the same way. */
function withSaltedTag(res: Response): Response {
  const etag = res.headers.get("etag");
  if (etag === null) return res;
  const headers = new Headers(res.headers);
  headers.set("etag", saltTag(etag));
  return new Response(res.status === 304 || res.status === 204 ? null : res.body, { status: res.status, headers });
}

/**
 * What a text reply to a member that sent no Surface reader version answers (M56). That member is an
 * older build: it would type the text blind and answer a bare `ok`, with no check of the screen.
 */
export const REPLY_OLD_MEMBER_TEXT = "that machine runs an older Collie and cannot take checked text from this phone; update it, or use the keys";

/**
 * The sentence the phone shows under its "refused" note for that same refusal (see
 * {@link oldMemberRefusal}), in the voice of the Send Protocol's own detail lines.
 */
export const SEND_OLD_MEMBER_DETAIL = "This machine runs an older Collie and cannot take a send from the phone yet. Update it from the Crew page.";

/** {@link SEND_OLD_MEMBER_DETAIL} for a member whose version the lead knows (M102 spec 14 decision 4). */
export function sendOldMemberDetail(version: string | null | undefined): string {
  if (version === null || version === undefined || version === "") return SEND_OLD_MEMBER_DETAIL;
  return `This machine runs Collie ${version}, which cannot take a send from the phone yet. Update it from the Crew page.`;
}

/**
 * The lead's answer to a text submit for a member with no Surface reader: the reply route's old
 * refusal for an old reader, and beside it, under `send`, a Send Protocol answer the phone reads (an
 * outcome of `refused`, nothing typed, and {@link SEND_OLD_MEMBER_DETAIL}). Before 2026-10-17 it
 * carried no `send`, and the phone said "a body this phone cannot read". No receipt is stored: the
 * request never left the lead, and the phone's request id stays the phone's.
 */
function oldMemberRefusal(requestId: string | null, version: string | null | undefined): Response {
  const receipt: JsonObject = { outcome: "refused" };
  if (requestId !== null) receipt.requestId = requestId;
  const send: JsonObject = { receipt, offers: ["keys"], detail: sendOldMemberDetail(version) };
  const refusal: JsonObject = { ok: false, textDelivered: false, ...apiError("reply.send_failed", { reason: REPLY_OLD_MEMBER_TEXT }), send };
  if (version !== null && version !== undefined && version !== "") refusal.memberVersion = version;
  const res = new Response(JSON.stringify(refusal), {
    status: 200,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
  return withVersion(withRefusal(res, "lead", "member_old"), version);
}

/**
 * The request id a text submit names, or null. Read from a clone like {@link isTextSubmit}.
 */
async function textSubmitId(req: Request): Promise<string | null> {
  try {
    const body: JsonValue = await req.clone().json();
    if (typeof body !== "object" || body === null || Array.isArray(body)) return null;
    return typeof body.id === "string" ? body.id : null;
  } catch {
    return null;
  }
}

/**
 * The pane an ask answer names in its body (`pane`), for the lead's own audit line, or undefined. Read
 * from a clone like {@link textSubmitId}, so the original still streams to the member.
 */
async function askPaneOf(req: Request): Promise<string | undefined> {
  // An answer is a few hundred bytes. A body that says or turns out to be past the cap is not parsed
  // here: it still streams on whole, and the member's own parse refuses it, so the lead never holds
  // more than the cap of it.
  if (Number(req.headers.get("content-length") ?? 0) > ASK_BODY_READ_MAX) return undefined;
  const reader = req.clone().body?.getReader();
  if (reader === undefined) return undefined;
  try {
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > ASK_BODY_READ_MAX) return undefined;
      chunks.push(value);
    }
    const body: JsonValue = JSON.parse(new TextDecoder().decode(Buffer.concat(chunks)));
    if (typeof body !== "object" || body === null || Array.isArray(body)) return undefined;
    return typeof body.pane === "string" && body.pane !== "" && body.pane.length <= 256 ? body.pane : undefined;
  } catch {
    return undefined;
  } finally {
    void reader.cancel().catch(() => undefined);
  }
}

/**
 * The ask route's own answer for a forwarded ask answer whose outcome the link cannot tell (§10.3): it
 * went to the member and no reply came back, so it may have reached the hook. The phone reads
 * `receipt.outcome: "unknown"` exactly as it reads the member's own unknown, in its own words, and it
 * does not retry; neither does the lead. A 200 like every answer of the ask route, never a link error.
 */
export function askUnknownAnswer(route: string, why?: RefusalReason): Response {
  const receipt: JsonObject = { askId: route.slice("ask/".length), outcome: "unknown", reason: "no_evidence" };
  const res = new Response(JSON.stringify({ receipt }), {
    status: 200,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
  // The receipt keeps the ask route's own reason, which the phone reads; the link's code rides beside it.
  return why === undefined ? res : withRefusal(res, "lead", why);
}

/**
 * Whether this request is a text submit to a pane's reply route: `POST pane/:id/reply` with a body of
 * `submit: true` (or no `submit`, which means true) and non-empty text. The body is read from a clone,
 * so the original still streams to the member. A body that is not JSON is not a text submit here, and
 * is left to the member to refuse.
 */
async function isTextSubmit(req: Request, route: string): Promise<boolean> {
  if (req.method !== "POST" || !/^pane\/[^/]+\/reply$/.test(route)) return false;
  try {
    const body: JsonValue = await req.clone().json();
    if (typeof body !== "object" || body === null || Array.isArray(body)) return false;
    const { text, submit } = body;
    return typeof text === "string" && text !== "" && (submit === undefined || submit === true);
  } catch {
    return false;
  }
}

/** One launch the lead refuses for its `place` before the dial: the answer, and the audit line's words. */
interface PlaceRefusal {
  readonly response: Response;
  readonly outcome: "refused" | "old_member";
  readonly reason: RefusalReason;
}

/** One of the lead's refusals of a `place`, with the status {@link launchStatus} gives its code. */
function placeAnswer(code: "launch.bad_place" | "launch.member_too_old" | "launch.place_unsupported", detail: ApiErrorDetail): Response {
  return new Response(JSON.stringify({ ok: false, ...apiError(code, detail) }), {
    status: launchStatus(code),
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}

/**
 * The lead's verdict on a forwarded launch's `place` (M110), or `null` to forward it. In this order, the same
 * order the member checks in, a fact about the request before a fact about the machine, and a fact about the
 * machine before a fact about the moment: the body, read with the member's own parser (`launch.bad_place`);
 * the `requestId` a start with `place` must name (`launch.bad_place`, `no_request_id`); a member whose current
 * link has not answered a hello yet, which the lead cannot speak for (the lead's own "try again" refusal,
 * `host_unreachable`, never "too old"); the member's grammar, at least as new as the parsed placement needs
 * (`launch.member_too_old`, `{ needs, has }`, no machine name); for a pane, `splitPane` in the member's block
 * (`launch.place_unsupported`, `no_capability`). The anchor is the member's to check. Every status comes from
 * {@link launchStatus}, the table the member's route reads too. A body with no `place` is never refused here,
 * so the phone's `paneId` reaches every member exactly as before. A body that is not JSON is the member's.
 */
async function placeRefusal(req: Request, deps: ForwardDeps): Promise<PlaceRefusal | null> {
  let body: JsonValue;
  try {
    body = await req.clone().json();
  } catch {
    return null;
  }
  if (typeof body !== "object" || body === null || Array.isArray(body) || !Object.hasOwn(body, "place")) return null;
  const parsed = parsePlacement(body);
  if (!parsed.ok) return { response: placeAnswer("launch.bad_place", { problem: parsed.problem }), outcome: "refused", reason: "bad_body" };
  if (body.requestId === undefined) {
    return { response: placeAnswer("launch.bad_place", { problem: "no_request_id" }), outcome: "refused", reason: "bad_body" };
  }
  if (deps.helloAnswered === false) {
    const response = forwardError("host_unreachable", `host ${deps.link.memberId} has not answered the lead yet; try again in a moment`, 503, { host: deps.link.memberId });
    return { response, outcome: "refused", reason: "member_unreachable" };
  }
  const needs = placeVersionNeeded(parsed.placement);
  const has = deps.launchPlace ?? 0;
  if (has < needs) {
    return { response: withVersion(placeAnswer("launch.member_too_old", { needs, has }), deps.state.version), outcome: "old_member", reason: "member_old" };
  }
  // With no `session` parameter the block read is the member's primary, the same session the member itself
  // resolves for the launch; with one, that session's card (CrewLead.memberMuxOf). Read fail closed.
  if (parsed.placement.kind === "pane" && deps.memberMux?.capabilities.splitPane !== true) {
    return { response: placeAnswer("launch.place_unsupported", { reason: "no_capability", capability: "splitPane" }), outcome: "refused", reason: "no_capability" };
  }
  return null;
}

/**
 * Forward one session-scoped request to the peer that owns it, and answer the phone.
 *
 * Never throws: a peer being down is a rendered state, never a 500 (milestone constraint), and this
 * function is called from inside the request path of the lead's only front door.
 */
export async function forwardToPeer(req: Request, url: URL, deps: ForwardDeps): Promise<Response> {
  const route = crewRouteFor(url.pathname, req.method);
  if (route === null) {
    // Not a federated route. Reached only if a caller wires a route into the host gate without
    // adding it to §5's table — a bug, answered legibly rather than by forwarding something the
    // peer surface does not expose.
    return forwardError("route_not_federated", `route ${url.pathname} is not available across a crew link`, 501, {
      host: deps.link.memberId,
    });
  }

  const kind = forwardKind(route, req.method);
  if (kind === "write") {
    const refusal = refuseWriteBeforeAttempt(deps.state);
    if (refusal !== null) {
      // The lead writes its own line for a write it refused before the dial, as for every forward it
      // refuses: the phone shows the refusal's words, and the audit says why no forward followed the
      // tap. Without it a tap refused here left no trace on either machine (2026-11-16).
      const action = forwardAuditAction(route, req.method);
      if (action !== null && deps.audit !== undefined) {
        const entry: ForwardAuditEntry = {
          action,
          host: deps.link.memberId,
          outcome: deps.state.health === "incompatible" ? "incompatible" : "refused",
          reason: deps.state.health === "incompatible" ? "member_incompatible" : "member_unreachable",
          by: "lead",
        };
        const paneId = forwardPaneId(route) ?? (ASK_ROUTE.test(route) ? await askPaneOf(req) : undefined);
        const session = url.searchParams.get("session");
        if (paneId !== undefined) entry.paneId = paneId;
        if (session !== null) entry.session = session;
        deps.audit(entry);
      }
      return refusal;
    }
  }

  // A launch with `place` (M110) is judged here, before any dial and before the client path's own gate, so
  // the phone's path and the owner's path give the same answer: a body this lead cannot read is 400, a
  // member that cannot read it is 409, a member whose multiplexer cannot split is 409. The member checks
  // again on arrival, and its own refusals pass back as they are.
  if (route === "launch" && req.method === "POST") {
    const refused = await placeRefusal(req, deps);
    if (refused !== null) {
      deps.audit?.({ action: "launch", host: deps.link.memberId, outcome: refused.outcome, reason: refused.reason, by: "lead" });
      return withRefusal(refused.response, "lead", refused.reason);
    }
  }

  // A move (ADR 0202) to a member that has not announced the order route is refused here, before any dial. A
  // member whose current link has not answered a hello yet is "try again", never "too old".
  if (route === "order" && req.method === "POST") {
    if (deps.helloAnswered === false) {
      return forwardError("host_unreachable", `host ${deps.link.memberId} has not answered the lead yet; try again in a moment`, 503, { host: deps.link.memberId });
    }
    if ((deps.order ?? null) === null) {
      deps.audit?.({ action: "order.move", host: deps.link.memberId, outcome: "old_member", reason: "member_old", by: "lead" });
      const { error } = apiError("order.member_too_old");
      const refused = new Response(JSON.stringify({ ok: false, code: "order.member_too_old", error }), { status: ORDER_STATUS["order.member_too_old"], headers: { "content-type": "application/json" } });
      return withVersion(withRefusal(refused, "lead", "member_old"), deps.state.version);
    }
  }

  // A person's parent choice (ADR 0205) to a member below `paneRelation: 2` is refused here, before any dial, as a
  // move is. A member whose current link has not answered a hello yet is "try again", never "too old".
  if (PARENT_ROUTE.test(route) && req.method === "POST") {
    if (deps.helloAnswered === false) {
      return forwardError("host_unreachable", `host ${deps.link.memberId} has not answered the lead yet; try again in a moment`, 503, { host: deps.link.memberId });
    }
    if ((deps.paneRelation ?? 0) < PANE_RELATION_PERSON) {
      const entry: ForwardAuditEntry = { action: "pane.parent", host: deps.link.memberId, outcome: "old_member", reason: "member_old", by: "lead" };
      const paneId = forwardPaneId(route);
      const session = url.searchParams.get("session");
      if (paneId !== undefined) entry.paneId = paneId;
      if (session !== null) entry.session = session;
      deps.audit?.(entry);
      const { status, error } = RELATION_REFUSALS["relation.member_too_old"];
      const refused = new Response(JSON.stringify({ ok: false, code: "relation.member_too_old", error }), { status, headers: { "content-type": "application/json" } });
      return withVersion(withRefusal(refused, "lead", "member_old"), deps.state.version);
    }
  }

  // A client token's write to a member that has not announced the client path (M109 spec 04b) is refused
  // here, before any dial: one clear answer, nothing acted, and the lead's own line says why.
  const lent = kind === "write" ? (deps.client ?? null) : null;
  // A program's message (M109 spec 04) goes only on the client path, only for a client that is no owner, and only
  // to a member at version 2: anything else is refused before any dial.
  if (CLIENT_MESSAGE_CREW_ROUTE.test(route)) {
    if (lent === null || lent.kind === "owner") return forwardError("route_not_federated", `route ${url.pathname} is only a program's message`, 403, { host: deps.link.memberId });
    if (deps.clientMessage !== true) {
      const entry: ForwardAuditEntry = { action: "client.message", host: deps.link.memberId, outcome: "old_member", reason: "member_old", by: "lead" };
      const paneId = forwardPaneId(route);
      if (paneId !== undefined) entry.paneId = paneId;
      deps.audit?.(entry);
      return new Response(JSON.stringify({ ok: false, code: "send.member_too_old", error: "member_too_old" }), { status: 409, headers: { "content-type": "application/json" } });
    }
  }
  if (lent !== null && deps.clientForward !== true) {
    const action = forwardAuditAction(route, req.method);
    if (action !== null && deps.audit !== undefined) {
      const entry: ForwardAuditEntry = { action, host: deps.link.memberId, outcome: "old_member", reason: "member_old", by: "lead" };
      const paneId = forwardPaneId(route) ?? (ASK_ROUTE.test(route) ? await askPaneOf(req) : undefined);
      const session = url.searchParams.get("session");
      if (paneId !== undefined) entry.paneId = paneId;
      if (session !== null) entry.session = session;
      deps.audit(entry);
    }
    return withVersion(withRefusal(ownerRefusal("owner.member_too_old"), "lead", "member_old"), deps.state.version);
  }

  // A text reply to a member with no Surface reader (an older build) is refused here, before any dial:
  // that member types blind and answers a bare `ok`. The phone locks its own field for such a member, so
  // this guards the callers that are not that phone. Keys and `submit: false` text go on as they were.
  // The lead writes its own line for it, like every forward it refuses: one `reply` row naming the
  // member, `forwarded: "old_member"`, so the audit says why no forward followed the tap.
  if (deps.surfaceVersion === null && (await isTextSubmit(req, route))) {
    if (deps.audit !== undefined) {
      const entry: ForwardAuditEntry = { action: "reply", host: deps.link.memberId, outcome: "old_member", reason: "member_old", by: "lead" };
      const paneId = forwardPaneId(route);
      const session = url.searchParams.get("session");
      if (paneId !== undefined) entry.paneId = paneId;
      if (session !== null) entry.session = session;
      deps.audit(entry);
    }
    return oldMemberRefusal(await textSubmitId(req), deps.state.version);
  }

  // An ask answer names its pane in the body, not the route: read here, before the body streams on.
  const askPane = ASK_ROUTE.test(route) ? await askPaneOf(req) : undefined;

  // §13: the size bound is enforced BEFORE forwarding as well as by the peer. A phone on cellular
  // must not spend its uplink twice — once to the lead, once to a peer that was always going to
  // reject it — and the lead must not become a place where 10 MB of someone else's image is buffered.
  //
  // The number is the LEAD's own `COLLIE_MAX_UPLOAD_MB`, because the lead is the only host in this
  // decision. The peer re-checks against ITS number when the bytes land, and the peer's answer is
  // the one that counts — this pre-check can only ever refuse early, never permit. Two members on
  // two different numbers is therefore legal and merely confusing; keep a crew on one.
  if (route.endsWith("/upload") && uploadTooLarge(req.headers.get("content-length"), deps.maxUploadBytes)) {
    return forwardError(
      "upload_too_large",
      `file too large (max ${Math.round(deps.maxUploadBytes / (1024 * 1024))} MB)`,
      413,
      { host: deps.link.memberId, limit: deps.maxUploadBytes + MAX_UPLOAD_OVERHEAD },
    );
  }

  // `duplex` is required by the Fetch spec for a stream body; the DOM lib's `RequestInit` predates
  // it, so the streaming half of this init is typed here rather than asserted at the assignment.
  const headers = forwardHeaders(req, deps.device);
  // The lead's own mark on a row it carried (ADR 0127 point 3). ADDED after the allowlist, like
  // `X-Crew-Device`, and never copied: `forwardHeaders` does not pass a phone's `X-Collie-Lead-Row`.
  if (deps.leadRow === true) headers.set(LEAD_ROW_HEADER, LEAD_ROW_MARK);
  // The client the lead's rights table let write (M109 spec 04b), named on the client path only. Added after
  // the allowlist like the two marks above, so a phone's own header of this name never crosses.
  if (lent !== null) headers.set(LEAD_CLIENT_HEADER, encodeLeadClient(lent));
  // Text the phone will show is masked here, whatever the member's version (§9.1). Every other answer
  // is not read at all. A masked answer's tag carries the mask's version, both ways ({@link saltTag}).
  const answer = deps.mask === undefined ? null : textAnswerOf(route);
  if (answer !== null) {
    const tags = headers.get("if-none-match");
    const kept = tags === null ? null : unsaltIfNoneMatch(tags);
    if (kept === null) headers.delete("if-none-match");
    else headers.set("if-none-match", kept);
  }
  // The phone's own signal rides the dial: when the phone goes away, the member's read is aborted and its
  // stream cancelled (review round 9). A write the member may have received still answers the phone
  // `write_outcome_unknown`, the answer for any dial that ends before the member's headers.
  const budget = budgetOf(kind, route);
  // A large masked read waits its turn no later than its own whole deadline (`maskedAnswer`).
  const maskWaitEnds = performance.now() + wholeDeadlineMs(budget);
  const init: CrewRequestInit & { duplex?: "half" } = { method: req.method, headers, signal: req.signal };
  if (!streamsToPhone(route)) init.bodyDeadlineMs = wholeDeadlineMs(budget);
  // The body is STREAMED, not buffered: an upload is up to 10 MB of multipart and the lead never
  // stores a copy of it (§13). Assigned, never conditionally spread: a bodyless method must carry
  // NEITHER key.
  if (req.body !== null && req.method !== "GET" && req.method !== "HEAD") {
    init.body = req.body;
    init.duplex = "half";
  }

  // ── A WRITE IS NOT A POLL ────────────────────────────────────────────────────
  // A read rides the sweep's budget (§10.1): it asks a peer for bytes it already holds, and a slow
  // one must not stall the lead's own snapshot. A write asks the peer to DO something — a launch
  // spawns a process and has a multiplexer build a tab — and 1200 ms of that is a coin flip. Measured
  // on a zellij member in the VM lab, 2026-09-08: roughly two launches in three straddled the poll
  // budget and came back `write_outcome_unknown` over a tab that existed. So a write carries
  // WRITE_BUDGET_MS, on this operator's own request path, and spends none of the sweep's accounting.
  const outcome = await deps.transport(
    deps.link,
    lent === null ? route : `${CLIENT_ROUTE_PREFIX}${route}`,
    forwardParams(url),
    init,
    budget,
  );
  const action = forwardAuditAction(route, req.method);
  const paneId = forwardPaneId(route) ?? askPane;
  const session = url.searchParams.get("session");
  const record = (result: string, refusal?: { readonly reason: RefusalReason; readonly by: "lead" | "member" }): void => {
    if (action === null || deps.audit === undefined) return;
    // Assigned, never conditionally spread: an absent pane/session must leave the key off the entry
    // rather than record it as `undefined`.
    const entry: ForwardAuditEntry = { action, host: deps.link.memberId, outcome: result };
    if (paneId !== undefined) entry.paneId = paneId;
    if (session !== null) entry.session = session;
    if (refusal !== undefined) {
      entry.reason = refusal.reason;
      entry.by = refusal.by;
    }
    deps.audit(entry);
  };

  if (!outcome.ok) {
    const response = kind === "write"
      ? classifyWriteFailure(outcome, deps.link.memberId)
      : classifyReadFailure(outcome, deps.link.memberId);
    // The lead's log records that it forwarded and what it learned — including "unknown", which is
    // the single most important line in this file to be able to find afterwards.
    const learned =
      outcome.state === "incompatible"
        ? "incompatible"
        : outcome.state === "unreachable" && outcome.attempted === false
          ? "refused"
          : "unknown";
    // One code for what the lead learned (M102 spec 14): a time-out is no longer the bare `unknown`.
    const why = failureReason(outcome);
    record(learned, { reason: why, by: "lead" });
    // An ask answer that may have landed comes back in the ask route's own shape, which the phone reads.
    if (kind === "write" && learned === "unknown" && ASK_ROUTE.test(route)) return askUnknownAnswer(route, why);
    if (kind === "read" && paneId !== undefined) deps.paneReads?.record(deps.link.memberId, paneId, response.status, `${outcome.state}: ${outcome.reason}`);
    return withRefusal(response, "lead", why);
  }

  // The peer answered. That is a receipt, and it is stamped before the body has been streamed on:
  // `receivedAt` is when the response landed on this lead, not when the phone finished reading it.
  deps.onExchange?.(outcome.receivedAt);
  // A member that refused says why in its own header (bridge/refusal.ts): the lead's line names it and the member.
  const memberReason = outcome.value.headers.get(REASON_HEADER);
  const memberRefusal = memberReason !== null && isRefusalReason(memberReason) ? { reason: memberReason, by: "member" as const } : undefined;
  record(`http ${outcome.value.status}`, memberRefusal);
  if (kind === "read" && paneId !== undefined) deps.paneReads?.record(deps.link.memberId, paneId, outcome.value.status, "the member answered it");
  // A streamed answer the lead's bounds cut off later gets a second audit line that says so (V3).
  const status = outcome.value.status;
  const answered =
    answer === null || deps.mask === undefined
      ? watchedBody(outcome.value, (why) => {
          const log = deps.log ?? ((line: string) => console.log(line));
          // The phone left first: its signal aborted the dial, so the cut is the phone's doing, not the
          // link's. Its own words, in the audit line and the log.
          if (req.signal.aborted) {
            record(`http ${String(status)}, caller left`, { reason: "caller_left", by: "lead" });
            log(`[crew] ${deps.link.memberId}: the phone left before the answer to ${route} ended (http ${String(status)})`);
            return;
          }
          // The phone already has the status and the headers; its read now ends in an error. Both lines
          // say so: the audit line of an audited route, and the lead's log for every route.
          record(`http ${String(status)}, body cut: ${why}`, memberRefusal);
          log(`[crew] ${deps.link.memberId}: the answer to ${route} broke off after http ${String(status)}: ${why}`);
        })
      : withSaltedTag(await maskedAnswer(outcome.value, answer, deps.mask, deps.link.memberId, AbortSignal.any([req.signal, AbortSignal.timeout(Math.max(0, maskWaitEnds - performance.now()))])));
  // The phone's own `accept-encoding`, never the member hop's, which the dial set and inflated itself.
  // Compression is decided once per hop (ADR 0144 rule 10, ADR 0161).
  const proxied = proxiedResponse(answered, req.headers.get("accept-encoding"));
  // The member's refusal, marked as the member's; a refused write also names the member's version.
  if (memberRefusal !== undefined) proxied.headers.set(REFUSED_BY_HEADER, "member");
  // A header that names no known code is not passed on: the phone reads only the list's codes.
  else proxied.headers.delete(REASON_HEADER);
  if (kind === "write" && outcome.value.status >= 400) withVersion(proxied, deps.state.version);
  return proxied;
}

