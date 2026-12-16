#!/usr/bin/env bun
// THE API REFERENCE, GENERATED. `docs/api.md` is written whole from the rights table of the HTTP port
// (`bridge/api/http-routes.ts`, `HTTP_ROUTES`, the client rows): one row for each route a client token can
// reach, with the method, the path, the level, the body, the operation and the reason. The head and the
// tail are text of this script. Nobody edits the page by hand.
//
//   bun scripts/api-reference.ts            print a diff and exit 1 when the page is stale
//   bun scripts/api-reference.ts --write    write the page
//
// `scripts/api-reference.test.ts` holds the page to the table, so a route that gains or loses a client row,
// or changes its level or its reason, fails there until the page is written again. The page does NOT describe
// the answers field by field: it names the type each route answers with in the code, and says so.
import { API_MARKER, API_MARKER_HEADER, HTTP_ROUTES, type HttpRoute } from "../bridge/api/http-routes.ts";
import { ownerWriteOf } from "../bridge/owner-client.ts";
import { runReferenceCli, table, word } from "./reference-kit.ts";

/** The page, relative to the repository root. */
export const REFERENCE_PAGE = "docs/api.md";

/** The command that writes it, as the page names it. */
export const REFERENCE_COMMAND = "bun scripts/api-reference.ts --write";

/** A route's path as a person reads it: the id is `<id>`, a choice of words is `{a,b}`. */
export function displayPath(path: RegExp): string {
  return path.source
    .replace(/^\^/u, "")
    .replace(/\$$/u, "")
    .replaceAll("\\/", "/")
    .replaceAll("\\.", ".")
    .replaceAll("[^/]+", "<id>")
    .replaceAll(/\(\?:([^()]*)\)/gu, (_all, choice: string) => `{${choice.split("|").join(",")}}`);
}

/** The rows a client token can reach: every row of the table that is not `device`. */
export function clientRows(): readonly HttpRoute[] {
  return HTTP_ROUTES.filter((row) => row.level !== "device");
}

/** The rows only the owner's client reaches beside a paired device (M109 spec 04a): the rows marked `owner`. */
export function ownerRows(): readonly HttpRoute[] {
  return HTTP_ROUTES.filter((row) => row.owner === true);
}

/** A sample path of a row's pattern, every id as `id1`: what the owner's write rules are asked about. */
function sampleOf(row: HttpRoute): string {
  return displayPath(row.path).replaceAll("<id>", "id1");
}

/** The request id an owner row needs from the owner's client, in words (bridge/owner-client.ts). */
export function ownerIdRule(row: HttpRoute, method: string): string {
  const rule = ownerWriteOf(sampleOf(row), method);
  if (rule === "once") return "`requestId`, required; a repeat acts once";
  if (sampleOf(row).endsWith("/seen")) return "none: it sets a value and a repeat is harmless; a `requestId` is echoed";
  if (sampleOf(row).endsWith("/upload")) return "none: multipart form data; saves a temporary upload file swept after 48 hours";
  if (rule === null) return "none: it changes nothing";
  return /\/(?:reply|keys)$/u.test(sampleOf(row)) ? "`id`, required; a repeat acts once" : "the route's own id, as from the phone";
}

/** One named type: where it is declared in the code, with an optional scope note for multi-route or item types. */
export interface TypeName {
  readonly name: string;
  readonly file: string;
  readonly note?: string;
}

/** One or more named types for a route family, or null when no HTTP body type is named. */
export type AnswerTypeSpec = TypeName | readonly TypeName[] | null;

/**
 * The type each route answers with, by name only: the page does not list fields. A route with no entry
 * answers something the page does not name (a picture's bytes, a short list, a JSON-RPC envelope) and
 * shows "none named". The test fails for a client row with no entry here, so a new route gets a
 * decision, and for a name that is not declared in its file.
 */
export const ANSWER_TYPES: ReadonlyMap<string, AnswerTypeSpec> = new Map([
  ["/api/snapshot", { name: "SnapshotResponse", file: "bridge/types.ts" }],
  ["/api/refresh", null],
  ["/api/config", { name: "BridgeConfig", file: "bridge/types.ts" }],
  ["/api/crew", { name: "CrewStatusResponse", file: "bridge/types.ts" }],
  ["/api/events", { name: "WireEvent", file: "bridge/api/event-wire.ts", note: "each item in `events`" }],
  ["/api/mcp", null],
  ["/api/telemetry", { name: "TelemetryView", file: "web/src/lib/types.ts" }],
  ["/api/tricks", null],
  ["/api/update/check", { name: "UpdateCheckResponse", file: "web/src/lib/types.ts" }],
  ["/api/pane/<id>", { name: "PaneReadResponse", file: "bridge/types.ts" }],
  [
    "/api/pane/<id>/{chat,history,pins}",
    [
      { name: "PaneChatResponse", file: "bridge/types.ts", note: "`/chat`" },
      { name: "PaneHistoryResponse", file: "bridge/types.ts", note: "`/history`" },
      { name: "PinRow", file: "bridge/pins/routes.ts", note: "`/pins` items" },
    ],
  ],
  ["/api/blobs/<id>", null],
  ["/api/durable/conversations", { name: "DurableConversationsResponse", file: "bridge/types.ts" }],
  ["/api/durable/conversation/<id>/items", null],
  ["/api/send/receipts", { name: "SendReceiptsAnswer", file: "web/src/lib/surface/send.ts" }],
  ["/api/tricks/parts", { name: "TrickReadAnswer", file: "bridge/tricks/read.ts" }],
  ["/api/pane/<id>/message", { name: "ClientMessageAnswer", file: "bridge/walky/client-send.ts" }],
  ["/api/client/inbox", { name: "ClientInboxAnswer", file: "bridge/walky/client-send.ts" }],
  ["/api/client/ask", null],
  ["/api/client/ask/<id>", null],
  ["/api/client/launchers", { name: "ControlLaunchersAnswer", file: "bridge/client-control.ts" }],
  ["/api/client/session", { name: "ControlStartAnswer", file: "bridge/client-control.ts" }],
  ["/api/client/session/<id>/stop", { name: "ControlStopAnswer", file: "bridge/client-control.ts" }],
]);

/** The words of a row's body column. */
export function bodyOf(row: HttpRoute): string {
  if (row.view === "local-always") return "short";
  if (row.view === "local") return "short at `see`, full at `read`";
  return "full";
}

/** Normalizes an entry of {@link ANSWER_TYPES} to its list of named types (empty for `null`). */
export function answerTypeList(spec: AnswerTypeSpec | undefined): readonly TypeName[] {
  if (spec === null || spec === undefined) return [];
  return "name" in spec ? [spec] : spec;
}

function formatTypeName(entry: TypeName): string {
  return entry.note === undefined ? word(entry.name) : `${word(entry.name)} (${entry.note})`;
}

