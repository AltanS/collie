import { useCallback, useEffect, useRef } from "react";

import { beforeForDrop } from "@/lib/order-move";
import { useRowHold, type RowPress } from "@/hooks/use-row-hold";

// MOVE A ROW TO ANOTHER PLACE IN ITS OWN LIST (ADR 0202, pull request 708).
//
// One module for every list that takes a move: the space, tab and pane strips (`axis: "x"`), the phone's list, a
// space's list and the Groups sheet (`axis: "y"`). WHICH gesture a press is (a tap, a scroll, a drag, the row's menu)
// is decided by hooks/use-row-hold.ts, the one rule every moving list shares: a still hold arms the row, a move after
// it drags, a lift without a move opens the row's menu (`onMenu`). This module only does the drop: where the row
// would land, the marks that show it, the edge scroll, and the move it sends.
//
// DELEGATED: the handlers go on a host element around the list, and a row is any element inside it that carries
// `data-order-key`. The rows' document order is the list's order. A host that holds rows of several lists (the
// phone's list draws a space's panes of every tab under one heading) marks each row's list with `data-order-group`:
// a drag sees only the rows of its own row's group. A row with no key cannot move: its own long press opens its
// menu at the hold's mark, as before.
//
// THE LOOK is set on the elements, not in React state, so a drag renders nothing per move: the dragged row carries
// `data-reordering`, and the row the drop would land in front of carries `data-drop-before` (or the last row
// `data-drop-after`, for the end). index.css draws them.
//
// 708's LESSONS, kept as rules here:
//   - A press that does not move moves nothing, and a drop on either side of the row itself moves nothing
//     (lib/order-move.ts `beforeForDrop`).
//   - The drag ends when its row leaves the document (a poll removed it), and moves nothing.
//   - Escape ends the drag and moves nothing.
//   - The list scrolls at its edges while a drag holds there.

/** The band at each end of the scroller where a held drag scrolls it, and the step of one tick. */
const EDGE_PX = 40;
const EDGE_STEP_PX = 8;
const EDGE_TICK_MS = 16;

export type ReorderAxis = "x" | "y";

export interface ReorderDragOptions {
  /** `x` for a strip of chips or pills, `y` for a list running down. */
  axis: ReorderAxis;
  /** Off: the handlers are inert (an older bridge with no `order`, a view that is not in place order, read only). */
  enabled: boolean;
  /**
   * A drop that moves the row: in front of `before`, or to the end (`null`), with the row's `data-order-group`.
   * Never called for a drop that moves nothing.
   */
  onMove: (key: string, before: string | null, group: string | undefined) => void;
  /** The element that scrolls; absent: the host itself. */
  scroller?: () => HTMLElement | null;
  /**
   * The menu of a row that can move, with its key and its `data-order-key` group: opened at the lift of a still
   * hold, by a right click and by the Menu key (hooks/use-row-hold.ts). The row's own long press stands down while
   * the drag is on, so a list whose rows have a menu passes it here.
   */
  onMenu?: (key: string, group: string | undefined) => void;
}

interface Drag {
  key: string;
  row: HTMLElement;
  host: HTMLElement;
  gap: number | null;
  /** The row's `data-order-group`: only the rows of the same group take part. */
  group: string | undefined;
}

const KEY_SELECTOR = "[data-order-key]";

function keyOf(press: RowPress): string {
  return press.row.dataset.orderKey ?? "";
}

function rowsIn(g: Drag): HTMLElement[] {
  return Array.from(g.host.querySelectorAll<HTMLElement>(KEY_SELECTOR)).filter((el) => el.dataset.orderGroup === g.group);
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

/** The gap a point stands at among the rows: how many rows have their middle before it, on the axis. */
export function gapAt(rects: readonly { start: number; size: number }[], at: number): number {
  return rects.filter((r) => r.start + r.size / 2 < at).length;
}

function clearMarks(host: HTMLElement): void {
  for (const el of host.querySelectorAll<HTMLElement>("[data-drop-before],[data-drop-after],[data-reordering]")) {
    delete el.dataset.dropBefore;
    delete el.dataset.dropAfter;
    delete el.dataset.reordering;
  }
}

export function useReorderDrag(options: ReorderDragOptions) {
  const opts = useRef(options);
  opts.current = options;
  const drag = useRef<Drag | null>(null);
  const lastPoint = useRef({ x: 0, y: 0 });
  const edgeTimer = useRef<ReturnType<typeof setInterval> | null>(null);

  const end = useCallback(() => {
    const g = drag.current;
    if (edgeTimer.current !== null) clearInterval(edgeTimer.current);
    edgeTimer.current = null;
    drag.current = null;
    if (g !== null) clearMarks(g.host);
  }, []);

  useEffect(() => end, [end]);

  const scrollerOf = useCallback((g: Drag) => opts.current.scroller?.() ?? g.host, []);

  /** Mark where a drop at this point would land, and remember the gap. */
  const mark = useCallback((g: Drag, x: number, y: number) => {
    const down = opts.current.axis === "y";
    const rows = rowsIn(g);
    const rects = rows.map((el) => {
      const r = el.getBoundingClientRect();
      return down ? { start: r.top, size: r.height } : { start: r.left, size: r.width };
    });
    const gap = gapAt(rects, down ? y : x);
    clearMarks(g.host);
    g.row.dataset.reordering = "";
    const keys = rows.map((el) => el.dataset.orderKey ?? "");
    g.gap = beforeForDrop(keys, g.key, gap) === undefined ? null : gap;
    if (g.gap === null) return;
    const target = rows[g.gap];
    if (target !== undefined) target.dataset.dropBefore = "";
    else {
      const last = rows.at(-1);
      if (last !== undefined) last.dataset.dropAfter = "";
    }
  }, []);

  const edgeScroll = useCallback(() => {
    const g = drag.current;
    if (g === null) return;
    const box = scrollerOf(g);
    const r = boxOf(box);
    const down = opts.current.axis === "y";
    const at = down ? lastPoint.current.y : lastPoint.current.x;
    const start = down ? r.top : r.left;
    const finish = down ? r.bottom : r.right;
    let step = 0;
    if (at < start + EDGE_PX) step = -EDGE_STEP_PX;
    else if (at > finish - EDGE_PX) step = EDGE_STEP_PX;
    if (step === 0) return;
    if (down) box.scrollTop += step;
    else box.scrollLeft += step;
    mark(g, lastPoint.current.x, lastPoint.current.y);
  }, [mark, scrollerOf]);

  return useRowHold({
    enabled: options.enabled,
    selector: KEY_SELECTOR,
    onMenu: (row) => {
      const key = row.dataset.orderKey;
      if (key !== undefined) opts.current.onMenu?.(key, row.dataset.orderGroup);
    },
    onDragStart: (press, x, y) => {
      end();
      drag.current = { key: keyOf(press), row: press.row, host: press.host, gap: null, group: press.row.dataset.orderGroup };
      lastPoint.current = { x, y };
      edgeTimer.current = setInterval(edgeScroll, EDGE_TICK_MS);
    },
    onDragMove: (_press, x, y) => {
      const g = drag.current;
      if (g === null) return;
      lastPoint.current = { x, y };
      mark(g, x, y);
    },
    onDrop: () => {
      const g = drag.current;
      if (g === null || g.gap === null || !g.row.isConnected) return;
      const keys = rowsIn(g).map((el) => el.dataset.orderKey ?? "");
      const before = beforeForDrop(keys, g.key, g.gap);
      if (before !== undefined) opts.current.onMove(g.key, before, g.group);
    },
    onDragEnd: end,
  });
}
