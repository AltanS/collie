import { useCallback, useEffect, useLayoutEffect, useRef } from "react";

import { beforeForDrop, gapAt, moveForDrop, snapSpaceGap, type SpaceMove, type SpaceRow } from "@/lib/order-move";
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
  /** The element that scrolls; absent: the host itself. */
  scroller?: () => HTMLElement | null;
  /**
   * The menu of a row that can move, with its key and its `data-order-group`: opened at the lift of a still
   * hold, by a right click and by the Menu key (hooks/use-row-hold.ts).
   */
  onMenu?: (key: string, group: string | undefined) => void;
}

interface MeasuredRow {
  readonly el: HTMLElement;
  readonly key: string;
  readonly tabId: string | undefined;
  readonly start: number;
  readonly size: number;
}

interface Drag {
  readonly key: string;
  readonly row: HTMLElement;
  readonly host: HTMLElement;
  readonly group: string | undefined;
  readonly axis: ReorderAxis;
  readonly spaceWide: boolean;
  readonly dragIdx: number;
  readonly rows: MeasuredRow[];
  readonly startPointer: number;
  readonly startScroll: number;
  gap: number | null;
  dropped: boolean;
}

interface Held {
  readonly host: HTMLElement;
  readonly group: string | undefined;
  readonly beforeKeys: readonly string[];
  readonly rows: readonly HTMLElement[];
  timer: ReturnType<typeof setTimeout> | null;
}

const KEY_SELECTOR = "[data-order-key]";

function keyOf(press: RowPress): string {
  return press.row.dataset.orderKey ?? "";
}

function rowsIn(host: HTMLElement, group: string | undefined): HTMLElement[] {
  return Array.from(host.querySelectorAll<HTMLElement>(KEY_SELECTOR)).filter((el) => el.dataset.orderGroup === group);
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

function clearRow(el: HTMLElement): void {
  delete el.dataset.reordering;
  delete el.dataset.reorderingShift;
  delete el.dataset.reorderingSettle;
  el.style.removeProperty("transform");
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
    const el = g.rows[i]!.el;
    if (plan.companions.has(i)) {
      el.dataset.reordering = "companion";
      delete el.dataset.reorderingShift;
    } else {
      delete el.dataset.reordering;
      el.dataset.reorderingShift = "";
    }
    el.style.transform = translate(g.axis, plan.shifts[i] ?? 0);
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
    (rows: readonly HTMLElement[], draggedRow?: HTMLElement) => {
      clearSettle();
      if (prefersReducedMotion() || (draggedRow !== undefined && !draggedRow.isConnected)) {
        clearAll(rows);
        return;
      }
      settlingRows.current = rows;
      for (const el of rows) {
        delete el.dataset.reordering;
        if (el === draggedRow) el.dataset.reorderingSettle = "";
        else el.dataset.reorderingShift = "";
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
    slideBack(h.rows);
  }, [slideBack]);

  // Clear landed transforms synchronously before paint the moment the fresh snapshot renders the new order.
  useLayoutEffect(() => {
    const h = held.current;
    if (h === null) return;
    const keys = rowsIn(h.host, h.group).map((el) => el.dataset.orderKey ?? "");
    const changed = keys.length !== h.beforeKeys.length || keys.some((k, i) => k !== h.beforeKeys[i]);
    if (changed) clearHeld();
  });

  const cleanup = useCallback(() => {
    cancelRaf();
    stopEdge();
    clearSettle();
    clearHeld();
    const g = drag.current;
    drag.current = null;
    if (g !== null) clearAll(g.rows.map((r) => r.el));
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
      g.row.style.transform = translate(g.axis, offset);
      const dragged = g.rows[g.dragIdx]!;
      const center = dragged.start + dragged.size / 2 + offset;
      const nextGap = g.spaceWide ? snapSpaceGap(spaceRowsOf(g.rows), g.rows, g.key, center) : gapAt(g.rows, center);
      if (nextGap === g.gap) return;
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
      if (prev !== null) clearAll(prev.rows.map((r) => r.el));
      drag.current = null;

      const axis = opts.current.axis;
      const down = axis === "y";
      const group = press.row.dataset.orderGroup;
      const els = rowsIn(press.host, group);
      // Read all boxes ONCE before writing any transform or attribute.
      const rows: MeasuredRow[] = els.map((el) => {
        const rect = el.getBoundingClientRect();
        return {
          el,
          key: el.dataset.orderKey ?? "",
          tabId: el.dataset.orderTab,
          start: down ? rect.top : rect.left,
          size: down ? rect.height : rect.width,
        };
      });
      const dragIdx = rows.findIndex((r) => r.el === press.row);
      if (dragIdx < 0) return;
      const scroller = opts.current.scroller?.() ?? press.host;
      const startScroll = scrollOffset(scroller, down);
      const spaceWide = press.row.dataset.orderTab !== undefined;
      const origin = downPoint.current ?? { x, y };

      press.row.dataset.reordering = "";
      for (let i = 0; i < rows.length; i += 1) {
        if (i !== dragIdx) rows[i]!.el.dataset.reorderingShift = "";
      }

      drag.current = {
        key: keyOf(press),
        row: press.row,
        host: press.host,
        group,
        axis,
        spaceWide,
        dragIdx,
        rows,
        startPointer: down ? origin.y : origin.x,
        startScroll,
        gap: null,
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
        clearAll(g.rows.map((r) => r.el));
        return;
      }
      // Flush the final pointer position before deciding the drop.
      paintNow(g);
      const els = g.rows.map((r) => r.el);
      const spaceMove = g.spaceWide && g.gap !== null ? moveForDrop(spaceRowsOf(g.rows), g.key, g.gap) : undefined;
      const singleBefore = !g.spaceWide && g.gap !== null ? beforeForDrop(g.rows.map((r) => r.key), g.key, g.gap) : undefined;
      if ((g.spaceWide && spaceMove === undefined) || (!g.spaceWide && singleBefore === undefined)) {
        slideBack(els, g.row);
        return;
      }

      const plan = planShifts(g, g.gap);
      const commit = () => {
        for (const el of els) {
          delete el.dataset.reordering;
          delete el.dataset.reorderingSettle;
          delete el.dataset.reorderingShift;
        }
        const h: Held = {
          host: g.host,
          group: g.group,
          beforeKeys: g.rows.map((r) => r.key),
          rows: els,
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

      if (prefersReducedMotion()) {
        delete g.row.dataset.reordering;
        g.row.style.transform = translate(g.axis, plan.settleOffset);
        commit();
        return;
      }
      delete g.row.dataset.reordering;
      g.row.dataset.reorderingSettle = "";
      g.row.style.transform = translate(g.axis, plan.settleOffset);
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
      slideBack(g.rows.map((r) => r.el), g.row);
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
