// WHAT THE LOCAL DOOR ANSWERS, AND NOTHING ELSE (the local door, ADR 0181).
//
// DENY BY DEFAULT, BY A TABLE. {@link DOOR_ROUTES} names every method and path the door serves, each with
// the reason and the operation of the local API's table (`bridge/api/operations.ts`) it moves to. The
// door's dispatch (`doorFetch` in bridge/server.ts) answers 404 to every other request before any route
// runs, and `guard` refuses a door request on a path outside the table too, so a route added later is off
// the door until someone adds its row here with a reason. The owner chose the reach on 2026-11-24: the
// list, a pane's screen and Chat reads, a send through the Send Protocol, keys, an answer to a dialog by
// its id, and the reads of the config and the crew. Off, in this build: pairing and devices, crew trust,
// updates, every tricks route, the Hill, WalkyTalky, uploads, push, config writes, structural writes
// (tabs, spaces, launches, worktrees, close, rename, focus), the Files and Changes views, the static app.
//
// THE PATH BACK TO ONE API. Every row names `op`, the table operation that will carry it. When the table
// gains an operation of equal power, the door serves it as JSON lines on the same socket, the row is
// marked `moved`, and one release later it leaves the door. A row with no `op` fails door.test.ts.

import { asJsonString, type JsonValue } from "../../web/src/lib/json.ts";
import { MARKER_ENV_NAMES, type MarkerEnv } from "../beacon/env-markers.ts";

/** One route the door serves. */
export interface DoorRoute {
  readonly method: "GET" | "POST" | "DELETE";
  /** An anchored pattern: an exact path ({@link exact}), or a path with an id in it. */
  readonly path: RegExp;
  /** Whether it writes: a write keeps its request id, its receipt and its audit line. */
  readonly write: boolean;
  readonly reason: string;
  /** The operation of the local API's table this row moves to (bridge/api/operations.ts). */
  readonly op: string;
  /**
   * A write only: why a repeat does not act twice (round 2 of the review, item 13). `key` names what makes
   * it idempotent; `proof` names the test that shows a repeat does not act twice, as `<file> › <title>`.
   */
  readonly repeat?: { readonly key: string; readonly proof: string };
}

/** The anchored pattern of one exact path. */
function exact(path: string): RegExp {
  return new RegExp(`^${path.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")}$`, "u");
}

/** One pane id segment, as the front door's PANE_ROUTE reads it. */
const PANE = "[^/]+";

