// WHERE A MOVE PUTS A ROW (ADR 0202, pull request 708).
//
// `POST /api/order` names the row a moved row goes in front of (`before`), or `null` for the end, never an index:
// a poll may add a row between the read and the tap, and the same move twice gives the same order. These functions
// turn what a person did (a Move entry, a drop between two rows) into that `before`, from the ids drawn on screen.
//
// PURE. No React, no store, no word.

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

/** Whether a row can be moved by hand: by a hold then a drag, and by its menu's Move entries. */
export function canReorder(facts: ReorderFacts): boolean {
  return (facts.route ?? 0) >= 1 && facts.writable && facts.placeOrder !== false && facts.filtered !== true && facts.nested !== true;
}
