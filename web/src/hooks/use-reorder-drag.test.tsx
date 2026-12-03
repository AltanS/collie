import { act, fireEvent, render, screen } from "@testing-library/react";

import type { SpaceMove } from "@/lib/order-move";
import { gapAt, REORDER_SETTLE_MS, useReorderDrag } from "./use-reorder-drag";
import { LONG_PRESS_MS } from "./use-long-press";

// HOLD, THEN DRAG (ADR 0202). Covers both single-level lists and space-wide cross-tab lists, plus
// pointer-following transforms, neighbour shifts, 150ms settle, holding until snapshot, refusal revert,
// reduced motion, Escape, second finger, and row removal mid-drag.

const ROW_H = 40;
const CHIP_W = 80;

function List({
  keys,
  axis = "y",
  onMove,
  onSpaceMove,
  group,
  tab,
}: {
  keys: readonly string[];
  axis?: "x" | "y";
  onMove?: (key: string, before: string | null, group: string | undefined) => Promise<boolean | void> | void;
  onSpaceMove?: (key: string, move: SpaceMove, group: string | undefined) => Promise<boolean | void> | void;
  group?: (key: string) => string;
  tab?: (key: string) => string;
}) {
  const host = useReorderDrag({ axis, enabled: true, onMove, onSpaceMove });
  return (
    <div data-testid="host" {...host}>
      {keys.map((key) => (
        <button key={key} type="button" data-order-key={key} data-order-group={group?.(key)} data-order-tab={tab?.(key)}>
          {key}
        </button>
      ))}
    </div>
  );
}

/** Each row is 40px tall (or 80px wide on x), one after another in document order. */
function layOut(axis: "x" | "y" = "y") {
  const rows = Array.from(document.querySelectorAll<HTMLElement>("[data-order-key]"));
  rows.forEach((el, i) => {
    if (axis === "y") {
      el.getBoundingClientRect = () => ({ top: i * ROW_H, bottom: (i + 1) * ROW_H, left: 0, right: 200, width: 200, height: ROW_H, x: 0, y: i * ROW_H, toJSON: () => ({}) });
    } else {
      el.getBoundingClientRect = () => ({ top: 0, bottom: 40, left: i * CHIP_W, right: (i + 1) * CHIP_W, width: CHIP_W, height: 40, x: i * CHIP_W, y: 0, toJSON: () => ({}) });
    }
  });
  const host = screen.getByTestId("host");
  host.getBoundingClientRect = () => ({ top: 0, bottom: 1000, left: 0, right: 1000, width: 1000, height: 1000, x: 0, y: 0, toJSON: () => ({}) });
}

const mouse = { pointerId: 1, pointerType: "mouse", button: 0 };

function mockMatchMedia(reduced: boolean) {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: (query: string) => ({
      matches: reduced && query === "(prefers-reduced-motion: reduce)",
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }),
  });
}

function dragY(from: string, startY: number, toY: number) {
  const row = screen.getByRole("button", { name: from });
  fireEvent.pointerDown(row, { ...mouse, clientX: 10, clientY: startY });
  fireEvent.pointerMove(row, { ...mouse, clientX: 10, clientY: startY + 10 });
  fireEvent.pointerMove(row, { ...mouse, clientX: 10, clientY: toY });
  return row;
}

