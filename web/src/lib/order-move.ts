// WHERE A MOVE PUTS A ROW (ADR 0202, pull request 708).
//
// `POST /api/order` names the row a moved row goes in front of (`before`), or `null` for the end, never an index:
// a poll may add a row between the read and the tap, and the same move twice gives the same order. These functions
// turn what a person did (a Move entry, a drop between two rows) into that `before`, from the ids drawn on screen.
//
// PURE. No React, no store, no word.

import type { PaneRelationSource } from "./types";

/** The four Move entries: one step back (up, or left in a strip), one step forward, to the start, to the end. */
export type MoveStep = "back" | "forward" | "start" | "end";

/** Where a row stands in its list: at the start, at the end, both (alone), or neither. Undefined: not in it. */
export interface MoveEdges {
  readonly atStart: boolean;
  readonly atEnd: boolean;
}

export function moveEdges(ids: readonly string[], id: string): MoveEdges | undefined {
  const at = ids.indexOf(id);
  if (at < 0) return undefined;
  return { atStart: at === 0, atEnd: at === ids.length - 1 };
}

/**
 * The `before` of one Move entry: the id the row goes in front of, `null` for the end, `undefined` when the step
 * moves nothing (the row already stands at that edge, or is not in the list).
 */
export function beforeForStep(ids: readonly string[], id: string, step: MoveStep): string | null | undefined {
  const at = ids.indexOf(id);
  if (at < 0) return undefined;
  const last = ids.length - 1;
  switch (step) {
    case "back":
      return at > 0 ? ids[at - 1] : undefined;
    case "forward":
      return at < last ? (ids[at + 2] ?? null) : undefined;
    case "start":
      return at > 0 ? ids[0] : undefined;
    case "end":
      return at < last ? null : undefined;
  }
}

/**
 * The `before` of a drop at gap `gap` (0 is in front of the first row, `ids.length` after the last), counted in the
 * list as drawn with the dragged row still in it. `undefined` when the drop leaves the row where it was: a press
 * that did not move, or a drop on either side of the row itself, moves nothing.
 */
export function beforeForDrop(ids: readonly string[], id: string, gap: number): string | null | undefined {
  const at = ids.indexOf(id);
  if (at < 0 || !Number.isInteger(gap) || gap < 0 || gap > ids.length) return undefined;
  if (gap === at || gap === at + 1) return undefined;
  return ids[gap] ?? null;
}

/** What {@link paneSiblings} reads of a pane: its address and its place in its tab. */
export interface PanePlace {
  readonly paneId: string;
  readonly tabId: string;
  readonly host?: string | undefined;
  readonly session?: string | undefined;
  readonly tabPosition?: number | undefined;
}

/**
 * The ids of the panes that share a pane's tab on its machine and in its session, in their place order: the list a
 * pane moves in (ADR 0202, a pane moves among the panes of its tab). The same order `byPlaceInTab` gives the list.
 */
export function paneSiblings(panes: readonly PanePlace[], pane: PanePlace): string[] {
  return panes
    .filter((p) => p.tabId === pane.tabId && (p.host ?? "") === (pane.host ?? "") && (p.session ?? "") === (pane.session ?? ""))
    .toSorted((a, b) => (a.tabPosition ?? Number.MAX_SAFE_INTEGER) - (b.tabPosition ?? Number.MAX_SAFE_INTEGER) || a.paneId.localeCompare(b.paneId))
    .map((p) => p.paneId);
}

/**
 * What decides whether a row can be moved by hand (ADR 0202, addendum of 2026-12-02). The drag and the menu's Move
 * entries both read {@link canReorder}, so a row that drags has Move entries and a row that has none does not drag;
 * such a row's hold opens its menu at the hold's mark, as before.
 */
export interface ReorderFacts {
  /** `order` of `/api/config` for the machine the list moves rows on; absent: no route (an older bridge or member). */
  readonly route: number | undefined;
  /** This device may write there: paired, not read only, not a saved copy, no write block for that machine. */
  readonly writable: boolean;
  /** The list draws in place order. The activity and cache views are a view choice, not an order. Default true. */
  readonly placeOrder?: boolean;
  /** A search narrows the list: a drop among the rows left would name a place the person cannot see. */
  readonly filtered?: boolean;
  /** The row draws under its parent (ADR 0204): it moves with its parent, never alone. */
  readonly nested?: boolean;
}

