import { useCallback, useEffect, useRef } from "react";
import type { MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent } from "react";

import { buzz } from "@/lib/haptics";
import { beforeForDrop } from "@/lib/order-move";
import { TOUCH_ARM_MS } from "@/hooks/use-row-drag";

// HOLD, THEN DRAG: MOVE A ROW TO ANOTHER PLACE IN ITS OWN LIST (ADR 0202, pull request 708).
//
// One module for every list that takes a move: the space, tab and pane strips (`axis: "x"`), the phone's list, the
// sidebar and the Groups sheet (`axis: "y"`). Grown from hooks/use-row-drag.ts, and it keeps that gesture's timing
// rule, one finger and one meaning per time window:
//
//   - TOUCH: a hold of TOUCH_ARM_MS arms the drag, then a move drags. A finger that moves earlier is a scroll and
//     is left to the browser. A hold that never moves reaches the long-press mark and the row's own menu opens, as
//     before (the row keeps its own `useLongPress`; this hook does not open menus).
//   - MOUSE: a drag after a few pixels, with no hold. A right click is still the row's menu.
//
// DELEGATED, like use-row-drag: the handlers go on a host element around the list, and a row is any element inside
// it that carries `data-order-key`. The rows' document order is the list's order. Nothing in a row knows about it.
// A host that holds rows of several lists (the phone's list draws a space's panes of every tab under one heading)
// marks each row's list with `data-order-group`: a drag sees only the rows of its own row's group.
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

/** A mouse drags after this many pixels. The same as use-row-drag. */
const MOUSE_DRAG_PX = 6;
/** A touch that moves this far before it is armed is a scroll. */
const TOUCH_SCROLL_PX = 10;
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
}

interface Gesture {
  pointerId: number;
  key: string;
  row: HTMLElement;
  /** The element the press landed on: the row's own long press listens there or above it. */
  origin: Element;
  host: HTMLElement;
  touch: boolean;
  startX: number;
  startY: number;
  armed: boolean;
  dragging: boolean;
  armTimer: ReturnType<typeof setTimeout> | null;
  gap: number | null;
  /** The row's `data-order-group`: only the rows of the same group take part. */
  group: string | undefined;
}

const KEY_SELECTOR = "[data-order-key]";

function rowOf(target: EventTarget | null, host: HTMLElement): HTMLElement | null {
  if (!(target instanceof Element)) return null;
  const row = target.closest<HTMLElement>(KEY_SELECTOR);
  return row !== null && host.contains(row) ? row : null;
}