function typeOf(row: HttpRoute): string {
  const entries = answerTypeList(ANSWER_TYPES.get(displayPath(row.path)));
  return entries.length === 0 ? "none named" : entries.map(formatTypeName).join(", ");
}

function routesSection(): string[] {
  return [
    "## The routes",
    "",
    "A client token reaches these routes and no others. Any other route answers `403`, before it does anything. A route that is not in this table is not reachable by a token, whatever the route is. A token that is unknown, revoked, switched off or expired answers `403` on these HTTP routes, and `401` on the MCP server (`/api/mcp`, [The MCP server](mcp.md)). The pairing routes (`/api/pair/...`) are open routes for an unpaired phone: they ignore a bearer token, so a token gains nothing there and a call with one answers the pairing route's own error (for example `400 pairing.bad_request`), not `403`.",
    "",
    ...table(
      ["Method", "Path", "Level", "Body", "Operation", "Type", "What it answers"],
      clientRows().map((row) => [(row.methods === "*" ? ["*"] : row.methods).join(", "), word(displayPath(row.path)), word(row.level), bodyOf(row), word(row.op), typeOf(row), row.reason]),
    ),
    "",
    "- **Level** is the lowest level of a token that reaches the route. A `read` token reaches every route of a `see` token too, a `send` token every route of a `read` token, and a `control` token every route of a `send` token.",
    "- **The parts of tricks** (experimental): `GET /api/tricks/parts` answers the tricks of this machine and their parts. Discover it in `GET /api/config`: `tricks: 1` where the read is served; the key is absent where tricks do not run or run on the machine's lead (a crew member, a deputy), and an older bridge answers this path with a plain `403`. The query: `tier` (`text`, `base` or `rich`) and `schema` (the client's schema number; send `1` today) are required; `places` is a comma list of places (absent is all); `hash` is the last answer's hash; `looks` is `1` or `0`. The answer: `ok`, `now` (the service's clock when it made the answer, an ISO 8601 instant in UTC), `rev`, `hash`, `schemaMax` (the highest schema number this bridge writes), `tricks` in one order (the official tricks in the official list's order, then the others by name), each with `id`, `name`, `icon`, `on`, `state`, `lastRunAt` and `error`; and `parts`, in the order of their trick, each with `trick`, `part`, `place`, `rev`, `asOf`, `fresh`, `stale`, `problem`, `fallback`, and either `value` (the part as written, less every control's intent and value, its binding and any file path) or `text` (its text form: `lines`, `targets`, `notes`, `truncated` and `version`), never both. `tier=text` gets the text form, `base` gets `value` for a part of base kinds only, `rich` gets `value`. `fallback` says why a part is text where the tier asked more: `picture` (a picture is never served to a token, in every tier), `schema` (the part needs a higher `schema`; each target carries `disabled: \"client.schema\"`) or `kinds` (a rich kind on `tier=base`). Targets are for display only. A client must accept a `state`, `icon` or `place` word it does not know. When tricks are switched off as a whole, the answer carries `off: true`, the list and no part; the key is absent otherwise. Every time in the answer is an ISO 8601 instant in UTC (`now`, `lastRunAt`, `asOf`, and the `at` of a status chip or of a chip or run in a view); a time that is none is left out. A client works out a clock chip's \"ago\", \"elapsed\" and \"left\" from `now`, not from its own clock. A part nests to 64 nodes deep, the limit of the node table, which is about two JSON levels for each node, so a parser with a nesting limit must raise it. The hash covers everything but `rev` and `now` (`lastRunAt`, `asOf` and `fresh` are covered), so two answers with the same content and another clock have the same hash; a matching `hash` gets `{ok, now, rev, hash, unchanged: true}`. Ask with the `hash` of your last answer: about every 5 seconds is a good rate while a person looks, and slower otherwise; the service enforces no rate. Text a trick writes comes as written, with secrets masked; nothing Collie keeps about a trick comes with it. `looks=1` keeps the tricks' programs running for 5 minutes after the read. Send it only while a person watches. A client that polls with it keeps approved programs, and what they cost, running until you revoke its token. A token never taps, switches, adds, updates or removes a trick, and never reads its pictures, code or About text. This machine only: `?host=` answers `400 trick.local_only`. Refusals carry a `code`: `trick.bad_query` (with `field`: the first field at fault, or `unknown`), `trick.local_only`, `trick.unavailable` (404), `trick.read_failed` (500).",
    "- **A `send` token** (experimental) also puts a message into one agent session, as a program: the agent sees `from client \"<the token's name>\": a message from a program, not your operator.`, never your own turn. The path names the session by its session id (from `GET /api/events` or the MCP tool `sessions`), and the JSON body holds `text` (1 to 4,000 characters), an optional `subject` and a `requestId` (8 to 64 of `A-Z a-z 0-9 _ -`). The same `requestId` again answers the first answer and types nothing new. The answer names the message `id`, its `state` and `form` (`nudge`, or `inline` on a machine with no WalkyTalky socket, at most 1,000 characters). At most 30 messages in 10 minutes per token, and 12 to one session. On a crew lead, `?host=<member>` puts it into a session of that member: the lead counts the limits and keeps the record, and the agent's reply comes back to the lead. A member that runs an older Collie answers `409 send.member_too_old`, and nothing is sent there. Refusals carry a `code`: `send.bad_body`, `send.not_an_agent`, `send.id_reused`, `send.rate_limit`, `send.walky_off`, `send.too_long_inline`, `send.member_too_old`, `send.member_unreachable`, `send.no_crew` (`404`: `?host=` names a member this machine does not lead, and on a Collie with no crew every `?host=` does), `api.session_unknown`, `api.session_replaced`.",
    "- **The mailbox** of a `send` token holds the replies to its own messages and the answers to its own asks, and nothing else: an agent answers with `collie walky reply`, and only to a message the token sent it. `GET /api/client/inbox?after=<cursor>&wait=<0 to 25>&limit=<1 to 50>` answers the items after the cursor; a wait counts in the token's four, as an events wait does. Refusals carry a `code`: `inbox.bad_query` (400) and `inbox.too_many_waits` (429, with `retry-after`).",
    "- **A program's ask** (experimental) puts a question with options on your phone, through [Asks](asks.md#a-programs-ask). `POST /api/client/ask` takes JSON with `question` (up to 90 characters, ending with `?`), 2 to 5 `options` of `{label, does?}` (a label up to 60 characters and starting with a verb: a bare `Yes`, `No`, `OK` or `Cancel` as a label answers `ask.bad_body`; `does` up to 300), optional `details` (up to 240 characters of plain text), optional `expiresHours` (1 to 168, default 24) and a `requestId`. The same `requestId` again answers the first ask and posts nothing new. The phone shows it under **Programs**, as \"A program asks: `<the token's name>`\". The answer is never typed into a session: `GET /api/client/ask/<id>?wait=<0 to 25>` answers its `state` (`open`, `answered`, `dismissed`, `withdrawn`, `expired`) and the `answer` as data (`choice` is `option` with its number, `own` with your words, `more-context`, or `dismissed`), and the mailbox holds one `answer` item per ask. `DELETE /api/client/ask/<id>` takes an open ask back. At most 5 open asks and 10 posts in an hour per token. An ask closes when it expires, when you turn Asks off and when the token stops working. On a crew it goes to the lead; `?host=` is refused with `400 ask.no_host`, also on a Collie with no crew. Refusals carry a `code`: `ask.bad_body`, `ask.not_plain`, `ask.asks_off`, `ask.not_on_lead`, `ask.no_host`, `ask.too_many_open`, `ask.rate_limit`, `ask.id_reused`, `ask.unknown`, `ask.closed`, `ask.bad_query`, `ask.too_many_waits`, `ask.unavailable`. Another token's ask answers `ask.unknown`, as an id that does not exist.",
    "- **A `control` token** (experimental) also starts a program your operator marked with `token = true` in `launchers.toml` on this machine, and stops a session it started itself. `GET /api/client/launchers` answers each marked row's `label`, `command` and pinned `cwd`, and nothing else; a row without the mark is not listed, and a start of it answers as a command that is no row. `POST /api/client/session` takes JSON with `command`, exactly as listed, and an optional `cwd`, and no other field: Collie types the row's own line, so a token never gives a command line, an agent, a sign-in, an account or a pane. A row with a pinned folder starts only there: a `cwd` that differs answers `400 control.fixed_folder`. For a row with no pinned folder the folder takes the phone's rule (no `..` part, no control character, a folder that exists; a relative one is under home), and it may not start with `-`. The answer names the new `session` id and its `paneId`. At most 6 starts in 10 minutes per token (above it `429` with `retry_after_seconds`), and at most 5 sessions open at once per token and 10 across all tokens (above either `429`); a stop frees an open slot but does not refill the start budget. `POST /api/client/session/<session id>/stop` closes the pane of a session this token started; any other session answers `404`, as an id that does not exist. The stop needs the very pane the start made: once Collie has seen that pane gone, the id answers `404`, also when the multiplexer gives the pane id to a new pane. Collie keeps which token started which session in memory: after a restart a stop answers `404`, so close those sessions from the phone, and a revoked token's sessions are forgotten. A token revoked while its start runs owns nothing (`403 control.token_gone`); the session stays open. This machine only: `?host=` answers `400 control.no_host`. Refusals carry a `code`: `control.bad_body`, `control.bad_folder`, `control.fixed_folder`, `control.not_a_row`, `control.no_host`, `control.bad_query`, `control.rate_limit`, `control.live_limit`, `control.live_limit_total`, `control.token_gone`, `control.replayed`, `control.not_found`, `control.start_failed`, `control.stop_failed`, and the start's own `launch.bad_folder` and `launch.folder_missing`. See [Start and stop a session](#start-and-stop-a-session) for a worked example.",
    "- **Body** `full` is the whole answer. `short` is the shorter view the same route gives a token of a lower level: it leaves out titles, asks, held sends, the settings rows that name the operator, a log tail and a trick's error line, so it holds no screen or message text and no program output.",
    "- **Operation** is the name of the row in the operation table that the route maps to, the table a trick's `t.api` reads too.",
    "- **Type** is the name of the type in the code that the full answer has. A short body has fewer fields. This page does not list the fields of an answer, and they may change in a minor release.",
  ];
}

