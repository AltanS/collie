import { paneOrdinals, panesOfTab } from "./pane-ordinal";
import type { AgentView } from "@/lib/types";

const pane = (paneId: string, over: Partial<AgentView> = {}): AgentView => ({
  paneId,
  workspaceId: "w1",
  workspaceLabel: "webapp",
  workspaceNumber: 1,
  tabId: "w1:t1",
  agent: "claude",
  status: "idle",
  cwd: "/home/you/webapp",
  focused: false,
  kind: "agent",
  ...over,
});

describe("which pill needs a number", () => {
  it("gives none when every pill already reads differently", () => {
    const out = paneOrdinals([pane("w1:p1"), pane("w1:p3", { agent: "codex" })]);
    expect(out.size).toBe(0);
  });

  it("numbers the twins by their place in the row, and leaves the rest alone", () => {
    const out = paneOrdinals([
      pane("w1:p1"),
      pane("w1:p4", { agent: "codex" }),
      pane("w1:p9"),
    ]);
    // The POSITION in the row, which is what the reader is looking at — not a count of the twins and
    // not the pane id's own suffix.
    expect(out.get("w1:p1")).toBe(1);
    expect(out.get("w1:p9")).toBe(3);
    expect(out.has("w1:p4")).toBe(false);
  });

  it("compares the name the pill actually shows, not the agent behind it", () => {
    // Two claudes, one of them renamed: nothing reads the same, so nothing is numbered. And two
    // panes that happen to carry the SAME hand-set label are twins even though their agents differ.
    expect(paneOrdinals([pane("w1:p1"), pane("w1:p2", { paneLabel: "logs" })]).size).toBe(0);
    const same = paneOrdinals([
      pane("w1:p1", { paneLabel: "logs" }),
      pane("w1:p2", { agent: "codex", paneLabel: "logs" }),
    ]);
    expect([...same.values()]).toEqual([1, 2]);
  });

  it("numbers three of a kind, and a row that is all one name", () => {
    const out = paneOrdinals([pane("w1:p1"), pane("w1:p2"), pane("w1:p3")]);
    expect([...out.values()]).toEqual([1, 2, 3]);
  });
});

describe("panesOfTab with unpaned child terminals", () => {
  it("leaves unpaned children out while viewing the parent, and shows the parent beside an open unpaned child", () => {
    const parent = pane("t1", { tabPosition: 0 });
    const workerA = pane("t2", { relation: { parent: { paneId: "t1" }, source: "mux" }, unpaned: true, tabPosition: 1 });
    const workerB = pane("t3", { relation: { parent: { paneId: "t1" }, source: "mux" }, unpaned: true, tabPosition: 2 });
    const grandchild = pane("t4", { relation: { parent: { paneId: "t2" }, source: "mux" }, unpaned: true, tabPosition: 3 });
    const all = [parent, workerA, workerB, grandchild];
    expect(panesOfTab(parent, all, []).map((p) => p.paneId)).toEqual(["t1"]);
    expect(panesOfTab(workerA, all, []).map((p) => p.paneId)).toEqual(["t1", "t2"]);
    expect(panesOfTab(grandchild, all, []).map((p) => p.paneId)).toEqual(["t1", "t2", "t4"]);
  });

  it("includes an unpaned agent ancestor above an intermediate unpaned shell in the same tab", () => {
    const rootAgent = pane("t1", { unpaned: true, tabPosition: 0 });
    const midShell = pane("t2", { kind: "shell", agent: "shell", status: "unknown", relation: { parent: { paneId: "t1" }, source: "mux" }, unpaned: true, tabPosition: 1 });
    const leafAgent = pane("t3", { relation: { parent: { paneId: "t2" }, source: "mux" }, unpaned: true, tabPosition: 2 });
    expect(panesOfTab(leafAgent, [rootAgent, leafAgent], [midShell]).map((p) => p.paneId)).toEqual(["t1", "t3", "t2"]);
  });
});
