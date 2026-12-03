import { describe, expect, it } from "vitest";

import { canPlace, dropIntent, type DropRow } from "./order-move";

// ADR 0205: a drop is read from the rows as drawn and the centre of the dragged block. Rows are 40 px high with 8 px
// between them, so a row's top quarter is its first 10 px, the middle half the next 20 and the bottom quarter the last 10.
//
//   r1            root
//   r2            root, shows children
//     c1          under r2
//     c2          under r2, shows a child
//       g1        under c2
//     c3          under r2, the last child
//   r3            root
function tree(): DropRow[] {
  const spec: [string, string | undefined][] = [
    ["r1", undefined],
    ["r2", undefined],
    ["c1", "r2"],
    ["c2", "r2"],
    ["g1", "c2"],
    ["c3", "r2"],
    ["r3", undefined],
  ];
  return spec.map(([id, under], i) => ({ id, under, start: i * 48, size: 40 }));
}
const rows = tree();
const at = (id: string, from: "top" | "middle" | "bottom" | "between") => {
  const r = rows.find((x) => x.id === id)!;
  return { top: r.start + 5, middle: r.start + 20, bottom: r.start + 35, between: r.start + 44 }[from];
};

describe("dropIntent: onto a row", () => {
  it("the middle half of a row is under that row, a root, a child and a grandchild alike", () => {
    expect(dropIntent(rows, "r3", at("r1", "middle"))).toEqual({ kind: "under", parent: "r1" });
    expect(dropIntent(rows, "r1", at("c1", "middle"))).toEqual({ kind: "under", parent: "c1" });
    expect(dropIntent(rows, "r1", at("g1", "middle"))).toEqual({ kind: "under", parent: "g1" });
  });

  it("the edges of the middle half belong to it, and the quarters start outside", () => {
    expect(dropIntent(rows, "r3", 0 + 10)).toEqual({ kind: "under", parent: "r1" });
    expect(dropIntent(rows, "r3", 0 + 30)).toEqual({ kind: "under", parent: "r1" });
    expect(dropIntent(rows, "r3", 9.9)).toEqual({ kind: "gap", before: "r1" });
  });
});

describe("dropIntent: the top quarter", () => {
  it("of a root is the root gap in front of its block", () => {
    expect(dropIntent(rows, "r3", at("r1", "top"))).toEqual({ kind: "gap", before: "r1" });
    expect(dropIntent(rows, "c1", at("r2", "top"))).toEqual({ kind: "gap", before: "r2" });
  });

  it("of a row drawn under Q is under Q, at every depth", () => {
    expect(dropIntent(rows, "r3", at("c2", "top"))).toEqual({ kind: "under", parent: "r2" });
    expect(dropIntent(rows, "r3", at("g1", "top"))).toEqual({ kind: "under", parent: "c2" });
  });
});

describe("dropIntent: the bottom quarter", () => {
  it("of a row that shows children is under that row", () => {
    expect(dropIntent(rows, "r3", at("r2", "bottom"))).toEqual({ kind: "under", parent: "r2" });
    expect(dropIntent(rows, "r3", at("c2", "bottom"))).toEqual({ kind: "under", parent: "c2" });
  });

  it("of a child whose next row is still in its parent's block is under that parent", () => {
    expect(dropIntent(rows, "r3", at("c1", "bottom"))).toEqual({ kind: "under", parent: "r2" });
    // g1 is last in c2's block; the next row, c3, is c2's sibling, not in c2's block: the root gap after r2's block.
    expect(dropIntent(rows, "r1", at("g1", "bottom"))).toEqual({ kind: "gap", before: "r3" });
  });

  it("of the last child is the root gap after the block it belongs to", () => {
    expect(dropIntent(rows, "r1", at("c3", "bottom"))).toEqual({ kind: "gap", before: "r3" });
  });

  it("of a root with no children is the root gap after it", () => {
    expect(dropIntent(rows, "r3", at("r1", "bottom"))).toEqual({ kind: "gap", before: "r2" });
    expect(dropIntent(rows, "r1", at("r3", "bottom"))).toEqual({ kind: "gap", before: null });
  });

  it("the space between two rows belongs to the row above", () => {
    expect(dropIntent(rows, "r3", at("r1", "between"))).toEqual(dropIntent(rows, "r3", at("r1", "bottom")));
    expect(dropIntent(rows, "r3", at("c1", "between"))).toEqual({ kind: "under", parent: "r2" });
  });
});