function controlSection(): string[] {
  return [
    "## Start and stop a session",
    "",
    "> **Experimental.** A `control` token's routes may change in a minor release.",
    "",
    "A `control` token reaches only the rows of your `launchers.toml` that you mark with `token = true` ([Your own launchers](configure.md#your-own-launchers)). A row without the mark is not listed, and a start of it answers as a command that is no row. A marked row looks like this:",
    "",
    "```toml",
    "[[launchers]]",
    'command = "claude"          # the line Collie types; a token names the row by this exact text',
    'label = "Claude"            # optional',
    'cwd = "~/dev/my-project"    # optional; a pinned folder: a token starts the row only there',
    'token = true                # a control token may start this row; false when left out',
    "```",
    "",
    "Mint the token in a shell, then list the rows, start one and stop it:",
    "",
    "```sh",
    "collie token mint conductor --level control --out ~/.config/collie/conductor.token",
    'export COLLIE_API_TOKEN="$(head -n 1 ~/.config/collie/conductor.token)"',
    "",
    'curl -H "Authorization: Bearer $COLLIE_API_TOKEN" http://127.0.0.1:8787/api/client/launchers',
    "# {\"ok\":true,\"launchers\":[{\"label\":\"Claude\",\"command\":\"claude\",\"cwd\":\"/home/you/dev/my-project\"}]}",
    "",
    'curl -H "Authorization: Bearer $COLLIE_API_TOKEN" -H "content-type: application/json" \\',
    "  -d '{\"command\":\"claude\"}' http://127.0.0.1:8787/api/client/session",
    "# {\"ok\":true,\"session\":\"ses_...\",\"paneId\":\"w3:p1\",\"actor\":\"token:conductor\"}",
    "",
    'curl -X POST -H "Authorization: Bearer $COLLIE_API_TOKEN" http://127.0.0.1:8787/api/client/session/ses_.../stop',
    "# {\"ok\":true,\"session\":\"ses_...\",\"stopped\":true,\"actor\":\"token:conductor\"}",
    "```",
    "",
    "- **The caps.** At most 6 starts in 10 minutes per token, at most 5 sessions open at once per token, and 10 across all tokens. A stop frees an open slot; it does not give a start back.",
    "- **The folder.** A marked row with a pinned `cwd` starts only there: leave `cwd` out of the start, or a different one answers `400 control.fixed_folder`. A marked row with no pinned `cwd` starts in any folder the phone's rule allows.",
    "- **A restart forgets.** Collie keeps which token started which session in memory only. After a bridge restart the token cannot stop those sessions (`404`): close them from the phone.",
  ];
}

