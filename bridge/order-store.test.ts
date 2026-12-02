import { describe, expect, test } from "bun:test";
import {
  applyOrder,
  coerceOrderFile,
  listToStore,
  memberOrder,
  movedKeys,
  ORDER_KEY_MAX,
  ORDER_LIST_MAX,
  ORDER_VERSION,
  OrderStore,
  orderRows,
  type OrderIo,
} from "./order-store.ts";
import type { JsonValue } from "./json.ts";
import type { MuxPane, MuxSnapshot, MuxSpace, MuxTab } from "./mux/types.ts";

// The order rules and their cases come from pull request 708's device store (web/src/lib/session-order.ts
// there): new names go last, an absent name keeps its place, two absent neighbours stay together, a broken
// stored value reads as no order. The store moved from the device to the bridge (ADR 0202).

/** The visible order after a move from `from` to `to` in the list as drawn, then read back. */
function moveAndRead(given: readonly string[], from: number, to: number, stored?: readonly string[]): string[] {
  const id = given[from] ?? "";
  const rest = given.filter((key) => key !== id);
  const before = to >= rest.length ? null : (rest[to] ?? null);
  const next = listToStore(movedKeys(given, id, before), stored, true);
  return orderRows(given, (key) => key, next);
}

describe("the stored order applies to the given rows (708 SES-1)", () => {
  const GIVEN = ["a", "b", "c", "d"];

  test("nothing stored gives the given order", () => {
    expect(orderRows(GIVEN, (k) => k, undefined)).toEqual(GIVEN);
    expect(orderRows(GIVEN, (k) => k, [])).toEqual(GIVEN);
  });

  test("applies the stored order", () => {
    expect(orderRows(GIVEN, (k) => k, ["d", "a", "b", "c"])).toEqual(["d", "a", "b", "c"]);
  });

  test("a row not stored follows the placed ones, new rows in the given order", () => {
    expect(orderRows(["x", "a", "y", "b", "z"], (k) => k, ["b", "a"])).toEqual(["b", "a", "x", "y", "z"]);
  });

  test("a stored key no longer present is ignored and takes no place", () => {
    expect(orderRows(["a", "c", "d"], (k) => k, ["d", "a", "b", "c"])).toEqual(["d", "a", "c"]);
  });

  test("does not change the input and returns the same rows", () => {
    const given = Object.freeze([{ k: "a" }, { k: "b" }]);
    const ordered = orderRows(given, (r) => r.k, ["b"]);
    expect(given.map((r) => r.k)).toEqual(["a", "b"]);
    expect(ordered).not.toBe(given);
    expect(ordered[0]).toBe(given[1]);
  });
});

