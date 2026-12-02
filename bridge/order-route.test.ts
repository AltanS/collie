import { describe, expect, test } from "bun:test";
import { OrderLane, ORDER_PENDING_MS, orderMove, orderedGroups, parseOrderBody, siblingsOf, type OrderDeps, type OrderRequest, type OrderResult, type OrderRows } from "./order-route.ts";
import { OrderStore, type OrderTarget } from "./order-store.ts";
import type { JsonValue } from "./json.ts";
import { muxGone, muxOk, muxRefused, type MuxMoved, type MuxOutcome } from "./mux/types.ts";
import { gapIndex, HerdrMux } from "./mux/herdr/adapter.ts";
import { FakeHerdr } from "./mux/herdr/fixture.ts";
import { StateEngine } from "./state-engine.ts";
import type { AgentView, TabView, WorkspaceView } from "./types.ts";

// `POST /api/order` (ADR 0202): one move, its receipt and its refusals, the multiplexer's own move where it has
// one and Collie's list where it has not, and the order the state engine then answers.

function view(paneId: string, tabId: string, tabPosition: number): AgentView {
  // SAFETY: a test row with the fields the route reads; the rest of an AgentView is not consulted.
  return { paneId, tabId, tabPosition, workspaceId: "w1", workspaceNumber: 1 } as AgentView;
}
const ws = (workspaceId: string, number: number): WorkspaceView => ({ workspaceId, number, label: workspaceId, focused: false, activeTabId: "", tabCount: 1, paneCount: 1 });
const tb = (tabId: string, workspaceId: string): TabView => ({ tabId, workspaceId, number: 1, label: "", focused: false, paneCount: 1 });

const ROWS: OrderRows = {
  agents: [view("p1", "t1", 0), view("p3", "t1", 2)],
  shellPanes: [view("p2", "t1", 1), view("p4", "t2", 0)],
  workspaces: [ws("w1", 1), ws("w2", 2), ws("w3", 3)],
  tabs: [tb("t1", "w1"), tb("t2", "w1"), tb("t3", "w2")],
};

function request(over: Partial<OrderRequest>): OrderRequest {
  return { requestId: "req-000001", level: "pane", id: "p3", before: "p1", ...over };
}

interface Harness {
  deps: OrderDeps;
  sets: { target: OrderTarget; next: readonly string[] | null }[];
  audits: number;
  pokes: number;
}

function harness(mux: OrderDeps["mux"] = {}, lane = new OrderLane()): Harness {
  // SAFETY: `deps` is assigned on the next statement, before the harness leaves this function.
  const h: Harness = { sets: [], audits: 0, pokes: 0, deps: undefined as never };
  // A real store in memory: a move writes it, and the next move reads it back.
  const store = new OrderStore({ read: async () => undefined, write: async () => undefined });
  h.deps = {
    session: "default",
    rows: () => ROWS,
    groups: () => ["default", "work", "home"],
    mux,
    lane,
    store: {
      set: async (target, next) => {
        h.sets.push({ target, next });
        await store.set(target, next);
      },
      list: (target) => store.list(target),
    },
    poke: () => {
      h.pokes++;
    },
    audit: () => {
      h.audits++;
    },
  };
  return h;
}

function receiptOf(result: OrderResult) {
  if (!result.body.ok) throw new Error(`refused: ${result.body.code}`);
  return result.body.receipt;
}

describe("the body", () => {
  test("a whole body parses; before may be null", () => {
    expect(parseOrderBody({ requestId: "req-000001", level: "tab", id: "t2", before: null })).toEqual({ requestId: "req-000001", level: "tab", id: "t2", before: null });
  });

  test.each<[string, JsonValue | undefined]>([
    ["not JSON", undefined],
    ["no request id", { level: "tab", id: "t2", before: null }],
    ["a short request id", { requestId: "abc", level: "tab", id: "t2", before: null }],
    ["an unknown level", { requestId: "req-000001", level: "machine", id: "m", before: null }],
    ["no before", { requestId: "req-000001", level: "tab", id: "t2" }],
    ["before is the row itself", { requestId: "req-000001", level: "tab", id: "t2", before: "t2" }],
    ["an empty id", { requestId: "req-000001", level: "tab", id: "", before: null }],
  ])("%s is order.bad_body, 400", (_what, body) => {
    const parsed = parseOrderBody(body);
    expect("status" in parsed && parsed.status).toBe(400);
    expect("status" in parsed && !parsed.body.ok && parsed.body.code).toBe("order.bad_body");
  });
});

