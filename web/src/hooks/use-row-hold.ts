import { useCallback, useEffect, useRef } from "react";
import type { MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent } from "react";

import { buzz } from "@/lib/haptics";
import { clearPress } from "@/lib/press-memory";
import { ROW_HOLD_ATTR, rowIn } from "@/lib/row-hold-dom";
import { HOLD_FEEDBACK_DELAY_MS, LONG_PRESS_MS, MOVE_CANCEL_PX } from "@/hooks/use-long-press";

// THE ROW'S HOLD: ARM, THEN DRAG OR MENU (ADR 0202, addendum of 2026-12-02).
//
// One rule for a finger on a row that can move, in every list that moves rows: the phone's list, a space's list, the
// large-screen sidebar, the space, tab and pane strips, and the Groups sheet. The two drags build on it
// (hooks/use-reorder-drag.ts for a move inside one list, hooks/use-row-drag.ts for the sidebar, whose drag also
// drops into the columns); neither decides a gesture on its own.
//
//   TOUCH (and pen). A press that stays still for the hold mark (LONG_PRESS_MS, the long press's own) ARMS the row:
//     one haptic tick, and the hold's look stays at its end ("pressed", DESIGN.md "A hold shows itself in paint").
//     Nothing opens yet.
//       - The finger then moves past MOVE_CANCEL_PX: a drag. No menu, now or at the lift.
//       - The finger lifts without that move: the row's menu opens, at the lift.
//       - A move past MOVE_CANCEL_PX BEFORE the mark is a scroll: the hold ends and the browser scrolls.
//       - Android's `contextmenu` at the end of its long press is the arm, never a menu of its own; the browser's
//         own menu is prevented.
//       - A second finger cancels: no drag, no menu.
//   MOUSE. A right click and the Menu key open the menu at once (both raise `contextmenu` with no press held). A
//     left press that moves past MOUSE_DRAG_PX drags at once, with no hold, as before. A left press held still to
//     the mark arms, and its release opens the menu, as a finger's does. A plain click opens the row.
//
// WHY THE MENU WAITS FOR THE LIFT. The menu used to open at the hold's mark, by the long press's timer or by
// Android's `contextmenu`, with the finger still down. The sheet then stood over the list and a hold-then-drag could
// never begin on a phone: a finger waits for the hold to show before it moves, and by then the menu was open.
//
// AN ARMED MOVE DOES NOT SCROLL. React registers its touch listeners passive, so one `touchmove` listener on the
// document is added by hand, non-passive, and prevents the default of every move while a touch row is armed. A
// finger held still has started no scroll, so its moves are still cancelable, and the browser neither scrolls nor
// sends `pointercancel`. A `touch-action` set after the press would come too late: the browser reads it at the press.
//
// DELEGATED. The handlers go on a host element around the list; a row is the nearest element of `selector` (or the
// row of a `data-row-box`, lib/row-hold-dom.ts). While `enabled`, the host carries `data-row-hold`, and a row's own
// long press (hooks/use-long-press.ts) stands down for its rows. A row the selector does not match (a child drawn
// under its parent, a row under a search) is left to its own long press: the hold opens its menu at the mark, as
// before.

/** A mouse drags after this many pixels, with no hold. */
export const MOUSE_DRAG_PX = 6;
/** A late `contextmenu` of a touch press that already ended (desktop engines raise it at the lift) is swallowed this long. */
const LATE_MENU_MS = 600;

/** The press a drag is made of. */
export interface RowPress {
  readonly row: HTMLElement;
  readonly host: HTMLElement;
  readonly pointerId: number;
  readonly touch: boolean;
}

export interface RowHoldOptions {
  /** Off: the handlers are inert and the rows keep their own long press. */
  enabled: boolean;
  /** The selector of a row inside the host. */
  selector: string;
  /** The row's menu: at the lift of an armed hold, on a right click, on the Menu key. Absent: an armed lift does nothing. */
  onMenu?: (row: HTMLElement) => void;
  /** The press became a drag. The pointer is at (x, y). */
  onDragStart: (press: RowPress, x: number, y: number) => void;
  onDragMove: (press: RowPress, x: number, y: number) => void;
  /** The pointer lifted during a drag, at (x, y). `onDragEnd` follows. */
  onDrop: (press: RowPress, x: number, y: number) => void;
  /** The drag is over, dropped or not (Escape, a cancel, a second finger, the row left the document). */
  onDragEnd: (press: RowPress) => void;
}

interface Gesture extends RowPress {
  readonly startX: number;
  readonly startY: number;
  armed: boolean;
  dragging: boolean;
  hold: ReturnType<typeof setTimeout> | null;
  look: ReturnType<typeof setTimeout> | null;
}

