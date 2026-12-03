import { act, fireEvent, render, screen } from "@testing-library/react";

import type { Mock } from "vitest";

import type { SpaceMove } from "@/lib/order-move";
import { REORDER_SETTLE_MS, useReorderDrag } from "./use-reorder-drag";

// A DROP ONTO A ROW (ADR 0205, hooks/use-reorder-drag.ts). The rows of a list say they are places a drop can mean
// (`data-order-row`, `data-order-under`), and `dropIntent` reads the dragged block's centre against them. A drop under a
// row marks that row and opens no gap; a child at a root gap goes out; both send one write through `onParent` and leave
// the block where it was released until the snapshot draws it. A root at a root gap still sends today's move.

interface Spec {
  readonly id: string;
  readonly under?: string;
  /** No order key: a row the multiplexer itself recorded under its parent. */
  readonly bare?: boolean;
}

// Rows are 40 px high and touch, so a row's top quarter is its first 10 px and its bottom quarter its last 10.
//   r1 0..40, r2 40..80 (shows c1 and c2), c1 80..120, c2 120..160, r3 160..200
const ROWS: readonly Spec[] = [{ id: "r1" }, { id: "r2" }, { id: "c1", under: "r2" }, { id: "c2", under: "r2" }, { id: "r3" }];
const TOP = (id: string) => ROWS.findIndex((r) => r.id === id) * 40;

type ParentWrite = (key: string, parent: string | null, group: string | undefined) => Promise<boolean | void> | boolean | void;
type SpaceWrite = (key: string, move: SpaceMove, group: string | undefined) => Promise<boolean | void> | void;
interface Calls {
  readonly onParent: Mock<ParentWrite>;
  readonly onSpaceMove: Mock<SpaceWrite>;
}

/** The root a row's block belongs to: the row itself, or the root at the top of its `under` chain. */
function rootOf(rows: readonly Spec[], r: Spec): string {
  const up = r.under === undefined ? undefined : rows.find((x) => x.id === r.under);
  return up === undefined ? r.id : rootOf(rows, up);
}

// Every row is a tree row as the app draws it: a wrapper that moves (`data-order-item`, its own block id) around the
// keyed button, and a child's wrapper is also attached to the root's block (`data-order-with`).
function List({ rows, calls }: { rows: readonly Spec[]; calls: Calls }) {
  const host = useReorderDrag({ axis: "y", enabled: true, onParent: calls.onParent, onSpaceMove: calls.onSpaceMove });
  return (
    <div data-testid="host" {...host}>
      {rows.map((r) => (
        <div key={r.id} data-row="" data-order-item={r.bare === true ? undefined : r.id} data-order-with={r.under === undefined ? undefined : rootOf(rows, r)}>
          <button
            type="button"
            data-order-row={r.id}
            data-order-under={r.under}
            data-order-group="g"
            data-order-key={r.bare === true ? undefined : r.id}
            data-order-tab="t1"
          >
            {r.id}
          </button>
        </div>
      ))}
    </div>
  );
}

function layOut() {
  let top = 0;
  for (const wrapper of document.querySelectorAll<HTMLElement>("[data-row]")) {
    const t = top;
    const rect = () => ({ top: t, bottom: t + 40, left: 0, right: 200, width: 200, height: 40, x: 0, y: t, toJSON: () => ({}) });
    wrapper.getBoundingClientRect = rect;
    wrapper.querySelector("button")!.getBoundingClientRect = rect;
    top += 40;
  }
  screen.getByTestId("host").getBoundingClientRect = () => ({ top: 0, bottom: 1000, left: 0, right: 1000, width: 1000, height: 1000, x: 0, y: 0, toJSON: () => ({}) });
}

const mouse = { pointerId: 1, pointerType: "mouse", button: 0 };
const button = (id: string) => document.querySelector<HTMLElement>(`[data-order-row="${id}"]`)!;
/** The element that moves for a row: its wrapper, which carries every transform and mark of a move. */
const row = (id: string) => button(id).closest<HTMLElement>("[data-row]")!;
/** The element that moves for a pressed button. */
const moving = (el: HTMLElement) => el.closest<HTMLElement>("[data-row]")!;
const calls = (): Calls => ({ onParent: vi.fn<ParentWrite>(), onSpaceMove: vi.fn<SpaceWrite>() });

/** Press a row at its own centre and move the pointer until the dragged block's centre is at `to`. */
function dragTo(id: string, to: number): HTMLElement {
  const from = TOP(id) + 20;
  const el = button(id);
  fireEvent.pointerDown(el, { ...mouse, clientX: 10, clientY: from });
  fireEvent.pointerMove(el, { ...mouse, clientX: 10, clientY: from + 10 });
  fireEvent.pointerMove(el, { ...mouse, clientX: 10, clientY: to });
  act(() => vi.advanceTimersByTime(20));
  return el;
}

