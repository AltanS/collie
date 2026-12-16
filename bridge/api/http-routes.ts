// THE RIGHTS TABLE OF THE HTTP PORT (M109 spec 01). One row per route family of bridge/server.ts, each
// with the level a CLIENT token needs (bridge/client-tokens.ts), or `device`: a paired device only.
//
// DENY BY DEFAULT. `apiFrontGate` (bridge/server.ts) looks a client's request up here before any route
// matches and before any `?host=` forward: no row, a `device` row, or a level the token does not hold
// ({@link holds}) is a refusal. A paired device and the local key never read this table; they keep their
// own gates (`guard`, LOCAL_KEY_ROUTES). http-routes.test.ts reads every `/api/` path off server.ts and
// fails when one has no row here, so a route added later is declared before it ships, and the client rows
// are held to exactly the local key's routes and the local door's read rows (the spec's reach for a
// client in this build: no new operation is exposed), plus three named additions: `GET /api/events` (spec 02),
// whose events hold ids and states and no text (bridge/api/event-wire.ts), `/api/mcp` (spec 03), the MCP
// endpoint, whose tools read what these rows read and check the token's level again (bridge/api/mcp-tools.ts),
// and `GET /api/tricks/parts`, the parts of tricks at `read`, an allow list of the phone's own read
// (bridge/tricks/read.ts).
//
// `see` is lists and states, never the text of a screen or a message: where a route's body holds such
// text, `view: "local"` makes a `see` client get the local key's view of it (bridge/local-key.ts), and a
// `read` client the full body. `view: "local-always"` gives every client the view; on the tricks list that
// view also leaves out the error line, program text at every level (bridge/local-key.ts `clientTricksView`).
//
// THE OWNER'S CLIENT (M109 spec 04a, amended by #938). A token of kind `owner` (`collie token mint --owner`) is the person's
// own client: it reaches every client row at `read`, and the rows marked `owner: true` below, which stay
// `device` for every other client. Exactly those: the local door's write rows (a send, its cancel, a reply,
// keys, a durable send, an answer), the start (launchers, folders, launch), the close and the stop, order,
// seen, parent, the pane's Files reads, the Changes views (pane and space), pane uploads, and the pane's
// composer command list. Deny by default for it too: a row with no mark is refused to an owner token, also a
// `send` or `control` row a client of that level may reach later. They sit BEFORE the `device` families,
// because the first row that matches decides.
//
// THE `send` ROWS (M109 spec 04, builds 1 and 2). A token at level `send` is a `read` token plus a program's
// message to one agent session (`message.send`), its own mailbox (`message.inbox`), and its own asks on the
// person's phone (`ask.post`, `ask.status`, `ask.withdraw`). No `send` row answers anything. They sit BEFORE
// the `device` families too, and a `read` or `see` token does not hold them. An owner token does not reach them
// either (it writes as the person, not as a program; `ownerMay` holds only `read` and the `owner` rows). The
// family `/api/client/*` is a client's own: no paired device has a route there.
//
// THE `control` ROWS (M109 spec 05, build 1, experimental). A token at level `control` is a `send` token plus the
// operator's launcher rows (`launchers.list`), a start of one of them (`session.start`) and a stop of a session it
// started itself (`session.stop`), on this machine only. The start's body is `{command, cwd?}` and the bridge builds
// the launch from it (bridge/client-control.ts): no command line, harness, sign-in, account, pane or lead row comes
// from a token. `GET /api/launchers` stays a paired device's. An owner token does not reach these rows either.
//
// No row matches `/api/token*`, and none ever may: minting, listing and revoking tokens is a person's act
// in a shell (`collie token`), never an HTTP or socket operation (http-routes.test.ts holds it).

import { holds, type Right } from "./operations.ts";

/** The header every answer to a CLIENT token carries (M109 spec 02). A paired device's answers do not. */
export const API_MARKER_HEADER = "Collie-Api";
/** Its value: the client API says it is experimental, and `v` moves when a shape breaks. */
export const API_MARKER = "experimental; v=1";

/** What a client needs for a row: a level, or `device` (no client, at any level). */
export type RouteLevel = Right | "device";