function rowsIn(g: Gesture): HTMLElement[] {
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
  const gesture = useRef<Gesture | null>(null);
  const armedRef = useRef(false);
  const suppressClick = useRef(false);
  // A pointercancel this hook sends to the row itself (to stop the row's own long press) must not stop the drag.
  const ownCancel = useRef(false);
  const lastPoint = useRef({ x: 0, y: 0 });
  const edgeTimer = useRef<ReturnType<typeof setInterval> | null>(null);

  const stop = useCallback(() => {
    const g = gesture.current;
    if (edgeTimer.current !== null) clearInterval(edgeTimer.current);
    edgeTimer.current = null;
    armedRef.current = false;
    if (g === null) return;
    if (g.armTimer !== null) clearTimeout(g.armTimer);
    clearMarks(g.host);
    if (g.row.hasPointerCapture?.(g.pointerId) === true) g.row.releasePointerCapture(g.pointerId);
    gesture.current = null;
  }, []);

  useEffect(() => stop, [stop]);

  // A touchmove must be non-passive to stop the list scrolling under an armed drag; React's own are passive.
  useEffect(() => {
    const onTouchMove = (e: TouchEvent) => {
      if (armedRef.current && e.cancelable) e.preventDefault();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || gesture.current?.dragging !== true) return;
      suppressClick.current = true;
      stop();
    };
    document.addEventListener("touchmove", onTouchMove, { passive: false });
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("touchmove", onTouchMove);
      document.removeEventListener("keydown", onKey);
    };
  }, [stop]);

  const scrollerOf = useCallback((g: Gesture) => opts.current.scroller?.() ?? g.host, []);

  /** Mark where a drop at this point would land, and remember the gap. */
  const mark = useCallback((g: Gesture, x: number, y: number) => {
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
    const g = gesture.current;
    if (g === null) return;
    const box = scrollerOf(g);
    const r = boxOf(box);
    const down = opts.current.axis === "y";
    const at = down ? lastPoint.current.y : lastPoint.current.x;
    const start = down ? r.top : r.left;
    const end = down ? r.bottom : r.right;
    let step = 0;
    if (at < start + EDGE_PX) step = -EDGE_STEP_PX;
    else if (at > end - EDGE_PX) step = EDGE_STEP_PX;
    if (step === 0) return;
    if (down) box.scrollTop += step;
    else box.scrollLeft += step;
    mark(g, lastPoint.current.x, lastPoint.current.y);
  }, [mark, scrollerOf]);

  const onPointerDown = useCallback(
    (e: ReactPointerEvent<HTMLElement>) => {
      if (!opts.current.enabled || e.button !== 0) return;
      const host = e.currentTarget;
      const row = rowOf(e.target, host);
      const key = row?.dataset.orderKey;
      if (row === null || key === undefined) return;
      stop();
      suppressClick.current = false;
      const touch = e.pointerType !== "mouse";
      const origin = e.target instanceof Element ? e.target : row;
      const g: Gesture = { pointerId: e.pointerId, key, row, origin, host, touch, startX: e.clientX, startY: e.clientY, armed: !touch, dragging: false, armTimer: null, gap: null, group: row.dataset.orderGroup };
      if (touch) {
        g.armTimer = setTimeout(() => {
          g.armed = true;
          armedRef.current = true;
        }, TOUCH_ARM_MS);
      }
      lastPoint.current = { x: e.clientX, y: e.clientY };
      gesture.current = g;
    },
    [stop],
  );

  const onPointerMove = useCallback(
    (e: ReactPointerEvent<HTMLElement>) => {
      const g = gesture.current;
      if (g === null || e.pointerId !== g.pointerId) return;
      // 708: a poll that removed the row mid-drag ends the drag, and nothing moves.
      if (!g.row.isConnected) {
        stop();
        return;
      }
      lastPoint.current = { x: e.clientX, y: e.clientY };
      const dist = Math.hypot(e.clientX - g.startX, e.clientY - g.startY);
      if (!g.dragging) {
        if (g.touch && !g.armed && dist > TOUCH_SCROLL_PX) {
          stop();
          return;
        }
        if (!g.armed || dist <= MOUSE_DRAG_PX) return;
        g.dragging = true;
        suppressClick.current = true;
        buzz();
        // The row's own long press must not open its menu under a drag: a cancel to the row stops its timer.
        ownCancel.current = true;
        g.origin.dispatchEvent(new Event("pointercancel", { bubbles: true }));
        ownCancel.current = false;
        g.row.setPointerCapture?.(g.pointerId);
        edgeTimer.current = setInterval(edgeScroll, EDGE_TICK_MS);
      }
      mark(g, e.clientX, e.clientY);
    },
    [stop, mark, edgeScroll],
  );

  const onPointerUp = useCallback(
    (e: ReactPointerEvent<HTMLElement>) => {
      const g = gesture.current;
      if (g === null || e.pointerId !== g.pointerId) return;
      const keys = g.dragging && g.row.isConnected ? rowsIn(g).map((el) => el.dataset.orderKey ?? "") : [];
      const gap = g.gap;
      const key = g.key;
      const group = g.group;
      stop();
      if (gap === null) return;
      const before = beforeForDrop(keys, key, gap);
      if (before !== undefined) opts.current.onMove(key, before, group);
    },
    [stop],
  );

  const onPointerCancel = useCallback(() => {
    if (ownCancel.current) return;
    suppressClick.current = false;
    stop();
  }, [stop]);

  // A drag must not also tap the row it was dropped from.
  const onClickCapture = useCallback((e: ReactMouseEvent<HTMLElement>) => {
    if (!suppressClick.current) return;
    suppressClick.current = false;
    e.stopPropagation();
    e.preventDefault();
  }, []);

  return { onPointerDown, onPointerMove, onPointerUp, onPointerCancel, onClickCapture };
}
