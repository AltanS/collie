import { act, renderHook } from "@testing-library/react";
import { stubPart } from "@/test/stub";
import type { MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent } from "react";

import { __resetHaptics } from "@/lib/haptics";
import { HOLD_FEEDBACK_DELAY_MS, isScrollbarPress, LONG_PRESS_MS, MOVE_CANCEL_PX, useLongPress } from "./use-long-press";

// The pointer-based long-press behind the pane-pill actions sheet. Fake timers pin the 500ms hold;
// the handlers are called directly with minimal synthetic events (only the fields the hook reads).
const DELAY = 500;

function down(x = 0, y = 0, button = 0): ReactPointerEvent {
  return stubPart<ReactPointerEvent>({ button, clientX: x, clientY: y });
}
function pointerEndEvent(): ReactPointerEvent {
  return stubPart<ReactPointerEvent>({ preventDefault: vi.fn() });
}
function clickEvent(): ReactMouseEvent {
  return stubPart<ReactMouseEvent>({ preventDefault: vi.fn(), stopPropagation: vi.fn() });
}
// A `contextmenu` event — what Android Chrome raises at the end of a long-press, and desktop on
// right-click. The hook preventDefaults it and (idempotently) uses it as an alternative trigger.
function contextMenuEvent(): ReactMouseEvent {
  return stubPart<ReactMouseEvent>({ preventDefault: vi.fn(), stopPropagation: vi.fn() });
}

