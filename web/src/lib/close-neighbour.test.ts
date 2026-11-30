import { closeOrderOf, landingAfterPaneClose, landingAfterTabClose, neighbourOrder, type CloseHerd } from "./close-neighbour";
import type { AgentView, TabView } from "@/lib/types";

// A tab's panes carry `tabPosition`, the multiplexer's own place in the tab, which the pane strip sorts by.
function pane(paneId: string, tabId: string, over: Partial<AgentView> = {}): AgentView {
  return {
    paneId,
    workspaceId: "w1",
    workspaceLabel: "proj",
    workspaceNumber: 1,
    tabId,
    agent: "claude",
    status: "idle",
    cwd: "/home/proj",
    focused: false,
    kind: "agent",
    ...over,
  };
}

function tab(tabId: string, over: Partial<TabView> = {}): TabView {
  return { tabId, workspaceId: "w1", number: 1, label: tabId, focused: false, paneCount: 1, ...over };
}

function herd(over: Partial<CloseHerd> = {}): CloseHerd {
  return { tabs: [], agents: [], shellPanes: [], ...over };
}

describe("neighbourOrder", () => {
  it("tries the next item first, the rest forward, then the earlier ones nearest first", () => {
    expect(neighbourOrder(["a", "b", "c", "d", "e"], 2)).toEqual(["d", "e", "b", "a"]);
  });

  it("starts with the previous item when the closed one was last", () => {
    expect(neighbourOrder(["a", "b", "c"], 2)).toEqual(["b", "a"]);
  });

  it("tries everything in order when the closed item is not in the list", () => {
    expect(neighbourOrder(["a", "b"], -1)).toEqual(["a", "b"]);
  });
});

describe("landingAfterPaneClose", () => {
  const tabs = [tab("w1:t1"), tab("w1:t2")];

  it("lands on the next pane of the tab when the closed one is in the middle", () => {
    const p1 = pane("w1:p1", "w1:t1");
    const p2 = pane("w1:p2", "w1:t1");
    const p3 = pane("w1:p3", "w1:t1");
    expect(landingAfterPaneClose(p2, herd({ tabs, agents: [p1, p2, p3] }))?.paneId).toBe("w1:p3");
  });

  it("lands on the previous pane when the closed one was last", () => {
    const p1 = pane("w1:p1", "w1:t1");
    const p2 = pane("w1:p2", "w1:t1");
    const p3 = pane("w1:p3", "w1:t1");
    expect(landingAfterPaneClose(p3, herd({ tabs, agents: [p1, p2, p3] }))?.paneId).toBe("w1:p2");
  });

  it("follows the pane strip's order, the tab position and not the list order, and counts shells", () => {
    const first = pane("w1:p9", "w1:t1", { tabPosition: 0 });
    const closed = pane("w1:p2", "w1:t1", { tabPosition: 1 });
    const shell = pane("w1:p5", "w1:t1", { kind: "shell", agent: "shell", tabPosition: 2 });
    // The strip lists agents first, then shells: closing the last agent lands on the shell next to it.
    expect(landingAfterPaneClose(closed, herd({ tabs, agents: [closed, first], shellPanes: [shell] }))?.paneId).toBe("w1:p5");
    expect(landingAfterPaneClose(shell, herd({ tabs, agents: [closed, first], shellPanes: [shell] }))?.paneId).toBe("w1:p2");
  });

  it("falls to the next tab when the closed pane was the only one in its tab", () => {
    const only = pane("w1:p1", "w1:t1");
    const next = pane("w1:p2", "w1:t2");
    expect(landingAfterPaneClose(only, herd({ tabs, agents: [only, next] }))?.paneId).toBe("w1:p2");
  });

  it("falls to the previous tab when the closed tab was the last", () => {
    const before = pane("w1:p1", "w1:t1");
    const only = pane("w1:p2", "w1:t2");
    expect(landingAfterPaneClose(only, herd({ tabs, agents: [before, only] }))?.paneId).toBe("w1:p1");
  });

  it("skips an empty neighbour tab and keeps walking", () => {
    const threeTabs = [tab("w1:t1"), tab("w1:t2"), tab("w1:t3")];
    const only = pane("w1:p1", "w1:t1");
    const far = pane("w1:p3", "w1:t3");
    expect(landingAfterPaneClose(only, herd({ tabs: threeTabs, agents: [only, far] }))?.paneId).toBe("w1:p3");
  });

  it("goes nowhere when nothing is left in the space", () => {
    const only = pane("w1:p1", "w1:t1");
    expect(landingAfterPaneClose(only, herd({ tabs: [tab("w1:t1")], agents: [only] }))).toBeUndefined();
    expect(landingAfterPaneClose(only, herd({ tabs, agents: [only] }))).toBeUndefined();
  });

  it("never picks a pane of another space", () => {
    const only = pane("w1:p1", "w1:t1");
    const other = pane("w2:p1", "w2:t1", { workspaceId: "w2" });
    const otherTab = tab("w2:t1", { workspaceId: "w2" });
    expect(landingAfterPaneClose(only, herd({ tabs: [tab("w1:t1"), otherTab], agents: [only, other] }))).toBeUndefined();
  });

  it("stays on the closed pane's machine: a twin id on another machine is not a sibling or a neighbour", () => {
    const here = pane("w1:p1", "w1:t1", { host: "lodge" });
    const twin = pane("w1:p2", "w1:t1", { host: "barn" });
    const twinTab = pane("w1:p3", "w1:t2", { host: "barn" });
    const crewTabs = [tab("w1:t1", { host: "lodge" }), tab("w1:t1", { host: "barn" }), tab("w1:t2", { host: "barn" })];
    expect(landingAfterPaneClose(here, herd({ tabs: crewTabs, agents: [here, twin, twinTab] }))).toBeUndefined();
    const sibling = pane("w1:p4", "w1:t1", { host: "lodge" });
    expect(landingAfterPaneClose(here, herd({ tabs: crewTabs, agents: [here, twin, sibling] }))?.paneId).toBe("w1:p4");
  });
});

