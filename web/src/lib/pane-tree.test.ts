import { describe, expect, it } from "vitest";

import { paneRowKey } from "./hosts";
import { beforeForDrop, beforeForStep, moveForDrop, moveForStep } from "./order-move";
import { workspaceGroupKey } from "./pane-groups";
import { nestInPlace, parentRowKey, startedByOf, tabNestKey, treeMoveIds, treeSpaceMoveRows, TREE_DEPTH_MAX } from "./pane-tree";
import { bucketOf, isUnseen } from "./triage";
import type { AgentView } from "./types";

function pane(paneId: string, over: Partial<AgentView> = {}): AgentView {
  return {
    paneId,
    workspaceId: "w1",
    workspaceLabel: "work",
    workspaceNumber: 1,
    tabId: "w1:t1",
    agent: "claude",
    status: "working",
    cwd: "/srv/work",
    focused: false,
    ...over,
  };
}

function child(paneId: string, parent: string, over: Partial<AgentView> = {}): AgentView {
  return pane(paneId, { relation: { parent: { paneId: parent }, source: "tag" }, ...over });
}

const ids = (rows: readonly { pane: AgentView }[]) => rows.map((r) => r.pane.paneId);

describe("nestInPlace (ADR 0204): the app draws the bridge's relation, it never joins", () => {
  it("puts each child under its parent and keeps the bridge's order among siblings", () => {
    const rows = [child("c2", "p"), pane("q"), pane("p"), child("c1", "p"), child("g", "c2")];
    const out = nestInPlace(rows, new Set());
    expect(ids(out)).toEqual(["q", "p", "c2", "g", "c1"]);
    expect(out.map((r) => r.guides.join(""))).toEqual(["", "", "├", "│└", "└"]);
    expect(out.find((r) => r.pane.paneId === "p")?.branch).toBe(true);
  });

  it("a list with no relation comes back flat and in order", () => {
    const rows = [pane("a"), pane("b")];
    expect(nestInPlace(rows, new Set()).map((r) => [r.pane.paneId, r.depth, r.branch])).toEqual([
      ["a", 0, false],
      ["b", 0, false],
    ]);
  });

  it("a child whose parent is not in the group is a root here", () => {
    expect(nestInPlace([child("c", "elsewhere")], new Set())[0]?.depth).toBe(0);
  });

  it("a fold hides the children and counts what needs the person, by the triage rule", () => {
    const blocked = child("c2", "c1", { status: "blocked" });
    const rows = [pane("p"), child("c1", "p"), blocked];
    const out = nestInPlace(rows, new Set([paneRowKey(rows[0] ?? pane("p"))]));
    expect(ids(out)).toEqual(["p"]);
    expect(out[0]).toMatchObject({ folded: true, hidden: 2, waiting: 1 });
    // The folded child still needs the person: the Needs you lists read the triage, which never folds.
    expect(bucketOf(blocked)).toBe("needs");
  });

  it("draws no deeper than the app's depth cap, and still keeps every row", () => {
    const rows = [pane("r"), child("a", "r"), child("b", "a"), child("c", "b"), child("d", "c"), child("e", "d")];
    const out = nestInPlace(rows, new Set());
    expect(out.length).toBe(rows.length);
    expect(Math.max(...out.map((r) => r.depth))).toBe(TREE_DEPTH_MAX);
  });

  it("with nesting off (a query) every row is flat and nothing is folded away", () => {
    const rows = [pane("p"), child("c", "p")];
    const out = nestInPlace(rows, new Set([paneRowKey(rows[0] ?? pane("p"))]), false);
    expect(ids(out)).toEqual(["p", "c"]);
    expect(out.every((r) => !r.folded && r.depth === 0)).toBe(true);
  });
});

describe("the parent's address", () => {
  it("takes the child's own host and session when the bridge named none", () => {
    expect(parentRowKey(child("c", "p", { host: "box", session: "s" }))).toBe(paneRowKey({ host: "box", session: "s", paneId: "p" }));
    expect(parentRowKey(pane("c", { host: "box", relation: { parent: { paneId: "p", host: "lead" }, source: "tag" } }))).toBe(paneRowKey({ host: "lead", paneId: "p" }));
    expect(parentRowKey(pane("x"))).toBeNull();
  });

  it("a parent in another space gives the started-by line; one in the same space does not", () => {
    const parent = pane("p", { workspaceId: "w2" });
    const sameSpace = pane("s");
    expect(startedByOf(child("c", "p"), [parent, sameSpace])?.paneId).toBe("p");
    expect(startedByOf(child("c", "s"), [parent, sameSpace])).toBeUndefined();
    expect(startedByOf(child("c", "gone"), [parent])).toBeUndefined();
  });
});

