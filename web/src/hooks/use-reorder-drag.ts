import { useCallback, useEffect, useLayoutEffect, useRef } from "react";

import { beforeForDrop, dropIntent, gapAt, moveForDrop, snapSpaceGap, snapToValidGap, type DropIntent, type DropRow, type SpaceMove, type SpaceRow } from "@/lib/order-move";
import { useRowHold, type RowPress } from "@/hooks/use-row-hold";

// MOVE A ROW TO ANOTHER PLACE IN ITS LIST (ADR 0202, pull request 708).
//
// One module for every list that takes a move: the space, tab and pane strips (`axis: "x"`), the phone's list, a
// space's list and the Groups sheet (`axis: "y"`). WHICH gesture a press is (a tap, a scroll, a drag, the row's menu)
// is decided by hooks/use-row-hold.ts, the one rule every moving list shares: a still hold arms the row, a move after
// it drags, a lift without a move opens the row's menu (`onMenu`). This module owns the motion and the drop: the
// dragged row follows the pointer by `transform` (at most one write per animation frame, boxes read once at drag
// start), neighbours shift out of the way in 150 ms ease-out, the row settles into the gap before the write goes out,
// and the list holds the landed positions until the fresh snapshot draws them there (or slides back on refusal).
//
// DELEGATED: the handlers go on a host element around the list, and a row is any element inside it that carries
// `data-order-key`. The rows' document order is the list's order. A host that holds rows of several lists marks each
// row's list with `data-order-group`: a drag sees only the rows of its own row's group. When rows also carry
// `data-order-tab`, a drag spans the whole space: dropping inside the row's tab writes a pane move, dropping past
// another tab's block writes a tab move (and multi-row tab companions lift and travel with it).
//
// A ROW IS A BLOCK. What moves is not the keyed element alone: a row drawn in a tree (components/place-tree.tsx) has a
// wrapper (the guides, the fold toggle), a "Started by" line and every row drawn under it, and all of them travel,
// shift, settle and slide back together. The tree marks this where it draws it, never guessed from sibling order:
//   `data-order-item="<block id>"`  the element that moves for a keyed row, when that is not the keyed element itself
//                                   (the row's wrapper); a row with no such ancestor moves by its own element.
//   `data-order-with="<block id>"`  an element that belongs to that row's block and moves with it (a child's wrapper,
//                                   a "Started by" line), in document order after the item.
// The block id is unique to one drawn list, so one row shown in two lists never mixes them. The press, the hold and the
// menu still read the keyed element. A block's box for all the maths is its item's top to its last part's bottom.
//
// A DROP ONTO A ROW (ADR 0205). On a machine that lets a person put a session under another one, every row of a list carries
//   `data-order-row="<pane id>"`  the row, keyed or not, as a place a drop can mean (with `data-order-group`),
//   `data-order-under="<pane id>"` the row it is drawn under; absent for a root.
// Rows with `data-order-under` and `data-order-key` are children a person may move: they drag as their own block (their
// wrapper is `data-order-item` and their descendants carry their id in `data-order-with`, which then lists every
// keyed block a part belongs to, separated by spaces). The one rule that turns the dragged block's centre into a meaning
// is `dropIntent` (lib/order-move.ts). `under` marks the target row with `data-order-drop` and opens no gap; a root gap
// opens as before; the mark and the gap never show together. A drop under a row, or a child's drop at a root gap, sends
// ONE write (`onParent`) and leaves the block where it was released until the snapshot draws it.
//
// A LIFTED ELEMENT IS SOLID. The dragged block, the companions of a tab move and everything that settles or slides
// back carry `data-reordering-solid` and `--reorder-own`: index.css paints the raised surface (`--card`) under them
// and the element's own fill (read once at drag start, so a chip's `bg-primary` or `bg-muted` stays) on top of it.

/** The band at each end of the scroller where a held drag scrolls it, and the step of one tick. */
const EDGE_PX = 40;
const EDGE_STEP_PX = 8;
const EDGE_TICK_MS = 16;

/** How long a row takes to settle into its gap or slide back on cancel/refusal (ms). */
export const REORDER_SETTLE_MS = 150;
/** Safety ceiling for holding landed transforms when a snapshot never changes the DOM order (ms). */
const HOLD_TIMEOUT_MS = 3000;

export { gapAt };
export type ReorderAxis = "x" | "y";