/** Every route the door serves. Exact method; the query is the route's own business. */
export const DOOR_ROUTES: readonly DoorRoute[] = [
  { method: "GET", path: exact("/api/health"), write: false, reason: "what the client found: instance, version, mode, port and the bridge's pid (the door's own body)", op: "hello" },
  { method: "GET", path: exact("/api/snapshot"), write: false, reason: "the list of spaces, tabs and panes, as a paired phone reads it", op: "sessions" },
  { method: "POST", path: exact("/api/refresh"), write: false, reason: "look now: a fresh listing, which types nothing", op: "sessions" },
  { method: "GET", path: new RegExp(`^/api/pane/${PANE}$`), write: false, reason: "a pane's screen", op: "read" },
  { method: "GET", path: new RegExp(`^/api/pane/${PANE}/chat$`), write: false, reason: "the Chat view of a pane", op: "chat" },
  { method: "GET", path: new RegExp(`^/api/pane/${PANE}/history$`), write: false, reason: "the scrollback the journal holds", op: "chat" },
  { method: "GET", path: new RegExp(`^/api/pane/${PANE}/pins$`), write: false, reason: "the pinned messages the Chat view shows", op: "chat" },
  { method: "GET", path: new RegExp(`^/api/pane/${PANE}/claude-commands$`), write: false, reason: "the composer's command list", op: "chat" },
  { method: "GET", path: /^\/api\/blobs\/[^/]+$/, write: false, reason: "a picture the Chat view of a pi or omp pane names, by its hash", op: "chat" },
  { method: "GET", path: exact("/api/durable/conversations"), write: false, reason: "a durable agent's conversations, the Chat view of a pane with no screen", op: "chat" },
  { method: "GET", path: /^\/api\/durable\/conversation\/[^/]+\/items$/, write: false, reason: "one durable conversation's items", op: "chat" },
  { method: "GET", path: exact("/api/send/receipts"), write: false, reason: "the receipts of a pane's recent sends, with the caller of each", op: "send.receipts" },
  { method: "GET", path: exact("/api/config"), write: false, reason: "the bridge's settings as a paired phone reads them; it holds no token, key or trust record", op: "config" },
  { method: "GET", path: exact("/api/crew"), write: false, reason: "the crew report on a lead; 404 on a member and on a solo instance", op: "machines" },
  { method: "POST", path: exact("/api/send"), write: true, reason: "a send through the Send Protocol, by request id", op: "send", repeat: { key: "the Send Protocol's request id (`id`), with a digest of the text", proof: "bridge/surface/protocol.door.test.ts › a retry with the same id answers the first receipt and types nothing again" } },
  { method: "DELETE", path: /^\/api\/send\/[^/]+$/, write: true, reason: "the cancel of a queued send, by its request id", op: "send.cancel", repeat: { key: "a cancel by the request id: a second one finds the row ended and only dismisses it; it never presses a key", proof: "bridge/surface/protocol.held-send.test.ts › Cancel ends a held send cancelled and leaves no file; an ended row is dismissed; the counters take the cancel" } },
  { method: "DELETE", path: new RegExp(`^/api/pane/${PANE}/held$`), write: true, reason: "the cancel of a queued send, by the pane it sits on", op: "send.cancel", repeat: { key: "a cancel by the request id (`request`), the same as above", proof: "bridge/surface/protocol.held-send.test.ts › Cancel ends a held send cancelled and leaves no file; an ended row is dismissed; the counters take the cancel" } },
  { method: "POST", path: new RegExp(`^/api/pane/${PANE}/reply$`), write: true, reason: "a reply: text with a submit goes through the Send Protocol; raw text or a bare Enter does not, and the door needs its id", op: "send", repeat: { key: "the Send Protocol's request id for a submitted text; the door's receipts (uid, pane, id, body digest) for raw text and a bare Enter", proof: "bridge/door/door-round2.test.ts › a raw reply with the same id types once, and another body under the id is refused" } },
  { method: "POST", path: new RegExp(`^/api/pane/${PANE}/keys$`), write: true, reason: "keys; the door needs an id, and the binding when a dialog is open", op: "keys", repeat: { key: "the door's receipts: uid, pane, id and a digest of the body, ten minutes, 2xx only", proof: "bridge/door/door-server.test.ts › keys keep their id: a retry with the same id answers the first answer and presses nothing" } },
  { method: "POST", path: new RegExp(`^/api/pane/${PANE}/send$`), write: true, reason: "a send to a durable agent, by request id (ADR 0101)", op: "send", repeat: { key: "the control receipt's request id, with a digest of the pane and the request", proof: "bridge/durable/control.test.ts › request id: a repeat returns the receipt and sends nothing a second time" } },
  { method: "POST", path: /^\/api\/ask\/[^/]+$/, write: true, reason: "an answer to a dialog, by its id and hash", op: "ask.answer", repeat: { key: "the ask's id, spent once: the same hash and option replay, another one is refused", proof: "bridge/surface/ask.test.ts › the same id twice: the same answer returns the first receipt, another answer is refused ask_answered" } },
  { method: "POST", path: new RegExp(`^/api/pane/${PANE}/answer$`), write: true, reason: "an answer to a durable agent's ask, by its id and revision (ADR 0100)", op: "ask.answer", repeat: { key: "the answer receipt's request id, with a digest of what was asked", proof: "bridge/durable/answer.test.ts › taken: the program resolves the ask once, and a replay asks it nothing" } },
];