/** One family of routes. */
export interface HttpRoute {
  /** The methods, or `*` for every method (device rows only). */
  readonly methods: readonly string[] | "*";
  /** An anchored pattern over the dispatcher's pathname. */
  readonly path: RegExp;
  readonly level: RouteLevel;
  /** Which body a client gets: the local key's view at `see` (`local`), or always (`local-always`). */
  readonly view?: "local" | "local-always";
  /** The operation of the API table this row maps to (bridge/api/operations.ts, the door's names). */
  readonly op: string;
  readonly reason: string;
  /** An owner token reaches this `device` row (spec 04a). Only on `device` rows; a client row is reached anyway. */
  readonly owner?: true;
}

const ID = "[^/]+";

function exact(path: string): RegExp {
  return new RegExp(`^${path.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")}$`, "u");
}

/** Every route family, client rows first. */
export const HTTP_ROUTES: readonly HttpRoute[] = [
  // ── What a client may reach: the local key's routes and the local door's read rows ─────────────────
  { methods: ["GET"], path: exact("/api/snapshot"), level: "see", view: "local", op: "sessions", reason: "the list of spaces, tabs and panes; `see` gets the local key's view, with no title, ask or held send" },
  { methods: ["POST"], path: exact("/api/refresh"), level: "see", op: "sessions", reason: "look now: a fresh listing, which types nothing; the answer is `{\"ok\":true}`, not a snapshot" },
  { methods: ["GET"], path: exact("/api/config"), level: "see", view: "local", op: "config", reason: "the bridge's settings; `see` gets the local key's view (none of the operator's rows)" },
  { methods: ["GET"], path: exact("/api/crew"), level: "see", op: "machines", reason: "the crew report on a lead; no screen or message text" },
  { methods: ["GET"], path: exact("/api/telemetry"), level: "see", op: "hello", reason: "whether the install ping is on, and which switch decided" },
  { methods: ["GET"], path: exact("/api/tricks"), level: "see", view: "local-always", op: "sessions", reason: "each trick's switch, state and last run; every client gets the local key's view without the error line, which can hold program output, and never a part; a `read` client reads the line, masked, in the parts read below" },
  { methods: ["GET"], path: exact("/api/update/check"), level: "see", view: "local-always", op: "machines", reason: "the crew's update verdicts; every client gets the local key's view, never the log tail" },
  { methods: ["GET"], path: exact("/api/events"), level: "see", op: "events", reason: "the events after a cursor, waiting up to 25 seconds for one: ids and states, never text; `?host=` is refused, events are per machine" },
  { methods: ["POST", "GET", "DELETE"], path: exact("/api/mcp"), level: "see", op: "mcp", reason: "the MCP server for an agent's client: one JSON-RPC message per POST, three read tools, for a `send` token `send_message`, `inbox` and `ask_operator`, and for a `control` token `list_launchers`, `start_session` and `stop_session`, each held to the token's level; GET and DELETE answer 405; client tokens only" },
  { methods: ["GET"], path: new RegExp(`^/api/pane/${ID}$`, "u"), level: "read", op: "read", reason: "a pane's screen, masked" },
  { methods: ["GET"], path: new RegExp(`^/api/pane/${ID}/(?:chat|history|pins)$`, "u"), level: "read", op: "chat", reason: "the Chat view, the scrollback and the pins of a pane" },
  { methods: ["GET"], path: new RegExp(`^/api/blobs/${ID}$`, "u"), level: "read", op: "chat", reason: "a picture a Chat view names, by its hash" },
  { methods: ["GET"], path: exact("/api/durable/conversations"), level: "read", op: "chat", reason: "a durable agent's conversations" },
  { methods: ["GET"], path: new RegExp(`^/api/durable/conversation/${ID}/items$`, "u"), level: "read", op: "chat", reason: "one durable conversation's items" },
  { methods: ["GET"], path: exact("/api/send/receipts"), level: "read", op: "send.receipts", reason: "the receipts of a pane's recent sends" },
  // A trick's parts (bridge/tricks/read.ts): parts can hold session text, so `read`. A read only: every other trick
  // route (a tap, the switch, a yes, an add, a picture, the code) stays on the `device` family row below.
  { methods: ["GET"], path: exact("/api/tricks/parts"), level: "read", op: "tricks.parts", reason: "each trick's parts as whole documents, its row and the one order, in the form the client draws; `?host=` is refused, this machine only" },

  // ── What a `send` client reaches besides (spec 04) ──────────────────────────────────────────────────
  { methods: ["POST"], path: new RegExp(`^/api/pane/${ID}/message$`, "u"), level: "send", op: "message.send", reason: "a program's message to one agent session, named by its session id; the agent sees a program wrote it, never the operator; `?host=` names a crew member" },
  { methods: ["GET"], path: exact("/api/client/inbox"), level: "send", op: "message.inbox", reason: "the replies to this token's own messages, and the answers to its own asks, after a cursor, waiting up to 25 seconds for one; no other token's" },
  // Build 2: a program's question with options on the person's phone, through Asks. It reaches no pane and
  // types nothing; the answer comes back as data. No row here answers anything: every answer row stays `device`.
  { methods: ["POST"], path: exact("/api/client/ask"), level: "send", op: "ask.post", reason: "a program's question with 2 to 5 options on the person's phone, through Asks; it reaches no session and its answer is never typed" },
  { methods: ["GET"], path: new RegExp(`^/api/client/ask/${ID}$`, "u"), level: "send", op: "ask.status", reason: "where this token's own ask stands, and the person's answer as data, waiting up to 25 seconds for one; another token's ask is not found" },
  { methods: ["DELETE"], path: new RegExp(`^/api/client/ask/${ID}$`, "u"), level: "send", op: "ask.withdraw", reason: "this token takes its own open ask back; another token's ask is not found" },

  // ── What a `control` client reaches besides (spec 05, build 1) ──────────────────────────────────────
  { methods: ["GET"], path: exact("/api/client/launchers"), level: "control", op: "launchers.list", reason: "the rows of the operator's launchers.toml marked `token = true`: label, command and pinned folder only" },
  { methods: ["POST"], path: exact("/api/client/session"), level: "control", op: "session.start", reason: "start one launchers.toml row marked `token = true` by its exact command, in its pinned folder or one the phone's rule allows; the bridge builds the launch and types the row's line; this machine only" },
  { methods: ["POST"], path: new RegExp(`^/api/client/session/${ID}/stop$`, "u"), level: "control", op: "session.stop", reason: "close the pane of a session this token started; any other session is not found; this machine only" },

  // ── A paired device, and the owner's client (spec 04a) ──────────────────────────────────────────────
  // The local door's write rows, with the door's methods and patterns (bridge/door/routes.ts).
  { methods: ["POST"], path: exact("/api/send"), level: "device", owner: true, op: "send", reason: "a send through the Send Protocol, by request id" },
  { methods: ["DELETE"], path: new RegExp(`^/api/send/${ID}$`, "u"), level: "device", owner: true, op: "send.cancel", reason: "the cancel of a queued send, by its request id" },
  { methods: ["DELETE"], path: new RegExp(`^/api/pane/${ID}/held$`, "u"), level: "device", owner: true, op: "send.cancel", reason: "the cancel of a queued send, by the pane it sits on" },
  { methods: ["POST"], path: new RegExp(`^/api/pane/${ID}/reply$`, "u"), level: "device", owner: true, op: "send", reason: "a reply: text with a submit goes through the Send Protocol; raw text or a bare Enter does not; an owner token names an `id`" },
  { methods: ["POST"], path: new RegExp(`^/api/pane/${ID}/keys$`, "u"), level: "device", owner: true, op: "keys", reason: "keys; an owner token names an `id`" },
  { methods: ["POST"], path: new RegExp(`^/api/pane/${ID}/send$`, "u"), level: "device", owner: true, op: "send", reason: "a send to a durable agent, by request id (ADR 0101)" },
  { methods: ["POST"], path: new RegExp(`^/api/ask/${ID}$`, "u"), level: "device", owner: true, op: "ask.answer", reason: "an answer to a dialog, by its id and hash" },
  { methods: ["POST"], path: new RegExp(`^/api/pane/${ID}/answer$`, "u"), level: "device", owner: true, op: "ask.answer", reason: "an answer to a durable agent's ask, by its id and revision (ADR 0100)" },
  // Start a session: the phone's sheet, with the phone's limits (no `run`, no `signIn` from a token).
  { methods: ["GET"], path: exact("/api/launchers"), level: "device", owner: true, op: "control", reason: "the launcher rows and the agents this machine starts" },
  { methods: ["GET"], path: exact("/api/folders"), level: "device", owner: true, op: "control", reason: "the folder list of the new-space sheet" },
  { methods: ["GET"], path: exact("/api/folders/complete"), level: "device", owner: true, op: "control", reason: "the completion of a typed folder" },
  { methods: ["POST"], path: exact("/api/launch"), level: "device", owner: true, op: "control", reason: "a launch of a row, an agent or a shell, where `place` says; an owner token names a `requestId`" },
  // Close and stop.
  { methods: ["POST"], path: new RegExp(`^/api/pane/${ID}/close$`, "u"), level: "device", owner: true, op: "control", reason: "close a pane; an owner token names a `requestId`" },
  { methods: ["POST"], path: new RegExp(`^/api/pane/${ID}/abort$`, "u"), level: "device", owner: true, op: "control", reason: "stop the agent of a pane (a Stop, or a durable agent's abort); an owner token names a `requestId`" },
  { methods: ["POST"], path: new RegExp(`^/api/tab/${ID}/close$`, "u"), level: "device", owner: true, op: "control", reason: "close a tab and its panes; an owner token names a `requestId`" },
  // The order of the rows (ADR 0202): a move names a `requestId` and is kept once per id, like a close.
  { methods: ["POST"], path: exact("/api/order"), level: "device", owner: true, op: "control", reason: "move a group, a space, a tab or a pane to another place in its list; names a `requestId`, kept once per id for ten minutes" },
  // The seen mark (ADR 0201): sets a value, so a repeat is harmless and no request id is required; one may be named and is echoed.
  { methods: ["POST"], path: new RegExp(`^/api/pane/${ID}/seen$`, "u"), level: "device", owner: true, op: "control", reason: "mark a finished session seen or unseen for every device; sets a value, so a repeat is harmless; an owner token may name a `requestId`, which the answer echoes" },
  // A person's parent choice (ADR 0205): the rights of a move, a `requestId` kept once per id, like `/api/order`.
  { methods: ["POST"], path: new RegExp(`^/api/pane/${ID}/parent$`, "u"), level: "device", owner: true, op: "control", reason: "put a session under another one of its space, or make it a root; names a `requestId`, kept once per id for ten minutes; ids only" },
  // A pane's Files view: a folder or a file, a picture, and which named paths exist.
  { methods: ["GET"], path: new RegExp(`^/api/pane/${ID}/files$`, "u"), level: "device", owner: true, op: "device", reason: "the Files view of a pane: one folder or one file" },
  { methods: ["GET"], path: new RegExp(`^/api/pane/${ID}/files/image$`, "u"), level: "device", owner: true, op: "device", reason: "one picture under a pane's Files root" },
  { methods: ["POST"], path: new RegExp(`^/api/pane/${ID}/files/exist$`, "u"), level: "device", owner: true, op: "device", reason: "which of a pane's named paths exist under its Files root; changes nothing" },
  // The Changes view (pane and space), pane uploads, and the composer command list (issue #938).
  { methods: ["GET"], path: new RegExp(`^/api/pane/${ID}/changes$`, "u"), level: "device", owner: true, op: "device", reason: "the Changes view of a pane: its repos, its diffs and its last commit" },
  { methods: ["GET"], path: new RegExp(`^/api/workspace/${ID}/changes$`, "u"), level: "device", owner: true, op: "device", reason: "the Changes view of a space: its repos, its diffs and its last commit" },
  { methods: ["POST"], path: new RegExp(`^/api/pane/${ID}/upload$`, "u"), level: "device", owner: true, op: "send", reason: "upload an attachment for a pane (multipart form data, saved in the uploads folder and swept after 48 hours)" },
  { methods: ["GET"], path: new RegExp(`^/api/pane/${ID}/claude-commands$`, "u"), level: "device", owner: true, op: "chat", reason: "the composer's command and skill list for a pane; this machine only" },

  // ── A paired device only ───────────────────────────────────────────────────────────────────────────
  { methods: "*", path: /^\/api\/pair(?:\/.*)?$/u, level: "device", op: "pair", reason: "pairing: open routes for an unpaired phone, and the approve of a paired one; never a client" },
  { methods: "*", path: /^\/api\/devices(?:\/.*)?$/u, level: "device", op: "devices", reason: "the paired devices and their revoke" },
  { methods: "*", path: /^\/api\/(?:send|ask)(?:\/.*)?$/u, level: "device", op: "send", reason: "a send, its cancel, and an answer to a dialog (spec 04 and 06)" },
  { methods: ["POST"], path: new RegExp(`^/api/pane/${ID}/clipboard$`, "u"), level: "device", op: "device", reason: "the text of a program's copy (ADR 0206), by its id; a paired device that may write to the pane, never a client token, the owner's included" },
  { methods: "*", path: new RegExp(`^/api/pane/${ID}(?:/.*)?$`, "u"), level: "device", op: "send", reason: "every other pane route: input, upload, close, rename, focus, pins writes, Files, Changes, subagents, WalkyTalky" },
  { methods: "*", path: /^\/api\/(?:tab|space|workspace|launch|launchers|worktree)(?:\/.*)?$/u, level: "device", op: "control", reason: "structure and starts: tabs, spaces, launches, launchers, worktrees, the workspace Files and Changes views (spec 05)" },
  { methods: "*", path: /^\/api\/(?:sent|folders|accounts|machines|project-picture)(?:\/.*)?$/u, level: "device", op: "device", reason: "the sent lines, folder browsing, agent accounts, machine history and alerts, project pictures" },
  { methods: "*", path: /^\/api\/(?:tricks|hill|trick-views|walky)(?:\/.*)?$/u, level: "device", op: "device", reason: "tricks (but the list above), the Hill, the agent views and WalkyTalky" },
  { methods: "*", path: /^\/api\/(?:report|surface|diag|cache-rules|mux|fonts)(?:\/.*)?$/u, level: "device", op: "device", reason: "the report context, the Surface debug read, diagnostics, cache rules, the mux logo and the fonts" },
  { methods: "*", path: /^\/api\/(?:subscribe|notifications)(?:\/.*)?$/u, level: "device", op: "device", reason: "push and notification settings" },
  { methods: "*", path: /^\/api\/(?:update|telemetry|stt|math|themes)(?:\/.*)?$/u, level: "device", op: "device", reason: "updates (but the check above), telemetry writes and trouble reports, speech, math packs, themes" },
  { methods: "*", path: /^\/api\/(?:durable|blobs|config|crew|snapshot|refresh)(?:\/.*)?$/u, level: "device", op: "device", reason: "any other method or path under the families a client reads above" },
  { methods: "*", path: /^\/api\/client(?:\/.*)?$/u, level: "device", op: "device", reason: "a client's own family: any other method or path under it; no paired device has a route there" },
  { methods: "*", path: exact("/api/health"), level: "device", op: "hello", reason: "open to every caller before any gate; a client needs no row for it" },
];

