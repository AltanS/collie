import { act, fireEvent, render, screen } from "@testing-library/react";

import { REORDER_SETTLE_MS, useReorderDrag } from "./use-reorder-drag";

// A ROW IS A BLOCK (hooks/use-reorder-drag.ts). A row drawn in a tree moves by its wrapper (`data-order-item`) together
// with everything attached to it (`data-order-with`): a child's wrapper, a "Started by" line. Every part gets the same
// transform in every state, and a block's box is its whole extent.

interface Spec {
  readonly key: string;
  /** Heights of the row's parts in px: the first is the wrapper (or the bare row), the rest are attached. */
  readonly heights: readonly number[];
}

function Tree({ rows, onMove }: { rows: readonly Spec[]; onMove?: (key: string, before: string | null) => void }) {
  const host = useReorderDrag({ axis: "y", enabled: true, onMove });
  return (
    <div data-testid="host" {...host}>
      {rows.map(({ key, heights }) =>
        heights.length === 1 ? (
          <button key={key} type="button" data-order-key={key} data-h={heights[0]} style={{ backgroundColor: "rgb(9, 9, 9)" }}>
            {key}
          </button>
        ) : (
          <div key={key}>
            <div data-order-item={key} data-h={heights[0]} style={{ backgroundColor: "rgb(1, 2, 3)" }}>
              <button type="button" data-order-key={key}>
                {key}
              </button>
            </div>
            {heights.slice(1).map((h, i) => (
              <div key={String(i)} data-order-with={key} data-h={h} data-testid={`${key}-${String(i + 1)}`} style={{ backgroundColor: "rgb(4, 5, 6)" }} />
            ))}
          </div>
        ),
      )}
    </div>
  );
}

/** Every `data-h` element gets its box, one after another down the page. */
function layOut() {
  let top = 0;
  for (const el of document.querySelectorAll<HTMLElement>("[data-h]")) {
    const h = Number(el.dataset.h);
    const t = top;
    el.getBoundingClientRect = () => ({ top: t, bottom: t + h, left: 0, right: 200, width: 200, height: h, x: 0, y: t, toJSON: () => ({}) });
    top += h;
  }
  // A roomy scroller, so the edge bands never scroll the list during a case.
  const host = screen.getByTestId("host");
  host.getBoundingClientRect = () => ({ top: 0, bottom: 1000, left: 0, right: 1000, width: 1000, height: 1000, x: 0, y: 0, toJSON: () => ({}) });
}

const mouse = { pointerId: 1, pointerType: "mouse", button: 0 };
// a: a wrapper of 40 with two attached parts (40 and 20), a block of 100. b is a bare row of 40. c is a block of 40 + 40.
const ROWS: readonly Spec[] = [
  { key: "a", heights: [40, 40, 20] },
  { key: "b", heights: [40] },
  { key: "c", heights: [40, 40] },
];

function itemOf(key: string): HTMLElement {
  const el = document.querySelector<HTMLElement>(`[data-order-item="${key}"]`) ?? document.querySelector<HTMLElement>(`[data-order-key="${key}"]`);
  if (el === null) throw new Error(`no row ${key}`);
  return el;
}

function partsOf(key: string): HTMLElement[] {
  return [itemOf(key), ...document.querySelectorAll<HTMLElement>(`[data-order-with="${key}"]`)];
}

function drag(key: string, fromY: number, toY: number): HTMLElement {
  const row = screen.getByRole("button", { name: key });
  fireEvent.pointerDown(row, { ...mouse, clientX: 10, clientY: fromY });
  fireEvent.pointerMove(row, { ...mouse, clientX: 10, clientY: fromY + 10 });
  fireEvent.pointerMove(row, { ...mouse, clientX: 10, clientY: toY });
  act(() => vi.advanceTimersByTime(20));
  return row;
}