function ownerSection(): string[] {
  return [
    "## The owner's client",
    "",
    "A token of kind `owner` (`collie token mint <name> --owner`) is your own client, such as a terminal client on your desk. It reaches every route above at `read`, with the full body, and these routes beside them. No other token reaches these. Any other route answers `403` to it too.",
    "",
    ...table(
      ["Method", "Path", "Operation", "Request id", "What it does"],
      ownerRows().flatMap((row) => (row.methods === "*" ? [] : row.methods).map((method) => [method, word(displayPath(row.path)), word(row.op), ownerIdRule(row, method), row.reason])),
    ),
    "",
    "- **Request id**: a reply and keys name an `id`, and a start, a close, a stop, a move and a parent choice name a `requestId`, in the JSON body. The same id with the same request answers the first answer and acts once. The same id with another request answers `409` with the code `owner.id_reused`. Collie keeps these for ten minutes, in memory: after a restart a repeat acts again, but a start keeps its own receipt and never opens a second pane. An upload (`POST /api/pane/<id>/upload`) takes `multipart/form-data` with the file in the `file` field and no request id; it saves a temporary file swept after 48 hours and returns its `path` on the target pane's host (the crew member when `?host=` is set), ready to pass back in a reply or send.",
    "- **A crew member's panes**: on a crew lead, a write with `?host=` (uploads included) reaches that member, as from the phone. The lead checks the token, and the member takes the write on its lead's word. A member that runs an older Collie answers `409` with the code `owner.member_too_old`, and nothing happens there: update Collie on that member. Reads with `?host=` forward with `X-Crew-Device: token:<name>`: on a member whose `COLLIE_DEVICE_ALLOWLIST` is set and does not name `token:<name>`, `changes` still succeeds with `wide` repo discovery narrowed to the workspace root. `GET /api/pane/<id>/claude-commands` is local-only: passing `?host=` answers `501` (`route_not_federated`), matching paired phones, so clients should skip it for remote panes rather than treating it as an auth error.",
    "- **A start** takes the phone's inputs and the phone's limits: a row of `launchers.toml`, an agent by id, or a shell. It may also name where it lands, with `place` ([Where a start lands](#where-a-start-lands)). A one-off line (`run`) and a sign-in start (`signIn`) answer `403` with the code `owner.not_from_token`.",
    "- A send, a reply and keys are your own turn, exactly as from the phone. The send receipts show `via: \"token\"` and the token's name and id.",
  ];
}

/** Where a start lands (M110, ADR 0193): `place` on `POST /api/launch`, its answers and its refusals. */
function placeSection(): string[] {
  return [
    "## Where a start lands",
    "",
    "A start with the owner's token can open in a new pane beside a pane, on its right or below it:",
    "",
    "```sh",
    'curl -H "Authorization: Bearer $COLLIE_API_TOKEN" -H "content-type: application/json" \\',
    "  -d '{\"shell\":true,\"requestId\":\"0b9e6a1c-3f2d-4c5e-8a7b-1d2e3f4a5b6c\",",
    "       \"place\":{\"kind\":\"pane\",\"anchorPaneId\":\"w3:p1\",\"direction\":\"right\"}}' \\",
    "  http://127.0.0.1:8787/api/launch",
    "# {\"ok\":true,\"pane\":{\"paneId\":\"w3:p4\",\"tabId\":\"w3:t1\",...},",
    "#  \"placed\":{\"kind\":\"pane\",\"anchorPaneId\":\"w3:p1\",\"direction\":\"right\"}}",
    "```",
    "",
    "> **Experimental.** `place` may change in a minor release. It works on Herdr and tmux; the other multiplexers refuse a split.",
    "",
    "`place` is an optional JSON object on `POST /api/launch`. What runs (`command`, `harness` or `shell`) and where it lands are independent: every kind of start works in every place. Without `place` a start opens as before: a new space, or with the phone's `paneId` a new tab.",
    "",
    ...table(
      ["`place`", "Where the start lands"],
      [
        ['`{"kind":"space"}`', "a new space"],
        ['`{"kind":"tab","anchorPaneId":"w3:p1"}`', "a new tab in that pane's space"],
        ['`{"kind":"pane","anchorPaneId":"w3:p1","direction":"right"}`', "a new pane on the right half of that pane"],
        ['`{"kind":"pane","anchorPaneId":"w3:p1","direction":"down"}`', "a new pane on the lower half of that pane"],
      ],
    ),
    "",
    "- **A request id.** A start with `place` must name a `requestId`, from any caller. Without one it answers `400 launch.bad_place` with `detail.problem` `no_request_id`, and nothing happens.",
    "- **Exact.** Every key, `kind` and `direction` not in the table answers `400 launch.bad_place`, and so does `place` together with `paneId`. Only `right` and `down` exist in this build; `left`, `up` and a size do not. An id is matched exactly: one with spaces around it is refused.",
    "- **The anchor shrinks.** The anchor pane becomes half as wide (right) or half as high (down), and the program in it gets a resize.",
    "- **The focus stays.** A split never moves the focus on your desk, also when the pane is in a tab you do not look at. A tab that shows one pane zoomed stays zoomed: tmux splits it and keeps the zoom; Herdr refuses the split (`409 pane.create_failed`, `the tab is zoomed on one pane`).",
    "- **The folder.** The new pane opens in the anchor pane's folder, unless the row pins a folder or you send `cwd`.",
    "- **The name.** A split names no tab and no space.",
    "",
    "### What the answer says",
    "",
    "Every answer with `ok: true` carries `placed`: where the start landed, in the form of `place`. It is there also for the phone's `paneId` and for a start with no place. The pane in the answer is the new pane, and its `tabId` is the anchor's tab.",
    "",
    "An answer with `ok: true` and no `placed` came from a Collie that did not read `place`. It opened a new space; the pane in the answer is where the start landed.",
    "",
    "A repeat of the same `requestId` opens nothing and answers the first run's pane and `placed`. It does not compare the new `place` with the first one. The answer carries `replayed: true` when it comes from the stored receipt; an owner token's repeat within ten minutes gets the first answer again, unchanged, with no `replayed`. Do not rely on `replayed`.",
    "",
    "### When it is refused",
    "",
    "Nothing was made when a start is refused, except for `504`.",
    "",
    ...table(
      ["Status", "Code", "When", "What to do next"],
      [
        ["`400`", "`launch.bad_place`", "`place` cannot be read, or no `requestId`; `detail.problem` names why", "fix the request"],
        ["`404`", "`launch.pane_unknown`", "the anchor pane is not there, or it closed during the split", "read the pane list again and pick a pane"],
        ["`409`", "`launch.place_unsupported`", "`detail.reason` is `no_capability` (the multiplexer cannot split, `detail.capability`) or `no_terminal` (a durable agent has no pane)", "do not repeat it on this machine; start in a tab or a space"],
        ["`409`", "`launch.member_too_old`", "the crew member runs an older Collie; `detail.needs` and `detail.has` name the numbers", "update Collie on that member, or send no `place`"],
        ["`409`", "`pane.create_failed`", "the multiplexer refused the split or did not answer, for example a pane too small or a zoomed tab on Herdr; `detail.reason` has its words", "fix the cause, then start again with a new `requestId`"],
        ["`503`", "`host_unreachable`", "on a crew lead: the member has not answered the lead since it connected", "try again in a moment"],
        ["`504`", "`write_outcome_unknown`", "the split's answer was lost", "read the pane list and decide yourself"],
      ],
    ),
    "",
    "**A lost answer.** When the multiplexer's answer to a split is lost, the start answers `504 write_outcome_unknown` and types nothing. Collie does not look for the new pane and never types into one it did not see made: a pane has no folder or name to find it by, and a new pane in that tab may be someone else's. The same `requestId` answers `504` again and never splits again. Read the pane list and decide yourself.",
    "",
    "### Ask before you send it",
    "",
    "Ask `GET /api/config` (add `?host=<member>` for a crew member) before you send `place`:",
    "",
    "- `launchPlace`: the version of `place` that machine reads. `1` reads every row of the table. No `launchPlace` means: do not send `place`; send the phone's fields instead.",
    "- `mux.capabilities.splitPane`: `true` when that machine's multiplexer can split.",
    "",
    "A `409` can still come when the config said yes: the multiplexer can refuse one split, and a crew member can change between the two calls. On a crew lead the lead checks both before it reaches the member, and nothing happens there when one says no. A `control` token's start never names a place.",
  ];
}

