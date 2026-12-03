import { act, fireEvent, render, screen } from "@testing-library/react";

import { buzz } from "@/lib/haptics";

import { LONG_PRESS_MS, MOVE_CANCEL_PX, useLongPress } from "./use-long-press";
import { MOUSE_DRAG_PX, useRowHold } from "./use-row-hold";

vi.mock("@/lib/haptics", () => ({ buzz: vi.fn() }));

// THE ROW'S HOLD (ADR 0202, addendum of 2026-12-02): a still hold arms the row, a move after it drags, a lift without a
// move opens the menu, a move before it is a scroll. Every branch with touch pointer events and fake timers; the
// browser's own pipeline (scroll, touch slop, Android's `contextmenu`) is proven in e2e/row-touch.spec.ts.

function spies() {
  return {
    onMenu: vi.fn<(key: string | undefined) => void>(),
    onDragStart: vi.fn<(key: string | undefined) => void>(),
    onDragMove: vi.fn<(x: number, y: number) => void>(),
    onDrop: vi.fn<(key: string | undefined, x: number, y: number) => void>(),
    onDragEnd: vi.fn<() => void>(),
    onClick: vi.fn<() => void>(),
  };
}

type Spies = ReturnType<typeof spies>;

/** A row's own long press, the one a dashboard row or a chip spreads: it must stand down inside an enabled host. */
function OwnHoldRow({ name, onOwnHold, onClick }: { name: string; onOwnHold: () => void; onClick: () => void }) {
  const hold = useLongPress(onOwnHold);
  return (
    <button type="button" data-order-key={name} onClick={onClick} {...hold}>
      {name}
    </button>
  );
}

function List({ s, enabled = true, onOwnHold }: { s: Spies; enabled?: boolean; onOwnHold?: () => void }) {
  const host = useRowHold({
    enabled,
    selector: "[data-order-key]",
    onMenu: (row) => s.onMenu(row.dataset.orderKey),
    onDragStart: (press) => s.onDragStart(press.row.dataset.orderKey),
    onDragMove: (_press, x, y) => s.onDragMove(x, y),
    onDrop: (press, x, y) => s.onDrop(press.row.dataset.orderKey, x, y),
    onDragEnd: () => s.onDragEnd(),
  });
  return (
    <div data-testid="host" {...host}>
      {onOwnHold === undefined ? (
        <button type="button" data-order-key="a" onClick={s.onClick}>
          a
        </button>
      ) : (
        <OwnHoldRow name="a" onOwnHold={onOwnHold} onClick={s.onClick} />
      )}
      <div data-row-box="">
        <button type="button" data-order-key="b" onClick={s.onClick}>
          b
        </button>
        <button type="button" aria-label="mark">
          m
        </button>
      </div>
      <button type="button" onClick={s.onClick}>
        free
      </button>
    </div>
  );
}

const touch = { pointerId: 7, pointerType: "touch", button: 0, isPrimary: true };
const mouse = { pointerId: 1, pointerType: "mouse", button: 0, isPrimary: true };
const row = (name: string) => screen.getByRole("button", { name });

/** A document `touchmove` the browser may still cancel; true when the hold prevented it. */
function touchMovePrevented(): boolean {
  const e = new Event("touchmove", { bubbles: true, cancelable: true });
  document.dispatchEvent(e);
  return e.defaultPrevented;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.mocked(buzz).mockClear();
});
afterEach(() => vi.useRealTimers());