describe("landingAfterTabClose", () => {
  it("lands on the next tab's first pane, then the previous one past the end", () => {
    const threeTabs = [tab("w1:t1"), tab("w1:t2"), tab("w1:t3")];
    const a = pane("w1:p1", "w1:t1");
    const b = pane("w1:p2", "w1:t2");
    const c = pane("w1:p3", "w1:t3");
    const h = herd({ tabs: threeTabs, agents: [a, b, c] });
    expect(landingAfterTabClose(a, "w1:t1", h)?.paneId).toBe("w1:p2");
    expect(landingAfterTabClose(b, "w1:t2", h)?.paneId).toBe("w1:p3");
    expect(landingAfterTabClose(c, "w1:t3", h)?.paneId).toBe("w1:p2");
  });

  it("finds a shell pane in the neighbour tab", () => {
    const a = pane("w1:p1", "w1:t1");
    const shell = pane("w1:p2", "w1:t2", { kind: "shell", agent: "shell" });
    expect(landingAfterTabClose(a, "w1:t1", herd({ tabs: [tab("w1:t1"), tab("w1:t2")], agents: [a], shellPanes: [shell] }))?.paneId).toBe("w1:p2");
  });
});

describe("the landing in the strip's own order", () => {
  const tabs = [tab("w1:t1"), tab("w1:t2")];

  it("lands on the first pane of the next tab's strip, by tab position, agents before shells", () => {
    const closed = pane("w1:p1", "w1:t1");
    const late = pane("w1:p8", "w1:t2", { tabPosition: 2 });
    const early = pane("w1:p9", "w1:t2", { tabPosition: 0 });
    const shell = pane("w1:p5", "w1:t2", { kind: "shell", agent: "shell", tabPosition: 0 });
    const h = herd({ tabs, agents: [closed, late, early], shellPanes: [shell] });
    // The list holds `late` first; the strip starts with `early`, and the shell comes after every agent.
    expect(landingAfterTabClose(closed, "w1:t1", h)?.paneId).toBe("w1:p9");
    expect(landingAfterPaneClose(closed, h)?.paneId).toBe("w1:p9");
    const shellOnly = herd({ tabs, agents: [closed], shellPanes: [shell, pane("w1:p6", "w1:t2", { kind: "shell", agent: "shell", tabPosition: 1 })] });
    expect(landingAfterTabClose(closed, "w1:t1", shellOnly)?.paneId).toBe("w1:p5");
  });
});