export interface ReorderDragOptions {
  /** `x` for a strip of chips or pills, `y` for a list running down. */
  axis: ReorderAxis;
  /** Off: the handlers are inert (an older bridge with no `order`, a view that is not in place order, read only). */
  enabled: boolean;
  /**
   * Single-level drop: in front of `before`, or to the end (`null`), with the row's `data-order-group`.
   * Return `false` (or a Promise resolving to `false`) on refusal so the rows slide back.
   */
  onMove?: (key: string, before: string | null, group: string | undefined) => Promise<boolean | void> | void;
  /**
   * Space-wide drop (for lists whose rows carry `data-order-tab`): receives the dragged row's key, the resolved
   * `SpaceMove` (`pane` or `tab`), and its `data-order-group`. Return `false` on refusal to slide back.
   */
  onSpaceMove?: (key: string, move: SpaceMove, group: string | undefined) => Promise<boolean | void> | void;
  /**
   * A drop that changes the tree (ADR 0205): `parent` is the pane id of the row the key goes under, or `null` for a
   * child that goes out to the roots. Return `false` (or a Promise resolving to `false`) on refusal so the block slides back.
   */
  onParent?: (key: string, parent: string | null, group: string | undefined) => Promise<boolean | void> | boolean | void;
  /** The element that scrolls; absent: the host itself. */
  scroller?: () => HTMLElement | null;
  /**
   * The menu of a row that can move, with its key and its `data-order-group`: opened at the lift of a still
   * hold, by a right click and by the Menu key (hooks/use-row-hold.ts).
   */
  onMenu?: (key: string, group: string | undefined) => void;
}

interface MeasuredRow {
  /** The keyed element: what the press, the hold and the menu read. */
  readonly el: HTMLElement;
  /** Every element that moves for this row: its item first, then what is attached to it. */
  readonly parts: readonly HTMLElement[];
  /** Each part's own `background-color`, read once at drag start (parallel to `parts`). */
  readonly own: readonly string[];
  readonly key: string;
  readonly tabId: string | undefined;
  /** The block's top (or left) edge and its extent: from its item's start to its last part's end. */
  readonly start: number;
  readonly size: number;
}

/** A part that was lifted (solid) and the fill it carries, kept for a slide back after the drop left the DOM state. */
interface Lifted {
  readonly el: HTMLElement;
  readonly own: string;
}

/** One part of a block with its box on the axis, read at drag start: what a child's drag shifts out of the way. */
interface PartBox {
  readonly el: HTMLElement;
  readonly start: number;
  readonly end: number;
}

interface Drag {
  readonly key: string;
  readonly row: HTMLElement;
  readonly host: HTMLElement;
  readonly group: string | undefined;
  readonly axis: ReorderAxis;
  readonly spaceWide: boolean;
  /** The dragged root's index in `rows`; -1 for a child, which is no row of the gaps. */
  readonly dragIdx: number;
  /** The dragged row is a child drawn under its parent (`data-order-under`): it moves by the tree, never by a row gap. */
  readonly child: boolean;
  /** The rows the gaps count: the roots of the list, as before. A child drawn under its parent is none of them. */
  readonly rows: MeasuredRow[];
  /** The dragged block: a root among `rows`, or a child with its own parts. */
  readonly dragged: MeasuredRow;
  /** Every element of every block that is measured, each once: what a drop clears. */
  readonly parts: readonly HTMLElement[];
  /** The rows a drop can mean (ADR 0205), in document order, with their elements; empty where no row says so. */
  readonly drops: readonly DropRow[];
  readonly dropEls: ReadonlyMap<string, HTMLElement>;
  /** Each drop row's place in document order, by id. */
  readonly dropAt: ReadonlyMap<string, number>;
  /** The boxes of every part and the room the dragged child takes, for a child's gap; empty for a root. */
  readonly boxes: readonly PartBox[];
  readonly slot: number;
  readonly startPointer: number;
  readonly startScroll: number;
  gap: number | null;
  intent: DropIntent;
  /** What the last paint showed, so an unchanged frame writes nothing. */
  shown: string;
  /** The row carrying the drop mark. */
  mark: HTMLElement | null;
  dropped: boolean;
}

interface Held {
  readonly host: HTMLElement;
  readonly group: string | undefined;
  readonly beforeKeys: readonly string[];
  /** A drop that changed the tree: the dragged row and what it was drawn under, which the snapshot changes. */
  readonly watch?: { readonly el: HTMLElement; readonly under: string | undefined };
  /** Every part of every row: what holds a landed transform. */
  readonly rows: readonly HTMLElement[];
  /** The dragged block's parts, which settle on a slide back. */
  readonly dragged: readonly HTMLElement[];
  /** The parts that were solid at the drop, solid again if the write is refused and they slide back. */
  readonly lifted: readonly Lifted[];
  timer: ReturnType<typeof setTimeout> | null;
}

