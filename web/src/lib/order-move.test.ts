import { describe, expect, it } from "vitest";

import {
  beforeForDrop,
  beforeForStep,
  canReorder,
  isValidSpaceGap,
  moveEdges,
  moveForDrop,
  moveForStep,
  paneSiblings,
  snapSpaceGap,
  spaceMoveEdges,
  type SpaceRow,
} from "./order-move";

// ADR 0202: a Move entry and a drop both turn into the `before` of `POST /api/order`, from the rows on screen.
const ROWS = ["a", "b", "c", "d"];

describe("beforeForStep", () => {
  it("one step back goes in front of the row before it", () => {
    expect(beforeForStep(ROWS, "c", "back")).toBe("b");
  });

  it("one step forward goes in front of the row two after it, or to the end", () => {
    expect(beforeForStep(ROWS, "b", "forward")).toBe("d");
    expect(beforeForStep(ROWS, "c", "forward")).toBeNull();
  });

  it("to the start goes in front of the first row, to the end is null", () => {
    expect(beforeForStep(ROWS, "c", "start")).toBe("a");
    expect(beforeForStep(ROWS, "b", "end")).toBeNull();
  });

  it("a step past an edge moves nothing", () => {
    expect(beforeForStep(ROWS, "a", "back")).toBeUndefined();
    expect(beforeForStep(ROWS, "a", "start")).toBeUndefined();
    expect(beforeForStep(ROWS, "d", "forward")).toBeUndefined();
    expect(beforeForStep(ROWS, "d", "end")).toBeUndefined();
  });

  it("a row that is not in the list moves nothing", () => {
    expect(beforeForStep(ROWS, "x", "end")).toBeUndefined();
  });
});

describe("beforeForDrop", () => {
  it("a drop at a gap goes in front of the row at that gap, the last gap is the end", () => {
    expect(beforeForDrop(ROWS, "d", 0)).toBe("a");
    expect(beforeForDrop(ROWS, "a", 3)).toBe("d");
    expect(beforeForDrop(ROWS, "a", 4)).toBeNull();
  });

  it("a drop on either side of the row itself moves nothing (708: a press that does not move moves nothing)", () => {
    expect(beforeForDrop(ROWS, "b", 1)).toBeUndefined();
    expect(beforeForDrop(ROWS, "b", 2)).toBeUndefined();
  });

  it("a gap outside the list, or a row the list lost to a poll mid-drag, moves nothing", () => {
    expect(beforeForDrop(ROWS, "b", -1)).toBeUndefined();
    expect(beforeForDrop(ROWS, "b", 5)).toBeUndefined();
    expect(beforeForDrop(ROWS, "gone", 0)).toBeUndefined();
  });
});

describe("moveEdges", () => {
  it("says where a row stands", () => {
    expect(moveEdges(ROWS, "a")).toEqual({ atStart: true, atEnd: false });
    expect(moveEdges(ROWS, "d")).toEqual({ atStart: false, atEnd: true });
    expect(moveEdges(["a"], "a")).toEqual({ atStart: true, atEnd: true });
    expect(moveEdges(ROWS, "x")).toBeUndefined();
  });
});

describe("paneSiblings", () => {
  it("lists the panes of the pane's own tab, machine and session, in place order", () => {
    const panes = [
      { paneId: "p3", tabId: "t1", tabPosition: 2 },
      { paneId: "p1", tabId: "t1", tabPosition: 0 },
      { paneId: "p9", tabId: "t2", tabPosition: 0 },
      { paneId: "p2", tabId: "t1", tabPosition: 1, host: "other" },
      { paneId: "p4", tabId: "t1", tabPosition: 1 },
    ];
    expect(paneSiblings(panes, { paneId: "p1", tabId: "t1" })).toEqual(["p1", "p4", "p3"]);
  });
});

describe("canReorder", () => {
  it("a row moves by hand only where the route is, the device may write, the list is in place order, unfiltered, and the row is no nested child", () => {
    const base = { route: 1, writable: true } as const;
    expect(canReorder(base)).toBe(true);
    expect(canReorder({ ...base, route: undefined })).toBe(false);
    expect(canReorder({ ...base, route: 0 })).toBe(false);
    expect(canReorder({ ...base, writable: false })).toBe(false);
    expect(canReorder({ ...base, placeOrder: false })).toBe(false);
    expect(canReorder({ ...base, filtered: true })).toBe(false);
    expect(canReorder({ ...base, nested: true })).toBe(false);
  });
});