describe("a move puts the row where the person dropped it (708 SES-2)", () => {
  const GIVEN = ["a", "b", "c", "d", "e"];

  test.each<{ what: string; from: number; to: number; expected: readonly string[] }>([
    { what: "up", from: 3, to: 1, expected: ["a", "d", "b", "c", "e"] },
    { what: "down", from: 1, to: 3, expected: ["a", "c", "d", "b", "e"] },
    { what: "to first", from: 2, to: 0, expected: ["c", "a", "b", "d", "e"] },
    { what: "to last", from: 1, to: 4, expected: ["a", "c", "d", "e", "b"] },
    { what: "first to last", from: 0, to: 4, expected: ["b", "c", "d", "e", "a"] },
    { what: "last to first", from: 4, to: 0, expected: ["e", "a", "b", "c", "d"] },
    { what: "onto its own place", from: 2, to: 2, expected: GIVEN },
  ])("$what", ({ from, to, expected }) => {
    expect(moveAndRead(GIVEN, from, to)).toEqual([...expected]);
  });

  test("movedKeys puts the row in front of `before`, or at the end for null", () => {
    expect(movedKeys(GIVEN, "e", "b")).toEqual(["a", "e", "b", "c", "d"]);
    expect(movedKeys(GIVEN, "a", null)).toEqual(["b", "c", "d", "e", "a"]);
    expect(movedKeys(GIVEN, "c", "d")).toEqual(GIVEN);
  });

  test("the same move twice gives the same order", () => {
    const once = movedKeys(GIVEN, "e", "a");
    expect(movedKeys(once, "e", "a")).toEqual(once);
  });

  describe("a move while a row is absent keeps that row's place for its return", () => {
    const FIVE = ["a", "b", "c", "d", "e"];

    test("an absent key stays right after the one it followed", () => {
      const stored = listToStore(movedKeys(["a", "c", "d", "e"], "e", "a"), FIVE, true);
      expect(orderRows(FIVE, (k) => k, stored)).toEqual(["e", "a", "b", "c", "d"]);
    });

    test("an absent first key stays first", () => {
      const stored = listToStore(movedKeys(["b", "c", "d", "e"], "e", "b"), FIVE, true);
      expect(orderRows(FIVE, (k) => k, stored)).toEqual(["a", "e", "b", "c", "d"]);
    });

    test("two absent neighbours stay together", () => {
      const stored = listToStore(movedKeys(["a", "d", "e"], "e", "a"), FIVE, true);
      expect(orderRows(FIVE, (k) => k, stored)).toEqual(["e", "a", "b", "c", "d"]);
    });

    test("a tab or a pane list does not keep absent keys", () => {
      expect(listToStore(["c", "a"], ["a", "b", "c"], false)).toEqual(["c", "a"]);
    });
  });

  test("the owner's case: 30 rows, the last two reach the top with the last one first", () => {
    const THIRTY = Array.from({ length: 30 }, (_, i) => `project-${String(i + 1).padStart(2, "0")}`);
    const first = listToStore(movedKeys(THIRTY, "project-30", "project-01"), undefined, true);
    const shown = orderRows(THIRTY, (k) => k, first);
    const second = listToStore(movedKeys(shown, "project-29", "project-01"), first, true);
    expect(orderRows(THIRTY, (k) => k, second)).toEqual(["project-30", "project-29", ...THIRTY.slice(0, 28)]);
  });

  test("a list holds at most ORDER_LIST_MAX keys, absent keys go first", () => {
    const many = Array.from({ length: ORDER_LIST_MAX + 10 }, (_, i) => `k${String(i)}`);
    expect(listToStore(many, undefined, true)).toHaveLength(ORDER_LIST_MAX);
    const absent = Array.from({ length: 20 }, (_, i) => `gone${String(i)}`);
    const visible = many.slice(0, ORDER_LIST_MAX - 5);
    const kept = listToStore(visible, [...absent, ...visible], true);
    expect(kept).toHaveLength(ORDER_LIST_MAX);
    expect(kept.filter((k) => k.startsWith("gone"))).toHaveLength(5);
  });
});

describe("a broken stored file reads as no order (708 SES-6)", () => {
  test.each<[string, JsonValue | undefined]>([
    ["nothing", undefined],
    ["not an object", "x"],
    ["another version", { v: 2, sessions: {} }],
    ["an array", [1, 2]],
  ])("%s", (_what, value) => {
    expect(coerceOrderFile(value)).toEqual({ v: 1, sessions: {} });
  });

  test("keeps strings only, drops repeats, long keys and broken lists", () => {
    const long = "x".repeat(ORDER_KEY_MAX + 1);
    const file = coerceOrderFile({
      v: 1,
      groups: ["b", 3, "a", "b", long],
      sessions: { s: { spaces: ["w2", "w1"], tabs: { w1: ["t2", "t1"], w2: "nope" }, panes: 5 }, bad: "x" },
    });
    expect(file).toEqual({ v: 1, groups: ["b", "a"], sessions: { s: { spaces: ["w2", "w1"], tabs: { w1: ["t2", "t1"] } } } });
  });
});

describe("the crew number", () => {
  test("a member that announced none has none; otherwise the lower of the two", () => {
    expect(memberOrder(null)).toBeUndefined();
    expect(memberOrder(1)).toBe(1);
    expect(memberOrder(ORDER_VERSION + 4)).toBe(ORDER_VERSION);
  });
});

function space(spaceId: string, number: number): MuxSpace {
  return { spaceId, number, label: spaceId, focused: false, activeTabId: "", tabCount: 1, paneCount: 1 };
}
function tab(tabId: string, spaceId: string, number: number): MuxTab {
  return { tabId, spaceId, number, label: "", focused: false, paneCount: 1 };
}
function pane(paneId: string, spaceId: string, spaceNumber: number, tabId: string): MuxPane {
  return { paneId, spaceId, spaceLabel: spaceId, spaceNumber, tabId, cwd: "", focused: false, alive: true, agent: "shell", status: "unknown" };
}