/** The gap a point stands at among the rows: how many rows have their middle before it, on the axis. */
export function gapAt(rects: readonly { readonly start: number; readonly size: number }[], at: number): number {
  return rects.filter((r) => r.start + r.size / 2 < at).length;
}

/** One movable row in a space's list: its pane id and the tab it belongs to. */
export interface SpaceRow {
  readonly id: string;
  readonly tabId: string;
}

/** One move across a space: either a pane inside its tab or its whole tab in the space. */
export interface SpaceMove {
  readonly level: "pane" | "tab";
  readonly id: string;
  readonly before: string | null;
}

/** Distinct tab ids in the order they first appear in `rows`. */
function distinctTabIds(rows: readonly SpaceRow[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const r of rows) {
    if (seen.has(r.tabId)) continue;
    seen.add(r.tabId);
    out.push(r.tabId);
  }
  return out;
}

/**
 * Whether `gap` (0..rows.length, counted with the dragged row still in `rows`) is a valid drop gap for `id`.
 * A gap between two rows of one other tab is not valid: a tab cannot land inside another tab.
 */
export function isValidSpaceGap(rows: readonly SpaceRow[], id: string, gap: number): boolean {
  const at = rows.findIndex((r) => r.id === id);
  if (at < 0 || !Number.isInteger(gap) || gap < 0 || gap > rows.length) return false;
  if (gap === at || gap === at + 1) return true;
  const row = rows[at]!;
  const without = rows.filter((_, i) => i !== at);
  const ins = gap <= at ? gap : gap - 1;
  const prev = without[ins - 1];
  const next = without[ins];
  if (prev !== undefined && next !== undefined && prev.tabId === next.tabId && prev.tabId !== row.tabId) return false;
  return true;
}

/**
 * The nearest valid drop gap for `id` when its dragged centre is at `at` on the axis. When `at` falls inside
 * another tab's multi-row block, snaps to the edge of that block closer to `at` (before or after the block).
 */
export function snapSpaceGap(
  rows: readonly SpaceRow[],
  rects: readonly { readonly start: number; readonly size: number }[],
  id: string,
  at: number,
): number {
  return snapToValidGap(rows, rects, id, gapAt(rects, at), at);
}

/** {@link snapSpaceGap} for a gap the caller already named (`raw`): the same gap when valid, else the nearest valid one. */
export function snapToValidGap(
  rows: readonly SpaceRow[],
  rects: readonly { readonly start: number; readonly size: number }[],
  id: string,
  raw: number,
  at: number,
): number {
  if (isValidSpaceGap(rows, id, raw)) return raw;
  let lo = raw - 1;
  while (lo > 0 && !isValidSpaceGap(rows, id, lo)) lo -= 1;
  let hi = raw + 1;
  while (hi < rows.length && !isValidSpaceGap(rows, id, hi)) hi += 1;
  const first = rects[lo];
  const last = rects[hi - 1];
  if (first === undefined || last === undefined) return lo;
  const mid = (first.start + last.start + last.size) / 2;
  return at < mid ? lo : hi;
}

/**
 * What a drop of row `id` at `gap` (0..rows.length, with `id` still in `rows`) writes across its whole space:
 * - `next` is in `T(R)` -> pane move before `next`;
 * - else `prev` is in `T(R)` -> pane move to end of its tab (`before: null`);
 * - else -> tab move of `T(R)` before `T(next)` (or `null` for the end).
 * Returns `undefined` for an invalid gap (between two rows of one other tab) or a drop that changes nothing.
 */