describe("useReorderDrag with blocks", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("the whole block follows its root: wrapper and attached parts share one transform, and are lifted and solid", () => {
    render(<Tree rows={ROWS} />);
    layOut();
    drag("a", 20, 50);
    const [item, ...rest] = partsOf("a");
    expect(item!.style.transform).toBe("translate3d(0, 30px, 0)");
    expect(item).toHaveAttribute("data-reordering", "");
    for (const part of rest) {
      expect(part.style.transform).toBe("translate3d(0, 30px, 0)");
      // Following the pointer takes no easing, so it is not a companion.
      expect(part).toHaveAttribute("data-reordering", "part");
    }
    for (const part of [item!, ...rest]) expect(part).toHaveAttribute("data-reordering-solid", "");
    // The keyed button inside the wrapper does not move on its own: the wrapper carries it.
    expect(screen.getByRole("button", { name: "a" }).style.transform).toBe("");
    // Each part carries its own fill, read at drag start, for the surface to keep on top.
    expect(item!.style.getPropertyValue("--reorder-own")).toBe("rgb(1, 2, 3)");
    expect(rest[0]!.style.getPropertyValue("--reorder-own")).toBe("rgb(4, 5, 6)");
    // A part that is not lifted carries neither.
    expect(itemOf("b")).not.toHaveAttribute("data-reordering-solid");
    expect(itemOf("b")).not.toHaveAttribute("--reorder-own");
  });

  it("a row that passes a block shifts by the block's whole size, and the block settles by the rows it passed", () => {
    const onMove = vi.fn();
    render(<Tree rows={ROWS} onMove={onMove} />);
    layOut();
    // The block a is 0..100 (centre 50). Down 80 puts the centre at 130: past b's middle (120), before c's (160).
    const row = drag("a", 20, 100);
    expect(itemOf("b").style.transform).toBe("translate3d(0, -100px, 0)");
    expect(itemOf("c").style.transform).toBe("");
    for (const part of partsOf("a")) expect(part.style.transform).toBe("translate3d(0, 80px, 0)");

    fireEvent.pointerUp(row, { ...mouse, clientX: 10, clientY: 100 });
    // Settling: every part goes to the landing offset (b's 40px), together.
    for (const part of partsOf("a")) {
      expect(part).toHaveAttribute("data-reordering-settle", "");
      expect(part.style.transform).toBe("translate3d(0, 40px, 0)");
    }
    act(() => vi.advanceTimersByTime(REORDER_SETTLE_MS));
    expect(onMove).toHaveBeenCalledWith("a", "c", undefined);
    // Held where it landed, and no longer lifted.
    for (const part of partsOf("a")) {
      expect(part.style.transform).toBe("translate3d(0, 40px, 0)");
      expect(part).not.toHaveAttribute("data-reordering-solid");
    }
  });

  it("a row dragged up past a block shifts the block by the dragged row's size", () => {
    render(<Tree rows={ROWS} />);
    layOut();
    // c is 140..220 as a block (centre 180). Up 70 puts its centre at 110: past a's middle (50), before b's (120).
    drag("c", 150, 80);
    expect(itemOf("b").style.transform).toBe("translate3d(0, 80px, 0)");
    for (const part of partsOf("a")) expect(part.style.transform).toBe("");
    for (const part of partsOf("c")) expect(part.style.transform).toBe("translate3d(0, -70px, 0)");
  });

  it("a block passed by a row shifts as one: every part of it takes the same shift", () => {
    render(<Tree rows={ROWS} />);
    layOut();
    // b (100..140, centre 120) up 80 puts its centre at 40, before a's middle (50): gap 0.
    drag("b", 110, 40);
    for (const part of partsOf("a")) {
      expect(part.style.transform).toBe("translate3d(0, 40px, 0)");
      expect(part).toHaveAttribute("data-reordering-shift", "");
    }
  });

  it("Escape slides the whole block back, then clears every attribute, style and custom property", () => {
    render(<Tree rows={ROWS} />);
    layOut();
    drag("a", 20, 100);
    fireEvent.keyDown(document, { key: "Escape" });
    for (const part of partsOf("a")) {
      expect(part.style.transform).toBe("");
      // The dragged block is still solid while it slides back.
      expect(part).toHaveAttribute("data-reordering-solid", "");
    }
    act(() => vi.advanceTimersByTime(REORDER_SETTLE_MS));
    for (const el of document.querySelectorAll<HTMLElement>("[data-h]")) {
      expect(el.getAttributeNames().filter((n) => n.startsWith("data-reordering"))).toEqual([]);
      expect(el.style.transform).toBe("");
      expect(el.style.getPropertyValue("--reorder-own")).toBe("");
    }
  });

  it("a refused move slides the lifted parts back solid, then clears everything", async () => {
    const onMove = vi.fn().mockResolvedValue(false);
    render(<Tree rows={ROWS} onMove={onMove} />);
    layOut();
    const row = drag("a", 20, 100);
    fireEvent.pointerUp(row, { ...mouse, clientX: 10, clientY: 100 });
    act(() => vi.advanceTimersByTime(REORDER_SETTLE_MS));
    await act(async () => {
      await Promise.resolve();
    });
    for (const part of partsOf("a")) {
      expect(part.style.transform).toBe("");
      expect(part).toHaveAttribute("data-reordering-solid", "");
      expect(part.style.getPropertyValue("--reorder-own")).not.toBe("");
    }
    act(() => vi.advanceTimersByTime(REORDER_SETTLE_MS));
    for (const el of document.querySelectorAll<HTMLElement>("[data-h]")) {
      expect(el.getAttributeNames().filter((n) => n.startsWith("data-reordering"))).toEqual([]);
      expect(el.style.getPropertyValue("--reorder-own")).toBe("");
    }
  });

  it("an unmount in the middle of a drag leaves nothing on the parts", () => {
    const { unmount } = render(<Tree rows={ROWS} />);
    layOut();
    drag("a", 20, 100);
    const parts = [...partsOf("a"), itemOf("b")];
    unmount();
    for (const el of parts) {
      expect(el.getAttributeNames().filter((n) => n.startsWith("data-reordering"))).toEqual([]);
      expect(el.style.transform).toBe("");
      expect(el.style.getPropertyValue("--reorder-own")).toBe("");
    }
  });
});