/** Whether a pane has a conversation: `hasSession` and `noPromptYet` on a pane row (ADR 0197). */
function conversationSection(): string[] {
  return [
    "## Whether a pane has a conversation",
    "",
    "Two fields of a pane row in `GET /api/snapshot` say whether the pane's Chat and History can be read. Both are facts the bridge works out, so every client reads the same answer.",
    "",
    "- `hasSession`: `true` when the agent in the pane named its session and Collie reads that agent's log. Then `GET /api/pane/<id>/chat` and `/history` can answer. Absent means no named session: those routes answer `available: false` with the reason `no-session`. A named session whose log is missing answers the reason `no-log`.",
    "- `noPromptYet`: `true` only when the bridge knows that no prompt has reached the session yet. An empty Chat is then a new conversation, not a past Collie cannot read. Absent in every other state, also when the bridge cannot say.",
    "",
    "Some multiplexers know that a pane runs an agent but not which conversation. There the session comes from Collie's hooks, installed on the machine that runs the agent: `collie hooks install claude` for Claude Code, and `collie hooks install codex --native` for Codex ([Codex native hooks](multiplexers.md#codex-native-hooks)). No route installs them; `collie doctor` says which are installed. On a crew lead a member's pane carries the member's own answer. A bridge older than a field never sends it, so read a missing field as \"no\".",
  ];
}

/** Suggested prompts on a pane row, and the `suggestions` capability (ADR 0200). */
function suggestionsSection(): string[] {
  return [
    "## Suggested prompts",
    "",
    "A pane row of `GET /api/snapshot` at `read` level carries `suggestions` when the agent has settled and offered a next prompt: a list of at most three `{text, source}`, in the agent's order. `source` is `tag` (the text an agent published as a Herdr pane token, `suggestion_1` to `suggestion_3`) or `ghost` (the grey suggestion a harness draws in its own empty input box, read from the screen Collie reads for every agent pane on its poll, open or not, so no extra read; today Claude Code and mcode name that style in their profiles, and omp gives one after a send proved its suggestion). The field is absent unless the agent is `idle` or `done`, so a client never has to check the status itself. The text is program text: Collie strips escape sequences and control characters, folds blanks, cuts it at 200 characters, and under `COLLIE_REDACT` drops a suggestion the secret mask would change. It never appears at `see` level, in an event, a receipt, the audit log, a push or the install ping. Render it as plain text. A tap puts the whole text in the message box and never sends it: an empty box takes the text, and a box that holds a draft gets the text after one space. A second client does the same and sends only on the person's own Enter, through the normal send route.",
    "",
    "Ask `GET /api/config` first: `suggestions` is the version of this field that machine writes. `1` is the shape above. No `suggestions` means the machine does not write the field: do not look for it. On a crew lead the number is the lowest of the lead's own and the member's, and the lead cleans each member's list again.",
  ];
}

/** File mentions on a pane row, `cwdDir` on the Files listing, and the `mention` capability (ADR 0203). */
function mentionSection(): string[] {
  return [
    "## File mentions",
    "",
    "A pane row of `GET /api/snapshot` at `read` level carries `mention` when its harness reads a reference to a file in its folder and Collie has proven how a send that ends on one behaves: `{lead, quote}`. `lead` is the sign the harness wants in front of the path: zero to eight code points, no white space, no control character, no quote. It may be empty (`\"\"`): the harness's own pick writes a plain path, and a client writes the path with no sign. On a Codex pane a tap writes `README.md`, not `@README.md`, as Codex's own list does. `quote` is `\"double\"` when the harness reads a path with a space inside double quotes after the sign, and `null` when it takes no quotes, so a name with white space must not be offered there. Four harnesses carry it: omp and agy (`{\"lead\": \"@\", \"quote\": null}`), Claude Code (`{\"lead\": \"@\", \"quote\": \"double\"}`) and Codex (`{\"lead\": \"\", \"quote\": \"double\"}`). No `mention` means the client offers no files for that pane. The field never appears at `see` level.",
    "",
    "The folder to list comes from the pane Files listing: `GET /api/pane/<id>/files` (device level, see the table above) answers a folder with `cwdDir`, the pane's own folder as a path under `root` (`/` between the parts, `\"\"` at the root), or `null` when that folder lies outside the root. A client starts its list at `cwdDir` and lists one folder per tap; it does not work the folder out from `cwd` itself. A name that holds a control character is never offered, nor one with a quote, nor one with white space where `quote` is `null`. A tap writes `lead`, the path (in double quotes where `quote` says so) and one space into the message box, and never sends.",
    "",
    "A text that ends on a mention is safe to send as typed: the bridge knows from the profile whether the harness's own file list would take Enter, and closes it first where that is proven. A harness where it is not proven carries no `mention`. A text that starts with the sign that opens the harness's own file list (`@` on all four, also on Codex, whose `lead` is empty) is a message on a harness that does not reserve that sign for its own commands: the bridge runs a Send Protocol request for it in mode `command` as a `send`, so a client may send it in either mode and gets the same receipt.",
    "",
    "Ask `GET /api/config` first: `mention` is the version of these two fields that machine writes. `1` is the shape above. No `mention` means the machine writes neither: offer no files. On a crew lead the number is the lowest of the lead's own and the member's, and the lead reads each member's `mention` again and drops any other shape. A crew lead on a build older than the empty `lead` drops it too, so a Codex pane on a member offers no files there.",
  ];
}

