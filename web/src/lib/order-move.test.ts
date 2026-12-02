import { describe, expect, it } from "vitest";

import { beforeForDrop, beforeForStep, canReorder, moveEdges, paneSiblings } from "./order-move";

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