describe("useLongPress", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("fires onLongPress once after the delay while held", () => {
    const onLongPress = vi.fn();
    const { result } = renderHook(() => useLongPress(onLongPress));
    act(() => result.current.onPointerDown(down()));
    expect(onLongPress).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(DELAY));
    expect(onLongPress).toHaveBeenCalledTimes(1);
  });

  it("does not fire before the delay elapses", () => {
    const onLongPress = vi.fn();
    const { result } = renderHook(() => useLongPress(onLongPress));
    act(() => result.current.onPointerDown(down()));
    act(() => vi.advanceTimersByTime(DELAY - 1));
    expect(onLongPress).not.toHaveBeenCalled();
  });

  it("runs the completion callback from pointerup's trusted gesture after a fired hold", () => {
    const onLongPress = vi.fn();
    const onReleaseAfterLongPress = vi.fn();
    const { result } = renderHook(() =>
      useLongPress(onLongPress, { onReleaseAfterLongPress }),
    );
    act(() => result.current.onPointerDown(down()));
    act(() => vi.advanceTimersByTime(DELAY));
    expect(onReleaseAfterLongPress).not.toHaveBeenCalled();

    const up = pointerEndEvent();
    act(() => result.current.onPointerUp(up));
    expect(up.preventDefault).toHaveBeenCalled();
    expect(onReleaseAfterLongPress).toHaveBeenCalledTimes(1);

    act(() => result.current.onClickCapture(clickEvent()));
    expect(onReleaseAfterLongPress).toHaveBeenCalledTimes(1);
  });

  it("cancels on pointerup before the delay (a normal tap)", () => {
    const onLongPress = vi.fn();
    const { result } = renderHook(() => useLongPress(onLongPress));
    act(() => result.current.onPointerDown(down()));
    act(() => vi.advanceTimersByTime(DELAY - 100));
    act(() => result.current.onPointerUp());
    act(() => vi.advanceTimersByTime(200));
    expect(onLongPress).not.toHaveBeenCalled();
  });

  it("cancels when the pointer moves past the tolerance (a scroll/drag)", () => {
    const onLongPress = vi.fn();
    const { result } = renderHook(() => useLongPress(onLongPress));
    act(() => result.current.onPointerDown(down(0, 0)));
    act(() => result.current.onPointerMove(down(0, 24))); // 24px > 16px tolerance
    act(() => vi.advanceTimersByTime(DELAY));
    expect(onLongPress).not.toHaveBeenCalled();
  });

  it("keeps the timer through thumb jitter within the tolerance", () => {
    const onLongPress = vi.fn();
    const { result } = renderHook(() => useLongPress(onLongPress));
    act(() => result.current.onPointerDown(down(0, 0)));
    act(() => result.current.onPointerMove(down(10, 12))); // within 16px — a held thumb wobbles
    act(() => vi.advanceTimersByTime(DELAY));
    expect(onLongPress).toHaveBeenCalledTimes(1);
  });

  it("still cancels on pointercancel (a scroll intent the browser claimed)", () => {
    const onLongPress = vi.fn();
    const { result } = renderHook(() => useLongPress(onLongPress));
    act(() => result.current.onPointerDown(down()));
    act(() => vi.advanceTimersByTime(DELAY - 100));
    act(() => result.current.onPointerCancel());
    act(() => vi.advanceTimersByTime(200));
    expect(onLongPress).not.toHaveBeenCalled();
  });

  it("ignores a non-primary pointer button", () => {
    const onLongPress = vi.fn();
    const { result } = renderHook(() => useLongPress(onLongPress));
    act(() => result.current.onPointerDown(down(0, 0, 2))); // right-click
    act(() => vi.advanceTimersByTime(DELAY));
    expect(onLongPress).not.toHaveBeenCalled();
  });

  it("suppresses the click that follows a fired long-press, but only once", () => {
    const onLongPress = vi.fn();
    const { result } = renderHook(() => useLongPress(onLongPress));
    act(() => result.current.onPointerDown(down()));
    act(() => vi.advanceTimersByTime(DELAY));

    const first = clickEvent();
    act(() => result.current.onClickCapture(first));
    expect(first.preventDefault).toHaveBeenCalled();
    expect(first.stopPropagation).toHaveBeenCalled();

    // The flag is one-shot — a later click (no new long-press) navigates normally.
    const second = clickEvent();
    act(() => result.current.onClickCapture(second));
    expect(second.preventDefault).not.toHaveBeenCalled();
  });

  it("does not suppress the click after a normal tap (no long-press fired)", () => {
    const onLongPress = vi.fn();
    const { result } = renderHook(() => useLongPress(onLongPress));
    act(() => result.current.onPointerDown(down()));
    act(() => vi.advanceTimersByTime(DELAY - 1));
    act(() => result.current.onPointerUp());
    const click = clickEvent();
    act(() => result.current.onClickCapture(click));
    expect(click.preventDefault).not.toHaveBeenCalled();
  });

  it("is inert when onLongPress is undefined (disabled)", () => {
    const { result } = renderHook(() => useLongPress(undefined));
    act(() => result.current.onPointerDown(down()));
    act(() => vi.advanceTimersByTime(DELAY));
    const click = clickEvent();
    act(() => result.current.onClickCapture(click));
    expect(click.preventDefault).not.toHaveBeenCalled();
  });

  // Android long-press / desktop right-click reach us as a `contextmenu` event, not (or not only) the
  // hold timer. These cover that trigger and its idempotency against the timer.
  it("opens and completes via contextmenu (Android long-press / right-click)", () => {
    const onLongPress = vi.fn();
    const onReleaseAfterLongPress = vi.fn();
    const { result } = renderHook(() =>
      useLongPress(onLongPress, { onReleaseAfterLongPress }),
    );
    const e = contextMenuEvent();
    act(() => result.current.onContextMenu(e));
    expect(e.preventDefault).toHaveBeenCalled();
    expect(onLongPress).toHaveBeenCalledTimes(1);
    expect(onReleaseAfterLongPress).toHaveBeenCalledTimes(1);
  });

  it("opens via contextmenu even when a pointercancel already killed the hold timer", () => {
    const onLongPress = vi.fn();
    const { result } = renderHook(() => useLongPress(onLongPress));
    act(() => result.current.onPointerDown(down()));
    act(() => result.current.onPointerCancel()); // native gesture cancels our timer first…
    act(() => vi.advanceTimersByTime(DELAY));
    expect(onLongPress).not.toHaveBeenCalled();
    const e = contextMenuEvent();
    act(() => result.current.onContextMenu(e)); // …contextmenu is the fallback that still opens it
    expect(onLongPress).toHaveBeenCalledTimes(1);
  });

  it("does not double-open when the hold timer already fired before contextmenu", () => {
    const onLongPress = vi.fn();
    const { result } = renderHook(() => useLongPress(onLongPress));
    act(() => result.current.onPointerDown(down()));
    act(() => vi.advanceTimersByTime(DELAY)); // timer opens it once
    const e = contextMenuEvent();
    act(() => result.current.onContextMenu(e));
    expect(e.preventDefault).toHaveBeenCalled(); // still suppress the native menu
    expect(onLongPress).toHaveBeenCalledTimes(1); // but never a second open
  });

  it("disarms the pending hold timer when contextmenu opens the sheet first", () => {
    const onLongPress = vi.fn();
    const { result } = renderHook(() => useLongPress(onLongPress));
    act(() => result.current.onPointerDown(down()));
    act(() => vi.advanceTimersByTime(DELAY - 100));
    const e = contextMenuEvent();
    act(() => result.current.onContextMenu(e)); // opens early
    expect(onLongPress).toHaveBeenCalledTimes(1);
    act(() => vi.advanceTimersByTime(200)); // the still-pending timer must not re-open
    expect(onLongPress).toHaveBeenCalledTimes(1);
  });

  it("re-opens on a second contextmenu after a fresh pointerdown resets the gesture", () => {
    const onLongPress = vi.fn();
    const { result } = renderHook(() => useLongPress(onLongPress));
    // First open via contextmenu (no click follows, so the one-shot flag stays set)…
    act(() => result.current.onContextMenu(contextMenuEvent()));
    expect(onLongPress).toHaveBeenCalledTimes(1);
    // …a new gesture's pointerdown (even a non-primary button, as a right-click sends) clears it, so
    // the next contextmenu opens again instead of being swallowed.
    act(() => result.current.onPointerDown(down(0, 0, 2)));
    act(() => result.current.onContextMenu(contextMenuEvent()));
    expect(onLongPress).toHaveBeenCalledTimes(2);
  });

  it("leaves the native contextmenu alone when disabled (onLongPress undefined)", () => {
    const { result } = renderHook(() => useLongPress(undefined));
    const e = contextMenuEvent();
    act(() => result.current.onContextMenu(e));
    expect(e.preventDefault).not.toHaveBeenCalled();
  });

  // THE SECOND-POINTER RULE (ADR 0201). A second finger is a pinch or a two-finger scroll, never a hold: it ends
  // the hold in the making and the press cannot become a hold or a tap until every finger is up.
  describe("a second pointer", () => {
    // The browser marks the first finger of a touch gesture primary and every later one not (`isPrimary`).
    const finger = (id: number, x = 0, y = 0, isPrimary = id === 1) => stubPart<ReactPointerEvent>({ button: 0, clientX: x, clientY: y, pointerId: id, isPrimary, preventDefault: vi.fn() });
    const lift = (id: number) => stubPart<ReactPointerEvent>({ clientX: 0, clientY: 0, pointerId: id, preventDefault: vi.fn() });

    it("cancels the hold in the making, whichever finger lands second", () => {
      const onLongPress = vi.fn();
      const { result } = renderHook(() => useLongPress(onLongPress));
      act(() => result.current.onPointerDown(finger(1)));
      act(() => vi.advanceTimersByTime(DELAY - 100));
      act(() => result.current.onPointerDown(finger(2)));
      act(() => vi.advanceTimersByTime(1000));
      expect(onLongPress).not.toHaveBeenCalled();
    });

    it("does not start a hold from the finger that stays when the first one lifts", () => {
      const onLongPress = vi.fn();
      const { result } = renderHook(() => useLongPress(onLongPress));
      act(() => result.current.onPointerDown(finger(1)));
      act(() => result.current.onPointerDown(finger(2)));
      act(() => result.current.onPointerUp(lift(1)));
      act(() => vi.advanceTimersByTime(1000));
      expect(onLongPress).not.toHaveBeenCalled();
    });

    it("makes no tap of the two-finger press, and holds again from a fresh single press", () => {
      const onLongPress = vi.fn();
      const onTap = vi.fn();
      const { result } = renderHook(() => useLongPress(onLongPress, { onTap }));
      act(() => result.current.onPointerDown(finger(1)));
      act(() => result.current.onPointerDown(finger(2)));
      act(() => result.current.onPointerUp(lift(2)));
      act(() => result.current.onPointerUp(lift(1)));
      expect(onTap).not.toHaveBeenCalled();
      // Every finger is up: the next press is a press like any other.
      act(() => result.current.onPointerDown(finger(3)));
      act(() => vi.advanceTimersByTime(DELAY));
      expect(onLongPress).toHaveBeenCalledOnce();
    });

    // The review's finding: the hook must not keep a finger that its caller ended with no lift, as the hold to approve
    // does with a cancel that carries no event, or with a hold that fired (its own lift is no longer forwarded).
    // Touch gives every press a new id, so a stale one would count the next press as a second finger.
    it("holds and taps again after a cancel that carried no event", () => {
      const onLongPress = vi.fn();
      const onTap = vi.fn();
      const { result } = renderHook(() => useLongPress(onLongPress, { onTap }));
      act(() => result.current.onPointerDown(finger(7)));
      act(() => result.current.onPointerCancel());
      act(() => result.current.onPointerDown(finger(8)));
      act(() => vi.advanceTimersByTime(DELAY));
      expect(onLongPress).toHaveBeenCalledOnce();
      act(() => result.current.onPointerUp(lift(8)));
      act(() => result.current.onPointerDown(finger(9)));
      act(() => result.current.onPointerUp(lift(9)));
      expect(onTap).toHaveBeenCalledOnce();
    });

    it("holds again after a hold whose lift never reached it", () => {
      const onLongPress = vi.fn();
      const { result } = renderHook(() => useLongPress(onLongPress));
      act(() => result.current.onPointerDown(finger(7)));
      act(() => vi.advanceTimersByTime(DELAY));
      expect(onLongPress).toHaveBeenCalledOnce();
      act(() => result.current.onPointerDown(finger(8)));
      act(() => vi.advanceTimersByTime(DELAY));
      expect(onLongPress).toHaveBeenCalledTimes(2);
    });

    it("takes a primary press as a press of one finger, whatever ids it kept", () => {
      const onLongPress = vi.fn();
      const { result } = renderHook(() => useLongPress(onLongPress));
      act(() => result.current.onPointerDown(finger(4)));
      act(() => result.current.onPointerMove(stubPart<ReactPointerEvent>({ clientX: MOVE_CANCEL_PX + 1, clientY: 0, pointerId: 4 })));
      act(() => result.current.onPointerDown(finger(5, 0, 0, true)));
      act(() => vi.advanceTimersByTime(DELAY));
      expect(onLongPress).toHaveBeenCalledOnce();
    });

    it("still takes a plain tap and a press that moves, as before", () => {
      const onLongPress = vi.fn();
      const onTap = vi.fn();
      const { result } = renderHook(() => useLongPress(onLongPress, { onTap }));
      act(() => result.current.onPointerDown(finger(1)));
      act(() => result.current.onPointerUp(lift(1)));
      expect(onTap).toHaveBeenCalledOnce();
      // Press and move (a scroll): past the bound the hold is gone.
      act(() => result.current.onPointerDown(finger(2)));
      act(() => result.current.onPointerMove(stubPart<ReactPointerEvent>({ clientX: MOVE_CANCEL_PX + 1, clientY: 0, pointerId: 2 })));
      act(() => vi.advanceTimersByTime(DELAY));
      expect(onLongPress).not.toHaveBeenCalled();
    });

    it("shares its hold mark with the drag that reorders rows", () => {
      expect(LONG_PRESS_MS).toBe(DELAY);
    });
  });

  // THE HOLD, SHOWN (M38/02): the returned props carry `data-holding` (and the fill's duration) from a
  // short delay after the press until the hold fires or is cancelled, so every surface that spreads
  // them gets the look. A plain tap lifts before the delay and changes no style at all.
  describe("the holding state", () => {
    const holding = (props: ReturnType<typeof useLongPress>) => props["data-holding"];

    it("shows no hold at all when `showHold` is off, though the hold still fires on time", () => {
      const onLongPress = vi.fn();
      const { result } = renderHook(() => useLongPress(onLongPress, { showHold: false }));
      act(() => result.current.onPointerDown(down()));
      act(() => vi.advanceTimersByTime(HOLD_FEEDBACK_DELAY_MS + 100));
      expect(holding(result.current)).toBeUndefined();
      expect(result.current.style).toBeUndefined();
      act(() => vi.advanceTimersByTime(400));
      expect(onLongPress).toHaveBeenCalledOnce();
    });

    // THE NUMBERS THE HITBOX INVESTIGATION SET (a slow tap measured up to 300ms is a tap, not a hold):
    // the look comes at 250ms and the sheet at 500ms. A test of the bare numbers, so a change to either
    // is a change someone made on purpose.
    it("shows the look at 250ms and opens the hold at 500ms, and a 300ms press is a tap that never showed", () => {
      expect(HOLD_FEEDBACK_DELAY_MS).toBe(250);
      const onLongPress = vi.fn();
      const { result } = renderHook(() => useLongPress(onLongPress));
      act(() => result.current.onPointerDown(down()));
      act(() => vi.advanceTimersByTime(249));
      expect(holding(result.current)).toBeUndefined();
      act(() => vi.advanceTimersByTime(1));
      expect(holding(result.current)).toBe("");
      act(() => vi.advanceTimersByTime(249));
      expect(onLongPress).not.toHaveBeenCalled();
      act(() => vi.advanceTimersByTime(1));
      expect(onLongPress).toHaveBeenCalledOnce();
    });

    it("a 300ms press that lifts opens no hold", () => {
      const onLongPress = vi.fn();
      const { result } = renderHook(() => useLongPress(onLongPress));
      act(() => result.current.onPointerDown(down()));
      act(() => vi.advanceTimersByTime(300));
      act(() => result.current.onPointerUp(pointerEndEvent()));
      act(() => vi.advanceTimersByTime(DELAY));
      expect(onLongPress).not.toHaveBeenCalled();
    });

    it("starts at rest: no attribute and no style", () => {
      const { result } = renderHook(() => useLongPress(vi.fn()));
      expect(holding(result.current)).toBeUndefined();
      expect(result.current.style).toBeUndefined();
    });

    it("changes no style on a tap shorter than the feedback delay", () => {
      const { result } = renderHook(() => useLongPress(vi.fn()));
      act(() => result.current.onPointerDown(down()));
      act(() => vi.advanceTimersByTime(HOLD_FEEDBACK_DELAY_MS - 1));
      expect(holding(result.current)).toBeUndefined();
      expect(result.current.style).toBeUndefined();
      act(() => result.current.onPointerUp(pointerEndEvent()));
      act(() => vi.advanceTimersByTime(DELAY));
      expect(holding(result.current)).toBeUndefined();
      expect(result.current.style).toBeUndefined();
    });

    it("holds from the feedback delay, filling over exactly the time left to the hold's mark", () => {
      const { result } = renderHook(() => useLongPress(vi.fn()));
      act(() => result.current.onPointerDown(down()));
      act(() => vi.advanceTimersByTime(HOLD_FEEDBACK_DELAY_MS));
      expect(holding(result.current)).toBe("");
      expect(result.current.style).toEqual({ animationDuration: `${DELAY - HOLD_FEEDBACK_DELAY_MS}ms` });
      // Still holding up to the last millisecond before the fire.
      act(() => vi.advanceTimersByTime(DELAY - HOLD_FEEDBACK_DELAY_MS - 1));
      expect(holding(result.current)).toBe("");
    });

    it("stretches the fill over a longer hold", () => {
      const { result } = renderHook(() => useLongPress(vi.fn(), { delayMs: 600 }));
      act(() => result.current.onPointerDown(down()));
      act(() => vi.advanceTimersByTime(HOLD_FEEDBACK_DELAY_MS));
      expect(result.current.style).toEqual({ animationDuration: `${600 - HOLD_FEEDBACK_DELAY_MS}ms` });
    });

    it("ends the look the moment the hold fires, with the finger still down", () => {
      const onLongPress = vi.fn();
      const { result } = renderHook(() => useLongPress(onLongPress));
      act(() => result.current.onPointerDown(down()));
      act(() => vi.advanceTimersByTime(DELAY));
      expect(onLongPress).toHaveBeenCalledTimes(1);
      expect(holding(result.current)).toBeUndefined();
      expect(result.current.style).toBeUndefined();
    });

    it("drops the look at once when the pointer moves past the tolerance", () => {
      const onLongPress = vi.fn();
      const { result } = renderHook(() => useLongPress(onLongPress));
      act(() => result.current.onPointerDown(down(0, 0)));
      act(() => vi.advanceTimersByTime(HOLD_FEEDBACK_DELAY_MS + 50));
      act(() => result.current.onPointerMove(down(0, 10))); // thumb jitter keeps it
      expect(holding(result.current)).toBe("");
      act(() => result.current.onPointerMove(down(0, 24))); // a scroll drops it
      expect(holding(result.current)).toBeUndefined();
      act(() => vi.advanceTimersByTime(DELAY));
      expect(onLongPress).not.toHaveBeenCalled();
    });

    it.each([
      ["pointerup", "onPointerUp"],
      ["pointerleave", "onPointerLeave"],
      ["pointercancel (a touch scroll the browser claimed)", "onPointerCancel"],
    ] as const)("drops the look at once on %s", (_label, handler) => {
      const onLongPress = vi.fn();
      const { result } = renderHook(() => useLongPress(onLongPress));
      act(() => result.current.onPointerDown(down()));
      act(() => vi.advanceTimersByTime(HOLD_FEEDBACK_DELAY_MS + 50));
      expect(holding(result.current)).toBe("");
      act(() => result.current[handler](pointerEndEvent()));
      expect(holding(result.current)).toBeUndefined();
      expect(result.current.style).toBeUndefined();
      act(() => vi.advanceTimersByTime(DELAY));
      expect(holding(result.current)).toBeUndefined();
      expect(onLongPress).not.toHaveBeenCalled();
    });

    it("never holds on a secondary button or when the hold is disabled", () => {
      const enabled = renderHook(() => useLongPress(vi.fn()));
      act(() => enabled.result.current.onPointerDown(down(0, 0, 2)));
      act(() => vi.advanceTimersByTime(DELAY));
      expect(holding(enabled.result.current)).toBeUndefined();

      const disabled = renderHook(() => useLongPress(undefined));
      act(() => disabled.result.current.onPointerDown(down()));
      act(() => vi.advanceTimersByTime(DELAY));
      expect(holding(disabled.result.current)).toBeUndefined();
    });

    it("starts over on a fresh press after a cancel", () => {
      const { result } = renderHook(() => useLongPress(vi.fn()));
      act(() => result.current.onPointerDown(down()));
      act(() => vi.advanceTimersByTime(HOLD_FEEDBACK_DELAY_MS + 10));
      act(() => result.current.onPointerCancel(pointerEndEvent()));
      act(() => result.current.onPointerDown(down()));
      act(() => vi.advanceTimersByTime(HOLD_FEEDBACK_DELAY_MS - 1));
      expect(holding(result.current)).toBeUndefined();
      act(() => vi.advanceTimersByTime(1));
      expect(holding(result.current)).toBe("");
    });
  });

  // One short tick when the hold counts, where the platform can buzz (lib/haptics.ts). Never on a tap.
  describe("the haptic tick", () => {
    let vibrate: ReturnType<typeof vi.fn>;
    beforeEach(() => {
      __resetHaptics();
      vibrate = vi.fn();
      Object.defineProperty(navigator, "vibrate", { value: vibrate, configurable: true, writable: true });
    });
    afterEach(() => {
      Reflect.deleteProperty(navigator, "vibrate");
    });

    it("buzzes once when the hold fires", () => {
      const { result } = renderHook(() => useLongPress(vi.fn()));
      act(() => result.current.onPointerDown(down()));
      act(() => vi.advanceTimersByTime(DELAY));
      expect(vibrate).toHaveBeenCalledOnce();
      // The contextmenu that follows on Android is the same hold: no second tick.
      act(() => result.current.onContextMenu(contextMenuEvent()));
      expect(vibrate).toHaveBeenCalledOnce();
    });

    it("stays still on a tap", () => {
      const { result } = renderHook(() => useLongPress(vi.fn()));
      act(() => result.current.onPointerDown(down()));
      act(() => vi.advanceTimersByTime(DELAY - 100));
      act(() => result.current.onPointerUp(pointerEndEvent()));
      act(() => vi.advanceTimersByTime(DELAY));
      expect(vibrate).not.toHaveBeenCalled();
    });
  });
  describe("onTap", () => {
    const up = (x = 0, y = 0) => stubPart<ReactPointerEvent>({ clientX: x, clientY: y, preventDefault: vi.fn() });
    const move = (x: number, y: number) => stubPart<ReactPointerEvent>({ clientX: x, clientY: y });

    it("runs on a lift that did not hold and did not move, with the lift's event", () => {
      const onTap = vi.fn();
      const { result } = renderHook(() => useLongPress(vi.fn(), { onTap }));
      act(() => result.current.onPointerDown(down(10, 10)));
      const lift = up(12, 12);
      act(() => result.current.onPointerUp(lift));
      expect(onTap).toHaveBeenCalledExactlyOnceWith(lift);
    });

    it("does not run after a hold fired", () => {
      const onTap = vi.fn();
      const { result } = renderHook(() => useLongPress(vi.fn(), { onTap }));
      act(() => result.current.onPointerDown(down()));
      act(() => vi.advanceTimersByTime(DELAY));
      act(() => result.current.onPointerUp(up()));
      expect(onTap).not.toHaveBeenCalled();
    });

    it("does not run when the press moved past 8px, though the hold's looser bound still holds", () => {
      const onLongPress = vi.fn();
      const onTap = vi.fn();
      const { result } = renderHook(() => useLongPress(onLongPress, { onTap }));
      act(() => result.current.onPointerDown(down(0, 0)));
      act(() => result.current.onPointerMove(move(0, 9)));
      act(() => result.current.onPointerUp(up(0, 9)));
      expect(onTap).not.toHaveBeenCalled();
      // 9px is inside the hold's 16px: a hold that wandered that far still fires.
      act(() => result.current.onPointerDown(down(0, 0)));
      act(() => result.current.onPointerMove(move(0, 9)));
      act(() => vi.advanceTimersByTime(DELAY));
      expect(onLongPress).toHaveBeenCalledOnce();
    });

    it("runs at exactly 8px of movement", () => {
      const onTap = vi.fn();
      const { result } = renderHook(() => useLongPress(vi.fn(), { onTap }));
      act(() => result.current.onPointerDown(down(0, 0)));
      act(() => result.current.onPointerMove(move(8, 0)));
      act(() => result.current.onPointerUp(up(8, 0)));
      expect(onTap).toHaveBeenCalledOnce();
    });

    it("does not run after a cancel or a leave: a touch scroll arrives as a cancel", () => {
      const onTap = vi.fn();
      const { result } = renderHook(() => useLongPress(vi.fn(), { onTap }));
      act(() => result.current.onPointerDown(down()));
      act(() => result.current.onPointerCancel(pointerEndEvent()));
      act(() => result.current.onPointerUp(up()));
      act(() => result.current.onPointerDown(down()));
      act(() => result.current.onPointerLeave(pointerEndEvent()));
      act(() => result.current.onPointerUp(up()));
      expect(onTap).not.toHaveBeenCalled();
    });

    it("does not run for a secondary button, nor with no hold to arm it", () => {
      const onTap = vi.fn();
      const armed = renderHook(() => useLongPress(vi.fn(), { onTap }));
      act(() => armed.result.current.onPointerDown(down(0, 0, 2)));
      act(() => armed.result.current.onPointerUp(up()));
      const inert = renderHook(() => useLongPress(undefined, { onTap }));
      act(() => inert.result.current.onPointerDown(down()));
      act(() => inert.result.current.onPointerUp(up()));
      expect(onTap).not.toHaveBeenCalled();
    });

    it("does not run when pointerup lands past 8px with zero pointermove events (native scrollbar drag)", () => {
      const onTap = vi.fn();
      const { result } = renderHook(() => useLongPress(vi.fn(), { onTap }));
      act(() => result.current.onPointerDown(down(10, 10)));
      act(() => result.current.onPointerUp(up(40, 10)));
      expect(onTap).not.toHaveBeenCalled();
    });
  });

  describe("scrollbar presses, descendant scrolls and holdPointers (#935)", () => {
    function makeScroller({
      rect = { left: 100, top: 200, right: 400, bottom: 270, width: 300, height: 70 },
      clientWidth = 300,
      scrollWidth = 600,
      offsetWidth = 300,
      clientHeight = 60,
      scrollHeight = 60,
      offsetHeight = 70,
      clientLeft = 0,
      clientTop = 0,
    } = {}): HTMLDivElement {
      const el = document.createElement("div");
      Object.defineProperties(el, {
        clientWidth: { value: clientWidth, configurable: true },
        scrollWidth: { value: scrollWidth, configurable: true },
        offsetWidth: { value: offsetWidth, configurable: true },
        clientHeight: { value: clientHeight, configurable: true },
        scrollHeight: { value: scrollHeight, configurable: true },
        offsetHeight: { value: offsetHeight, configurable: true },
        clientLeft: { value: clientLeft, configurable: true },
        clientTop: { value: clientTop, configurable: true },
      });
      el.getBoundingClientRect = () => stubPart<DOMRect>({ ...rect, x: rect.left, y: rect.top });
      return el;
    }

    it("detects horizontal and vertical (LTR and RTL) scrollbar gutter hits, and ignores content or overlay scrollbars", () => {
      const hScroller = makeScroller();
      // Content area: y in [200, 260); horizontal scrollbar gutter: y in [260, 270].
      expect(isScrollbarPress({ target: hScroller, clientX: 150, clientY: 259 })).toBe(false);
      expect(isScrollbarPress({ target: hScroller, clientX: 150, clientY: 260 })).toBe(true);
      expect(isScrollbarPress({ target: hScroller, clientX: 150, clientY: 268 })).toBe(true);
      // Overlay scrollbar (offsetHeight === clientHeight): no classic gutter.
      const overlay = makeScroller({ offsetHeight: 60, rect: { left: 100, top: 200, right: 400, bottom: 260, width: 300, height: 60 } });
      expect(isScrollbarPress({ target: overlay, clientX: 150, clientY: 258 })).toBe(false);
      // Vertical LTR scrollbar on the right: content x in [100, 390), bar x in [390, 400].
      const vLtr = makeScroller({
        scrollWidth: 290,
        clientWidth: 290,
        offsetWidth: 300,
        scrollHeight: 400,
        clientHeight: 70,
        offsetHeight: 70,
      });
      expect(isScrollbarPress({ target: vLtr, clientX: 389, clientY: 230 })).toBe(false);
      expect(isScrollbarPress({ target: vLtr, clientX: 392, clientY: 230 })).toBe(true);
      // Vertical RTL scrollbar on the left: clientLeft includes the 10px bar.
      const vRtl = makeScroller({
        scrollWidth: 290,
        clientWidth: 290,
        offsetWidth: 300,
        scrollHeight: 400,
        clientHeight: 70,
        offsetHeight: 70,
        clientLeft: 10,
      });
      expect(isScrollbarPress({ target: vRtl, clientX: 105, clientY: 230 })).toBe(true);
      expect(isScrollbarPress({ target: vRtl, clientX: 112, clientY: 230 })).toBe(false);
      expect(isScrollbarPress({ target: null, clientX: 150, clientY: 265 })).toBe(false);
    });

    it("ignores a pointerdown in a scrollbar gutter: arms neither hold nor tap", () => {
      const onLongPress = vi.fn();
      const onTap = vi.fn();
      const { result } = renderHook(() => useLongPress(onLongPress, { onTap }));
      const scroller = makeScroller();
      const press = stubPart<ReactPointerEvent>({ button: 0, target: scroller, clientX: 150, clientY: 265, pointerType: "mouse" });
      act(() => result.current.onPointerDown(press));
      act(() => vi.advanceTimersByTime(DELAY + 200));
      expect(onLongPress).not.toHaveBeenCalled();
      act(() => result.current.onPointerUp(stubPart<ReactPointerEvent>({ target: scroller, clientX: 150, clientY: 265, preventDefault: vi.fn() })));
      expect(onTap).not.toHaveBeenCalled();
    });

    it("cancels both pending hold and pending tap when a descendant scrolls (onScrollCapture)", () => {
      const onLongPress = vi.fn();
      const onTap = vi.fn();
      const { result } = renderHook(() => useLongPress(onLongPress, { onTap }));
      act(() => result.current.onPointerDown(down(10, 10)));
      act(() => vi.advanceTimersByTime(HOLD_FEEDBACK_DELAY_MS + 50));
      expect(result.current["data-holding"]).toBe("");
      act(() => result.current.onScrollCapture());
      expect(result.current["data-holding"]).toBeUndefined();
      act(() => vi.advanceTimersByTime(DELAY));
      expect(onLongPress).not.toHaveBeenCalled();
      act(() => result.current.onPointerUp(stubPart<ReactPointerEvent>({ clientX: 10, clientY: 10, preventDefault: vi.fn() })));
      expect(onTap).not.toHaveBeenCalled();
    });

    it("with holdPointers: 'touch', never fires onLongPress for a mouse left-hold while keeping touch hold and stationary tap", () => {
      const onLongPress = vi.fn();
      const onTap = vi.fn();
      const { result } = renderHook(() => useLongPress(onLongPress, { onTap, holdPointers: "touch", showHold: "touch" }));
      act(() => result.current.onPointerDown(stubPart<ReactPointerEvent>({ button: 0, clientX: 10, clientY: 10, pointerType: "mouse" })));
      act(() => vi.advanceTimersByTime(DELAY + 500));
      expect(onLongPress).not.toHaveBeenCalled();
      expect(result.current["data-holding"]).toBeUndefined();
      // Stationary click still calls onTap.
      act(() => result.current.onPointerUp(stubPart<ReactPointerEvent>({ clientX: 10, clientY: 10, pointerType: "mouse", preventDefault: vi.fn() })));
      expect(onTap).toHaveBeenCalledOnce();
      // Touch hold still arms and fires normally.
      act(() => result.current.onPointerDown(stubPart<ReactPointerEvent>({ button: 0, clientX: 10, clientY: 10, pointerType: "touch" })));
      act(() => vi.advanceTimersByTime(DELAY));
      expect(onLongPress).toHaveBeenCalledOnce();
    });
  });
});