export function moveForDrop(rows: readonly SpaceRow[], id: string, gap: number): SpaceMove | undefined {
  const at = rows.findIndex((r) => r.id === id);
  if (at < 0 || !Number.isInteger(gap) || gap < 0 || gap > rows.length) return undefined;
  if (gap === at || gap === at + 1) return undefined;
  const row = rows[at]!;
  const without = rows.filter((_, i) => i !== at);
  const ins = gap <= at ? gap : gap - 1;
  const prev = without[ins - 1];
  const next = without[ins];
  if (prev !== undefined && next !== undefined && prev.tabId === next.tabId && prev.tabId !== row.tabId) return undefined;
  if (next !== undefined && next.tabId === row.tabId) {
    const paneIds = rows.filter((r) => r.tabId === row.tabId).map((r) => r.id);
    const pi = paneIds.indexOf(id);
    const bi = paneIds.indexOf(next.id);
    if (bi === pi || bi === pi + 1) return undefined;
    return { level: "pane", id, before: next.id };
  }
  if (prev !== undefined && prev.tabId === row.tabId) {
    const paneIds = rows.filter((r) => r.tabId === row.tabId).map((r) => r.id);
    if (paneIds.indexOf(id) === paneIds.length - 1) return undefined;
    return { level: "pane", id, before: null };
  }
  const before = next === undefined ? null : next.tabId;
  const tabIds = distinctTabIds(rows);
  const ti = tabIds.indexOf(row.tabId);
  if (before === null) {
    if (ti === tabIds.length - 1) return undefined;
  } else {
    const bi = tabIds.indexOf(before);
    if (bi === ti || bi === ti + 1) return undefined;
  }
  return { level: "tab", id: row.tabId, before };
}

/**
 * What a Move menu entry writes for row `id` across its whole space, agreeing with {@link moveForDrop}:
 * inside a tab it moves the pane; at a tab's edge (or when alone in its tab) it moves the whole tab.
 */
export function moveForStep(rows: readonly SpaceRow[], id: string, step: MoveStep): SpaceMove | undefined {
  const row = rows.find((r) => r.id === id);
  if (row === undefined) return undefined;
  const tabRows = rows.filter((r) => r.tabId === row.tabId);
  const pi = tabRows.findIndex((r) => r.id === id);
  const tabIds = distinctTabIds(rows);
  const ti = tabIds.indexOf(row.tabId);
  const lastPane = tabRows.length - 1;
  const lastTab = tabIds.length - 1;
  switch (step) {
    case "back":
      if (pi > 0) return { level: "pane", id, before: tabRows[pi - 1]!.id };
      return ti > 0 ? { level: "tab", id: row.tabId, before: tabIds[ti - 1]! } : undefined;
    case "forward":
      if (pi < lastPane) return { level: "pane", id, before: tabRows[pi + 2]?.id ?? null };
      return ti < lastTab ? { level: "tab", id: row.tabId, before: tabIds[ti + 2] ?? null } : undefined;
    case "start":
      if (pi > 0) return { level: "pane", id, before: tabRows[0]!.id };
      return ti > 0 ? { level: "tab", id: row.tabId, before: tabIds[0]! } : undefined;
    case "end":
      if (pi < lastPane) return { level: "pane", id, before: null };
      return ti < lastTab ? { level: "tab", id: row.tabId, before: null } : undefined;
  }
}

/** Where a row stands in its space's list of movable rows, for the Move menu entries. */
export function spaceMoveEdges(rows: readonly SpaceRow[], id: string): MoveEdges | undefined {
  const at = rows.findIndex((r) => r.id === id);
  if (at < 0) return undefined;
  return { atStart: at === 0, atEnd: at === rows.length - 1 };
}

/** Whether a row can be moved by hand: by a hold then a drag, and by its menu's Move entries. */
export function canReorder(facts: ReorderFacts): boolean {
  return (facts.route ?? 0) >= 1 && facts.writable && facts.placeOrder !== false && facts.filtered !== true && facts.nested !== true;
}

/**
 * What decides whether a session can be put under another one, or out of one, by hand (ADR 0205). The drag's order
 * key of a row drawn under its parent and the row menu's two entries both read {@link canPlace}, so a child that
 * drags has the entries and a row that has none does not drag. The multiplexer's own record stands: a `mux` child
 * and an unpaned row can never be placed.
 */
export interface PlaceFacts {
  /** `paneRelation` of `/api/config` for the row's own machine; below 2 or absent: no route (an older bridge or member). */
  readonly route: number | undefined;
  /** This device may write there: paired, not read only, not a saved copy, no write block for that machine. */
  readonly writable: boolean;
  /** The list draws in place order. Default true. */
  readonly placeOrder?: boolean;
  /** A search narrows the list: it draws no tree, so a drop onto a row would name a parent the person cannot see. */
  readonly filtered?: boolean;
  /** The `source` of the row's own relation, when it has one. */
  readonly source?: PaneRelationSource | undefined;
  /** The row is a child terminal with no pane of its own (`unpaned`): it lives in its parent's tab. */
  readonly unpaned?: boolean | undefined;
}