describe("the list a move acts on", () => {
  test("a pane moves among the panes of its tab, agents and shells together, by tab position", () => {
    expect(siblingsOf(request({}), "default", ROWS, [])?.ids).toEqual(["p1", "p2", "p3"]);
  });
  test("a tab among the tabs of its space, a space among the spaces, a group among the groups", () => {
    expect(siblingsOf(request({ level: "tab", id: "t2" }), "s", ROWS, [])).toEqual({ target: { level: "tab", session: "s", spaceId: "w1" }, ids: ["t1", "t2"] });
    expect(siblingsOf(request({ level: "space", id: "w2" }), "s", ROWS, [])?.ids).toEqual(["w1", "w2", "w3"]);
    expect(siblingsOf(request({ level: "group", id: "b" }), "s", ROWS, ["a", "b"])).toEqual({ target: { level: "group" }, ids: ["a", "b"] });
  });
  test("a row that is not there has no list", () => {
    expect(siblingsOf(request({ id: "zz" }), "s", ROWS, [])).toBeNull();
  });
});

describe("a move", () => {
  test("a pane is Collie's list: stored, audited, the engine poked, the receipt says the new order", async () => {
    const h = harness();
    const result = await orderMove(request({}), h.deps);
    expect(result.status).toBe(200);
    expect(receiptOf(result)).toEqual({ requestId: "req-000001", outcome: "moved", via: "collie", order: ["p3", "p1", "p2"] });
    expect(h.sets).toEqual([{ target: { level: "pane", session: "default", tabId: "t1" }, next: ["p3", "p1", "p2"] }]);
    expect([h.audits, h.pokes]).toEqual([1, 1]);
  });

  test("a row already in place is unchanged, and nothing is written", async () => {
    const h = harness();
    expect(receiptOf(await orderMove(request({ id: "p1", before: "p2" }), h.deps)).outcome).toBe("unchanged");
    expect(h.sets).toEqual([]);
    expect(h.audits).toBe(0);
  });

  test("a row or a before that is not in the list is order.unknown_row, 404", async () => {
    for (const r of [request({ id: "zz" }), request({ before: "p4" }), request({ level: "tab", id: "t1", before: "t3" })]) {
      const result = await orderMove(r, harness().deps);
      expect(result.status).toBe(404);
      expect(!result.body.ok && result.body.code).toBe("order.unknown_row");
    }
  });

  test("a tab the multiplexer moves drops Collie's list for that space, via mux", async () => {
    const calls: [string, string | null][] = [];
    const h = harness({
      moveTab: async (id, before): Promise<MuxOutcome<MuxMoved>> => {
        calls.push([id, before]);
        return muxOk("moved");
      },
    });
    const receipt = receiptOf(await orderMove(request({ level: "tab", id: "t2", before: "t1" }), h.deps));
    expect(receipt).toEqual({ requestId: "req-000001", outcome: "moved", via: "mux", order: ["t2", "t1"] });
    expect(calls).toEqual([["t2", "t1"]]);
    expect(h.sets).toEqual([{ target: { level: "tab", session: "default", spaceId: "w1" }, next: null }]);
  });

  test("a multiplexer that predates the move answers keep, and Collie keeps the list", async () => {
    const h = harness({ moveSpace: async () => muxOk("keep" as const) });
    expect(receiptOf(await orderMove(request({ level: "space", id: "w3", before: null }), h.deps)).outcome).toBe("unchanged");
    expect(h.sets).toEqual([]);
    const moved = await orderMove(request({ level: "space", id: "w1", before: null }), h.deps);
    expect(receiptOf(moved)).toEqual({ requestId: "req-000001", outcome: "moved", via: "collie", order: ["w2", "w3", "w1"] });
    expect(h.sets).toEqual([{ target: { level: "space", session: "default" }, next: ["w2", "w3", "w1"] }]);
  });

  test("a refusal of the multiplexer is order.mux_failed, 502, with its own words, and nothing is stored", async () => {
    const h = harness({ moveSpace: async () => muxRefused("no such thing today") });
    const result = await orderMove(request({ level: "space", id: "w3", before: "w1" }), h.deps);
    expect(result.status).toBe(502);
    expect(result.body).toEqual({ ok: false, code: "order.mux_failed", error: "no such thing today" });
    expect(h.sets).toEqual([]);
  });

  test("a row the multiplexer says is gone is order.unknown_row", async () => {
    const h = harness({ moveTab: async () => muxGone("gone") });
    expect((await orderMove(request({ level: "tab", id: "t2", before: "t1" }), h.deps)).status).toBe(404);
  });

  test("a group moves in this machine's list of groups, never in a multiplexer", async () => {
    const h = harness({ moveSpace: async () => muxOk("moved" as const) });
    expect(receiptOf(await orderMove(request({ level: "group", id: "home", before: "default" }), h.deps))).toEqual({
      requestId: "req-000001",
      outcome: "moved",
      via: "collie",
      order: ["home", "default", "work"],
    });
  });

  test("a second move before the next poll starts from the first one's order, not the engine's old rows", async () => {
    // Collie keeps the list (zellij, herdr-core): C before A, then B to the end, both inside one poll.
    const h = harness();
    expect(receiptOf(await orderMove(request({ id: "p3", before: "p1" }), h.deps)).order).toEqual(["p3", "p1", "p2"]);
    expect(receiptOf(await orderMove(request({ requestId: "req-000002", id: "p2", before: null }), h.deps)).order).toEqual(["p3", "p1", "p2"]);
    expect(receiptOf(await orderMove(request({ requestId: "req-000003", id: "p1", before: null }), h.deps)).order).toEqual(["p3", "p2", "p1"]);
    expect(h.sets.at(-1)?.next).toEqual(["p3", "p2", "p1"]);
  });

  test("two moves sent at once run one after the other, and neither is lost", async () => {
    const h = harness();
    const [first, second] = await Promise.all([orderMove(request({ id: "p3", before: "p1" }), h.deps), orderMove(request({ requestId: "req-000002", id: "p1", before: null }), h.deps)]);
    expect(receiptOf(first).order).toEqual(["p3", "p1", "p2"]);
    expect(receiptOf(second).order).toEqual(["p3", "p2", "p1"]);
    expect(h.sets.map((one) => one.next)).toEqual([["p3", "p1", "p2"], ["p3", "p2", "p1"]]);
  });

  test("after a multiplexer move, a second move reads the multiplexer's new order until a poll shows it", async () => {
    let ms = 0;
    const calls: [string, string | null][] = [];
    const moveTab = async (id: string, before: string | null): Promise<MuxOutcome<MuxMoved>> => {
      calls.push([id, before]);
      return muxOk("moved");
    };
    const h = harness({ moveTab }, new OrderLane(() => ms));
    expect(receiptOf(await orderMove(request({ level: "tab", id: "t2", before: "t1" }), h.deps)).order).toEqual(["t2", "t1"]);
    // The engine still draws t1, t2. Moving t2 to the end is a real move, not "unchanged".
    const back = receiptOf(await orderMove(request({ requestId: "req-000002", level: "tab", id: "t2", before: null }), h.deps));
    expect(back).toMatchObject({ outcome: "moved", via: "mux", order: ["t1", "t2"] });
    expect(calls).toEqual([["t2", "t1"], ["t2", null]]);
    // Long after, with no poll that showed it, the engine's rows count again.
    await orderMove(request({ requestId: "req-000003", level: "tab", id: "t2", before: "t1" }), h.deps);
    ms += ORDER_PENDING_MS;
    expect(receiptOf(await orderMove(request({ requestId: "req-000004", level: "tab", id: "t1", before: "t2" }), h.deps)).outcome).toBe("unchanged");
  });

  test("orderedGroups puts the stored groups first", () => {
    expect(orderedGroups([{ name: "default" }, { name: "a" }, { name: "b" }], ["b"]).map((g) => g.name)).toEqual(["b", "default", "a"]);
  });
});

