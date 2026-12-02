import { describe, expect, it } from "vitest";

import { paneRowKey } from "./hosts";
import { nestInPlace, parentRowKey, startedByOf, TREE_DEPTH_MAX } from "./pane-tree";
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
