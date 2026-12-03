import { describe, expect, test } from "bun:test";

import type { MuxAdapter, MuxPane } from "./mux/types.ts";
import { PaneParentStore } from "./pane-parent-store.ts";
import { StateEngine, withPerson } from "./state-engine.ts";

// The engine and a person's choice (ADR 0205): each poll puts the session's entries on the panes' raw claims, the
// resolver draws them, a gone child's entry is dropped only after a poll the multiplexer answered, and a choice set
// between two polls is drawn at once (`applyRelationsNow`), with no multiplexer call.

function pane(fields: Partial<MuxPane>): MuxPane {
  return {
    paneId: "p1",
    spaceId: "w1",
    spaceLabel: "work",
    spaceNumber: 1,
    tabId: "w1:t1",
    cwd: "/srv/work",
    focused: false,
    alive: true,
    agent: "claude",
    status: "idle",
    ...fields,
  };
}

function rig(panes: { list: MuxPane[]; fail?: boolean }) {
  const store = new PaneParentStore({ read: async () => undefined, write: async () => undefined });
  let snapshots = 0;
  const stub: Partial<MuxAdapter> = {
    reachable: () => Promise.resolve(true),
    snapshot: () => {
      snapshots += 1;
      return panes.fail === true ? Promise.reject(new Error("the multiplexer is down")) : Promise.resolve({ panes: panes.list, spaces: [], tabs: [] });
    },
  };
  // SAFETY: a poll of panes that name no Claude session reaches `snapshot()` and `reachable()` and nothing else.
  const engine = new StateEngine(stub as MuxAdapter, 60_000, {
    parents: { entries: () => store.session("default"), sweep: (live) => void store.sweep("default", live) },
  });
  const poll = (): Promise<void> => engine["poll"]();
  const rows = () => {
    const now = engine.current();
    return new Map([...now.agents, ...now.shellPanes].map((v) => [v.paneId, v]));
  };
  return { store, engine, poll, rows, polls: () => snapshots };
}

describe("StateEngine: a person's choice", () => {
  test("a poll puts the entry on the claim and the resolver draws it as person, never quiet", async () => {
    const r = rig({ list: [pane({ paneId: "p1" }), pane({ paneId: "p2" })] });
    await r.store.set("default", "p2", { parent: "p1" });
    await r.poll();
    const child = r.rows().get("p2");
    expect(child?.relationClaim).toEqual({ person: { parent: "p1" }, ageMs: 0 });
    expect(child?.relation).toEqual({ parent: { paneId: "p1" }, source: "person" });
    expect(child?.quietWhenDone).toBeUndefined();
    // A pane with no entry carries no claim at all, as before.
    expect(r.rows().get("p1")?.relationClaim).toBeUndefined();
  });

  test("a choice set between two polls is drawn at once with no multiplexer call; listeners hear it once", async () => {
    const r = rig({ list: [pane({ paneId: "p1" }), pane({ paneId: "p2", tree: { id: "k", parent: "nobody" } })] });
    await r.poll();
    const before = r.polls();
    let heard = 0;
    r.engine.onUpdate(() => {
      heard += 1;
    });
    await r.store.set("default", "p2", { parent: "p1" });
    r.engine.applyRelationsNow();
    expect(r.rows().get("p2")?.relation).toEqual({ parent: { paneId: "p1" }, source: "person" });
    expect(r.rows().get("p2")?.relationClaim).toEqual({ tag: { id: "k", parent: "nobody" }, person: { parent: "p1" }, ageMs: 0 });
    expect(heard).toBe(1);
    // The same again changes nothing and tells nobody.
    r.engine.applyRelationsNow();
    expect(heard).toBe(1);
    // Dropped: the claim keeps its tag, and the row is a root again.
    await r.store.set("default", "p2", null);
    r.engine.applyRelationsNow();
    expect(r.rows().get("p2")?.relation).toBeUndefined();
    expect(r.rows().get("p2")?.relationClaim).toEqual({ tag: { id: "k", parent: "nobody" }, ageMs: 0 });
    expect(r.polls()).toBe(before);
  });

  test("before the first poll it does nothing", () => {
    const r = rig({ list: [pane({ paneId: "p1" })] });
    r.engine.applyRelationsNow();
    expect(r.engine.current().agents).toEqual([]);
  });

  test("a gone child's entry goes after a poll the multiplexer answered, never after a failed one; a gone parent's stays", async () => {
    const list = { list: [pane({ paneId: "p1" }), pane({ paneId: "p2" }), pane({ paneId: "p3" })], fail: true };
    const r = rig(list);
    await r.store.set("default", "p2", { parent: "p1" });
    await r.store.set("default", "p3", { parent: "p1" });
    // A start whose first poll fails drops nothing.
    await r.poll();
    expect(r.store.get("default", "p2")).toEqual({ parent: "p1" });
    list.fail = false;
    list.list = [pane({ paneId: "p3" })];
    await r.poll();
    await Promise.resolve();
    // p2 is gone: its entry goes. p1 (the parent of p3) is gone: p3's entry stays and joins nothing.
    expect(r.store.get("default", "p2")).toBeUndefined();
    expect(r.store.get("default", "p3")).toEqual({ parent: "p1" });
    expect(r.rows().get("p3")?.relation).toBeUndefined();
  });

  test("withPerson keeps the object when nothing changes and drops a claim that held only the person", () => {
    const claim = { ageMs: 3, tag: { id: "a" } };
    expect(withPerson(claim, undefined)).toBe(claim);
    expect(withPerson(undefined, undefined)).toBeUndefined();
    const placed = withPerson(claim, { root: true });
    expect(placed).toEqual({ ageMs: 3, tag: { id: "a" }, person: { root: true } });
    expect(withPerson(placed, { root: true })).toBe(placed);
    expect(withPerson({ ageMs: 1, person: { parent: "x" } }, undefined)).toBeUndefined();
    expect(withPerson(placed, undefined)).toEqual({ ageMs: 3, tag: { id: "a" } });
  });
});