describe("useRowHold on touch", () => {
  it("a still hold arms the row at the mark: one tick, the hold's look stays, nothing opens", () => {
    const s = spies();
    render(<List s={s} />);
    fireEvent.pointerDown(row("a"), { ...touch, clientX: 10, clientY: 10 });
    act(() => vi.advanceTimersByTime(LONG_PRESS_MS - 1));
    expect(buzz).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(1));
    expect(buzz).toHaveBeenCalledTimes(1);
    expect(row("a")).toHaveAttribute("data-holding");
    expect(s.onMenu).not.toHaveBeenCalled();
  });

  it("an armed lift with no move opens the menu at the lift, and the click after it opens nothing", () => {
    const s = spies();
    render(<List s={s} />);
    fireEvent.pointerDown(row("a"), { ...touch, clientX: 10, clientY: 10 });
    act(() => vi.advanceTimersByTime(LONG_PRESS_MS + 300));
    expect(s.onMenu).not.toHaveBeenCalled();
    fireEvent.pointerUp(row("a"), { ...touch, clientX: 12, clientY: 11 });
    expect(s.onMenu).toHaveBeenCalledExactlyOnceWith("a");
    expect(row("a")).not.toHaveAttribute("data-holding");
    fireEvent.click(row("a"));
    expect(s.onClick).not.toHaveBeenCalled();
    expect(s.onDragStart).not.toHaveBeenCalled();
  });

  it("an armed move past the slop is a drag: no menu, now or at the lift", () => {
    const s = spies();
    render(<List s={s} />);
    fireEvent.pointerDown(row("a"), { ...touch, clientX: 10, clientY: 10 });
    act(() => vi.advanceTimersByTime(LONG_PRESS_MS));
    fireEvent.pointerMove(row("a"), { ...touch, clientX: 10, clientY: 10 + MOVE_CANCEL_PX });
    expect(s.onDragStart).not.toHaveBeenCalled();
    fireEvent.pointerMove(row("a"), { ...touch, clientX: 10, clientY: 11 + MOVE_CANCEL_PX });
    expect(s.onDragStart).toHaveBeenCalledExactlyOnceWith("a");
    expect(row("a")).not.toHaveAttribute("data-holding");
    fireEvent.pointerMove(row("a"), { ...touch, clientX: 10, clientY: 90 });
    fireEvent.pointerUp(row("a"), { ...touch, clientX: 10, clientY: 90 });
    expect(s.onDrop).toHaveBeenCalledExactlyOnceWith("a", 10, 90);
    expect(s.onDragEnd).toHaveBeenCalledTimes(1);
    expect(s.onMenu).not.toHaveBeenCalled();
    fireEvent.click(row("a"));
    expect(s.onClick).not.toHaveBeenCalled();
  });

  it("a move before the mark is a scroll: the hold ends, no arm, no menu, and the move is not prevented", () => {
    const s = spies();
    render(<List s={s} />);
    fireEvent.pointerDown(row("a"), { ...touch, clientX: 10, clientY: 100 });
    act(() => vi.advanceTimersByTime(300));
    fireEvent.pointerMove(row("a"), { ...touch, clientX: 10, clientY: 100 - MOVE_CANCEL_PX - 1 });
    expect(touchMovePrevented()).toBe(false);
    act(() => vi.advanceTimersByTime(LONG_PRESS_MS));
    expect(buzz).not.toHaveBeenCalled();
    expect(row("a")).not.toHaveAttribute("data-holding");
    fireEvent.pointerUp(row("a"), { ...touch, clientX: 10, clientY: 40 });
    expect(s.onMenu).not.toHaveBeenCalled();
    expect(s.onDragStart).not.toHaveBeenCalled();
  });

  it("a finger's jitter under the slop before the mark still arms", () => {
    const s = spies();
    render(<List s={s} />);
    fireEvent.pointerDown(row("a"), { ...touch, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(row("a"), { ...touch, clientX: 10 + MOVE_CANCEL_PX, clientY: 10 - MOVE_CANCEL_PX });
    act(() => vi.advanceTimersByTime(LONG_PRESS_MS));
    expect(buzz).toHaveBeenCalledTimes(1);
  });

  it("an armed touch prevents the document's touchmove, so the list does not scroll; before the arm it does not", () => {
    const s = spies();
    render(<List s={s} />);
    fireEvent.pointerDown(row("a"), { ...touch, clientX: 10, clientY: 10 });
    expect(touchMovePrevented()).toBe(false);
    act(() => vi.advanceTimersByTime(LONG_PRESS_MS));
    expect(touchMovePrevented()).toBe(true);
    fireEvent.pointerMove(row("a"), { ...touch, clientX: 10, clientY: 60 });
    expect(touchMovePrevented()).toBe(true);
    fireEvent.pointerUp(row("a"), { ...touch, clientX: 10, clientY: 60 });
    expect(touchMovePrevented()).toBe(false);
  });

  it("a document touchcancel with no touch left clears the flag at once, with no menu and no drag", () => {
    const s = spies();
    render(<List s={s} />);
    fireEvent.pointerDown(row("a"), { ...touch, clientX: 10, clientY: 10 });
    act(() => vi.advanceTimersByTime(LONG_PRESS_MS));
    expect(touchMovePrevented()).toBe(true);
    const e = new Event("touchcancel", { bubbles: true });
    Object.defineProperty(e, "touches", { value: [] });
    document.dispatchEvent(e);
    expect(touchMovePrevented()).toBe(false);
    expect(s.onMenu).not.toHaveBeenCalled();
    expect(s.onDragStart).not.toHaveBeenCalled();
  });

  it("a document touchend with no touch list throws nothing and counts as no touch left", () => {
    const s = spies();
    render(<List s={s} />);
    fireEvent.pointerDown(row("a"), { ...touch, clientX: 10, clientY: 10 });
    act(() => vi.advanceTimersByTime(LONG_PRESS_MS));
    expect(touchMovePrevented()).toBe(true);
    expect(() => document.dispatchEvent(new Event("touchend", { bubbles: true }))).not.toThrow();
    expect(touchMovePrevented()).toBe(false);
  });

  it("a touchend with a finger still down keeps the flag", () => {
    const s = spies();
    render(<List s={s} />);
    fireEvent.pointerDown(row("a"), { ...touch, clientX: 10, clientY: 10 });
    act(() => vi.advanceTimersByTime(LONG_PRESS_MS));
    const e = new Event("touchend", { bubbles: true });
    Object.defineProperty(e, "touches", { value: [{}] });
    document.dispatchEvent(e);
    expect(touchMovePrevented()).toBe(true);
  });

  it("the page turning hidden clears the flag", () => {
    const s = spies();
    render(<List s={s} />);
    fireEvent.pointerDown(row("a"), { ...touch, clientX: 10, clientY: 10 });
    act(() => vi.advanceTimersByTime(LONG_PRESS_MS));
    expect(touchMovePrevented()).toBe(true);
    const state = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    document.dispatchEvent(new Event("visibilitychange"));
    state.mockRestore();
    expect(touchMovePrevented()).toBe(false);
    expect(s.onMenu).not.toHaveBeenCalled();
  });

  it("the window losing focus clears the flag", () => {
    const s = spies();
    render(<List s={s} />);
    fireEvent.pointerDown(row("a"), { ...touch, clientX: 10, clientY: 10 });
    act(() => vi.advanceTimersByTime(LONG_PRESS_MS));
    expect(touchMovePrevented()).toBe(true);
    window.dispatchEvent(new Event("blur"));
    expect(touchMovePrevented()).toBe(false);
  });

  it("Android's contextmenu during the hold is the arm, never a menu; the browser's own is prevented", () => {
    const s = spies();
    render(<List s={s} />);
    fireEvent.pointerDown(row("a"), { ...touch, clientX: 10, clientY: 10 });
    act(() => vi.advanceTimersByTime(400));
    const native = fireEvent.contextMenu(row("a"), { clientX: 10, clientY: 10 });
    expect(native).toBe(false);
    expect(buzz).toHaveBeenCalledTimes(1);
    expect(row("a")).toHaveAttribute("data-holding");
    expect(s.onMenu).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(LONG_PRESS_MS));
    expect(buzz).toHaveBeenCalledTimes(1);
    fireEvent.pointerMove(row("a"), { ...touch, clientX: 10, clientY: 80 });
    expect(s.onDragStart).toHaveBeenCalledTimes(1);
    fireEvent.pointerUp(row("a"), { ...touch, clientX: 10, clientY: 80 });
    expect(s.onMenu).not.toHaveBeenCalled();
  });

  it("a contextmenu that comes after an armed lift (a desktop engine's long tap) opens nothing more", () => {
    const s = spies();
    render(<List s={s} />);
    fireEvent.pointerDown(row("a"), { ...touch, clientX: 10, clientY: 10 });
    act(() => vi.advanceTimersByTime(LONG_PRESS_MS));
    fireEvent.pointerUp(row("a"), { ...touch, clientX: 10, clientY: 10 });
    expect(fireEvent.contextMenu(row("a"))).toBe(false);
    expect(s.onMenu).toHaveBeenCalledTimes(1);
  });

  it("a second finger cancels: no arm, no drag, no menu", () => {
    const s = spies();
    render(<List s={s} />);
    fireEvent.pointerDown(row("a"), { ...touch, clientX: 10, clientY: 10 });
    act(() => vi.advanceTimersByTime(300));
    fireEvent.pointerDown(row("free"), { ...touch, pointerId: 8, isPrimary: false, clientX: 100, clientY: 10 });
    act(() => vi.advanceTimersByTime(LONG_PRESS_MS));
    expect(buzz).not.toHaveBeenCalled();
    fireEvent.pointerMove(row("a"), { ...touch, clientX: 10, clientY: 90 });
    fireEvent.pointerUp(row("a"), { ...touch, clientX: 10, clientY: 90 });
    expect(s.onMenu).not.toHaveBeenCalled();
    expect(s.onDragStart).not.toHaveBeenCalled();
  });

  it("a second finger during a drag ends it without a drop", () => {
    const s = spies();
    render(<List s={s} />);
    fireEvent.pointerDown(row("a"), { ...touch, clientX: 10, clientY: 10 });
    act(() => vi.advanceTimersByTime(LONG_PRESS_MS));
    fireEvent.pointerMove(row("a"), { ...touch, clientX: 10, clientY: 80 });
    fireEvent.pointerDown(row("free"), { ...touch, pointerId: 8, isPrimary: false, clientX: 100, clientY: 10 });
    expect(s.onDragEnd).toHaveBeenCalledTimes(1);
    fireEvent.pointerUp(row("a"), { ...touch, clientX: 10, clientY: 90 });
    expect(s.onDrop).not.toHaveBeenCalled();
  });

  it("the browser taking the press before the mark is a scroll; taking an armed one opens the menu, its lift never comes", () => {
    const s = spies();
    render(<List s={s} />);
    fireEvent.pointerDown(row("a"), { ...touch, clientX: 10, clientY: 10 });
    fireEvent.pointerCancel(row("a"), touch);
    act(() => vi.advanceTimersByTime(LONG_PRESS_MS));
    expect(s.onMenu).not.toHaveBeenCalled();
    fireEvent.pointerDown(row("a"), { ...touch, clientX: 10, clientY: 10 });
    act(() => vi.advanceTimersByTime(LONG_PRESS_MS));
    fireEvent.pointerCancel(row("a"), touch);
    expect(s.onMenu).toHaveBeenCalledExactlyOnceWith("a");
  });

  it("a plain tap opens the row and nothing else", () => {
    const s = spies();
    render(<List s={s} />);
    fireEvent.pointerDown(row("a"), { ...touch, clientX: 10, clientY: 10 });
    act(() => vi.advanceTimersByTime(300));
    fireEvent.pointerUp(row("a"), { ...touch, clientX: 10, clientY: 10 });
    fireEvent.click(row("a"));
    expect(s.onClick).toHaveBeenCalledTimes(1);
    expect(s.onMenu).not.toHaveBeenCalled();
  });

  it("a hold that starts on a control in the row's box arms that row", () => {
    const s = spies();
    render(<List s={s} />);
    fireEvent.pointerDown(row("mark"), { ...touch, clientX: 10, clientY: 10 });
    act(() => vi.advanceTimersByTime(LONG_PRESS_MS));
    expect(row("b")).toHaveAttribute("data-holding");
    fireEvent.pointerUp(row("mark"), { ...touch, clientX: 10, clientY: 10 });
    expect(s.onMenu).toHaveBeenCalledExactlyOnceWith("b");
  });

  it("a press off every row takes no part", () => {
    const s = spies();
    render(<List s={s} />);
    fireEvent.pointerDown(row("free"), { ...touch, clientX: 10, clientY: 10 });
    act(() => vi.advanceTimersByTime(LONG_PRESS_MS));
    expect(buzz).not.toHaveBeenCalled();
    fireEvent.pointerUp(row("free"), touch);
    expect(s.onMenu).not.toHaveBeenCalled();
  });
});