describe("useReorderDrag with a tab move of blocks", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("every block of the dragged tab lifts as a companion with all its parts, and travels together", () => {
    function Space() {
      const host = useReorderDrag({ axis: "y", enabled: true, onSpaceMove: () => undefined });
      const row = (key: string, tab: string, parts: number) => (
        <div key={key}>
          <div data-order-item={key} data-h="40">
            <button type="button" data-order-key={key} data-order-group="w" data-order-tab={tab}>
              {key}
            </button>
          </div>
          {Array.from({ length: parts }, (_, i) => (
            <div key={String(i)} data-order-with={key} data-h="40" />
          ))}
        </div>
      );
      return (
        <div data-testid="host" {...host}>
          {row("p1", "t1", 1)}
          {row("p2", "t1", 0)}
          {row("p3", "t2", 0)}
          {row("p4", "t3", 0)}
        </div>
      );
    }
    render(<Space />);
    layOut();
    // t1 is p1 (0..80) and p2 (80..120). Dragging p1 past t2 (120..160, middle 140) lands a tab move.
    drag("p1", 20, 160);
    expect(itemOf("p2")).toHaveAttribute("data-reordering", "companion");
    expect(itemOf("p2")).toHaveAttribute("data-reordering-solid", "");
    expect(itemOf("p2").style.transform).not.toBe("");
    // The attached part of p1 follows p1 itself and is not eased.
    const [p1, p1Line] = partsOf("p1");
    expect(p1Line!.style.transform).toBe(p1!.style.transform);
    expect(p1Line).toHaveAttribute("data-reordering", "part");
    // p3 made room by the whole t1 block.
    expect(itemOf("p3").style.transform).toBe("translate3d(0, -120px, 0)");
  });
});