/** Whether a row may be placed by hand: its machine takes the route, this device may write, and the multiplexer holds no parent for it. */
export function canPlace(facts: PlaceFacts): boolean {
  return (facts.route ?? 0) >= 2 && facts.writable && facts.placeOrder !== false && facts.filtered !== true && facts.source !== "mux" && facts.unpaned !== true;
}

/** One row of a space's list as drawn: its id, the id of the row it is drawn under (absent for a root) and its own box on the axis. */
export interface DropRow {
  readonly id: string;
  readonly under: string | undefined;
  readonly start: number;
  readonly size: number;
}

/**
 * What a drop means (ADR 0205): under a row, a gap between the roots, or nothing. A root gap names the root row
 * whose block it stands in front of (`before`), or the end of the list (`null`).
 */
export type DropIntent =
  | { readonly kind: "under"; readonly parent: string }
  | { readonly kind: "gap"; readonly before: string | null }
  | { readonly kind: "none" };

const NO_INTENT: DropIntent = { kind: "none" };

/** Whether `id` is `ancestor` or stands anywhere under it, by the rows' own `under` links. */
function standsIn(byId: ReadonlyMap<string, DropRow>, id: string, ancestor: string): boolean {
  let at: string | undefined = id;
  for (let hops = 0; at !== undefined && hops <= byId.size; hops += 1) {
    if (at === ancestor) return true;
    at = byId.get(at)?.under;
  }
  return false;
}

/**
 * WHAT A DROP DOES (ADR 0205), from the rows of the dragged row's space as they are drawn, in document order, and
 * the centre of the dragged block on the axis. One rule for every list: the components call it and never repeat it.
 * The rows of the dragged block itself (the row and everything drawn under it) are never a target. A row's own box
 * is what counts, never its block, and the space between two rows belongs to the row above.
 *
 * - The middle half of a row: under that row.
 * - The top quarter of a row drawn under Q: under Q. Of a root: the root gap in front of its block.
 * - The bottom quarter of a row X: under X when X shows children; else under Q when X is drawn under Q and the next
 *   row is still in Q's block; else the root gap after the block X belongs to.
 *
 * Under the row it already stands under, or over its own block, a drop means nothing here (`none`).
 */
export function dropIntent(rows: readonly DropRow[], draggedId: string, centre: number): DropIntent {
  const byId = new Map(rows.map((r) => [r.id, r]));
  const dragged = byId.get(draggedId);
  if (dragged === undefined || rows.length === 0) return NO_INTENT;

  // The row the centre stands in. A point between two rows, or past the last, is in the row above; a point above the
  // first is in the first, and counts as its top quarter.
  let at = -1;
  for (let i = 0; i < rows.length; i += 1) {
    const r = rows[i]!;
    if (centre >= r.start) at = i;
    if (centre <= r.start + r.size) break;
  }
  const index = Math.max(at, 0);
  const row = rows[index]!;
  if (standsIn(byId, row.id, draggedId)) return NO_INTENT;
  const quarter = row.size / 4;
  const zone = at < 0 || centre < row.start + quarter ? "top" : centre > row.start + row.size - quarter ? "bottom" : "middle";

  const under = (parent: string): DropIntent => (parent === dragged.under ? NO_INTENT : { kind: "under", parent });
  const parentRow = row.under === undefined ? undefined : byId.get(row.under);
  if (zone === "middle") return under(row.id);
  if (zone === "top") return parentRow === undefined ? { kind: "gap", before: row.id } : under(parentRow.id);

  const next = rows[index + 1];
  if (next?.under === row.id) return under(row.id);
  if (parentRow !== undefined && next !== undefined && standsIn(byId, next.id, parentRow.id)) return under(parentRow.id);
  // The root gap after the block X belongs to: in front of the first root row after X.
  const root = rows.slice(index + 1).find((r) => r.under === undefined || !byId.has(r.under));
  return { kind: "gap", before: root?.id ?? null };
}