/** What a send with the owner's token answers, and the two taps on a screen Collie cannot read (ADR 0199). */
function sendSection(): string[] {
  return [
    "## What a send answers",
    "",
    "A send with the owner's token (`POST /api/send`, or `POST /api/pane/<id>/reply` with `submit: true` and an `id`) runs the Send Protocol, as a send from the phone does. The answer's `send` (on `/api/send`, the answer itself) says what happened:",
    "",
    "- `receipt.outcome`: `sent`, `effective` or `steered` went in; `held` is kept and sent later under the same id; `typed_not_submitted` is in the box with no Enter; `refused` typed nothing; `unknown` may have typed, so never send it again under a new id.",
    "- `receipt.reason`: why, as a code. A refusal always has one.",
    "- `offers`: the next requests the answer allows, each a new request with a new id: `commit`, `submit`, `discard`, `append`, `replace`. `keys` and `cancel` send no text: the person uses the Keys pad, or cancels a held send.",
    "- `rowsHash`: an opaque token for the rows the screen showed. Send it back as it came; do not read its length or its form.",
    "- `detail`: one English sentence for the person, when there is more to say.",
    "",
    "**Two taps on a screen Collie cannot read.** When Collie cannot read the input box, the first send is refused `unconfirmed`, with `rowsHash` and the offer `commit`. Show the person the screen (`GET /api/pane/<id>`). When they confirm, send the same text again, with a new id and that `rowsHash`. Collie types it only when the screen still shows the same rows. A clock that ticked in between, such as `42s` or `12:03` outside the input box, does not count as a change; any other change does, and the answer is `stale_surface` with the new `rowsHash`: show the screen again and let the person confirm again. After Collie restarts, only the exact rows pass. A `send` token's message never confirms a screen: only your own token can.",
    "",
    "**`agent_blocked`.** The multiplexer says the agent waits on the person, for example on a permission question, and Collie cannot read the screen, so an Enter there could answer it. Nothing was typed, the only offer is `keys`, and Collie does not keep the send for later. Answer the agent on the screen, then send again. A screen Collie can read decides by what it shows. An agent that stopped on an error waits on nothing, so it never gives this reason.",
  ];
}

/** Mark a session seen or unseen (ADR 0201): `POST /api/pane/<id>/seen`, its answer, its refusals and its capability. */
function seenSection(): string[] {
  return [
    "## Mark a session seen or unseen",
    "",
    "> **Experimental.** The route may change in a minor release.",
    "",
    "`POST /api/pane/<id>/seen` takes JSON `{\"seen\": true}` or `{\"seen\": false}`, and an optional `requestId`. It sets the shared seen mark of one finished session (`done` or `idle`), for every device and every client. A session that is working or blocked has no finished turn to mark.",
    "",
    "```sh",
    "curl -X POST -H \"Authorization: Bearer $COLLIE_API_TOKEN\" -H 'content-type: application/json' \\",
    "  -d '{\"seen\":false,\"requestId\":\"0b9e6a1c-3f2d-4c5e-8a7b-1d2e3f4a5b6c\"}' \\",
    "  http://127.0.0.1:8787/api/pane/w3:p1/seen",
    "# {\"ok\":true,\"seen\":false,\"changed\":true,\"requestId\":\"0b9e6a1c-3f2d-4c5e-8a7b-1d2e3f4a5b6c\"}",
    "```",
    "",
    "- **It sets a value.** A repeat leaves the same state and is harmless, so a token needs no `requestId`. When one is named, the answer echoes it. `changed` is `false` when the session already had that state.",
    "- **Who may call it.** The owner's client and a paired device. A `read`, `send` or `control` token never reaches it. On a crew lead, `?host=` reaches that member, as for a close.",
    "- **What it changes.** A session marked unseen carries `manualUnseen: true` in the sessions and the snapshot, so a client can tell it from a turn that ended while nobody looked. A manual mark does not raise a push and does not count in the app icon badge.",
    "",
    ...table(
      ["Status", "Code", "When", "What to do next"],
      [
        ["`400`", "`seen.bad_body`", "the body is not JSON, or `seen` is not true or false", "fix the request"],
        ["`404`", "`seen.not_found`", "no pane has this id on this machine", "read the sessions again"],
        ["`409`", "`seen.not_agent`", "the pane is a shell or a trick's page, which never has a seen mark", "do not offer the mark on that row"],
        ["`409`", "`seen.not_settled`", "the agent is not `done` or `idle`", "wait for the turn to end"],
      ],
    ),
    "",
    "The body of a refusal is `{\"ok\":false,\"code\":\"...\",\"error\":\"...\"}`.",
    "",
    "**Ask before you send it.** `GET /api/config` (add `?host=<member>` for a crew member) answers `paneSeen`: the version of this route that machine reads. `1` is the first. No `paneSeen` means an older Collie with no route: do not offer the mark there. A request to such a machine answers `404`.",
  ];
}

/** Move a row to another place in its list (ADR 0202): `POST /api/order`, its answer, its refusals and its capability. */
function relationSection(): string[] {
  return [
    "## Which session started which",
    "",
    "> **Experimental.** The fields may change in a minor release.",
    "",
    "A row of `GET /api/snapshot` (`agents` and `shellPanes`) that another session started carries `relation`. The token API's `sessions` operation does not carry it yet. The bridge decides it, once per answer, so every client draws the same tree and computes nothing itself.",
    "",
    "```json",
    "{\"paneId\":\"w1:p4\",\"relation\":{\"parent\":{\"paneId\":\"w1:p2\"},\"source\":\"tag\",\"role\":\"worker\"}}",
    "```",
    "",
    "- **`parent`** names a row of the same answer: its `paneId`, plus `host` and `session` where they differ from the child's own. A parent on another machine of a crew names both, always. A parent that is gone gives no `relation`.",
    "- **Find the parent row** at `parent.host` (else the child's `host`), `parent.paneId`, and `parent.session` (else, on the child's own machine, the child's `session`). A row carries `session` only in an answer widened with `?sessions=all`, and then only the rows of the machine the answer is about (the lead's own, or the `?host=` member's). So a parent's row on another machine may carry no `session`: match it by host and pane id.",
    "- **`source`** is `mux` when the multiplexer recorded the start (the Herdr core's `--parent`), `person` when a person put the session there by hand (below), or `tag` when a program put Collie's tags on a Herdr pane ([Agents that start agents](sessions.md#agents-that-start-agents)). A `mux` record joins only within one machine and one session and wins over the other two; a person's choice wins over a tag. Read an unknown `source` as `tag`.",
    "- **`role`** is the short word the tag gave. It is text a program wrote, so a `see` token never gets it.",
    "- **`quietWhenDone: true`** sits on a child the multiplexer recorded. Such a child sends no push and draws no unseen mark when it finishes. A child that waits on you still alerts, and a tag never makes a row quiet.",
    "- **One owner per tag id.** When two panes claim one id, the pane the bridge has seen longer owns it, then the smaller pane id. A loop of parents is cut at the link that points to the youngest pane. The place order never decides.",
    "- **`unpaned: true`** marks a Herdr core child with no split pane of its own. It sits in its parent's tab, and a tab strip shows it only while it is open.",
    "",
    "**Ask before you read it.** `GET /api/config` (add `?host=<member>` for a crew member) answers `paneRelation`: the version these fields follow. `1` is the first. `2` adds `source: \"person\"` and the route below. No `paneRelation` means an older Collie that sends no `relation`. In a crew, the lead decides the relation over every machine's rows, so a member that runs an older Collie gives no claims, and its rows nest under nothing.",
  ];
}