function showHold(row: HTMLElement, remainingMs: number): void {
  row.dataset.holding = "";
  row.style.animationDuration = `${String(Math.max(1, remainingMs))}ms`;
}

function dropHold(row: HTMLElement): void {
  delete row.dataset.holding;
  row.style.removeProperty("animation-duration");
}

export function useRowHold(options: RowHoldOptions) {
  const opts = useRef(options);
  opts.current = options;
  const gesture = useRef<Gesture | null>(null);
  // A touch row is armed or dragging: the document's `touchmove` is prevented.
  const holdsTouch = useRef(false);
  const suppressClick = useRef(false);
  const lastTouchEnd = useRef(0);

  /** End the gesture: its timers, its look, its capture. A drag in progress ends without a drop. */
  const stop = useCallback(() => {
    const g = gesture.current;
    holdsTouch.current = false;
    if (g === null) return;
    gesture.current = null;
    if (g.hold !== null) clearTimeout(g.hold);
    if (g.look !== null) clearTimeout(g.look);
    dropHold(g.row);
    if (g.row.hasPointerCapture?.(g.pointerId) === true) g.row.releasePointerCapture(g.pointerId);
    if (g.touch && (g.armed || g.dragging)) lastTouchEnd.current = Date.now();
    if (g.dragging) opts.current.onDragEnd(g);
  }, []);

  useEffect(() => stop, [stop]);

  const arm = useCallback(
    (g: Gesture) => {
      if (gesture.current !== g || g.armed || g.dragging) return;
      if (!g.row.isConnected) {
        stop();
        return;
      }
      g.armed = true;
      if (g.hold !== null) clearTimeout(g.hold);
      g.hold = null;
      if (g.look !== null) clearTimeout(g.look);
      g.look = null;
      // The look stands at its end while the row is armed. Shown already: it runs out on its own clock. Not yet (an
      // early `contextmenu`): it jumps to its end.
      if (g.row.dataset.holding === undefined) showHold(g.row, 1);
      if (g.touch) holdsTouch.current = true;
      // The press is no tap any more (lib/press-memory.ts): a click the lift sends to a neighbour opens nothing.
      clearPress();
      buzz();
    },
    [stop],
  );

  useEffect(() => {
    const onTouchMove = (e: TouchEvent) => {
      if (holdsTouch.current && e.cancelable) e.preventDefault();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || gesture.current?.dragging !== true) return;
      suppressClick.current = true;
      stop();
    };
    // A second, independent net: the flag clears when no finger is left, or when the page is hidden or loses focus,
    // so a lost pointer event can never leave the page unable to scroll. It clears the flag only: it opens no menu,
    // starts no drag and leaves what the row's own pointer events decide to them.
    const onTouchEnd = (e: TouchEvent) => {
      // A synthetic event can lack the list the DOM type promises: it counts as no touch left.
      const left = "touches" in e ? e.touches.length : 0;
      if (left === 0) holdsTouch.current = false;
    };
    const onHidden = () => {
      if (document.visibilityState === "hidden") holdsTouch.current = false;
    };
    const onBlur = () => {
      holdsTouch.current = false;
    };
    document.addEventListener("touchmove", onTouchMove, { passive: false });
    document.addEventListener("touchend", onTouchEnd);
    document.addEventListener("touchcancel", onTouchEnd);
    document.addEventListener("visibilitychange", onHidden);
    window.addEventListener("blur", onBlur);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("touchmove", onTouchMove);
      document.removeEventListener("touchend", onTouchEnd);
      document.removeEventListener("touchcancel", onTouchEnd);
      document.removeEventListener("visibilitychange", onHidden);
      window.removeEventListener("blur", onBlur);
      document.removeEventListener("keydown", onKey);
    };
  }, [stop]);

  const startDrag = useCallback((g: Gesture, x: number, y: number) => {
    g.dragging = true;
    if (g.hold !== null) clearTimeout(g.hold);
    g.hold = null;
    if (g.look !== null) clearTimeout(g.look);
    g.look = null;
    dropHold(g.row);
    suppressClick.current = true;
    clearPress();
    g.row.setPointerCapture?.(g.pointerId);
    opts.current.onDragStart(g, x, y);
    opts.current.onDragMove(g, x, y);
  }, []);

  const onPointerDown = useCallback(
    (e: ReactPointerEvent<HTMLElement>) => {
      if (!opts.current.enabled) return;
      const held = gesture.current;
      // THE SECOND-POINTER RULE: another finger while a press is held is a pinch or a two-finger scroll.
      if (held !== null && held.pointerId !== e.pointerId) {
        suppressClick.current = held.dragging;
        stop();
        return;
      }
      if (e.button !== 0) return;
      const host = e.currentTarget;
      const row = rowIn(e.target, host, opts.current.selector);
      if (row === null) return;
      stop();
      suppressClick.current = false;
      const touch = e.pointerType !== "mouse";
      const g: Gesture = { row, host, pointerId: e.pointerId, touch, startX: e.clientX, startY: e.clientY, armed: false, dragging: false, hold: null, look: null };
      gesture.current = g;
      g.look = setTimeout(() => {
        g.look = null;
        showHold(row, LONG_PRESS_MS - HOLD_FEEDBACK_DELAY_MS);
      }, HOLD_FEEDBACK_DELAY_MS);
      g.hold = setTimeout(() => arm(g), LONG_PRESS_MS);
    },
    [stop, arm],
  );

  const onPointerMove = useCallback(
    (e: ReactPointerEvent<HTMLElement>) => {
      const g = gesture.current;
      if (g === null || e.pointerId !== g.pointerId) return;
      // A poll that removed the row mid-press ends the press, and nothing moves.
      if (!g.row.isConnected) {
        stop();
        return;
      }
      if (g.dragging) {
        opts.current.onDragMove(g, e.clientX, e.clientY);
        return;
      }
      const dx = Math.abs(e.clientX - g.startX);
      const dy = Math.abs(e.clientY - g.startY);
      const slop = g.touch ? MOVE_CANCEL_PX : MOUSE_DRAG_PX;
      if (dx <= slop && dy <= slop) return;
      // A finger that moves before the mark is a scroll: the browser has it.
      if (g.touch && !g.armed) {
        stop();
        return;
      }
      startDrag(g, e.clientX, e.clientY);
    },
    [stop, startDrag],
  );

  const onPointerUp = useCallback(
    (e: ReactPointerEvent<HTMLElement>) => {
      const g = gesture.current;
      if (g === null || e.pointerId !== g.pointerId) return;
      if (g.dragging) {
        opts.current.onDrop(g, e.clientX, e.clientY);
        stop();
        return;
      }
      const armed = g.armed;
      stop();
      if (!armed) return;
      suppressClick.current = true;
      e.preventDefault();
      opts.current.onMenu?.(g.row);
    },
    [stop],
  );

  // The browser took the press (a scroll began, a system gesture). Before the mark it is a scroll. An armed press it
  // took will never lift here, so its menu opens now: the hold was complete.
  const onPointerCancel = useCallback(
    (e: ReactPointerEvent<HTMLElement>) => {
      const g = gesture.current;
      if (g === null || e.pointerId !== g.pointerId) return;
      const menu = g.armed && !g.dragging;
      suppressClick.current = false;
      stop();
      if (menu) opts.current.onMenu?.(g.row);
    },
    [stop],
  );

  // A mouse that leaves the host before it drags has let go of the row: its release lands elsewhere.
  const onPointerLeave = useCallback(
    (e: ReactPointerEvent<HTMLElement>) => {
      const g = gesture.current;
      if (g === null || g.touch || g.dragging || e.pointerId !== g.pointerId) return;
      stop();
    },
    [stop],
  );

  const onContextMenu = useCallback(
    (e: ReactMouseEvent<HTMLElement>) => {
      if (!opts.current.enabled) return;
      const row = rowIn(e.target, e.currentTarget, opts.current.selector);
      if (row === null) return;
      e.preventDefault();
      const g = gesture.current;
      // Android's long press on the held row: the arm.
      if (g !== null && g.touch && g.row === row) {
        arm(g);
        return;
      }
      if (g?.dragging === true) return;
      // A desktop engine raises the long press's `contextmenu` at the lift, after the press ended here.
      if (Date.now() - lastTouchEnd.current < LATE_MENU_MS) return;
      // A right click or the Menu key: the menu at once.
      if (g !== null) suppressClick.current = true;
      stop();
      opts.current.onMenu?.(row);
    },
    [stop, arm],
  );

  // A drag or an armed hold must not also tap the row.
  const onClickCapture = useCallback((e: ReactMouseEvent<HTMLElement>) => {
    if (!suppressClick.current) return;
    suppressClick.current = false;
    e.stopPropagation();
    e.preventDefault();
  }, []);

  return {
    onPointerDown,
    onPointerMove,
    onPointerUp,
    onPointerCancel,
    onPointerLeave,
    onContextMenu,
    onClickCapture,
    [ROW_HOLD_ATTR]: options.enabled ? options.selector : undefined,
  };
}
