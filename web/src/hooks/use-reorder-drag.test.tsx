import { act, fireEvent, render, screen } from "@testing-library/react";

import { gapAt, useReorderDrag } from "./use-reorder-drag";
import { LONG_PRESS_MS } from "./use-long-press";

// HOLD, THEN DRAG (ADR 0202). The drag lessons of pull request 708 (`6bcd47d42`, `d04eb3cc2`), as cases of the one
// module every list uses: a press that does not move moves nothing, a poll that removes the row mid-drag ends the
// drag, Escape ends it, and a touch that moves before its hold is a scroll.

const ROW_H = 40;

function List({ keys, onMove, group }: { keys: readonly string[]; onMove: (key: string, before: string | null) => void; group?: (key: string) => string }) {
  const host = useReorderDrag({ axis: "y", enabled: true, onMove });
  return (
    <div data-testid="host" {...host}>
      {keys.map((key) => (
        <button key={key} type="button" data-order-key={key} data-order-group={group?.(key)}>
          {key}
        </button>
      ))}
    </div>
  );
}

/** Each row is 40px tall, one under the other, in document order. */
function layOut() {
  const rows = Array.from(document.querySelectorAll<HTMLElement>("[data-order-key]"));
  rows.forEach((el, i) => {
    el.getBoundingClientRect = () => ({ top: i * ROW_H, bottom: (i + 1) * ROW_H, left: 0, right: 200, width: 200, height: ROW_H, x: 0, y: i * ROW_H, toJSON: () => ({}) });
  });
  const host = screen.getByTestId("host");
  host.getBoundingClientRect = () => ({ top: 0, bottom: 1000, left: 0, right: 200, width: 200, height: 1000, x: 0, y: 0, toJSON: () => ({}) });
}

const mouse = { pointerId: 1, pointerType: "mouse", button: 0 };

function drag(from: string, toY: number) {
  const row = screen.getByRole("button", { name: from });
  fireEvent.pointerDown(row, { ...mouse, clientX: 10, clientY: 20 });
  fireEvent.pointerMove(row, { ...mouse, clientX: 10, clientY: 30 });
  fireEvent.pointerMove(row, { ...mouse, clientX: 10, clientY: toY });
  return row;
}

describe("useReorderDrag", () => {
  it("a mouse drag drops a row in front of the row under the drop", () => {
    const onMove = vi.fn();
    render(<List keys={["a", "b", "c", "d"]} onMove={onMove} />);
    layOut();
    const row = drag("a", 125);
    expect(screen.getByRole("button", { name: "d" })).toHaveAttribute("data-drop-before");
    expect(row).toHaveAttribute("data-reordering");
    fireEvent.pointerUp(row, { ...mouse, clientX: 10, clientY: 125 });
    expect(onMove).toHaveBeenCalledWith("a", "d", undefined);
    expect(document.querySelector("[data-drop-before],[data-reordering]")).toBeNull();
  });

  it("a drop past the last row moves the row to the end", () => {
    const onMove = vi.fn();
    render(<List keys={["a", "b", "c"]} onMove={onMove} />);
    layOut();
    const row = drag("a", 200);
    expect(screen.getByRole("button", { name: "c" })).toHaveAttribute("data-drop-after");
    fireEvent.pointerUp(row, { ...mouse, clientX: 10, clientY: 200 });
    expect(onMove).toHaveBeenCalledWith("a", null, undefined);
  });

  it("a press that does not move, and a drop beside the row itself, move nothing", () => {
    const onMove = vi.fn();
    render(<List keys={["a", "b", "c"]} onMove={onMove} />);
    layOut();
    const b = screen.getByRole("button", { name: "b" });
    fireEvent.pointerDown(b, { ...mouse, clientX: 10, clientY: 60 });
    fireEvent.pointerUp(b, { ...mouse, clientX: 10, clientY: 60 });
    const row = drag("b", 70);
    fireEvent.pointerUp(row, { ...mouse, clientX: 10, clientY: 70 });
    expect(onMove).not.toHaveBeenCalled();
  });

  it("Escape ends the drag, and nothing moves", () => {
    const onMove = vi.fn();
    render(<List keys={["a", "b", "c"]} onMove={onMove} />);
    layOut();
    const row = drag("a", 110);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(document.querySelector("[data-drop-before],[data-drop-after],[data-reordering]")).toBeNull();
    fireEvent.pointerUp(row, { ...mouse, clientX: 10, clientY: 110 });
    expect(onMove).not.toHaveBeenCalled();
  });

  it("a poll that removes the dragged row ends the drag, and nothing moves", () => {
    const onMove = vi.fn();
    const { rerender } = render(<List keys={["a", "b", "c"]} onMove={onMove} />);
    layOut();
    const row = drag("a", 110);
    rerender(<List keys={["b", "c"]} onMove={onMove} />);
    fireEvent.pointerMove(screen.getByTestId("host"), { ...mouse, clientX: 10, clientY: 90 });
    fireEvent.pointerUp(screen.getByTestId("host"), { ...mouse, clientX: 10, clientY: 90 });
    expect(row.isConnected).toBe(false);
    expect(onMove).not.toHaveBeenCalled();
  });

  it("a touch that moves before its hold is a scroll; after the hold it drags", () => {
    vi.useFakeTimers();
    try {
      const onMove = vi.fn();
      render(<List keys={["a", "b", "c"]} onMove={onMove} />);
      layOut();
      const touch = { pointerId: 2, pointerType: "touch", button: 0 };
      const a = screen.getByRole("button", { name: "a" });
      fireEvent.pointerDown(a, { ...touch, clientX: 10, clientY: 20 });
      fireEvent.pointerMove(a, { ...touch, clientX: 10, clientY: 100 });
      fireEvent.pointerUp(a, { ...touch, clientX: 10, clientY: 100 });
      expect(onMove).not.toHaveBeenCalled();

      fireEvent.pointerDown(a, { ...touch, clientX: 10, clientY: 20 });
      act(() => vi.advanceTimersByTime(LONG_PRESS_MS));
      fireEvent.pointerMove(a, { ...touch, clientX: 10, clientY: 90 });
      fireEvent.pointerUp(a, { ...touch, clientX: 10, clientY: 90 });
      expect(onMove).toHaveBeenCalledWith("a", "c", undefined);
    } finally {
      vi.useRealTimers();
    }
  });

  it("sees only the rows of the dragged row's own group", () => {
    const onMove = vi.fn();
    // a and c are one tab, b another: a drop below c is the end of a's own list.
    render(<List keys={["a", "b", "c"]} onMove={onMove} group={(key) => (key === "b" ? "t2" : "t1")} />);
    layOut();
    const row = drag("a", 110);
    fireEvent.pointerUp(row, { ...mouse, clientX: 10, clientY: 110 });
    expect(onMove).toHaveBeenCalledWith("a", null, "t1");
  });
});

describe("gapAt", () => {
  it("counts the rows whose middle lies before the point", () => {
    const rects = [0, 40, 80].map((start) => ({ start, size: 40 }));
    expect(gapAt(rects, 5)).toBe(0);
    expect(gapAt(rects, 30)).toBe(1);
    expect(gapAt(rects, 119)).toBe(3);
  });
});