describe("useReorderDrag", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mockMatchMedia(false);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("follows the pointer with transform, shifts neighbours, settles in 150ms, then calls onMove", () => {
    const onMove = vi.fn();
    render(<List keys={["a", "b", "c", "d"]} onMove={onMove} />);
    layOut();
    // Row "a" starts at 0..40 (centre 20). Drag from y=20 to y=125 (delta +105, centre 125 -> past c's middle 100, before d's middle 140 -> gap 3).
    const row = dragY("a", 20, 125);
    act(() => vi.advanceTimersByTime(20));
    expect(row).toHaveAttribute("data-reordering", "");
    expect(row.style.transform).toBe("translate3d(0, 105px, 0)");
    // Neighbours b and c shifted up by 40px; d stayed put.
    expect(screen.getByRole("button", { name: "b" }).style.transform).toBe("translate3d(0, -40px, 0)");
    expect(screen.getByRole("button", { name: "c" }).style.transform).toBe("translate3d(0, -40px, 0)");
    expect(screen.getByRole("button", { name: "d" }).style.transform).toBe("");

    fireEvent.pointerUp(row, { ...mouse, clientX: 10, clientY: 125 });
    // Settling: not sent yet until REORDER_SETTLE_MS elapses.
    expect(onMove).not.toHaveBeenCalled();
    expect(row).toHaveAttribute("data-reordering-settle", "");
    expect(row.style.transform).toBe("translate3d(0, 80px, 0)");

    act(() => vi.advanceTimersByTime(REORDER_SETTLE_MS));
    expect(onMove).toHaveBeenCalledWith("a", "d", undefined);
    // Held in place until fresh snapshot renders the new order.
    expect(row.style.transform).toBe("translate3d(0, 80px, 0)");
  });

  it("clears held transforms synchronously when the fresh snapshot renders the new order", () => {
    const onMove = vi.fn().mockResolvedValue(true);
    const { rerender } = render(<List keys={["a", "b", "c"]} onMove={onMove} />);
    layOut();
    const row = dragY("a", 20, 120);
    fireEvent.pointerUp(row, { ...mouse, clientX: 10, clientY: 120 });
    act(() => vi.advanceTimersByTime(REORDER_SETTLE_MS));
    expect(onMove).toHaveBeenCalledWith("a", null, undefined);
    expect(row.style.transform).toBe("translate3d(0, 80px, 0)");

    // Fresh snapshot arrives with the new order.
    rerender(<List keys={["b", "c", "a"]} onMove={onMove} />);
    expect(row.style.transform).toBe("");
    expect(screen.getByRole("button", { name: "b" }).style.transform).toBe("");
  });

  it("slides rows back when the bridge refuses the move", async () => {
    const onMove = vi.fn().mockResolvedValue(false);
    render(<List keys={["a", "b", "c"]} onMove={onMove} />);
    layOut();
    const row = dragY("a", 20, 120);
    fireEvent.pointerUp(row, { ...mouse, clientX: 10, clientY: 120 });
    act(() => vi.advanceTimersByTime(REORDER_SETTLE_MS));
    expect(onMove).toHaveBeenCalledWith("a", null, undefined);
    await act(async () => {
      await Promise.resolve();
    });
    // Reverted back to resting transform.
    expect(row.style.transform).toBe("");
    expect(screen.getByRole("button", { name: "b" }).style.transform).toBe("");
    act(() => vi.advanceTimersByTime(REORDER_SETTLE_MS));
    expect(document.querySelector("[data-reordering],[data-reordering-shift],[data-reordering-settle]")).toBeNull();
  });

  it("follows the pointer on the x axis for strips", () => {
    const onMove = vi.fn();
    render(<List keys={["s1", "s2", "s3"]} axis="x" onMove={onMove} />);
    layOut("x");
    const chip = screen.getByRole("button", { name: "s1" });
    fireEvent.pointerDown(chip, { ...mouse, clientX: 40, clientY: 20 });
    fireEvent.pointerMove(chip, { ...mouse, clientX: 50, clientY: 20 });
    fireEvent.pointerMove(chip, { ...mouse, clientX: 160, clientY: 20 });
    act(() => vi.advanceTimersByTime(20));
    expect(chip.style.transform).toBe("translate3d(120px, 0, 0)");
    expect(screen.getByRole("button", { name: "s2" }).style.transform).toBe("translate3d(-80px, 0, 0)");
    fireEvent.pointerUp(chip, { ...mouse, clientX: 160, clientY: 20 });
    act(() => vi.advanceTimersByTime(REORDER_SETTLE_MS));
    expect(onMove).toHaveBeenCalledWith("s1", "s3", undefined);
  });

  it("commits immediately with no settle delay when prefers-reduced-motion is reduce", () => {
    mockMatchMedia(true);
    const onMove = vi.fn();
    render(<List keys={["a", "b", "c"]} onMove={onMove} />);
    layOut();
    const row = dragY("a", 20, 120);
    fireEvent.pointerUp(row, { ...mouse, clientX: 10, clientY: 120 });
    expect(onMove).toHaveBeenCalledWith("a", null, undefined);
  });

  it("a press that does not move, and a drop beside the row itself, move nothing", () => {
    const onMove = vi.fn();
    render(<List keys={["a", "b", "c"]} onMove={onMove} />);
    layOut();
    const b = screen.getByRole("button", { name: "b" });
    fireEvent.pointerDown(b, { ...mouse, clientX: 10, clientY: 60 });
    fireEvent.pointerUp(b, { ...mouse, clientX: 10, clientY: 60 });
    const row = dragY("b", 60, 68);
    fireEvent.pointerUp(row, { ...mouse, clientX: 10, clientY: 68 });
    act(() => vi.advanceTimersByTime(REORDER_SETTLE_MS));
    expect(onMove).not.toHaveBeenCalled();
  });

  it("Escape ends the drag, slides back, and nothing moves", () => {
    const onMove = vi.fn();
    render(<List keys={["a", "b", "c"]} onMove={onMove} />);
    layOut();
    const row = dragY("a", 20, 110);
    act(() => vi.advanceTimersByTime(20));
    expect(row.style.transform).not.toBe("");
    fireEvent.keyDown(document, { key: "Escape" });
    expect(row.style.transform).toBe("");
    act(() => vi.advanceTimersByTime(REORDER_SETTLE_MS));
    expect(document.querySelector("[data-reordering],[data-reordering-shift],[data-reordering-settle]")).toBeNull();
    fireEvent.pointerUp(row, { ...mouse, clientX: 10, clientY: 110 });
    act(() => vi.advanceTimersByTime(REORDER_SETTLE_MS));
    expect(onMove).not.toHaveBeenCalled();
  });

  it("a poll that removes the dragged row ends the drag, and nothing moves", () => {
    const onMove = vi.fn();
    const { rerender } = render(<List keys={["a", "b", "c"]} onMove={onMove} />);
    layOut();
    const row = dragY("a", 20, 110);
    rerender(<List keys={["b", "c"]} onMove={onMove} />);
    fireEvent.pointerMove(screen.getByTestId("host"), { ...mouse, clientX: 10, clientY: 90 });
    fireEvent.pointerUp(screen.getByTestId("host"), { ...mouse, clientX: 10, clientY: 90 });
    act(() => vi.advanceTimersByTime(REORDER_SETTLE_MS));
    expect(row.isConnected).toBe(false);
    expect(onMove).not.toHaveBeenCalled();
  });

  it("a touch that moves before its hold is a scroll; after the hold it drags", () => {
    const onMove = vi.fn();
    render(<List keys={["a", "b", "c"]} onMove={onMove} />);
    layOut();
    const touch = { pointerId: 2, pointerType: "touch", button: 0 };
    const a = screen.getByRole("button", { name: "a" });
    fireEvent.pointerDown(a, { ...touch, clientX: 10, clientY: 20 });
    fireEvent.pointerMove(a, { ...touch, clientX: 10, clientY: 100 });
    fireEvent.pointerUp(a, { ...touch, clientX: 10, clientY: 100 });
    act(() => vi.advanceTimersByTime(REORDER_SETTLE_MS));
    expect(onMove).not.toHaveBeenCalled();

    fireEvent.pointerDown(a, { ...touch, clientX: 10, clientY: 20 });
    act(() => vi.advanceTimersByTime(LONG_PRESS_MS));
    fireEvent.pointerMove(a, { ...touch, clientX: 10, clientY: 85 });
    fireEvent.pointerUp(a, { ...touch, clientX: 10, clientY: 85 });
    act(() => vi.advanceTimersByTime(REORDER_SETTLE_MS));
    expect(onMove).toHaveBeenCalledWith("a", "c", undefined);
  });

  it("sees only the rows of the dragged row's own group", () => {
    const onMove = vi.fn();
    render(<List keys={["a", "b", "c"]} onMove={onMove} group={(key) => (key === "b" ? "w2" : "w1")} />);
    layOut();
    const row = dragY("a", 20, 110);
    fireEvent.pointerUp(row, { ...mouse, clientX: 10, clientY: 110 });
    act(() => vi.advanceTimersByTime(REORDER_SETTLE_MS));
    expect(onMove).toHaveBeenCalledWith("a", null, "w1");
  });

  it("in a space-wide list, lifts companion rows on a tab move and sends level tab", () => {
    const onSpaceMove = vi.fn();
    // t1 has p1, p2; t2 has p3; t3 has p4.
    const tabs = new Map([["p1", "t1"], ["p2", "t1"], ["p3", "t2"], ["p4", "t3"]]);
    render(<List keys={["p1", "p2", "p3", "p4"]} onSpaceMove={onSpaceMove} group={() => "w1"} tab={(k) => tabs.get(k) ?? ""} />);
    layOut();
    // Drag p1 (0..40, centre 20) down past p3 (80..120, middle 100) to y=115 -> gap 3 -> tab move t1 before t3.
    const row = dragY("p1", 20, 115);
    act(() => vi.advanceTimersByTime(20));
    expect(screen.getByRole("button", { name: "p2" })).toHaveAttribute("data-reordering", "companion");
    // p3 shifts up by the whole t1 block (80px).
    expect(screen.getByRole("button", { name: "p3" }).style.transform).toBe("translate3d(0, -80px, 0)");
    fireEvent.pointerUp(row, { ...mouse, clientX: 10, clientY: 115 });
    act(() => vi.advanceTimersByTime(REORDER_SETTLE_MS));
    expect(onSpaceMove).toHaveBeenCalledWith("p1", { level: "tab", id: "t1", before: "t3" }, "w1");
  });

  it("in a space-wide list, drops inside the dragged row's own tab as a pane move without lifting companions", () => {
    const onSpaceMove = vi.fn();
    const tabs = new Map([["p1", "t1"], ["p2", "t1"], ["p3", "t2"]]);
    render(<List keys={["p1", "p2", "p3"]} onSpaceMove={onSpaceMove} group={() => "w1"} tab={(k) => tabs.get(k) ?? ""} />);
    layOut();
    // Drag p1 (centre 20) past p2 (40..80, middle 60) to y=70 -> gap 2 -> pane move p1 to end of t1.
    const row = dragY("p1", 20, 70);
    act(() => vi.advanceTimersByTime(20));
    expect(screen.getByRole("button", { name: "p2" })).not.toHaveAttribute("data-reordering");
    expect(screen.getByRole("button", { name: "p2" }).style.transform).toBe("translate3d(0, -40px, 0)");
    fireEvent.pointerUp(row, { ...mouse, clientX: 10, clientY: 70 });
    act(() => vi.advanceTimersByTime(REORDER_SETTLE_MS));
    expect(onSpaceMove).toHaveBeenCalledWith("p1", { level: "pane", id: "p1", before: null }, "w1");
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