const KEY_SELECTOR = "[data-order-key]";
const ITEM_SELECTOR = "[data-order-item]";
const WITH_SELECTOR = "[data-order-with]";
const DROP_SELECTOR = "[data-order-row]";
const OWN = "--reorder-own";

function keyOf(press: RowPress): string {
  return press.row.dataset.orderKey ?? "";
}

function rowsIn(host: HTMLElement, group: string | undefined): HTMLElement[] {
  return Array.from(host.querySelectorAll<HTMLElement>(KEY_SELECTOR)).filter((el) => el.dataset.orderGroup === group);
}

/** The keys of the rows the gaps count: the roots of a list, in document order. */
function rootKeysIn(host: HTMLElement, group: string | undefined): string[] {
  return rowsIn(host, group)
    .filter((el) => el.dataset.orderUnder === undefined)
    .map((el) => el.dataset.orderKey ?? "");
}

/** The edges of a scroller's box, in client px. */
interface Edges {
  readonly top: number;
  readonly bottom: number;
  readonly left: number;
  readonly right: number;
}

/** The scroller's box on the axis; the page's own scroller is the viewport. */
function boxOf(el: HTMLElement): Edges {
  if (el === document.scrollingElement) return { top: 0, bottom: window.innerHeight, left: 0, right: window.innerWidth };
  return el.getBoundingClientRect();
}

function scrollOffset(el: HTMLElement, down: boolean): number {
  return down ? el.scrollTop : el.scrollLeft;
}

function prefersReducedMotion(): boolean {
  return globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;
}

function translate(axis: ReorderAxis, px: number): string {
  if (px === 0) return "";
  return axis === "y" ? `translate3d(0, ${String(px)}px, 0)` : `translate3d(${String(px)}px, 0, 0)`;
}

/**
 * Take every mark of a move off a part; a row held at its landed place (`keepTransform`) keeps its transform until the
 * snapshot draws it there. A part that was solid goes back to its own fill AT ONCE: its `transition-colors` would
 * otherwise fade it from the surface to its fill over 150 ms, a flash on a primary chip. The inline `transition: none`
 * holds for exactly one style flush.
 */
function release(el: HTMLElement, keepTransform: boolean): void {
  const solid = el.dataset.reorderingSolid !== undefined;
  if (solid) el.style.transition = "none";
  delete el.dataset.reordering;
  delete el.dataset.reorderingShift;
  delete el.dataset.reorderingSettle;
  delete el.dataset.reorderingSolid;
  el.style.removeProperty(OWN);
  if (!keepTransform) el.style.removeProperty("transform");
  if (!solid) return;
  void getComputedStyle(el).backgroundColor;
  el.style.removeProperty("transition");
}

function clearRow(el: HTMLElement): void {
  release(el, false);
}

/** The element that moves for a keyed row: its `data-order-item` ancestor inside the host, else the row itself. */
function itemOf(row: HTMLElement, host: HTMLElement): HTMLElement {
  const item = row.closest<HTMLElement>(ITEM_SELECTOR);
  return item !== null && host.contains(item) ? item : row;
}

/** Every attached element in the host by block id, each list in document order. A part may belong to several blocks. */
function attachedIn(host: HTMLElement): Map<string, HTMLElement[]> {
  const out = new Map<string, HTMLElement[]>();
  for (const el of host.querySelectorAll<HTMLElement>(WITH_SELECTOR)) {
    for (const id of (el.dataset.orderWith ?? "").split(" ")) out.set(id, [...(out.get(id) ?? []), el]);
  }
  return out;
}

/** Write one transform to every part of a block. */
function moveBlock(row: MeasuredRow, value: string): void {
  for (const el of row.parts) el.style.transform = value;
}

/** Make a part a lifted, solid thing: the state word, the solid mark, and the fill it keeps on top of the surface. */
function lift(el: HTMLElement, state: string, own: string): void {
  el.dataset.reordering = state;
  delete el.dataset.reorderingShift;
  el.dataset.reorderingSolid = "";
  if (own === "") el.style.removeProperty(OWN);
  else el.style.setProperty(OWN, own);
}

/** A part that leaves the lifted set and only shifts out of the way. */
function shiftOnly(el: HTMLElement): void {
  delete el.dataset.reordering;
  delete el.dataset.reorderingSolid;
  el.style.removeProperty(OWN);
  el.dataset.reorderingShift = "";
}