describe("Herdr moves in its own list", () => {
  test("gapIndex is the index of before, counted before the move, or the end", () => {
    expect(gapIndex(["a", "b", "c"], "c", "a")).toBe(0);
    expect(gapIndex(["a", "b", "c"], "a", null)).toBe(3);
    expect(gapIndex(["a", "b", "c"], "a", "c")).toBe(2);
    expect(gapIndex(["a", "b"], "z", null)).toBeNull();
    expect(gapIndex(["a", "b"], "a", "z")).toBeNull();
  });

  test("moveSpace and moveTab move Herdr's workspaces and tabs, and the snapshot shows it", async () => {
    const fake = new FakeHerdr();
    const mux = new HerdrMux(fake, () => []);
    const before = await mux.snapshot();
    const [first = "", second = ""] = before.spaces.map((s) => s.spaceId);
    expect(await mux.moveSpace(second, first)).toEqual(muxOk("moved"));
    const after = await mux.snapshot();
    expect(after.spaces.map((s) => [s.spaceId, s.number])).toEqual([[second, 1], [first, 2]]);

    const space = after.spaces[1]?.spaceId ?? "";
    await fake.createTab(space);
    const tabs = (await mux.snapshot()).tabs.filter((t) => t.spaceId === space).map((t) => t.tabId);
    const [tabA = "", tabB = ""] = tabs;
    expect(tabs).toHaveLength(2);
    expect(await mux.moveTab(tabA, null)).toEqual(muxOk("moved"));
    expect((await mux.snapshot()).tabs.filter((t) => t.spaceId === space).map((t) => t.tabId)).toEqual([tabB, tabA]);
  });

  test("a Herdr that predates the verbs answers keep, and from then on", async () => {
    const fake = new FakeHerdr();
    fake.unknownVerbs.add("workspace.move");
    const mux = new HerdrMux(fake, () => []);
    const ids = (await mux.snapshot()).spaces.map((s) => s.spaceId);
    expect(await mux.moveSpace(ids[1] ?? "", ids[0] ?? "")).toEqual(muxOk("keep"));
    expect(await mux.moveTab("anything", null)).toEqual(muxOk("keep"));
  });

  test("a space Herdr does not list is gone", async () => {
    const mux = new HerdrMux(new FakeHerdr(), () => []);
    const out = await mux.moveSpace("w_nope", null);
    expect(!out.ok && out.reason).toBe("gone");
  });
});

