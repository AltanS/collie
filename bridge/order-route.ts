// `POST /api/order`: MOVE ONE ROW TO ANOTHER PLACE IN ITS LIST (ADR 0202, pull request 708).
//
// One route for the four levels, made for every client (the phone, the desk, collie-tui, an owner token):
//
//   { "requestId": "<8 to 64 of A-Z a-z 0-9 _ ->", "level": "group" | "space" | "tab" | "pane",
//     "id": "<the row's id>", "before": "<the id of the row it goes in front of>" | null }
//
// `before` and not an index: a client may filter rows, and a poll may add one between the read and the tap;
// the same move twice gives the same order. `null` is the end. The parent is implied: a space moves among the
// spaces of its session, a tab among the tabs of its space, a pane among the panes of its tab, a group among
// the groups of this machine. A machine is not a level: the lead stays first, then its members.
//
// Where the multiplexer can move the row itself (the adapter's `moveSpace` and `moveTab`: Herdr spaces and
// tabs, tmux tabs), the move is made there and Collie's own list for that parent is dropped, so the
// multiplexer's own interface agrees (`via: "mux"`). Everywhere else the bridge keeps its own list in
// `order.json` (`via: "collie"`), applied on every poll (bridge/order-store.ts `applyOrder`) and, right after
// such a move and before its receipt goes out, to the rows of the last poll (`placeNow`), so the next answer
// already shows it. A group is always Collie's list, and so is a pane: a pane "move" in a multiplexer is a swap
// in the split layout. The `via` of an `unchanged` answer names who would have moved the row: `mux` where the
// adapter has the move for that level, else `collie`.
//
// THE ANSWER is HTTP 200 `{ ok: true, receipt: { requestId, outcome, via, order } }`: `outcome` is `moved` or
// `unchanged` (the row already stood there), `order` the ids of the parent's rows in their new order. A
// refusal is a real status and `{ ok: false, code, error }` (bridge/error-codes.ts ORDER_STATUS), as the start
// route answers. The request id makes it ONCE PER REQUEST ID: server.ts keeps the first answer for ten
// minutes and answers a retry with it without moving again; the same id with another body is
// `409 order.id_reused`. Program text never enters here: ids only, in the receipt and in the audit line.
//
// ONE AT A TIME: the moves of a bridge run one after the other (`OrderLane`), and each reads its list as the
// moves before it left it, also before the next poll draws it. Through the multiplexer, `order` is the order
// the bridge computed, not read back: a row the multiplexer did not move as asked shows on the next poll.

import { apiError, ORDER_STATUS, type OrderStatusCode } from "./error-codes.ts";
import type { JsonValue } from "./json.ts";
import type { MuxAdapter } from "./mux/types.ts";
import { movedKeys, orderRows, ORDER_KEY_MAX, ORDER_LEVELS, type OrderLevel, type OrderStore, type OrderTarget } from "./order-store.ts";
import type { AgentView, TabView, WorkspaceView } from "./types.ts";
import { asJsonObject, asJsonString } from "../web/src/lib/json.ts";
import { REQUEST_ID } from "../web/src/lib/surface/send.ts";

/** One move, as the body names it. */
export interface OrderRequest {
  readonly requestId: string;
  readonly level: OrderLevel;
  readonly id: string;
  readonly before: string | null;
}

/** The receipt of a move. */
export interface OrderReceipt {
  readonly requestId: string;
  readonly outcome: "moved" | "unchanged";
  readonly via: "mux" | "collie";
  readonly order: readonly string[];
}

export interface OrderAnswer {
  readonly ok: true;
  readonly receipt: OrderReceipt;
}

export interface OrderRefusal {
  readonly ok: false;
  readonly code: OrderStatusCode;
  readonly error: string;
}

/** What the route answers: the status and the body. server.ts writes it as JSON. */
export interface OrderResult {
  readonly status: number;
  readonly body: OrderAnswer | OrderRefusal;
}

/** A refusal with the status {@link ORDER_STATUS} gives its code. */
export function orderRefusal(code: OrderStatusCode, reason?: string): OrderResult {
  const { error } = apiError(code, reason === undefined ? undefined : { reason });
  return { status: ORDER_STATUS[code], body: { ok: false, code, error } };
}

