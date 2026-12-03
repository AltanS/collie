import { useCallback, useEffect, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";

import { useRowHold } from "@/hooks/use-row-hold";

// The gestures a pane row takes on a large screen (ADR 0120): the row's menu ("Open here", "Open beside" and the
// rest), and a drag that carries the row into the strip of columns or, released in the list, moves it there
// (ADR 0202). Pointer Events only, so touch and mouse share one path.
//
// DELEGATED. The rows belong to the real `ThreadSidebar` and to the rail, which take only a tap, so the handlers go
// on a host element around the list and read the row off the event target: any element carrying `data-pane-key`.
// Nothing in the list knows about the gestures.
//
// WHICH GESTURE A PRESS IS comes from hooks/use-row-hold.ts, the rule every list that moves rows shares: on touch a
// still hold arms the row, a move after it drags, and a lift without a move opens the menu; a finger that moves
// before the hold is a scroll. A mouse drags after a few pixels, and a right click opens the menu at once. Every row
// here can drag (into the columns), so every row takes that rule.

/** Where a drop would land, in the strip's own scroll coordinates. */
export interface DropTarget {
  readonly index: number;
  /** The boundary's x inside the strip's scroll content, for the drop bar. */
  readonly markerX: number;
}

export interface RowDrag {
  readonly key: string;
  /** Pointer position in client px, for the dragged row's ghost. */
  readonly x: number;
  readonly y: number;
  /** Where the drop would land, or null while the pointer is outside the strip. */
  readonly drop: DropTarget | null;
}

interface Options {
  onMenu: (rowKey: string) => void;
  /** Where in the strip a client point would drop; null outside the strip. */
  locate: (clientX: number, clientY: number) => DropTarget | null;
  onDrop: (rowKey: string, index: number) => void;
  /** Called on a short beat while dragging, so the strip can scroll at its edges. */
  edgeScroll: (clientX: number, clientY: number) => void;
  /**
   * A drag released outside the strip, with the release point (ADR 0202): the sidebar moves the row to that place
   * in its own list. Absent: such a release does nothing, as before.
   */
  onRelease?: (rowKey: string, clientX: number, clientY: number) => void;
}

/** How often the strip scrolls at its edge while a drag holds there. */
const EDGE_TICK_MS = 16;

export function useRowDrag(options: Options) {
  const opts = useRef(options);
  opts.current = options;
  const lastPoint = useRef({ x: 0, y: 0 });
  const activeRow = useRef<HTMLElement | null>(null);
  const raf = useRef<number | null>(null);
  const pending = useRef<{ key: string; x: number; y: number } | null>(null);
  const [drag, setDrag] = useState<RowDrag | null>(null);

  const cancelRaf = useCallback(() => {
    if (raf.current !== null) {
      cancelAnimationFrame(raf.current);
      raf.current = null;
    }
    pending.current = null;
  }, []);

  const clearRowMark = useCallback(() => {
    if (activeRow.current !== null) {
      delete activeRow.current.dataset.reordering;
      activeRow.current = null;
    }
  }, []);

  useEffect(
    () => () => {
      cancelRaf();
      clearRowMark();
    },
    [cancelRaf, clearRowMark],
  );

  // While dragging, the strip scrolls at its edges even if the pointer holds still.
  const dragging = drag !== null;
  useEffect(() => {
    if (!dragging) return;
    const id = window.setInterval(() => opts.current.edgeScroll(lastPoint.current.x, lastPoint.current.y), EDGE_TICK_MS);
    return () => window.clearInterval(id);
  }, [dragging]);

  const hostProps = useRowHold({
    enabled: true,
    selector: "[data-pane-key]",
    onMenu: (row) => {
      const key = row.dataset.paneKey;
      if (key !== undefined) opts.current.onMenu(key);
    },
    onDragStart: (press) => {
      cancelRaf();
      clearRowMark();
      activeRow.current = press.row;
      press.row.dataset.reordering = "";
    },
    onDragMove: (press, x, y) => {
      const key = press.row.dataset.paneKey;
      if (key === undefined) return;
      lastPoint.current = { x, y };
      pending.current = { key, x, y };
      if (raf.current !== null) return;
      raf.current = requestAnimationFrame(() => {
        raf.current = null;
        const p = pending.current;
        pending.current = null;
        if (p === null) return;
        setDrag({ key: p.key, x: p.x, y: p.y, drop: opts.current.locate(p.x, p.y) });
      });
    },
    onDrop: (press, x, y) => {
      cancelRaf();
      clearRowMark();
      const key = press.row.dataset.paneKey;
      if (key === undefined) return;
      const drop = opts.current.locate(x, y);
      if (drop !== null) opts.current.onDrop(key, drop.index);
      else opts.current.onRelease?.(key, x, y);
    },
    onDragEnd: () => {
      cancelRaf();
      clearRowMark();
      setDrag(null);
    },
  });

  return { drag, hostProps };
}

/**
 * A vertical swipe on an element that is `touch-action: none` (the space header). Capture starts only
 * once the finger has really moved, so a plain tap on a button inside still reaches the button.
 */
export function useVerticalSwipe(onSwipe: (dx: number, dy: number) => void) {
  const start = useRef<{ id: number; x: number; y: number; captured: boolean } | null>(null);
  const cb = useRef(onSwipe);
  cb.current = onSwipe;
  return {
    onPointerDown: useCallback((e: ReactPointerEvent<HTMLElement>) => {
      if (e.button !== 0) return;
      start.current = { id: e.pointerId, x: e.clientX, y: e.clientY, captured: false };
    }, []),
    onPointerMove: useCallback((e: ReactPointerEvent<HTMLElement>) => {
      const s = start.current;
      if (s === null || s.id !== e.pointerId || s.captured) return;
      if (Math.hypot(e.clientX - s.x, e.clientY - s.y) > 8) {
        s.captured = true;
        e.currentTarget.setPointerCapture?.(e.pointerId);
      }
    }, []),
    onPointerUp: useCallback((e: ReactPointerEvent<HTMLElement>) => {
      const s = start.current;
      if (s === null || s.id !== e.pointerId) return;
      start.current = null;
      cb.current(e.clientX - s.x, e.clientY - s.y);
    }, []),
    onPointerCancel: useCallback(() => {
      start.current = null;
    }, []),
  };
}