describe("the state engine answers Collie's order", () => {
  test("a stored space and pane order is in the engine's views: spaces renumbered, panes in place", async () => {
    const store = new OrderStore({ read: async () => undefined, write: async () => undefined });
    await store.load();
    const fake = new FakeHerdr();
    const mux = new HerdrMux(fake, () => []);
    const engine = new StateEngine(mux, 60_000, { order: () => store.session("default") });
    const raw = await mux.snapshot();
    const [first = "", second = ""] = raw.spaces.map((s) => s.spaceId);
    const firstTabPanes = raw.panes.filter((p) => p.spaceId === first).map((p) => p.paneId);
    await store.set({ level: "space", session: "default" }, [second, first]);
    await store.set({ level: "pane", session: "default", tabId: raw.panes[0]?.tabId ?? "" }, firstTabPanes.toReversed());
    engine.start();
    await new Promise<void>((resolve) => {
      const off = engine.onUpdate(() => {
        off();
        resolve();
      });
    });
    engine.stop();
    const now = engine.current();
    expect(now.workspaces.map((w) => [w.workspaceId, w.number])).toEqual([[second, 1], [first, 2]]);
    const panes = [...now.agents, ...now.shellPanes].filter((p) => p.workspaceId === first).toSorted((a, b) => (a.tabPosition ?? 0) - (b.tabPosition ?? 0));
    expect(panes.map((p) => p.paneId)).toEqual(firstTabPanes.toReversed());
    expect(panes.every((p) => p.workspaceNumber === 2)).toBe(true);
    expect(now.agents.map((a) => a.workspaceNumber)).toEqual([2]);
  });
});

describe("the capability and the sweep", () => {
  test("/api/config carries `order` only when the handler passes it, last and as a number", async () => {
    const { bridgeConfigBody, isTopologyWrite } = await import("./server.ts");
    const base = { push: false, vapidPublicKey: "", build: "unknown", mode: "solo" } as const;
    expect("order" in bridgeConfigBody(base)).toBe(false);
    const body = bridgeConfigBody({ ...base, order: 1 });
    expect(body.order).toBe(1);
    expect(Object.keys(body).at(-1)).toBe("order");
    expect(isTopologyWrite("/api/order", "POST")).toBe(true);
  });
});