const release = (el: HTMLElement, y: number) => fireEvent.pointerUp(el, { ...mouse, clientX: 10, clientY: y });
const shifted = () => [...document.querySelectorAll<HTMLElement>("[data-row]")].filter((el) => el.style.transform !== "" && el.dataset.reordering === undefined);
const marked = () => [...document.querySelectorAll<HTMLElement>("[data-order-drop]")].map((el) => el.dataset.orderRow);

describe("useReorderDrag onto a row", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("over the middle half of a row, that row carries the mark and no row shifts", () => {
    render(<List rows={ROWS} calls={calls()} />);
    layOut();
    dragTo("r1", TOP("r3") + 20);
    expect(marked()).toEqual(["r3"]);
    expect(shifted()).toEqual([]);
    // The dragged row is the only one that moves.
    expect(row("r1").style.transform).toBe("translate3d(0, 160px, 0)");
  });

  it("the intent changes on every frame: the mark leaves the row for a gap, and the gap leaves for the mark, never both", () => {
    render(<List rows={ROWS} calls={calls()} />);
    layOut();
    const el = dragTo("r1", TOP("r3") + 20);
    expect(marked()).toEqual(["r3"]);
    // The bottom quarter of r3 (a root with no children) is the root gap after it: the gap opens, the mark goes.
    fireEvent.pointerMove(el, { ...mouse, clientX: 10, clientY: TOP("r3") + 36 });
    act(() => vi.advanceTimersByTime(20));
    expect(marked()).toEqual([]);
    expect(shifted().length).toBeGreaterThan(0);
    // Back over the middle: the gap closes, the mark returns.
    fireEvent.pointerMove(el, { ...mouse, clientX: 10, clientY: TOP("r3") + 20 });
    act(() => vi.advanceTimersByTime(20));
    expect(marked()).toEqual(["r3"]);
    expect(shifted()).toEqual([]);
  });

  it("a drop under a row sends ONE write, the parent write, and the block stays where it was released", () => {
    const c = calls();
    render(<List rows={ROWS} calls={c} />);
    layOut();
    const el = dragTo("r1", TOP("r3") + 20);
    release(el, TOP("r3") + 20);
    // Nothing settles into a gap: no timer is needed and no settle mark is drawn.
    expect(c.onParent).toHaveBeenCalledWith("r1", "r3", "g");
    expect(c.onSpaceMove).not.toHaveBeenCalled();
    expect(moving(el).style.transform).toBe("translate3d(0, 160px, 0)");
    expect(moving(el)).not.toHaveAttribute("data-reordering-settle");
    expect(marked()).toEqual([]);
    act(() => vi.advanceTimersByTime(REORDER_SETTLE_MS));
    expect(c.onParent).toHaveBeenCalledTimes(1);
    expect(moving(el).style.transform).toBe("translate3d(0, 160px, 0)");
  });

  it("the first snapshot after a taken write ends the hold when no row moved, only its indent", async () => {
    const c = calls();
    c.onParent.mockResolvedValue(true);
    const { rerender } = render(<List rows={ROWS} calls={c} />);
    layOut();
    // c2 goes under c1: the order of the rows is the same before and after, only c2's indent changes.
    const el = dragTo("c2", TOP("c1") + 20);
    release(el, TOP("c1") + 20);
    expect(c.onParent).toHaveBeenCalledWith("c2", "c1", "g");
    await act(async () => {
      await Promise.resolve();
    });
    // The write was taken and no snapshot came yet: the block holds.
    expect(moving(el).style.transform).not.toBe("");
    rerender(<List rows={ROWS.map((r) => (r.id === "c2" ? { ...r, under: "c1" } : r))} calls={c} />);
    expect(moving(el).style.transform).toBe("");
    expect(moving(el).getAttributeNames().filter((n) => n.startsWith("data-reordering"))).toEqual([]);
  });

  it("a refused write slides the block back, then clears every mark", async () => {
    const c = calls();
    c.onParent.mockResolvedValue(false);
    render(<List rows={ROWS} calls={c} />);
    layOut();
    const el = dragTo("r1", TOP("r3") + 20);
    release(el, TOP("r3") + 20);
    await act(async () => {
      await Promise.resolve();
    });
    expect(moving(el).style.transform).toBe("");
    expect(moving(el)).toHaveAttribute("data-reordering-settle", "");
    act(() => vi.advanceTimersByTime(REORDER_SETTLE_MS));
    for (const node of document.querySelectorAll<HTMLElement>("[data-order-row]")) {
      expect(node.getAttributeNames().filter((n) => n.startsWith("data-reordering") || n === "data-order-drop")).toEqual([]);
      expect(node.style.transform).toBe("");
    }
  });

  it("a drop under the row it already stands under writes nothing and slides back", () => {
    const c = calls();
    render(<List rows={ROWS} calls={c} />);
    layOut();
    const el = dragTo("c1", TOP("r2") + 20);
    expect(marked()).toEqual([]);
    release(el, TOP("r2") + 20);
    expect(c.onParent).not.toHaveBeenCalled();
    expect(c.onSpaceMove).not.toHaveBeenCalled();
    expect(moving(el).style.transform).toBe("");
  });

  it("a row of the dragged block is never a target", () => {
    render(<List rows={ROWS} calls={calls()} />);
    layOut();
    // r2 dragged over its own child c1: nothing is marked.
    dragTo("r2", TOP("c1") + 20);
    expect(marked()).toEqual([]);
  });

  it("a row with no order key is a target all the same", () => {
    const rows = ROWS.map((r) => (r.id === "c1" ? { ...r, bare: true } : r));
    render(<List rows={rows} calls={calls()} />);
    layOut();
    expect(document.querySelector('[data-order-key="c1"]')).toBeNull();
    dragTo("r1", TOP("c1") + 20);
    expect(marked()).toEqual(["c1"]);
  });
});