const SNAP: MuxSnapshot = {
  spaces: [space("w1", 1), space("w2", 2), space("w3", 3)],
  tabs: [tab("t1", "w1", 1), tab("t2", "w1", 2), tab("t3", "w2", 1), tab("t4", "w3", 1)],
  panes: [pane("p1", "w1", 1, "t1"), pane("p2", "w1", 1, "t1"), pane("p3", "w1", 1, "t2"), pane("p4", "w2", 2, "t3"), pane("p5", "w3", 3, "t4")],
};

describe("applyOrder, the one place the order is applied", () => {
  test("no order gives the snapshot itself", () => {
    expect(applyOrder(SNAP, undefined)).toBe(SNAP);
    expect(applyOrder(SNAP, {})).toBe(SNAP);
    expect(applyOrder(SNAP, { spaces: ["w1", "w2", "w3"] })).toBe(SNAP);
  });

  test("a space order renumbers every space and every pane's space number", () => {
    const out = applyOrder(SNAP, { spaces: ["w3", "w1"] });
    expect(out.spaces.map((s) => [s.spaceId, s.number])).toEqual([["w3", 1], ["w1", 2], ["w2", 3]]);
    expect(out.panes.map((p) => [p.paneId, p.spaceNumber])).toEqual([["p1", 2], ["p2", 2], ["p3", 2], ["p4", 3], ["p5", 1]]);
    expect(SNAP.spaces[0]?.number).toBe(1);
  });

  test("a tab order moves the tabs of one space and keeps their numbers", () => {
    const out = applyOrder(SNAP, { tabs: { w1: ["t2"] } });
    expect(out.tabs.map((t) => [t.tabId, t.number])).toEqual([["t2", 2], ["t1", 1], ["t3", 1], ["t4", 1]]);
    expect(out.spaces).toBe(SNAP.spaces);
  });

  test("a pane order moves the panes inside one tab only", () => {
    const out = applyOrder(SNAP, { panes: { t1: ["p2", "p1"], t9: ["zz"] } });
    expect(out.panes.map((p) => p.paneId)).toEqual(["p2", "p1", "p3", "p4", "p5"]);
  });

  test("a new row follows the placed rows", () => {
    const out = applyOrder({ ...SNAP, panes: [...SNAP.panes, pane("p6", "w1", 1, "t1")] }, { panes: { t1: ["p2", "p1"] } });
    expect(out.panes.filter((p) => p.tabId === "t1").map((p) => p.paneId)).toEqual(["p2", "p1", "p6"]);
  });
});

function memoryIo(initial?: JsonValue): OrderIo & { written: string[] } {
  const written: string[] = [];
  return {
    written,
    read: async () => initial,
    write: async (text) => {
      written.push(text);
    },
  };
}

describe("OrderStore", () => {
  test("loads, sets and drops lists, and writes the whole file each time", async () => {
    const io = memoryIo({ v: 1, groups: ["b"], sessions: { s: { spaces: ["w2"] } } });
    const store = new OrderStore(io);
    await store.load();
    expect(store.groups()).toEqual(["b"]);
    expect(store.session("s")?.spaces).toEqual(["w2"]);

    await store.set({ level: "tab", session: "s", spaceId: "w1" }, ["t2", "t1"]);
    await store.set({ level: "pane", session: "s", tabId: "t1" }, ["p2", "p1"]);
    expect(store.session("s")).toEqual({ spaces: ["w2"], tabs: { w1: ["t2", "t1"] }, panes: { t1: ["p2", "p1"] } });

    await store.set({ level: "space", session: "s" }, ["w1", "w3"]);
    // The absent space keeps its place, right after nothing (it was first): first.
    expect(store.list({ level: "space", session: "s" })).toEqual(["w2", "w1", "w3"]);

    await store.set({ level: "tab", session: "s", spaceId: "w1" }, null);
    expect(store.session("s")?.tabs).toBeUndefined();
    expect(io.written).toHaveLength(4);
    // SAFETY: `JSON.parse` output IS a JsonValue by construction; coerceOrderFile checks every field.
    expect(coerceOrderFile(JSON.parse(io.written.at(-1) ?? "null") as JsonValue)).toEqual({
      v: 1,
      groups: ["b"],
      sessions: { s: { spaces: ["w2", "w1", "w3"], panes: { t1: ["p2", "p1"] } } },
    });
  });

  test("a write that fails keeps the order in memory", async () => {
    const store = new OrderStore({ read: async () => undefined, write: async () => Promise.reject(new Error("disk full")) });
    await store.load();
    await store.set({ level: "group" }, ["b", "a"]);
    expect(store.groups()).toEqual(["b", "a"]);
  });
});