describe("the landing after the snapshot already dropped the closed item", () => {
  const tabs = [tab("w1:t1"), tab("w1:t2"), tab("w1:t3")];

  it("still lands on the neighbour pane when the order was read before the close", () => {
    const p1 = pane("w1:p1", "w1:t1", { tabPosition: 0 });
    const p2 = pane("w1:p2", "w1:t1", { tabPosition: 1 });
    const p3 = pane("w1:p3", "w1:t1", { tabPosition: 2 });
    const p4 = pane("w1:p4", "w1:t1", { tabPosition: 3 });
    const order = closeOrderOf(p3, herd({ tabs, agents: [p1, p2, p3, p4] }));
    const after = herd({ tabs, agents: [p1, p2, p4] });
    // Without the earlier order the walk starts from the first pane; with it, from the neighbour.
    expect(landingAfterPaneClose(p3, after)?.paneId).toBe("w1:p1");
    expect(landingAfterPaneClose(p3, after, order)?.paneId).toBe("w1:p4");
  });

  it("lands on the previous pane when the dropped pane was last", () => {
    const p1 = pane("w1:p1", "w1:t1", { tabPosition: 0 });
    const p2 = pane("w1:p2", "w1:t1", { tabPosition: 1 });
    const p3 = pane("w1:p3", "w1:t1", { tabPosition: 2 });
    const order = closeOrderOf(p3, herd({ tabs, agents: [p1, p2, p3] }));
    expect(landingAfterPaneClose(p3, herd({ tabs, agents: [p1, p2] }), order)?.paneId).toBe("w1:p2");
  });

  it("falls to the tab rule from the earlier tab order when the whole tab dropped", () => {
    const a = pane("w1:p1", "w1:t1");
    const b = pane("w1:p2", "w1:t2");
    const c = pane("w1:p3", "w1:t3");
    const order = closeOrderOf(b, herd({ tabs, agents: [a, b, c] }));
    const after = herd({ tabs: [tab("w1:t1"), tab("w1:t3")], agents: [a, c] });
    expect(landingAfterPaneClose(b, after, order)?.paneId).toBe("w1:p3");
    expect(landingAfterTabClose(b, "w1:t2", after, order)?.paneId).toBe("w1:p3");
  });

  it("skips a candidate the latest snapshot no longer holds", () => {
    const p1 = pane("w1:p1", "w1:t1", { tabPosition: 0 });
    const p2 = pane("w1:p2", "w1:t1", { tabPosition: 1 });
    const p3 = pane("w1:p3", "w1:t1", { tabPosition: 2 });
    const order = closeOrderOf(p1, herd({ tabs, agents: [p1, p2, p3] }));
    // p2 closed too, in the terminal, by the time we navigate: the walk goes on to p3.
    expect(landingAfterPaneClose(p1, herd({ tabs, agents: [p3] }), order)?.paneId).toBe("w1:p3");
    // The next tab emptied as well: the tab walk skips it.
    const a = pane("w1:p7", "w1:t1");
    const c = pane("w1:p9", "w1:t3");
    const tabOrder = closeOrderOf(a, herd({ tabs, agents: [a, pane("w1:p8", "w1:t2"), c] }));
    expect(landingAfterTabClose(a, "w1:t1", herd({ tabs, agents: [c] }), tabOrder)?.paneId).toBe("w1:p9");
  });

  it("keeps a pane that appeared since reachable, after the ones it knew", () => {
    const p1 = pane("w1:p1", "w1:t1", { tabPosition: 0 });
    const p2 = pane("w1:p2", "w1:t1", { tabPosition: 1 });
    const order = closeOrderOf(p2, herd({ tabs, agents: [p1, p2] }));
    const fresh = pane("w1:p5", "w1:t1", { tabPosition: 2 });
    expect(landingAfterPaneClose(p2, herd({ tabs, agents: [p1, fresh] }), order)?.paneId).toBe("w1:p5");
  });
});