describe("useReorderDrag at a root gap", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("a child dragged to a root gap sends parent null, and only that", () => {
    const c = calls();
    render(<List rows={ROWS} calls={c} />);
    layOut();
    // The bottom quarter of r3, the last root: the root gap after it. The gap opens as for a root.
    const el = dragTo("c1", TOP("r3") + 36);
    expect(marked()).toEqual([]);
    expect(shifted().length).toBeGreaterThan(0);
    release(el, TOP("r3") + 36);
    expect(c.onParent).toHaveBeenCalledWith("c1", null, "g");
    expect(c.onSpaceMove).not.toHaveBeenCalled();
    expect(moving(el).style.transform).toBe("translate3d(0, 96px, 0)");
  });

  it("a child's gap closes the place it left, as a root's does: the parts between it and the gap go up by its room", () => {
    render(<List rows={ROWS} calls={calls()} />);
    layOut();
    dragTo("c1", TOP("r3") + 36);
    // The gap is after r3: c2 and r3 stand between c1 and it, so both go up by c1's 40 px. r1 and r2 stay.
    expect(row("c2").style.transform).toBe("translate3d(0, -40px, 0)");
    expect(row("r3").style.transform).toBe("translate3d(0, -40px, 0)");
    expect(row("r1").style.transform).toBe("");
    expect(row("r2").style.transform).toBe("");
  });

  it("a root dragged to a root gap sends today's move, never the parent write", () => {
    const c = calls();
    render(<List rows={ROWS} calls={c} />);
    layOut();
    const el = dragTo("r1", TOP("r3") + 36);
    expect(marked()).toEqual([]);
    release(el, TOP("r3") + 36);
    act(() => vi.advanceTimersByTime(REORDER_SETTLE_MS));
    expect(c.onSpaceMove).toHaveBeenCalledWith("r1", { level: "pane", id: "r1", before: null }, "g");
    expect(c.onParent).not.toHaveBeenCalled();
  });

  it("the top quarter of a child is under its parent, the gap is the parent's block's own place", () => {
    const c = calls();
    render(<List rows={ROWS} calls={c} />);
    layOut();
    dragTo("r1", TOP("c2") + 5);
    expect(marked()).toEqual(["r2"]);
  });
});

describe("useReorderDrag on a list that names no rows", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("is the drag it was: a root's gap by the middle of the blocks, no mark, no parent write", () => {
    const c = calls();
    function Plain() {
      const host = useReorderDrag({ axis: "y", enabled: true, onParent: c.onParent, onSpaceMove: c.onSpaceMove });
      return (
        <div data-testid="host" {...host}>
          {["r1", "r2", "r3"].map((id) => (
            <div key={id} data-row="">
              <button type="button" data-order-key={id} data-order-group="g" data-order-tab="t1">
                {id}
              </button>
            </div>
          ))}
        </div>
      );
    }
    render(<Plain />);
    layOut();
    const el = screen.getByRole("button", { name: "r1" });
    fireEvent.pointerDown(el, { ...mouse, clientX: 10, clientY: 20 });
    fireEvent.pointerMove(el, { ...mouse, clientX: 10, clientY: 30 });
    fireEvent.pointerMove(el, { ...mouse, clientX: 10, clientY: 110 });
    act(() => vi.advanceTimersByTime(20));
    expect(document.querySelectorAll("[data-order-drop]").length).toBe(0);
    fireEvent.pointerUp(el, { ...mouse, clientX: 10, clientY: 110 });
    act(() => vi.advanceTimersByTime(REORDER_SETTLE_MS));
    expect(c.onSpaceMove).toHaveBeenCalledWith("r1", { level: "pane", id: "r1", before: null }, "g");
    expect(c.onParent).not.toHaveBeenCalled();
  });
});