// Space-wide session order: one tab of three rows, one tab of two rows, and a solo tab.
const SPACE: readonly SpaceRow[] = [
  { id: "p1", tabId: "t1" },
  { id: "p2", tabId: "t1" },
  { id: "p3", tabId: "t1" },
  { id: "p4", tabId: "t2" },
  { id: "p5", tabId: "t2" },
  { id: "p6", tabId: "t3" },
];

describe("moveForDrop", () => {
  it("drops inside the dragged row's own tab as a pane move (before next, or null at the tab's end)", () => {
    // p1 before p3 -> pane move before p3
    expect(moveForDrop(SPACE, "p1", 2)).toEqual({ level: "pane", id: "p1", before: "p3" });
    // p1 after p3 (still adjacent to t1 on prev) -> pane move to end of t1
    expect(moveForDrop(SPACE, "p1", 3)).toEqual({ level: "pane", id: "p1", before: null });
    // p3 before p1 -> pane move before p1
    expect(moveForDrop(SPACE, "p3", 0)).toEqual({ level: "pane", id: "p3", before: "p1" });
    // p3 before p2 -> pane move before p2
    expect(moveForDrop(SPACE, "p3", 1)).toEqual({ level: "pane", id: "p3", before: "p2" });
    // p2 after p3 -> pane move to end of t1
    expect(moveForDrop(SPACE, "p2", 3)).toEqual({ level: "pane", id: "p2", before: null });
  });

  it("drops past another tab's block as a tab move for the whole tab", () => {
    // p1 (in t1) dropped after t2 (before t3) -> tab t1 before t3
    expect(moveForDrop(SPACE, "p1", 5)).toEqual({ level: "tab", id: "t1", before: "t3" });
    // p2 (middle of t1) dropped at end of space -> tab t1 to end
    expect(moveForDrop(SPACE, "p2", 6)).toEqual({ level: "tab", id: "t1", before: null });
    // p6 (solo in t3) dropped before t1 -> tab t3 before t1
    expect(moveForDrop(SPACE, "p6", 0)).toEqual({ level: "tab", id: "t3", before: "t1" });
    // p6 (solo in t3) dropped between t1 and t2 -> tab t3 before t2
    expect(moveForDrop(SPACE, "p6", 3)).toEqual({ level: "tab", id: "t3", before: "t2" });
    // p5 (second row of t2) dropped before t1 -> tab t2 before t1
    expect(moveForDrop(SPACE, "p5", 0)).toEqual({ level: "tab", id: "t2", before: "t1" });
  });

  it("refuses a gap between two rows of one other tab", () => {
    // gap 4 is between p4(t2) and p5(t2)
    expect(isValidSpaceGap(SPACE, "p1", 4)).toBe(false);
    expect(moveForDrop(SPACE, "p1", 4)).toBeUndefined();
    // gaps 1 and 2 are inside t1 for p6(t3)
    expect(isValidSpaceGap(SPACE, "p6", 1)).toBe(false);
    expect(isValidSpaceGap(SPACE, "p6", 2)).toBe(false);
    expect(moveForDrop(SPACE, "p6", 1)).toBeUndefined();
    expect(moveForDrop(SPACE, "p6", 2)).toBeUndefined();
  });

  it("returns undefined for a resting drop, out-of-range gap, or unknown id", () => {
    expect(moveForDrop(SPACE, "p2", 1)).toBeUndefined();
    expect(moveForDrop(SPACE, "p2", 2)).toBeUndefined();
    expect(moveForDrop(SPACE, "p6", 5)).toBeUndefined();
    expect(moveForDrop(SPACE, "p6", 6)).toBeUndefined();
    expect(moveForDrop(SPACE, "p1", -1)).toBeUndefined();
    expect(moveForDrop(SPACE, "p1", 7)).toBeUndefined();
    expect(moveForDrop(SPACE, "gone", 0)).toBeUndefined();
  });
});