describe("useRowHold with a mouse", () => {
  it("a right click (or the Menu key) opens the menu at once", () => {
    const s = spies();
    render(<List s={s} />);
    expect(fireEvent.contextMenu(row("a"))).toBe(false);
    expect(s.onMenu).toHaveBeenCalledExactlyOnceWith("a");
  });

  it("a left press drags after a few pixels, with no hold", () => {
    const s = spies();
    render(<List s={s} />);
    fireEvent.pointerDown(row("a"), { ...mouse, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(row("a"), { ...mouse, clientX: 10, clientY: 10 + MOUSE_DRAG_PX });
    expect(s.onDragStart).not.toHaveBeenCalled();
    fireEvent.pointerMove(row("a"), { ...mouse, clientX: 10, clientY: 11 + MOUSE_DRAG_PX });
    expect(s.onDragStart).toHaveBeenCalledTimes(1);
    fireEvent.pointerUp(row("a"), { ...mouse, clientX: 10, clientY: 40 });
    expect(s.onDrop).toHaveBeenCalledTimes(1);
    fireEvent.click(row("a"));
    expect(s.onClick).not.toHaveBeenCalled();
  });

  it("a click opens the row; a still hold arms and its release opens the menu", () => {
    const s = spies();
    render(<List s={s} />);
    fireEvent.pointerDown(row("a"), { ...mouse, clientX: 10, clientY: 10 });
    fireEvent.pointerUp(row("a"), { ...mouse, clientX: 10, clientY: 10 });
    fireEvent.click(row("a"));
    expect(s.onClick).toHaveBeenCalledTimes(1);
    fireEvent.pointerDown(row("a"), { ...mouse, clientX: 10, clientY: 10 });
    act(() => vi.advanceTimersByTime(LONG_PRESS_MS));
    expect(s.onMenu).not.toHaveBeenCalled();
    fireEvent.pointerUp(row("a"), { ...mouse, clientX: 10, clientY: 10 });
    expect(s.onMenu).toHaveBeenCalledTimes(1);
    fireEvent.click(row("a"));
    expect(s.onClick).toHaveBeenCalledTimes(1);
  });

  it("Escape ends a drag, without a drop", () => {
    const s = spies();
    render(<List s={s} />);
    fireEvent.pointerDown(row("a"), { ...mouse, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(row("a"), { ...mouse, clientX: 10, clientY: 40 });
    fireEvent.keyDown(document, { key: "Escape" });
    expect(s.onDragEnd).toHaveBeenCalledTimes(1);
    fireEvent.pointerUp(row("a"), { ...mouse, clientX: 10, clientY: 40 });
    expect(s.onDrop).not.toHaveBeenCalled();
  });
});

describe("a row's own long press beside the host", () => {
  it("stands down inside a host whose drag is on: the host arms and opens the menu at the lift", () => {
    const s = spies();
    const own = vi.fn<() => void>();
    render(<List s={s} onOwnHold={own} />);
    expect(screen.getByTestId("host")).toHaveAttribute("data-row-hold", "[data-order-key]");
    fireEvent.pointerDown(row("a"), { ...touch, clientX: 10, clientY: 10 });
    act(() => vi.advanceTimersByTime(LONG_PRESS_MS + 100));
    fireEvent.contextMenu(row("a"));
    expect(own).not.toHaveBeenCalled();
    fireEvent.pointerUp(row("a"), { ...touch, clientX: 10, clientY: 10 });
    expect(own).not.toHaveBeenCalled();
    expect(s.onMenu).toHaveBeenCalledTimes(1);
  });

  it("keeps its own hold where the host's drag is off: the menu at the mark, as before", () => {
    const s = spies();
    const own = vi.fn<() => void>();
    render(<List s={s} enabled={false} onOwnHold={own} />);
    expect(screen.getByTestId("host")).not.toHaveAttribute("data-row-hold");
    fireEvent.pointerDown(row("a"), { ...touch, clientX: 10, clientY: 10 });
    act(() => vi.advanceTimersByTime(LONG_PRESS_MS));
    expect(own).toHaveBeenCalledTimes(1);
    expect(s.onMenu).not.toHaveBeenCalled();
  });
});
