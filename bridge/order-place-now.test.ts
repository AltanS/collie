import { describe, expect, test } from "bun:test";

import { OrderLane, orderMove, type OrderDeps, type OrderRequest, type OrderResult, type OrderRows } from "./order-route.ts";
import { OrderStore } from "./order-store.ts";
import { muxOk, type MuxMoved, type MuxOutcome } from "./mux/types.ts";
import { HerdrMux } from "./mux/herdr/adapter.ts";
import { FakeHerdr } from "./mux/herdr/fixture.ts";
import { StateEngine } from "./state-engine.ts";
import type { AgentView, TabView, WorkspaceView } from "./types.ts";

// A move Collie keeps itself (`via: "collie"`, ADR 0202) shows in the very next answer: the engine places the
// rows of its last poll by the stored order before the receipt goes out, with no multiplexer call. Before, the
// answer held the old place until the poke's poll ended. And which level a move takes through whom (`via`).

function view(paneId: string, tabId: string, tabPosition: number): AgentView {
  // SAFETY: a test row with the fields the route reads; the rest of an AgentView is not consulted.
  return { paneId, tabId, tabPosition, workspaceId: "w1", workspaceNumber: 1 } as AgentView;
}
const ws = (workspaceId: string, number: number): WorkspaceView => ({ workspaceId, number, label: workspaceId, focused: false, activeTabId: "", tabCount: 1, paneCount: 1 });
const tb = (tabId: string, workspaceId: string): TabView => ({ tabId, workspaceId, number: 1, label: "", focused: false, paneCount: 1 });

const ROWS: OrderRows = {
  agents: [view("p1", "t1", 0), view("p3", "t1", 2)],
  shellPanes: [view("p2", "t1", 1)],
  workspaces: [ws("w1", 1), ws("w2", 2)],
  tabs: [tb("t1", "w1"), tb("t2", "w1")],
};

function request(over: Partial<OrderRequest>): OrderRequest {
  return { requestId: "req-000001", level: "pane", id: "p3", before: "p1", ...over };
}

function deps(mux: OrderDeps["mux"], calls: string[]): OrderDeps {
  const store = new OrderStore({ read: async () => undefined, write: async () => undefined });
  return {
    session: "default",
    rows: () => ROWS,
    groups: () => ["default", "work"],
    mux,
    lane: new OrderLane(),
    store,
    poke: () => calls.push("poke"),
    placeNow: () => calls.push("place"),
    audit: () => {},
  };
}

function viaOf(result: OrderResult): string {
  if (!result.body.ok) throw new Error(`refused: ${result.body.code}`);
  return `${result.body.receipt.outcome}/${result.body.receipt.via}`;
}

const moves = (value: MuxMoved) => async (): Promise<MuxOutcome<MuxMoved>> => muxOk(value);

describe("which level moves through whom", () => {
  test("a pane is always Collie's list, also on a multiplexer that moves spaces and tabs; the engine places it before the receipt", async () => {
    const calls: string[] = [];
    expect(viaOf(await orderMove(request({}), deps({ moveSpace: moves("moved"), moveTab: moves("moved") }, calls)))).toBe("moved/collie");
    expect(calls).toEqual(["place", "poke"]);
  });

  test("a tab the multiplexer moved is `mux` and places nothing at once; one it keeps (an older Herdr) is `collie`", async () => {
    const calls: string[] = [];
    expect(viaOf(await orderMove(request({ level: "tab", id: "t2", before: "t1" }), deps({ moveTab: moves("moved") }, calls)))).toBe("moved/mux");
    expect(calls).toEqual(["poke"]);
    const kept: string[] = [];
    expect(viaOf(await orderMove(request({ level: "tab", id: "t2", before: "t1" }), deps({ moveTab: moves("keep") }, kept)))).toBe("moved/collie");
    expect(kept).toEqual(["place", "poke"]);
  });

  test("a group is Collie's list; an unchanged move writes nothing and names who would have moved it", async () => {
    const calls: string[] = [];
    expect(viaOf(await orderMove(request({ level: "group", id: "work", before: "default" }), deps({ moveSpace: moves("moved") }, calls)))).toBe("moved/collie");
    const same: string[] = [];
    expect(viaOf(await orderMove(request({ level: "pane", id: "p1", before: "p2" }), deps({}, same)))).toBe("unchanged/collie");
    expect(viaOf(await orderMove(request({ level: "tab", id: "t1", before: "t2" }), deps({ moveTab: moves("moved") }, same)))).toBe("unchanged/mux");
    expect(same).toEqual([]);
  });
});

describe("the engine draws Collie's order at once", () => {
  async function polledEngine() {
    const store = new OrderStore({ read: async () => undefined, write: async () => undefined });
    await store.load();
    const mux = new HerdrMux(new FakeHerdr(), () => []);
    let snapshots = 0;
    const listing = mux.snapshot.bind(mux);
    mux.snapshot = async () => {
      snapshots += 1;
      return listing();
    };
    const engine = new StateEngine(mux, 60_000, { order: () => store.session("default") });
    engine.start();
    await new Promise<void>((resolve) => {
      const off = engine.onUpdate(() => {
        off();
        resolve();
      });
    });
    engine.stop();
    const raw = await listing();
    return { engine, store, raw, polls: () => snapshots };
  }

  test("a pane order set after the poll is in the next answer, with no multiplexer call, and listeners hear it", async () => {
    const { engine, store, raw, polls } = await polledEngine();
    const tabId = raw.panes[0]?.tabId ?? "";
    const inTab = raw.panes.filter((p) => p.tabId === tabId).map((p) => p.paneId);
    expect(inTab.length).toBeGreaterThan(1);
    const before = polls();
    await store.set({ level: "pane", session: "default", tabId }, inTab.toReversed());
    let heard = 0;
    engine.onUpdate(() => {
      heard += 1;
    });
    engine.applyOrderNow();
    const now = engine.current();
    const placed = [...now.agents, ...now.shellPanes].filter((p) => p.tabId === tabId).toSorted((a, b) => (a.tabPosition ?? 0) - (b.tabPosition ?? 0));
    expect(placed.map((p) => p.paneId)).toEqual(inTab.toReversed());
    expect(polls()).toBe(before);
    expect(heard).toBe(1);
    // The same order again changes nothing and tells nobody.
    engine.applyOrderNow();
    expect(heard).toBe(1);
  });

  test("a space order renumbers the spaces and every pane's space number at once", async () => {
    const { engine, store, raw } = await polledEngine();
    const [first = "", second = ""] = raw.spaces.map((s) => s.spaceId);
    await store.set({ level: "space", session: "default" }, [second, first]);
    engine.applyOrderNow();
    const now = engine.current();
    expect(now.workspaces.map((w) => [w.workspaceId, w.number])).toEqual([[second, 1], [first, 2]]);
    expect([...now.agents, ...now.shellPanes].filter((p) => p.workspaceId === first).every((p) => p.workspaceNumber === 2)).toBe(true);
  });

  test("before the first poll it does nothing", () => {
    const engine = new StateEngine(new HerdrMux(new FakeHerdr(), () => []), 60_000, { order: () => undefined });
    engine.applyOrderNow();
    expect(engine.current().agents).toEqual([]);
  });
});