function clearAll(rows: readonly HTMLElement[]): void {
  for (const el of rows) clearRow(el);
}

function spaceRowsOf(rows: readonly MeasuredRow[]): SpaceRow[] {
  return rows.map((r) => ({ id: r.key, tabId: r.tabId ?? "" }));
}

interface ShiftPlan {
  /** The dragged row's landing offset on the axis, in px. */
  readonly settleOffset: number;
  /** Per-row shift in px for non-dragged rows (parallel to `g.rows`). */
  readonly shifts: readonly number[];
  /** Indices of companion rows (other rows in the same tab during a tab move). */
  readonly companions: ReadonlySet<number>;
}

/**
 * Compute where every row sits for a drop at `gap`. Handles single rows and multi-row tab blocks uniformly
 * so that dragged, companion, and displaced rows all land at the exact positions the next snapshot will draw.
 */
function planShifts(g: Drag, gap: number | null): ShiftPlan {
  const n = g.rows.length;
  const zero = Array.from({ length: n }, () => 0);
  const empty = new Set<number>();
  if (gap === null || gap === g.dragIdx || gap === g.dragIdx + 1) {
    return { settleOffset: 0, shifts: zero, companions: empty };
  }
  const spaceMove = g.spaceWide ? moveForDrop(spaceRowsOf(g.rows), g.key, gap) : undefined;
  const isTabMove = spaceMove?.level === "tab";

  let bStart = g.dragIdx;
  let bEnd = g.dragIdx;
  const companions = new Set<number>();
  if (isTabMove) {
    const tabId = g.rows[g.dragIdx]!.tabId;
    while (bStart > 0 && g.rows[bStart - 1]!.tabId === tabId) bStart -= 1;
    while (bEnd < n - 1 && g.rows[bEnd + 1]!.tabId === tabId) bEnd += 1;
    for (let i = bStart; i <= bEnd; i += 1) {
      if (i !== g.dragIdx) companions.add(i);
    }
  }

  const shifts = Array.from({ length: n }, () => 0);
  if (gap > bEnd) {
    const nextAfterBlock = g.rows[bEnd + 1];
    const lastBeforeGap = g.rows[gap - 1];
    if (nextAfterBlock === undefined || lastBeforeGap === undefined) {
      return { settleOffset: 0, shifts: zero, companions: empty };
    }
    const blockSlot = nextAfterBlock.start - g.rows[bStart]!.start;
    const moveOffset = lastBeforeGap.start + lastBeforeGap.size - (g.rows[bEnd]!.start + g.rows[bEnd]!.size);
    for (let i = bStart; i <= bEnd; i += 1) {
      if (i !== g.dragIdx) shifts[i] = moveOffset;
    }
    for (let i = bEnd + 1; i < gap; i += 1) {
      shifts[i] = -blockSlot;
    }
    return { settleOffset: moveOffset, shifts, companions };
  }
  if (gap < bStart) {
    const prevBeforeBlock = g.rows[bStart - 1];
    const firstAtGap = g.rows[gap];
    if (prevBeforeBlock === undefined || firstAtGap === undefined) {
      return { settleOffset: 0, shifts: zero, companions: empty };
    }
    const blockSlot = g.rows[bEnd]!.start + g.rows[bEnd]!.size - (prevBeforeBlock.start + prevBeforeBlock.size);
    const moveOffset = firstAtGap.start - g.rows[bStart]!.start;
    for (let i = bStart; i <= bEnd; i += 1) {
      if (i !== g.dragIdx) shifts[i] = moveOffset;
    }
    for (let i = gap; i < bStart; i += 1) {
      shifts[i] = blockSlot;
    }
    return { settleOffset: moveOffset, shifts, companions };
  }
  return { settleOffset: 0, shifts: zero, companions: empty };
}

function applyShifts(g: Drag, plan: ShiftPlan): void {
  for (let i = 0; i < g.rows.length; i += 1) {
    if (i === g.dragIdx) continue;
    const row = g.rows[i]!;
    row.parts.forEach((el, p) => {
      if (plan.companions.has(i)) lift(el, "companion", row.own[p] ?? "");
      else shiftOnly(el);
    });
    moveBlock(row, translate(g.axis, plan.shifts[i] ?? 0));
  }
}

/** Put the drop mark on one row of the list, and take it off the one that had it. Null: no mark. */
function markDrop(g: Drag, id: string | null): void {
  const next = id === null ? null : (g.dropEls.get(id) ?? null);
  if (g.mark === next) return;
  if (g.mark !== null) delete g.mark.dataset.orderDrop;
  if (next !== null) next.dataset.orderDrop = "";
  g.mark = next;
}

