// THE RIGHTS TABLE OF THE HTTP PORT (M109 spec 01). One row per route family of bridge/server.ts, each
// with the level a CLIENT token needs (bridge/client-tokens.ts), or `device`: a paired device only.
//
// DENY BY DEFAULT. `apiFrontGate` (bridge/server.ts) looks a client's request up here before any route
// matches and before any `?host=` forward: no row, a `device` row, or a level the token does not hold
// ({@link holds}) is a refusal. A paired device and the local key never read this table; they keep their
// own gates (`guard`, LOCAL_KEY_ROUTES). http-routes.test.ts reads every `/api/` path off server.ts and
// fails when one has no row here, so a route added later is declared before it ships, and the client rows
// are held to exactly the local key's routes and the local door's read rows (the spec's reach for a
// client in this build: no new operation is exposed), plus two named additions: `GET /api/events` (spec 02),
// whose events hold ids and states and no text (bridge/api/event-wire.ts), and `/api/mcp` (spec 03), the MCP
// endpoint, whose tools read what these rows read and check the token's level again (bridge/api/mcp-tools.ts).
//
// `see` is lists and states, never the text of a screen or a message: where a route's body holds such
// text, `view: "local"` makes a `see` client get the local key's view of it (bridge/local-key.ts), and a
// `read` client the full body. `view: "local-always"` gives every client the view.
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
}

const ID = "[^/]+";

function exact(path: string): RegExp {
  return new RegExp(`^${path.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")}$`, "u");
}

/** Every route family, client rows first. */
export const HTTP_ROUTES: readonly HttpRoute[] = [
  // ── What a client may reach: the local key's routes and the local door's read rows ─────────────────
  { methods: ["GET"], path: exact("/api/snapshot"), level: "see", view: "local", op: "sessions", reason: "the list of spaces, tabs and panes; `see` gets the local key's view, with no title, ask or held send" },
  { methods: ["POST"], path: exact("/api/refresh"), level: "see", op: "sessions", reason: "look now: a fresh listing, which types nothing" },
  { methods: ["GET"], path: exact("/api/config"), level: "see", view: "local", op: "config", reason: "the bridge's settings; `see` gets the local key's view (none of the operator's rows)" },
  { methods: ["GET"], path: exact("/api/crew"), level: "see", op: "machines", reason: "the crew report on a lead; no screen or message text" },
  { methods: ["GET"], path: exact("/api/telemetry"), level: "see", op: "hello", reason: "whether the install ping is on, and which switch decided" },
  { methods: ["GET"], path: exact("/api/tricks"), level: "see", view: "local-always", op: "sessions", reason: "each trick's switch, state and last error; every client gets the local key's view, never a part" },
  { methods: ["GET"], path: exact("/api/update/check"), level: "see", view: "local-always", op: "machines", reason: "the crew's update verdicts; every client gets the local key's view, never the log tail" },
  { methods: ["GET"], path: exact("/api/events"), level: "see", op: "events", reason: "the events after a cursor, waiting up to 25 seconds for one: ids and states, never text; `?host=` is refused, events are per machine" },
  { methods: ["POST", "GET", "DELETE"], path: exact("/api/mcp"), level: "see", op: "mcp", reason: "the MCP server for an agent's client: one JSON-RPC message per POST, three read tools, each held to the token's level; GET and DELETE answer 405; client tokens only" },
  { methods: ["GET"], path: new RegExp(`^/api/pane/${ID}$`, "u"), level: "read", op: "read", reason: "a pane's screen, masked" },
  { methods: ["GET"], path: new RegExp(`^/api/pane/${ID}/(?:chat|history|pins|claude-commands)$`, "u"), level: "read", op: "chat", reason: "the Chat view, the scrollback, the pins and the composer's command list of a pane" },
  { methods: ["GET"], path: new RegExp(`^/api/blobs/${ID}$`, "u"), level: "read", op: "chat", reason: "a picture a Chat view names, by its hash" },
  { methods: ["GET"], path: exact("/api/durable/conversations"), level: "read", op: "chat", reason: "a durable agent's conversations" },
  { methods: ["GET"], path: new RegExp(`^/api/durable/conversation/${ID}/items$`, "u"), level: "read", op: "chat", reason: "one durable conversation's items" },
  { methods: ["GET"], path: exact("/api/send/receipts"), level: "read", op: "send.receipts", reason: "the receipts of a pane's recent sends" },

  // ── A paired device only ───────────────────────────────────────────────────────────────────────────
  { methods: "*", path: /^\/api\/pair(?:\/.*)?$/u, level: "device", op: "pair", reason: "pairing: open routes for an unpaired phone, and the approve of a paired one; never a client" },
  { methods: "*", path: /^\/api\/devices(?:\/.*)?$/u, level: "device", op: "devices", reason: "the paired devices and their revoke" },
  { methods: "*", path: /^\/api\/(?:send|ask)(?:\/.*)?$/u, level: "device", op: "send", reason: "a send, its cancel, and an answer to a dialog (spec 04 and 06)" },
  { methods: "*", path: new RegExp(`^/api/pane/${ID}(?:/.*)?$`, "u"), level: "device", op: "send", reason: "every other pane route: input, upload, close, rename, focus, pins writes, Files, Changes, subagents, WalkyTalky" },
  { methods: "*", path: /^\/api\/(?:tab|space|workspace|launch|launchers|worktree)(?:\/.*)?$/u, level: "device", op: "control", reason: "structure and starts: tabs, spaces, launches, launchers, worktrees, the workspace Files and Changes views (spec 05)" },
  { methods: "*", path: /^\/api\/(?:sent|folders|accounts|machines|project-picture)(?:\/.*)?$/u, level: "device", op: "device", reason: "the sent lines, folder browsing, agent accounts, machine history and alerts, project pictures" },
  { methods: "*", path: /^\/api\/(?:tricks|hill|trick-views|walky)(?:\/.*)?$/u, level: "device", op: "device", reason: "tricks (but the list above), the Hill, the agent views and WalkyTalky" },
  { methods: "*", path: /^\/api\/(?:report|surface|diag|cache-rules|mux|fonts)(?:\/.*)?$/u, level: "device", op: "device", reason: "the report context, the Surface debug read, diagnostics, cache rules, the mux logo and the fonts" },
  { methods: "*", path: /^\/api\/(?:subscribe|notifications)(?:\/.*)?$/u, level: "device", op: "device", reason: "push and notification settings" },
  { methods: "*", path: /^\/api\/(?:update|telemetry|stt|math|themes)(?:\/.*)?$/u, level: "device", op: "device", reason: "updates (but the check above), telemetry writes and trouble reports, speech, math packs, themes" },
  { methods: "*", path: /^\/api\/(?:durable|blobs|config|crew|snapshot|refresh)(?:\/.*)?$/u, level: "device", op: "device", reason: "any other method or path under the families a client reads above" },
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

/** Whether a client of `level` gets the local key's view of this route's body instead of the full one. */
export function clientGetsLocalView(pathname: string, method: string, level: Right): boolean {
  const row = httpRouteOf(pathname, method);
  if (row === undefined) return true;
  if (row.view === "local-always") return true;
  return row.view === "local" && !holds(level, "read");
}
