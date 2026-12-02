import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

import { PlaceTreeRows } from "./place-tree";
import { __resetTreeFolds } from "@/lib/tree-fold";
import { fixtureAgents } from "@/test/handlers";
import type { AgentView } from "@/lib/types";

// ADR 0204: children nest under their parent in the place order, a fold never hides a need, and a parent in
// another space gets one "Started by" line that opens it. A list with no relation draws what it drew before.

const base = fixtureAgents[0]!;
const pane = (paneId: string, over: Partial<AgentView> = {}): AgentView => ({ ...base, paneId, sessionName: paneId, paneLabel: paneId, workspaceId: "w1", host: undefined, session: undefined, ...over });
const child = (paneId: string, parent: string, over: Partial<AgentView> = {}) => pane(paneId, { relation: { parent: { paneId: parent }, source: "tag" }, ...over });

function rows(list: readonly AgentView[], all: readonly AgentView[] = list, onOpenParent = vi.fn()) {
  render(
    <div>
      <PlaceTreeRows rows={list} all={all} onOpenParent={onOpenParent} render={(p, marks) => <span data-testid="row">{`${p.paneId}${marks === undefined ? "" : `:${String(marks.hidden)}/${String(marks.waiting)}`}`}</span>} />
    </div>,
  );
  return onOpenParent;
}

afterEach(() => {
  cleanup();
  __resetTreeFolds();
});

describe("PlaceTreeRows", () => {
  it("draws a list with no relation bare, with no toggle", () => {
    rows([pane("a"), pane("b")]);
    expect(screen.getAllByTestId("row").map((r) => r.textContent)).toEqual(["a", "b"]);
    expect(document.querySelector("[data-slot=tree-toggle]")).toBeNull();
  });

  it("nests a child under its parent and folds it on the toggle, counting a waiting child", () => {
    rows([pane("p"), pane("q"), child("c", "p", { status: "blocked" })]);
    expect(screen.getAllByTestId("row").map((r) => r.textContent)).toEqual(["p:0/0", "c:0/0", "q"]);
    fireEvent.click(screen.getByRole("button", { expanded: true }));
    expect(screen.getAllByTestId("row").map((r) => r.textContent)).toEqual(["p:1/1", "q"]);
  });

  it("a child whose parent stands in another space opens the parent from its started-by line", () => {
    const parent = pane("p", { workspaceId: "w2" });
    const onOpen = rows([child("c", "p")], [parent, child("c", "p")]);
    fireEvent.click(screen.getByText(/p$/u, { selector: "[data-slot=started-by] span" }));
    expect(onOpen).toHaveBeenCalledWith(parent);
  });
});