/**
 * Where every part of the list goes while a dragged CHILD is over a root gap: the gap opens by the dragged block's size
 * and the place the block left closes, as for a root, but by each part's own box, since the parts of one root's block
 * are not one box. The parts between the block and the gap shift by one slot; the rest stay.
 */
function childShifts(g: Drag, before: string | null): ReadonlyMap<HTMLElement, number> {
  const out = new Map<HTMLElement, number>();
  const dragged = new Set(g.dragged.parts);
  const from = g.dragged.start;
  const to = from + g.dragged.size;
  const rest = g.boxes.filter((b) => !dragged.has(b.el));
  const at = before === null ? Math.max(to, ...rest.map((b) => b.end)) : (g.drops.find((r) => r.id === before)?.start ?? to);
  for (const box of rest) {
    if (at >= to - 0.5 && box.start >= to - 0.5 && box.start < at - 0.5) out.set(box.el, -g.slot);
    else if (at <= from + 0.5 && box.start >= at - 0.5 && box.start < from - 0.5) out.set(box.el, g.slot);
  }
  return out;
}

function applyChildShifts(g: Drag, shifts: ReadonlyMap<HTMLElement, number>): void {
  for (const box of g.boxes) {
    if (g.dragged.parts.includes(box.el)) continue;
    box.el.style.transform = translate(g.axis, shifts.get(box.el) ?? 0);
  }
}