/** Put a session under another one by hand (ADR 0205): `POST /api/pane/<id>/parent`, its answer, its refusals and its capability. */
function parentSection(): string[] {
  return [
    "## Put a session under another one",
    "",
    "> **Experimental.** The route may change in a minor release.",
    "",
    "`POST /api/pane/<id>/parent` puts the session `<id>` under another session of the same space, or makes it a root. Collie keeps the choice on the machine the session runs on, on every multiplexer, and writes nothing to the multiplexer. Every answer after it carries the new `relation`, with `source: \"person\"`.",
    "",
    "```sh",
    "curl -X POST -H \"Authorization: Bearer $COLLIE_API_TOKEN\" -H 'content-type: application/json' \\",
    "  -d '{\"requestId\":\"pa-0b9e6a1c3f2d\",\"parent\":\"w1:p2\"}' \\",
    "  http://127.0.0.1:8787/api/pane/w1:p4/parent",
    "# {\"ok\":true,\"receipt\":{\"requestId\":\"pa-0b9e6a1c3f2d\",\"outcome\":\"set\",\"stored\":\"under\",\"relation\":{\"parent\":{\"paneId\":\"w1:p2\"},\"source\":\"person\"}}}",
    "```",
    "",
    "- **`parent`** is the `paneId` of a session of the same machine, session and space, or `null` for none. With `null`, Collie keeps `root` when a program's tag would nest the session, so it stays a root whatever the tag says, and else forgets the choice.",
    "- **The receipt.** `outcome` is `set`, `cleared` (a choice was forgotten) or `unchanged`. `stored` is what Collie keeps for the session now: `under`, `root` or `none`. `relation` holds the session's `parent` and `source` on its own machine right after the change, never a `role`, and is absent for a root. In a crew the lead may also join a tag across machines, so read the next snapshot for the whole tree.",
    "- **Which wins.** The multiplexer's own record first, then a person's choice, then a program's tag. A session the multiplexer started under another one, or keeps in its parent's tab (`unpaned`), cannot be moved. A session placed by hand always alerts on its own. While its parent is gone it is a root, and the tag does not take over; it joins its parent again when that session is back.",
    "- **Once per request id.** `requestId` is required, 8 to 64 of `A-Z a-z 0-9 _ -`. The same id with the same request in the next ten minutes answers the first receipt and changes nothing again. The owner's client gets `409 owner.id_reused` for an id it used with another request.",
    "- **Who may call it.** The owner's client and a paired device that may write, as for a move. A `see`, `read`, `send` or `control` token never reaches it. On a crew lead, `?host=` reaches that member, and `?session=` names the session. A member's refusal comes back with its own status and code.",
    "- **What Collie keeps.** One small file per instance in its state folder. A choice whose session is gone is forgotten after the next look at the multiplexer. A choice whose parent is gone stays.",
    "",
    ...table(
      ["Status", "Code", "When", "What to do next"],
      [
        ["`400`", "`relation.bad_body`", "the body is not JSON, or `requestId` or `parent` is missing or of the wrong kind", "fix the request"],
        ["`404`", "`relation.unknown_row`", "the session `<id>` is not in that session list now", "read the sessions again"],
        ["`404`", "`relation.unknown_parent`", "the parent is not in that session list now", "read the sessions again"],
        ["`404`", "`relation.unavailable`", "this machine keeps no such choice (it says `paneRelation` below `2`), or could not keep this one", "read `paneRelation` in `GET /api/config` first; at `2`, try again later"],
        ["`409`", "`relation.self`", "the parent is the session itself", "pick another parent"],
        ["`409`", "`relation.cycle`", "the parent already sits under the session", "move the parent out first"],
        ["`409`", "`relation.recorded`", "the multiplexer recorded the session's parent, or keeps it in its parent's tab", "do not offer the move on that row"],
        ["`409`", "`relation.other_space`", "the parent is in another space, session or machine", "pick a parent of the same space"],
        ["`409`", "`relation.id_reused`", "this request id came with another request in the last ten minutes", "use a new id"],
        ["`409`", "`relation.member_too_old`", "the crew member runs an older Collie with no such route", "update Collie on that member"],
      ],
    ),
    "",
    "The body of a refusal is `{\"ok\":false,\"code\":\"...\",\"error\":\"...\"}`.",
    "",
    "**Ask before you send it.** `GET /api/config` (add `?host=<member>` for a crew member) answers `paneRelation`. `2` or more means that machine takes this route. Below `2`, or no number, do not offer it there.",
  ];
}