/** A row id as the route takes one: a non-empty string no longer than the store keeps. */
function rowId(value: JsonValue | undefined): string | undefined {
  const id = asJsonString(value);
  return id !== undefined && id.length > 0 && id.length <= ORDER_KEY_MAX ? id : undefined;
}

/** The body, or `order.bad_body`. Strict: every field must be there and of its kind; `before` may be null. */
export function parseOrderBody(value: JsonValue | undefined): OrderRequest | OrderResult {
  const fields = asJsonObject(value);
  if (fields === undefined) return orderRefusal("order.bad_body");
  const requestId = asJsonString(fields.requestId);
  const level = ORDER_LEVELS.find((one) => one === fields.level);
  const id = rowId(fields.id);
  const before = fields.before === null ? null : rowId(fields.before);
  if (requestId === undefined || !REQUEST_ID.test(requestId) || level === undefined || id === undefined || before === undefined || before === id) {
    return orderRefusal("order.bad_body");
  }
  return { requestId, level, id, before };
}

/** What the route reads of one session: its rows as the engine last answered them. */
export interface OrderRows {
  readonly agents: readonly AgentView[];
  readonly shellPanes: readonly AgentView[];
  readonly workspaces: readonly WorkspaceView[];
  readonly tabs: readonly TabView[];
}

/** The list a move acts on: which stored list it is, and the ids in the order drawn now. */
interface Siblings {
  readonly target: OrderTarget;
  readonly ids: readonly string[];
}

/** The siblings of the row a request names, in the order the bridge answers now; null when the row is not there. */
export function siblingsOf(request: OrderRequest, session: string, rows: OrderRows, groups: readonly string[]): Siblings | null {
  if (request.level === "group") return groups.includes(request.id) ? { target: { level: "group" }, ids: groups } : null;
  if (request.level === "space") {
    const ids = rows.workspaces.map((w) => w.workspaceId);
    return ids.includes(request.id) ? { target: { level: "space", session }, ids } : null;
  }
  if (request.level === "tab") {
    const spaceId = rows.tabs.find((t) => t.tabId === request.id)?.workspaceId;
    if (spaceId === undefined) return null;
    return { target: { level: "tab", session, spaceId }, ids: rows.tabs.filter((t) => t.workspaceId === spaceId).map((t) => t.tabId) };
  }
  const panes = [...rows.agents, ...rows.shellPanes];
  const tabId = panes.find((p) => p.paneId === request.id)?.tabId;
  if (tabId === undefined) return null;
  const inTab = panes.filter((p) => p.tabId === tabId).toSorted((a, b) => (a.tabPosition ?? 0) - (b.tabPosition ?? 0));
  return { target: { level: "pane", session, tabId }, ids: inTab.map((p) => p.paneId) };
}

/** How long a move the multiplexer made stands in for the poll that has not shown it yet. */
export const ORDER_PENDING_MS = 10_000;

/** A move the multiplexer made: the list the bridge drew before it, and the order after it. */
interface PendingMove {
  readonly seen: readonly string[];
  readonly order: readonly string[];
  readonly at: number;
}

/**
 * THE MOVES OF ONE BRIDGE, ONE AT A TIME, OVER THE ORDER THEY LEFT. The engine's rows change only when the
 * next poll ends, so a second move right after a first one (two quick drags, two devices) would read the old
 * order and undo the first. So moves run one after the other ({@link run}), and each reads its list as the
 * moves before it left it: Collie's own list from the store, which a move writes at once, and the order a
 * multiplexer move made, until a poll shows the list changed or {@link ORDER_PENDING_MS} passed.
 */
export class OrderLane {
  private tail: Promise<unknown> = Promise.resolve();
  private readonly pending = new Map<string, PendingMove>();

  constructor(private readonly now: () => number = Date.now) {}

  /** Run one move after every move before it has answered. */
  run<T>(move: () => Promise<T>): Promise<T> {
    const next = this.tail.then(move, move);
    this.tail = next.catch(() => undefined);
    return next;
  }

  /** The order a multiplexer move left for this list, while the engine still draws `drawn` as before it. */
  overlay(key: string, drawn: readonly string[]): readonly string[] | undefined {
    const pending = this.pending.get(key);
    if (pending === undefined) return undefined;
    const fresh = this.now() - pending.at < ORDER_PENDING_MS && pending.seen.length === drawn.length && pending.seen.every((id, i) => id === drawn[i]);
    if (fresh) return pending.order;
    this.pending.delete(key);
    return undefined;
  }

