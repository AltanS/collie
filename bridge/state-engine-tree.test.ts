import { describe, expect, test } from "bun:test";

import type { MuxAdapter, MuxPane } from "./mux/types.ts";
import { StateEngine } from "./state-engine.ts";

describe("StateEngine: a pane's place in a tree of agents", () => {
  function pane(fields: Partial<MuxPane>): MuxPane {
    return {
      paneId: "w1:p1",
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

  async function viewsOf(panes: readonly MuxPane[]) {
    const stub: Partial<MuxAdapter> = {
      reachable: () => Promise.resolve(true),
      snapshot: () => Promise.resolve({ panes, spaces: [], tabs: [] }),
    };
    // SAFETY: a poll of panes that name no Claude session reaches `snapshot()` and `reachable()` and
    // nothing else, and the stub has both.
    const engine = new StateEngine(stub as MuxAdapter, 1500);
    await engine["poll"]();
    const now = engine.current();
    return [...now.agents, ...now.shellPanes];
  }

  test("a tag claim rides as the raw claim, and a parent in the same answer resolves", async () => {
    const views = await viewsOf([
      pane({ paneId: "w1:p1", tree: { id: "b2", role: "lead" } }),
      pane({ paneId: "w1:p2", tree: { id: "a1", parent: "b2", role: "worker" } }),
    ]);
    const child = views.find((v) => v.paneId === "w1:p2");
    expect(child?.relationClaim).toEqual({ tag: { id: "a1", parent: "b2", role: "worker" }, ageMs: 0 });
    expect(child?.relation).toEqual({ parent: { paneId: "w1:p1" }, source: "tag", role: "worker" });
    // A tag never silences a push.
    expect(child?.quietWhenDone).toBeUndefined();
    expect(views.find((v) => v.paneId === "w1:p1")?.relation).toBeUndefined();
  });

  test("a parent the multiplexer recorded resolves as mux, quiet when done", async () => {
    const views = await viewsOf([pane({ paneId: "t1" }), pane({ paneId: "t2", muxParent: "t1", unpaned: true })]);
    const child = views.find((v) => v.paneId === "t2");
    expect(child?.relation).toEqual({ parent: { paneId: "t1" }, source: "mux" });
    expect(child?.quietWhenDone).toBe(true);
    expect(child?.unpaned).toBe(true);
  });

  test("a parent that is not in the answer leaves a root", async () => {
    const [view] = await viewsOf([pane({ tree: { id: "a1", parent: "gone" } })]);
    expect(view?.relationClaim?.tag).toEqual({ id: "a1", parent: "gone" });
    expect("relation" in view!).toBe(false);
  });

  test("a pane in no tree gains no key", async () => {
    const [view] = await viewsOf([pane({})]);
    expect(view).toBeDefined();
    expect("relationClaim" in view!).toBe(false);
    expect("relation" in view!).toBe(false);
  });
});