function orderSection(): string[] {
  return [
    "## Move a row to another place in its list",
    "",
    "> **Experimental.** The route may change in a minor release.",
    "",
    "Every answer lists its rows in the one order every client draws: `sessions`, `workspaces`, `tabs`, `agents` and `shellPanes` come in that order, `workspaceNumber` on a pane and `number` on a space are the 1-based position of the space, and `tabPosition` is the pane's place in its tab. A client draws the arrays as they come and sorts nothing itself.",
    "",
    "`POST /api/order` moves one row in front of another row of the same list, or to the end. `level` is `group` (a session this machine fronts, by its `name`), `space` (a `workspaceId`), `tab` (a `tabId`) or `pane` (a `paneId`). A space moves among the spaces of its session, a tab among the tabs of its space, a pane among the panes of its tab. The machines of a crew do not move: the lead stays first.",
    "",
    "```sh",
    "curl -X POST -H \"Authorization: Bearer $COLLIE_API_TOKEN\" -H 'content-type: application/json' \\",
    "  -d '{\"requestId\":\"mv-0b9e6a1c3f2d\",\"level\":\"tab\",\"id\":\"w1:t3\",\"before\":\"w1:t1\"}' \\",
    "  http://127.0.0.1:8787/api/order",
    "# {\"ok\":true,\"receipt\":{\"requestId\":\"mv-0b9e6a1c3f2d\",\"outcome\":\"moved\",\"via\":\"mux\",\"order\":[\"w1:t3\",\"w1:t1\",\"w1:t2\"]}}",
    "```",
    "",
    "- **`before`** is the id of the row the moved row goes in front of, or `null` for the end. It is an id and not an index, so a row that came or went between the read and the move changes nothing, and the same move twice gives the same order.",
    "- **The receipt.** `outcome` is `moved`, or `unchanged` when the row already stood there. `via` is `mux` when the multiplexer moved it in its own list (Herdr spaces and tabs, tmux tabs), so its own interface shows the new order too, and `collie` when Collie keeps the order itself. `order` holds the ids of that list in the new order, as Collie computed it; after a multiplexer move it is not read back, so the next read of the sessions is the truth.",
    "- **Once per request id.** `requestId` is required, 8 to 64 of `A-Z a-z 0-9 _ -`. The same id with the same request in the next ten minutes answers the first receipt and moves nothing again. The owner's client gets `409 owner.id_reused` for an id it used with another request.",
    "- **One at a time.** A machine runs its moves one after the other, and each move starts from the order the moves before it left, also before the next read shows that order. Two quick moves from two devices both count.",
    "- **Who may call it.** The owner's client and a paired device. A `see`, `read`, `send` or `control` token never reaches it. On a crew lead, `?host=` reaches that member, and `?session=` names the session.",
    "- **What Collie keeps.** Where the multiplexer cannot move the row, Collie keeps its own list per session in its state folder. A row with no place follows the placed rows. A session or a space that is away keeps its place and comes back to it. A pane never moves in the multiplexer: its place is Collie's list, and the split layout on the desk stays as it is.",
    "",
    ...table(
      ["Status", "Code", "When", "What to do next"],
      [
        ["`400`", "`order.bad_body`", "the body is not JSON, or a field is missing or of the wrong kind", "fix the request"],
        ["`404`", "`order.unknown_row`", "the row, or the row named in `before`, is not in that list now", "read the sessions again"],
        ["`404`", "`order.unavailable`", "this machine keeps no order of its rows, so it has no order route and announces no `order`", "read `order` in `GET /api/config` first; do not send a move there"],
        ["`409`", "`order.id_reused`", "this request id came with another request in the last ten minutes", "use a new id"],
        ["`409`", "`order.member_too_old`", "the crew member runs an older Collie with no order route", "update Collie on that member"],
        ["`502`", "`order.mux_failed`", "the multiplexer refused the move; nothing moved", "read the sessions again"],
      ],
    ),
    "",
    "The body of a refusal is `{\"ok\":false,\"code\":\"...\",\"error\":\"...\"}`.",
    "",
    "**Ask before you send it.** `GET /api/config` (add `?host=<member>` for a crew member) answers `order`: the version of this route that machine reads. `1` is the first. No `order` means an older Collie: it lists its rows in the multiplexer's order and moves nothing, so do not offer a move there. Such a machine answers a paired device `404` and an owner token `403`.",
  ];
}

/** The whole page. */
export function renderReference(): string {
  const lines: string[] = [
    "# The API over HTTP",
    "",
    `<!-- This page is generated by \`${REFERENCE_COMMAND}\` from bridge/api/http-routes.ts. Do not edit it by hand. -->`,
    "",
    "> **Experimental.** The routes, the fields of the answers and the exit codes of `collie api` may change in a minor release. Every answer to a client token carries the header `" + API_MARKER_HEADER + ": " + API_MARKER + "`; `v` moves when a shape breaks.",
    "",
    "A client token lets a program of your own read Collie over its web port, with no phone. [Client tokens](tokens.md) explains what a token is, how to make one and what a level means. This page lists what a token can call. An agent's client, such as Claude Code or Codex, calls the same port through [the MCP server](mcp.md).",
    "",
    "## Call it",
    "",
    "Send the token in the `Authorization` header, to the port Collie listens on:",
    "",
    "```sh",
    'curl -H "Authorization: Bearer $COLLIE_API_TOKEN" http://127.0.0.1:8787/api/snapshot',
    "```",
    "",
    "`collie api` does the same from a terminal. It reads the token from `COLLIE_API_TOKEN`, or from the first line of a file you name with `--token-file <path>`, and never from a flag, because a flag shows in the process list of the machine:",
    "",
    "```sh",
    "collie api sessions",
    "collie api read <pane>",
    "collie api events --wait 25",
    "```",
    "",
    "The answer to a token carries the header " + word(`${API_MARKER_HEADER}: ${API_MARKER}`) + ". The body is the same as without it.",
    "",
    "## Wait for events",
    "",
    "`GET /api/events` answers the events after a cursor. With `wait=<seconds>` (0 to 25, default 0) it holds the request open until there is one, or until the time is up with an empty list:",
    "",
    "```sh",
    'curl -H "Authorization: Bearer $COLLIE_API_TOKEN" "http://127.0.0.1:8787/api/events?after=<cursor>&wait=25"',
    "```",
    "",
    "- Leave out `after` to start at now: the answer has no events and a `next` cursor. Send `next` as `after` in the next call.",
    "- An event holds ids and states and never text: `session.status` (with the state), `turn.end` and `ask.open`. `ask.open` is for the ask of an agent session; a program's ask (`POST /api/client/ask`) makes no event, so read it with `GET /api/client/ask/<id>` or the mailbox. Delivery is at least once, per machine, so key on the event `id`.",
    "- A `gap` marker means the cursor is older than the events Collie kept, and a `reset` marker means it is from before Collie last started, or is not a cursor. Read the sessions again after either.",
    "- One answer holds at most 256 events. Ask again from `next` until it holds fewer.",
    "- A token can hold 4 waits open at once. The fifth answers `429` with `retry-after`.",
    "- When a token is revoked, switched off or expires while a wait is open, the wait ends within two seconds with `403`.",
    "- Events are per machine. `?host=` is refused with `400`.",
    "",
    ...routesSection(),
    "",
    ...controlSection(),
    "",
    ...ownerSection(),
    "",
    ...placeSection(),
    "",
    ...conversationSection(),
    "",
    ...sendSection(),
    "",
    ...suggestionsSection(),
    "",
    ...mentionSection(),
    "",
    ...seenSection(),
    "",
    ...orderSection(),
    "",
    ...relationSection(),
    "",
    ...parentSection(),
    "",
    "## What this page does not say",
    "",
    "It does not list the fields of an answer. The Type column names the type in the code, and the phone's app reads the same answers. A program that needs one field reads it, and the page promises its name until the `v` in the header moves. A client that talks to a durable agent finds the order of its calls in [For a client program](durable-agents.md#for-a-client-program).",
    "",
    "## The limit",
    "",
    "Any program that runs as you can read a file that holds this token. A level limits mistakes and clients on other machines, not a program on this machine ([Client tokens](tokens.md#the-limit)).",
  ];
  return `${lines.join("\n")}\n`;
}

if (import.meta.main) process.exit(runReferenceCli(process.argv.slice(2), REFERENCE_PAGE, REFERENCE_COMMAND, renderReference()));