export function useReorderDrag(options: ReorderDragOptions) {
  const opts = useRef(options);
  opts.current = options;
  const drag = useRef<Drag | null>(null);
  const held = useRef<Held | null>(null);
  const downPoint = useRef<{ x: number; y: number } | null>(null);
  const lastPoint = useRef({ x: 0, y: 0 });
  const raf = useRef<number | null>(null);
  const edgeTimer = useRef<ReturnType<typeof setInterval> | null>(null);
  const settleTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const settlingRows = useRef<readonly HTMLElement[]>([]);

  const cancelRaf = useCallback(() => {
    if (raf.current !== null) {
      cancelAnimationFrame(raf.current);
      raf.current = null;
    }
  }, []);

  const stopEdge = useCallback(() => {
    if (edgeTimer.current !== null) {
      clearInterval(edgeTimer.current);
      edgeTimer.current = null;
    }
  }, []);

  const clearSettle = useCallback(() => {
    if (settleTimer.current !== null) {
      clearTimeout(settleTimer.current);
      settleTimer.current = null;
    }
    if (settlingRows.current.length > 0) {
      clearAll(settlingRows.current);
      settlingRows.current = [];
    }
  }, []);

  const clearHeld = useCallback(() => {
    const h = held.current;
    if (h === null) return;
    held.current = null;
    if (h.timer !== null) clearTimeout(h.timer);
    clearAll(h.rows);
  }, []);

  const slideBack = useCallback(
    (rows: readonly HTMLElement[], dragged: readonly HTMLElement[] = [], draggedRow?: HTMLElement) => {
      clearSettle();
      if (prefersReducedMotion() || (draggedRow !== undefined && !draggedRow.isConnected)) {
        clearAll(rows);
        return;
      }
      settlingRows.current = rows;
      for (const el of rows) {
        delete el.dataset.reordering;
        if (dragged.includes(el)) {
          delete el.dataset.reorderingShift;
          el.dataset.reorderingSettle = "";
        } else el.dataset.reorderingShift = "";
        el.style.transform = "";
      }
      settleTimer.current = setTimeout(() => {
        settleTimer.current = null;
        clearAll(settlingRows.current);
        settlingRows.current = [];
      }, REORDER_SETTLE_MS);
    },
    [clearSettle],
  );

  const revertHeld = useCallback(() => {
    const h = held.current;
    if (h === null) return;
    held.current = null;
    if (h.timer !== null) clearTimeout(h.timer);
    // The lifted parts are solid again for the slide back: a refusal returns them as the things they were held as.
    for (const { el, own } of h.lifted) lift(el, "", own);
    slideBack(h.rows, h.dragged);
  }, [slideBack]);

  // Clear landed transforms synchronously before paint the moment the fresh snapshot renders the new order.
  useLayoutEffect(() => {
    const h = held.current;
    if (h === null) return;
    const keys = rootKeysIn(h.host, h.group);
    const changed = keys.length !== h.beforeKeys.length || keys.some((k, i) => k !== h.beforeKeys[i]);
    // A drop that changed the tree may move no row at all, only its indent: the snapshot that draws the row under its new
    // parent (or out) is the one that ends the hold (ADR 0205).
    const w = h.watch;
    const retied = w !== undefined && (!w.el.isConnected || w.el.dataset.orderUnder !== w.under);
    if (changed || retied) clearHeld();
  });

  const cleanup = useCallback(() => {
    cancelRaf();
    stopEdge();
    clearSettle();
    clearHeld();
    const g = drag.current;
    drag.current = null;
    if (g === null) return;
    markDrop(g, null);
    clearAll(g.parts);
  }, [cancelRaf, stopEdge, clearSettle, clearHeld]);

  useEffect(() => cleanup, [cleanup]);

  const scrollerOf = useCallback((g: Drag) => opts.current.scroller?.() ?? g.host, []);

  /** Paint the dragged row's transform and shift neighbours for the latest pointer + scroll position. */
  const paintNow = useCallback(
    (g: Drag) => {
      const down = g.axis === "y";
      const pointer = down ? lastPoint.current.y : lastPoint.current.x;
      const scroller = scrollerOf(g);
      const scrollDelta = scrollOffset(scroller, down) - g.startScroll;
      const offset = pointer - g.startPointer + scrollDelta;
      const dragged = g.dragged;
      moveBlock(dragged, translate(g.axis, offset));
      const center = dragged.start + dragged.size / 2 + offset;
      // WHAT THE DROP MEANS (ADR 0205): the one rule, from the rows as drawn. Where no row says so (a machine below the
      // route) it is `none`, and a root's drop is the gap of its block's middle, exactly as before.
      const intent: DropIntent = g.drops.length === 0 ? { kind: "none" } : dropIntent(g.drops, g.key, center);
      let nextGap: number | null = null;
      if (!g.child && intent.kind === "gap") {
        const at = intent.before === null ? Infinity : g.dropAt.get(intent.before);
        const raw = at === undefined ? undefined : g.rows.filter((r) => (g.dropAt.get(r.key) ?? -1) < at).length;
        if (raw === undefined) nextGap = g.spaceWide ? snapSpaceGap(spaceRowsOf(g.rows), g.rows, g.key, center) : gapAt(g.rows, center);
        else nextGap = g.spaceWide ? snapToValidGap(spaceRowsOf(g.rows), g.rows, g.key, raw, center) : raw;
      } else if (!g.child && intent.kind === "none") {
        nextGap = g.spaceWide ? snapSpaceGap(spaceRowsOf(g.rows), g.rows, g.key, center) : gapAt(g.rows, center);
      }
      const shown = `${intent.kind}|${intent.kind === "under" ? intent.parent : intent.kind === "gap" ? String(intent.before) : ""}|${String(nextGap)}`;
      g.intent = intent;
      if (shown === g.shown) return;
      g.shown = shown;
      // The mark and the gap never show together: a drop under a row opens no gap, a drop at a gap marks no row.
      markDrop(g, intent.kind === "under" ? intent.parent : null);
      if (g.child) {
        applyChildShifts(g, intent.kind === "gap" ? childShifts(g, intent.before) : new Map());
        return;
      }
      g.gap = nextGap;
      applyShifts(g, planShifts(g, nextGap));
    },
    [scrollerOf],
  );

  const schedulePaint = useCallback(() => {
    if (raf.current !== null) return;
    raf.current = requestAnimationFrame(() => {
      raf.current = null;
      const g = drag.current;
      if (g !== null) paintNow(g);
    });
  }, [paintNow]);

  const edgeScroll = useCallback(() => {
    const g = drag.current;
    if (g === null) return;
    const box = scrollerOf(g);
    const r = boxOf(box);
    const down = g.axis === "y";
    const at = down ? lastPoint.current.y : lastPoint.current.x;
    const start = down ? r.top : r.left;
    const finish = down ? r.bottom : r.right;
    let step = 0;
    if (at < start + EDGE_PX) step = -EDGE_STEP_PX;
    else if (at > finish - EDGE_PX) step = EDGE_STEP_PX;
    if (step === 0) return;
    if (down) box.scrollTop += step;
    else box.scrollLeft += step;
    schedulePaint();
  }, [schedulePaint, scrollerOf]);

  const hold = useRowHold({
    enabled: options.enabled,
    selector: KEY_SELECTOR,
    onMenu: (row) => {
      const key = row.dataset.orderKey;
      if (key !== undefined) opts.current.onMenu?.(key, row.dataset.orderGroup);
    },
    onDragStart: (press, x, y) => {
      cancelRaf();
      stopEdge();
      clearSettle();
      clearHeld();
      const prev = drag.current;
      if (prev !== null) {
        markDrop(prev, null);
        clearAll(prev.parts);
      }
      drag.current = null;

      const axis = opts.current.axis;
      const down = axis === "y";
      const group = press.row.dataset.orderGroup;
      const els = rowsIn(press.host, group);
      const attached = attachedIn(press.host);
      // Read all boxes and fills ONCE before writing any transform or attribute. A row's box is its whole block.
      const measure = (el: HTMLElement): MeasuredRow => {
        const item = itemOf(el, press.host);
        const parts = [item, ...(item === el ? [] : (attached.get(item.dataset.orderItem ?? "") ?? []))];
        let start = Infinity;
        let end = -Infinity;
        for (const part of parts) {
          const rect = part.getBoundingClientRect();
          start = Math.min(start, down ? rect.top : rect.left);
          end = Math.max(end, down ? rect.bottom : rect.right);
        }
        return {
          el,
          parts,
          own: parts.map((part) => getComputedStyle(part).backgroundColor),
          key: el.dataset.orderKey ?? "",
          tabId: el.dataset.orderTab,
          start,
          size: end - start,
        };
      };
      // The rows the gaps count are the roots; a child drawn under its parent (ADR 0205) has a block of its own but is no gap.
      const rows = els.filter((el) => el.dataset.orderUnder === undefined).map(measure);
      const dragIdx = rows.findIndex((r) => r.el === press.row);
      const child = dragIdx < 0 && els.includes(press.row);
      if (dragIdx < 0 && !child) return;
      const dragged = dragIdx >= 0 ? rows[dragIdx]! : measure(press.row);
      const parts = [...new Set([...rows.flatMap((r) => r.parts), ...dragged.parts])];
      const boxes: PartBox[] = [];
      let slot = dragged.size;
      if (child) {
        for (const el of parts) {
          const rect = el.getBoundingClientRect();
          boxes.push({ el, start: down ? rect.top : rect.left, end: down ? rect.bottom : rect.right });
        }
        const inDragged = new Set(dragged.parts);
        const after = boxes.filter((b) => !inDragged.has(b.el) && b.start >= dragged.start + dragged.size - 0.5).map((b) => b.start);
        const before = boxes.filter((b) => !inDragged.has(b.el) && b.end <= dragged.start + 0.5).map((b) => b.end);
        if (after.length > 0) slot += Math.max(0, Math.min(...after) - (dragged.start + dragged.size));
        else if (before.length > 0) slot += Math.max(0, dragged.start - Math.max(...before));
      }
      const dropNodes = Array.from(press.host.querySelectorAll<HTMLElement>(DROP_SELECTOR)).filter((el) => el.dataset.orderGroup === group);
      const drops: DropRow[] = dropNodes.map((el) => {
        const rect = el.getBoundingClientRect();
        return { id: el.dataset.orderRow ?? "", under: el.dataset.orderUnder, start: down ? rect.top : rect.left, size: down ? rect.height : rect.width };
      });
      const scroller = opts.current.scroller?.() ?? press.host;
      const startScroll = scrollOffset(scroller, down);
      const spaceWide = press.row.dataset.orderTab !== undefined;
      const origin = downPoint.current ?? { x, y };

      // The dragged block is lifted and solid: its item as the dragged row, the rest as parts that follow it.
      dragged.parts.forEach((el, p) => lift(el, p === 0 ? "" : "part", dragged.own[p] ?? ""));
      const lifted = new Set(dragged.parts);
      for (const el of parts) {
        if (!lifted.has(el)) el.dataset.reorderingShift = "";
      }

      drag.current = {
        key: keyOf(press),
        row: press.row,
        host: press.host,
        group,
        axis,
        spaceWide,
        dragIdx,
        child,
        rows,
        dragged,
        parts,
        drops,
        dropEls: new Map(dropNodes.map((el) => [el.dataset.orderRow ?? "", el])),
        dropAt: new Map(drops.map((r, i) => [r.id, i])),
        boxes,
        slot,
        startPointer: down ? origin.y : origin.x,
        startScroll,
        gap: null,
        intent: { kind: "none" },
        shown: "",
        mark: null,
        dropped: false,
      };
      lastPoint.current = { x, y };
      edgeTimer.current = setInterval(edgeScroll, EDGE_TICK_MS);
    },
    onDragMove: (_press, x, y) => {
      if (drag.current === null) return;
      lastPoint.current = { x, y };
      schedulePaint();
    },
    onDrop: (_press, x, y) => {
      cancelRaf();
      stopEdge();
      const g = drag.current;
      if (g === null) return;
      g.dropped = true;
      drag.current = null;
      lastPoint.current = { x, y };
      if (!g.row.isConnected) {
        markDrop(g, null);
        clearAll(g.parts);
        return;
      }
      // Flush the final pointer position before deciding the drop.
      paintNow(g);
      markDrop(g, null);
      const els = [...g.parts];
      const dragged = g.dragged;

      // A DROP THAT CHANGES THE TREE (ADR 0205): under a row, or a child out to the roots. One write, and the block
      // stays where it was released until the snapshot draws it under its new parent: it is not a move among the rows.
      const parent = g.intent.kind === "under" ? g.intent.parent : g.child && g.intent.kind === "gap" ? null : undefined;
      if (parent !== undefined) {
        const lifted = els.filter((el) => el.dataset.reorderingSolid !== undefined).map((el) => ({ el, own: el.style.getPropertyValue(OWN) }));
        for (const el of els) release(el, true);
        const h: Held = {
          host: g.host,
          group: g.group,
          beforeKeys: g.rows.map((r) => r.key),
          watch: { el: g.row, under: g.row.dataset.orderUnder },
          rows: els,
          dragged: dragged.parts,
          lifted,
          timer: setTimeout(() => {
            if (held.current === h) clearHeld();
          }, HOLD_TIMEOUT_MS),
        };
        held.current = h;
        const write = opts.current.onParent;
        // Nobody to write it: the rows slide back. A write that answers at once (a void return) is taken, as a move is.
        if (write === undefined) {
          revertHeld();
          return;
        }
        const result = write(g.key, parent, g.group);
        if (result === undefined) return;
        void Promise.resolve(result).then((ok) => {
          if (ok === false && held.current === h) revertHeld();
          return undefined;
        });
        return;
      }
      if (g.child) {
        slideBack(els, dragged.parts, g.row);
        return;
      }

      const spaceMove = g.spaceWide && g.gap !== null ? moveForDrop(spaceRowsOf(g.rows), g.key, g.gap) : undefined;
      const singleBefore = !g.spaceWide && g.gap !== null ? beforeForDrop(g.rows.map((r) => r.key), g.key, g.gap) : undefined;
      if ((g.spaceWide && spaceMove === undefined) || (!g.spaceWide && singleBefore === undefined)) {
        slideBack(els, dragged.parts, g.row);
        return;
      }

      const plan = planShifts(g, g.gap);
      const commit = () => {
        const lifted = els.filter((el) => el.dataset.reorderingSolid !== undefined).map((el) => ({ el, own: el.style.getPropertyValue(OWN) }));
        for (const el of els) release(el, true);
        const h: Held = {
          host: g.host,
          group: g.group,
          beforeKeys: g.rows.map((r) => r.key),
          rows: els,
          dragged: dragged.parts,
          lifted,
          timer: setTimeout(() => {
            if (held.current === h) clearHeld();
          }, HOLD_TIMEOUT_MS),
        };
        held.current = h;
        const result = g.spaceWide
          ? opts.current.onSpaceMove?.(g.key, spaceMove!, g.group)
          : opts.current.onMove?.(g.key, singleBefore!, g.group);
        if (result !== undefined) {
          void Promise.resolve(result).then((ok) => {
            if (ok === false && held.current === h) revertHeld();
            return undefined;
          });
        }
      };

      const landed = translate(g.axis, plan.settleOffset);
      if (prefersReducedMotion()) {
        for (const el of dragged.parts) delete el.dataset.reordering;
        moveBlock(dragged, landed);
        commit();
        return;
      }
      for (const el of dragged.parts) {
        delete el.dataset.reordering;
        el.dataset.reorderingSettle = "";
      }
      moveBlock(dragged, landed);
      settlingRows.current = els;
      settleTimer.current = setTimeout(() => {
        settleTimer.current = null;
        settlingRows.current = [];
        commit();
      }, REORDER_SETTLE_MS);
    },
    onDragEnd: () => {
      cancelRaf();
      stopEdge();
      const g = drag.current;
      if (g === null || g.dropped) return;
      drag.current = null;
      markDrop(g, null);
      slideBack(g.parts, g.dragged.parts, g.row);
    },
  });

  const onPointerDown = useCallback(
    (e: Parameters<typeof hold.onPointerDown>[0]) => {
      if (e.button === 0) downPoint.current = { x: e.clientX, y: e.clientY };
      hold.onPointerDown(e);
    },
    [hold],
  );

  return { ...hold, onPointerDown };
}