/** The row that serves this method and path, or undefined. */
export function doorRouteOf(pathname: string, method: string): DoorRoute | undefined {
  return DOOR_ROUTES.find((r) => r.method === method && r.path.test(pathname));
}

/** Whether the door serves this method and path. */
export function isDoorRoute(pathname: string, method: string): boolean {
  return doorRouteOf(pathname, method) !== undefined;
}

/**
 * The only headers a door request carries into the routes (round 2 of the review, 2026-11-24): what a
 * client needs to say what it sends and what it reads, and its own label. Every other header is left
 * out by the listener, a credential, a browser's and every proxy identity the TCP gates read included;
 * `host` is set to the fixed `door`, and the length is the length of the body the door read. Why an
 * allow-list: a Request a route derives from a door request is not in the mark and meets the TCP gates
 * with a null peer address, which `isLoopbackPeer` reads as loopback; it must then carry nothing a gate
 * could take as a token or an identity, and a header a later gate learns to read must not pass by default.
 */
export const DOOR_ALLOWED_HEADERS: readonly string[] = ["content-type", "accept", "accept-encoding", "if-none-match", "collie-caller", "collie-caller-markers"];

/** Whether the listener passes header `name` to the routes. */
export function doorKeepsHeader(name: string): boolean {
  return DOOR_ALLOWED_HEADERS.includes(name.toLowerCase());
}

/** The one Host a door request carries. */
export const DOOR_HOST = "door";

/**
 * Whether a keys body names a binding the door counts (decision 3): `expected_prompt` as a string that is
 * not empty after a trim, or a list of strings whose joined text is not empty after a trim. An empty or
 * whitespace binding, `null`, or any other shape is unbound on the door. The phone's path keeps its own
 * rule (`expectedPrompt` in bridge/server.ts).
 */
export function doorBindingNamed(value: JsonValue | undefined): boolean {
  const one = asJsonString(value);
  if (one !== undefined) return one.trim().length > 0;
  if (!Array.isArray(value)) return false;
  const parts = value.map((part) => asJsonString(part));
  if (parts.some((part) => part === undefined)) return false;
  return parts.join("\n").trim().length > 0;
}

/** The header that carries the caller's own name: the door's hello. */
export const DOOR_CALLER_HEADER = "collie-caller";

/** The longest label kept. */
export const DOOR_LABEL_MAX = 40;

/**
 * The caller's label as it is logged: letters, digits and `._/-`, at most {@link DOOR_LABEL_MAX}
 * characters, else `unnamed`. Untrusted text: it never decides anything.
 */
export function doorLabel(raw: string | null | undefined): string {
  const value = (raw ?? "").trim();
  if (value.length === 0 || value.length > DOOR_LABEL_MAX || !/^[A-Za-z0-9._/-]+$/u.test(value)) return "unnamed";
  return value;
}

/**
 * The header that carries the caller's own pane markers: the variables of `MARKER_ENV_NAMES` from its
 * environment, form-encoded (`TMUX_PANE=%253&TMUX=...`). A client sends them so that a client started in an
 * agent's pane by accident is refused where the bridge cannot read the caller's environment. The caller's
 * word: it can refuse, never allow.
 */
export const DOOR_MARKERS_HEADER = "collie-caller-markers";

/** The longest markers header read; a longer one is ignored. */
export const DOOR_MARKERS_MAX = 4096;

/** The marker variables a {@link DOOR_MARKERS_HEADER} names, or undefined when it names none. */
export function doorCallerMarkers(raw: string | null | undefined): MarkerEnv | undefined {
  if (raw === null || raw === undefined || raw.length === 0 || raw.length > DOOR_MARKERS_MAX) return undefined;
  const params = new URLSearchParams(raw);
  const env: Record<string, string> = {};
  for (const name of MARKER_ENV_NAMES) {
    const value = params.get(name);
    if (value !== null && value.length > 0) env[name] = value;
  }
  return Object.keys(env).length === 0 ? undefined : env;
}