describe("dropIntent: the dragged block", () => {
  it("its own rows are never a target: the row, and everything drawn under it", () => {
    expect(dropIntent(rows, "r2", at("r2", "middle"))).toEqual({ kind: "none" });
    expect(dropIntent(rows, "r2", at("c1", "middle"))).toEqual({ kind: "none" });
    expect(dropIntent(rows, "r2", at("g1", "bottom"))).toEqual({ kind: "none" });
    expect(dropIntent(rows, "c2", at("g1", "middle"))).toEqual({ kind: "none" });
  });

  it("a row that is already under P has no drop under P", () => {
    expect(dropIntent(rows, "c1", at("r2", "middle"))).toEqual({ kind: "none" });
    expect(dropIntent(rows, "c1", at("c2", "top"))).toEqual({ kind: "none" });
    expect(dropIntent(rows, "c3", at("c2", "bottom"))).toEqual({ kind: "under", parent: "c2" });
  });

  it("a child dragged under its own sibling's bottom quarter is under its parent: no change", () => {
    expect(dropIntent(rows, "c2", at("c1", "bottom"))).toEqual({ kind: "none" });
  });
});

describe("dropIntent: a dragged child at a root gap", () => {
  it("names the gap, which the list reads as make root", () => {
    expect(dropIntent(rows, "c1", at("r1", "top"))).toEqual({ kind: "gap", before: "r1" });
    expect(dropIntent(rows, "c1", at("r1", "bottom"))).toEqual({ kind: "gap", before: "r2" });
    expect(dropIntent(rows, "c3", at("r3", "bottom"))).toEqual({ kind: "gap", before: null });
  });
});

describe("dropIntent: the ends of the list", () => {
  it("above the first row is its top quarter, below the last is its bottom quarter", () => {
    expect(dropIntent(rows, "r3", -20)).toEqual({ kind: "gap", before: "r1" });
    expect(dropIntent(rows, "r1", 7 * 48 + 100)).toEqual({ kind: "gap", before: null });
  });

  it("a list that does not hold the dragged row, or no rows, means nothing", () => {
    expect(dropIntent(rows, "zz", 20)).toEqual({ kind: "none" });
    expect(dropIntent([], "r1", 20)).toEqual({ kind: "none" });
  });

  it("a row whose parent is not in the list is a root", () => {
    const lone: DropRow[] = [
      { id: "a", under: undefined, start: 0, size: 40 },
      { id: "b", under: "gone", start: 48, size: 40 },
    ];
    expect(dropIntent(lone, "a", 48 + 5)).toEqual({ kind: "gap", before: "b" });
    expect(dropIntent(lone, "a", 48 + 35)).toEqual({ kind: "gap", before: null });
  });
});

describe("canPlace", () => {
  const ok = { route: 2, writable: true };
  it("a machine that takes the route, a device that may write", () => {
    expect(canPlace(ok)).toBe(true);
    expect(canPlace({ ...ok, source: "person" })).toBe(true);
    expect(canPlace({ ...ok, source: "tag" })).toBe(true);
  });

  it("a machine below 2 offers nothing, whatever else holds", () => {
    expect(canPlace({ ...ok, route: 1 })).toBe(false);
    expect(canPlace({ ...ok, route: undefined })).toBe(false);
  });

  it("the multiplexer's own record stands, and so do an unpaned row, a read only device, a search and another order", () => {
    expect(canPlace({ ...ok, source: "mux" })).toBe(false);
    expect(canPlace({ ...ok, unpaned: true })).toBe(false);
    expect(canPlace({ ...ok, writable: false })).toBe(false);
    expect(canPlace({ ...ok, filtered: true })).toBe(false);
    expect(canPlace({ ...ok, placeOrder: false })).toBe(false);
  });
});