describe("the quiet rule is the bridge's fact", () => {
  it("a quiet child that finished is not unseen; a blocked one still needs you", () => {
    const settled = { lastActiveAt: 2, lastSeenAt: 1 };
    expect(isUnseen(pane("c", { status: "done", ...settled }))).toBe(true);
    expect(isUnseen(pane("c", { status: "done", quietWhenDone: true, ...settled }))).toBe(false);
    expect(bucketOf(pane("c", { status: "blocked", quietWhenDone: true }))).toBe("needs");
  });
});

// The bridge keeps one flat order per tab (ADR 0202); a child draws under its parent whatever its place in it. The
// review's case: the bridge order is [A, C, B] and B is a child of A, so the rows draw [A, B, C]. A move that
// counted B, or moved B, promised a change the screen never showed.
describe("treeMoveIds (ADR 0202 with 0204): only the roots move, and a root takes its children", () => {
  /** The bridge's move: `id` in front of `before`, or to the end. */
  const apply = (order: readonly string[], id: string, before: string | null): string[] => {
    const rest = order.filter((x) => x !== id);
    const at = before === null ? rest.length : rest.indexOf(before);
    return [...rest.slice(0, at), id, ...rest.slice(at)];
  };
  const tabPanes = (order: readonly string[]) =>
    order.map((id, i) => (id === "B" ? child("B", "A", { tabPosition: i }) : pane(id, { tabPosition: i })));
  const drawn = (order: readonly string[]) => ids(nestInPlace(tabPanes(order), new Set()));
  const bridge = ["A", "C", "B"];

  it("a nested child gets no Move entry", () => {
    const panes = tabPanes(bridge);
    expect(drawn(bridge)).toEqual(["A", "B", "C"]);
    expect(treeMoveIds(panes, panes[2]!, tabNestKey)).toEqual([]);
  });

  it("Move up on a root lands it above the root before it, and the screen shows that move", () => {
    const panes = tabPanes(bridge);
    const list = treeMoveIds(panes, panes[1]!, tabNestKey);
    expect(list).toEqual(["A", "C"]);
    const before = beforeForStep(list, "C", "back");
    expect(before).toBe("A");
    expect(drawn(apply(bridge, "C", before!))).toEqual(["C", "A", "B"]);
  });

  it("a root moved to the end takes its child with it", () => {
    const panes = tabPanes(bridge);
    const before = beforeForStep(treeMoveIds(panes, panes[0]!, tabNestKey), "A", "end");
    expect(before).toBeNull();
    expect(drawn(apply(bridge, "A", null))).toEqual(["C", "A", "B"]);
  });

  it("a drop counted on the roots moves what it shows: C dropped in front of A", () => {
    const roots = treeMoveIds(tabPanes(bridge), tabPanes(bridge)[1]!, tabNestKey);
    const before = beforeForDrop(roots, "C", 0);
    expect(before).toBe("A");
    expect(drawn(apply(bridge, "C", before!))).toEqual(["C", "A", "B"]);
    // A drop between A's subtree and C is C's own place: nothing moves.
    expect(beforeForDrop(roots, "C", 1)).toBeUndefined();
  });

  it("across tabs in one space, nested children are excluded and roots move across tabs", () => {
    const a = pane("A", { tabId: "w1:t1", tabPosition: 0 });
    const b = child("B", "A", { tabId: "w1:t1", tabPosition: 1 });
    const c = pane("C", { tabId: "w1:t2", tabPosition: 0 });
    const d = pane("D", { tabId: "w2:t1", workspaceId: "w2", tabPosition: 0 });
    const all = [a, b, c, d];
    // Nested child B gets no rows.
    expect(treeSpaceMoveRows(all, b, workspaceGroupKey)).toEqual([]);
    // Roots of w1 are A(t1) and C(t2); D is in another space and excluded.
    const rows = treeSpaceMoveRows(all, c, workspaceGroupKey);
    expect(rows).toEqual([
      { id: "A", tabId: "w1:t1" },
      { id: "C", tabId: "w1:t2" },
    ]);
    // Dropping C at gap 0 moves tab w1:t2 before w1:t1.
    expect(moveForDrop(rows, "C", 0)).toEqual({ level: "tab", id: "w1:t2", before: "w1:t1" });
    // Move up on C also moves tab w1:t2 before w1:t1.
    expect(moveForStep(rows, "C", "back")).toEqual({ level: "tab", id: "w1:t2", before: "w1:t1" });
  });
});