describe("snapSpaceGap", () => {
  it("snaps a pointer inside another tab's multi-row block to the nearer valid edge", () => {
    const rects = SPACE.map((_, i) => ({ start: i * 40, size: 40 }));
    // Dragging p6(t3) over t1 (0..120, middle 60): above 60 snaps to 0, at/below 60 snaps to 3
    expect(snapSpaceGap(SPACE, rects, "p6", 30)).toBe(0);
    expect(snapSpaceGap(SPACE, rects, "p6", 59)).toBe(0);
    expect(snapSpaceGap(SPACE, rects, "p6", 61)).toBe(3);
    expect(snapSpaceGap(SPACE, rects, "p6", 110)).toBe(3);
    // Dragging p1(t1) over t2 (120..200, middle 160): above 160 snaps to 3 (end of t1), past 160 snaps to 5 (after t2)
    expect(snapSpaceGap(SPACE, rects, "p1", 150)).toBe(3);
    expect(snapSpaceGap(SPACE, rects, "p1", 170)).toBe(5);
  });
});

describe("moveForStep", () => {
  it("moves a pane inside a three-row tab, and moves the tab at the tab's edges", () => {
    // p1 (first of t1, which is first tab): back/start undefined; forward -> pane before p3; end -> pane to end of t1
    expect(moveForStep(SPACE, "p1", "back")).toBeUndefined();
    expect(moveForStep(SPACE, "p1", "start")).toBeUndefined();
    expect(moveForStep(SPACE, "p1", "forward")).toEqual({ level: "pane", id: "p1", before: "p3" });
    expect(moveForStep(SPACE, "p1", "end")).toEqual({ level: "pane", id: "p1", before: null });

    // p2 (middle of t1): all four stay inside t1
    expect(moveForStep(SPACE, "p2", "back")).toEqual({ level: "pane", id: "p2", before: "p1" });
    expect(moveForStep(SPACE, "p2", "forward")).toEqual({ level: "pane", id: "p2", before: null });
    expect(moveForStep(SPACE, "p2", "start")).toEqual({ level: "pane", id: "p2", before: "p1" });
    expect(moveForStep(SPACE, "p2", "end")).toEqual({ level: "pane", id: "p2", before: null });

    // p3 (last of t1): back/start stay in t1; forward/end move tab t1
    expect(moveForStep(SPACE, "p3", "back")).toEqual({ level: "pane", id: "p3", before: "p2" });
    expect(moveForStep(SPACE, "p3", "start")).toEqual({ level: "pane", id: "p3", before: "p1" });
    expect(moveForStep(SPACE, "p3", "forward")).toEqual({ level: "tab", id: "t1", before: "t3" });
    expect(moveForStep(SPACE, "p3", "end")).toEqual({ level: "tab", id: "t1", before: null });
  });

  it("moves the tab on start/end/back/forward for a middle tab's edges and a solo-row tab", () => {
    // p4 (first of t2): back/start move tab t2 before t1; forward/end stay in t2
    expect(moveForStep(SPACE, "p4", "back")).toEqual({ level: "tab", id: "t2", before: "t1" });
    expect(moveForStep(SPACE, "p4", "start")).toEqual({ level: "tab", id: "t2", before: "t1" });
    expect(moveForStep(SPACE, "p4", "forward")).toEqual({ level: "pane", id: "p4", before: null });
    expect(moveForStep(SPACE, "p4", "end")).toEqual({ level: "pane", id: "p4", before: null });

    // p5 (last of t2): forward/end move tab t2 to end
    expect(moveForStep(SPACE, "p5", "forward")).toEqual({ level: "tab", id: "t2", before: null });
    expect(moveForStep(SPACE, "p5", "end")).toEqual({ level: "tab", id: "t2", before: null });

    // p6 (solo in t3, last tab): back -> tab before t2, start -> tab before t1, forward/end -> undefined
    expect(moveForStep(SPACE, "p6", "back")).toEqual({ level: "tab", id: "t3", before: "t2" });
    expect(moveForStep(SPACE, "p6", "start")).toEqual({ level: "tab", id: "t3", before: "t1" });
    expect(moveForStep(SPACE, "p6", "forward")).toBeUndefined();
    expect(moveForStep(SPACE, "p6", "end")).toBeUndefined();
  });

  it("reports space edges agreeing with moveForStep", () => {
    expect(spaceMoveEdges(SPACE, "p1")).toEqual({ atStart: true, atEnd: false });
    expect(spaceMoveEdges(SPACE, "p3")).toEqual({ atStart: false, atEnd: false });
    expect(spaceMoveEdges(SPACE, "p6")).toEqual({ atStart: false, atEnd: true });
    expect(spaceMoveEdges([{ id: "solo", tabId: "t1" }], "solo")).toEqual({ atStart: true, atEnd: true });
    expect(spaceMoveEdges(SPACE, "gone")).toBeUndefined();
  });
});