/** The first row whose method and path match, or undefined. */
export function httpRouteOf(pathname: string, method: string): HttpRoute | undefined {
  return HTTP_ROUTES.find((r) => (r.methods === "*" || r.methods.includes(method)) && r.path.test(pathname));
}

/** Whether a client of `level` may make this request. Deny by default: no row, or a `device` row, is no. */
export function clientMay(pathname: string, method: string, level: Right): boolean {
  const row = httpRouteOf(pathname, method);
  if (row === undefined || row.level === "device") return false;
  return holds(level, row.level);
}

/**
 * Whether the OWNER's client (spec 04a) may make this request: a client row it holds at `read`, or a row
 * marked `owner`. Deny by default: no row, or an unmarked `device` row, is no.
 */
export function ownerMay(pathname: string, method: string): boolean {
  const row = httpRouteOf(pathname, method);
  if (row === undefined) return false;
  if (row.owner === true) return true;
  return row.level !== "device" && holds("read", row.level);
}

/** Whether this request is on a row marked `owner` (the rows a paired device and the owner's client share). */
export function isOwnerRow(pathname: string, method: string): boolean {
  return httpRouteOf(pathname, method)?.owner === true;
}

/** Whether this request is on a row of level `send` (spec 04): the only rows a non-owner client writes on. */
export function isSendRow(pathname: string, method: string): boolean {
  return httpRouteOf(pathname, method)?.level === "send";
}

/** Whether this request is on a row of level `control` (spec 05): with the `send` rows, the only rows a non-owner client writes on. */
export function isControlRow(pathname: string, method: string): boolean {
  return httpRouteOf(pathname, method)?.level === "control";
}

/** Whether a client of `level` gets the local key's view of this route's body instead of the full one. */
export function clientGetsLocalView(pathname: string, method: string, level: Right): boolean {
  const row = httpRouteOf(pathname, method);
  if (row === undefined) return true;
  if (row.view === "local-always") return true;
  return row.view === "local" && !holds(level, "read");
}