  /** Remember the order a multiplexer move left, or forget it (`null`) when Collie's own list now holds it. */
  note(key: string, seen: readonly string[], order: readonly string[] | null): void {
    if (order === null) this.pending.delete(key);
    else this.pending.set(key, { seen, order, at: this.now() });
  }
}

/** Everything one move needs. */
export interface OrderDeps {
  /** The session the move is in (`?session=`, or the primary). */
  readonly session: string;
  /** The session's rows as the engine last answered them, read when the move's turn comes. */
  readonly rows: () => OrderRows;
  /** This machine's group names in the order the snapshot answers them, read when the move's turn comes. */
  readonly groups: () => readonly string[];
  readonly mux: Pick<MuxAdapter, "moveSpace" | "moveTab">;
  readonly store: Pick<OrderStore, "set" | "list">;
  /** One per bridge: the moves one at a time, and what the next poll has not shown yet. */
  readonly lane: OrderLane;
  /** Called after a move, so the next poll comes at once. */
  readonly poke: () => void;
  /**
   * Called after a move Collie keeps itself (`via: "collie"`), before the receipt goes out: the engine
   * places its rows by the stored order at once, so the next answer shows the move (`StateEngine.applyOrderNow`).
   */
  readonly placeNow?: () => void;
  /** The audit line of a move that happened. */
  readonly audit: (detail: { level: OrderLevel; id: string; before: string | null; via: "mux" | "collie" }) => void;
}

/** Move one row, after every move before it. Never throws: every failure is a refusal with its status. */
export function orderMove(request: OrderRequest, deps: OrderDeps): Promise<OrderResult> {
  return deps.lane.run(() => moveNow(request, deps));
}

/** One move, its turn come. */
async function moveNow(request: OrderRequest, deps: OrderDeps): Promise<OrderResult> {
  const drawn = siblingsOf(request, deps.session, deps.rows(), deps.groups());
  if (drawn === null || (request.before !== null && !drawn.ids.includes(request.before))) return orderRefusal("order.unknown_row");
  // The list as the moves before this one left it, which the engine may not draw yet: Collie's own list
  // first (the store has it at once), then the order a multiplexer move made that no poll has shown.
  const key = JSON.stringify(drawn.target);
  const stored = orderRows(drawn.ids, (id) => id, deps.store.list(drawn.target));
  const ids = orderRows(stored, (id) => id, deps.lane.overlay(key, drawn.ids));
  const next = movedKeys(ids, request.id, request.before);
  const moveInMux = request.level === "space" ? deps.mux.moveSpace?.bind(deps.mux) : request.level === "tab" ? deps.mux.moveTab?.bind(deps.mux) : undefined;
  const answer = (outcome: OrderReceipt["outcome"], via: OrderReceipt["via"]): OrderResult => ({
    status: 200,
    body: { ok: true, receipt: { requestId: request.requestId, outcome, via, order: next } },
  });
  if (next.every((id, i) => id === ids[i])) return answer("unchanged", moveInMux === undefined ? "collie" : "mux");
  let via: OrderReceipt["via"] = "collie";
  if (moveInMux !== undefined) {
    const moved = await moveInMux(request.id, request.before);
    if (!moved.ok) return moved.reason === "gone" ? orderRefusal("order.unknown_row") : orderRefusal("order.mux_failed", moved.detail);
    if (moved.value === "moved") via = "mux";
  }
  // A move the multiplexer made drops Collie's own list for that parent, so the multiplexer's order shows.
  await deps.store.set(drawn.target, via === "mux" ? null : next);
  deps.lane.note(key, drawn.ids, via === "mux" ? next : null);
  deps.audit({ level: request.level, id: request.id, before: request.before, via });
  if (via === "collie") deps.placeNow?.();
  deps.poke();
  return answer("moved", via);
}

/** This machine's groups in the order the snapshot answers them: the stored order over the registry's. */
export function orderedGroups<T extends { readonly name: string }>(sessions: readonly T[], stored: readonly string[] | undefined): T[] {
  return orderRows(sessions, (s) => s.name, stored);
}
