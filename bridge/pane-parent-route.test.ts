import { describe, expect, test } from "bun:test";

import type { JsonValue } from "./json.ts";
import { PaneParentStore } from "./pane-parent-store.ts";
import { ParentLane, parseParentBody, setParent, type ParentDeps, type ParentRequest, type ParentResult, type ParentRows } from "./pane-parent-route.ts";
import type { AgentView, PaneRelation, RelationClaim } from "./types.ts";

// `POST /api/pane/<id>/parent` (ADR 0205), the route's own rules over a session's rows: each outcome, each refusal in
// its order, `null` as a root or as no entry, and the receipt that carries the row's relation after the write. The
// front door, the gate and the replay are pane-parent-server.test.ts.

function view(paneId: string, over: { workspaceId?: string; relationClaim?: RelationClaim; relation?: PaneRelation; unpaned?: true } = {}): AgentView {
  // SAFETY: a test row with the fields the route reads; the rest of an AgentView is not consulted.
  return { paneId, tabId: "t1", workspaceId: "w1", workspaceNumber: 1, ...over } as AgentView;
}

function request(parent: string | null, requestId = "req-000001"): ParentRequest {
  return { requestId, parent };
}

interface Rig {
  readonly deps: ParentDeps;
  readonly store: PaneParentStore;
  readonly calls: string[];
  readonly audits: JsonValue[];
  rows: ParentRows;
}

function rig(agents: AgentView[], shellPanes: AgentView[] = [], elsewhere: readonly string[] = []): Rig {
  const store = new PaneParentStore({ read: async () => undefined, write: async () => undefined });
  const calls: string[] = [];
  const audits: JsonValue[] = [];
  const state: Rig = {
    store,
    calls,
    audits,
    rows: { agents, shellPanes },
    deps: {
      session: "default",
      rows: () => state.rows,
      elsewhere: (id) => elsewhere.includes(id),
      store,
      lane: new ParentLane(),
      applyNow: () => {
        calls.push("apply");
        // As the engine does: the store's entry becomes the row's relation at once.
        const entries = store.session("default");
        const judge = (row: AgentView): AgentView => {
          const entry = entries?.get(row.paneId);
          const { relation: _old, ...rest } = row;
          return entry !== undefined && "parent" in entry ? { ...rest, relation: { parent: { paneId: entry.parent }, source: "person" } } : rest;
        };
        state.rows = { agents: state.rows.agents.map(judge), shellPanes: state.rows.shellPanes.map(judge) };
      },
      poke: () => calls.push("poke"),
      audit: (detail) => audits.push({ ...detail }),
    },
  };
  return state;
}

function codeOf(result: ParentResult): string {
  return result.body.ok ? `${result.body.receipt.outcome}/${result.body.receipt.stored}` : `${String(result.status)} ${result.body.code}`;
}

describe("the body", () => {
  test("takes a request id and a pane id or null, and nothing else", () => {
    expect(parseParentBody({ requestId: "req-000001", parent: "w1:p2" })).toEqual({ requestId: "req-000001", parent: "w1:p2" });
    expect(parseParentBody({ requestId: "req-000001", parent: null })).toEqual({ requestId: "req-000001", parent: null });
    // SAFETY: every entry is a JSON literal or undefined, the shapes the parser takes.
    for (const bad of [undefined, "x", [], {}, { requestId: "req-000001" }, { parent: "p1" }, { requestId: "short", parent: "p1" }, { requestId: "req-000001", parent: "" }, { requestId: "req-000001", parent: 3 }, { requestId: "req-000001", parent: "p\n1" }, { requestId: "req-000001", parent: "p".repeat(257) }] as JsonValue[]) {
      const parsed = parseParentBody(bad);
      expect({ bad, code: "body" in parsed && !parsed.body.ok ? parsed.body.code : "accepted" }).toEqual({ bad, code: "relation.bad_body" });
    }
  });
});

describe("each outcome", () => {
  test("set: under a pane of the same space; the engine judges it before the receipt, which carries the relation", async () => {
    const r = rig([view("p1"), view("p2")]);
    const result = await setParent("p2", request("p1"), r.deps);
    expect(result).toEqual({ status: 200, body: { ok: true, receipt: { requestId: "req-000001", outcome: "set", stored: "under", relation: { parent: { paneId: "p1" }, source: "person" } } } });
    expect(r.store.get("default", "p2")).toEqual({ parent: "p1" });
    expect(r.calls).toEqual(["apply", "poke"]);
    expect(r.audits).toEqual([{ paneId: "p2", parent: "p1", outcome: "set", stored: "under" }]);
  });

  test("the receipt carries the parent and the source only, never a tag's role", async () => {
    const r = rig([view("p1"), view("p2", { relationClaim: { ageMs: 0, tag: { id: "k", role: "a-private-word" } } })]);
    const applyNow = (): void => {
      r.rows = { agents: r.rows.agents.map((row) => (row.paneId === "p2" ? { ...row, relation: { parent: { paneId: "p1" }, source: "person", role: "a-private-word" } } : row)), shellPanes: [] };
    };
    const out = await setParent("p2", request("p1"), { ...r.deps, applyNow });
    expect(out.body).toEqual({ ok: true, receipt: { requestId: "req-000001", outcome: "set", stored: "under", relation: { parent: { paneId: "p1" }, source: "person" } } });
    expect(JSON.stringify(out.body)).not.toContain("a-private-word");
  });

  test("unchanged: the same choice again writes nothing, tells nobody and writes no audit line", async () => {
    const r = rig([view("p1"), view("p2")]);
    await setParent("p2", request("p1"), r.deps);
    const again = await setParent("p2", request("p1", "req-000002"), r.deps);
    expect(codeOf(again)).toBe("unchanged/under");
    expect(r.calls).toEqual(["apply", "poke"]);
    expect(r.audits.length).toBe(1);
  });

  test("null with no tag parent drops the entry: cleared, stored none, no relation", async () => {
    const r = rig([view("p1"), view("p2")]);
    await setParent("p2", request("p1"), r.deps);
    const out = await setParent("p2", request(null, "req-000002"), r.deps);
    expect(out).toEqual({ status: 200, body: { ok: true, receipt: { requestId: "req-000002", outcome: "cleared", stored: "none" } } });
    expect(r.store.get("default", "p2")).toBeUndefined();
    // Nothing stored and nothing asked for: unchanged.
    expect(codeOf(await setParent("p2", request(null, "req-000003"), r.deps))).toBe("unchanged/none");
  });

  test("null on a pane a tag would nest stores root: set, stored root", async () => {
    const r = rig([view("p3", { relationClaim: { ageMs: 0, tag: { id: "lead" } } }), view("p2", { relationClaim: { ageMs: 0, tag: { id: "w", parent: "lead" } } })]);
    expect(codeOf(await setParent("p2", request(null), r.deps))).toBe("set/root");
    expect(r.store.get("default", "p2")).toEqual({ root: true });
    expect(codeOf(await setParent("p2", request(null, "req-000002"), r.deps))).toBe("unchanged/root");
    // From root to a parent, and back.
    expect(codeOf(await setParent("p2", request("p3", "req-000003"), r.deps))).toBe("set/under");
    expect(codeOf(await setParent("p2", request(null, "req-000004"), r.deps))).toBe("set/root");
  });

  test("a shell pane may be placed and may be a parent, as a move may name it", async () => {
    const r = rig([view("p2")], [view("sh1")]);
    expect(codeOf(await setParent("p2", request("sh1"), r.deps))).toBe("set/under");
    expect(codeOf(await setParent("sh1", request(null), r.deps))).toBe("unchanged/none");
  });
});

describe("each refusal, and nothing written", () => {
  async function refused(r: Rig, paneId: string, parent: string | null): Promise<string> {
    const out = await setParent(paneId, request(parent), r.deps);
    expect(r.calls).toEqual([]);
    expect(r.audits).toEqual([]);
    return codeOf(out);
  }

  test("an unknown row is 404", async () => {
    expect(await refused(rig([view("p1")]), "gone", "p1")).toBe("404 relation.unknown_row");
  });

  test("a row the multiplexer recorded, or keeps in its parent's tab, is 409 recorded, for a parent and for null", async () => {
    const mux = rig([view("t1"), view("t2", { relationClaim: { ageMs: 0, muxParent: "t1" } }), view("t3")]);
    expect(await refused(mux, "t2", "t3")).toBe("409 relation.recorded");
    expect(await refused(mux, "t2", null)).toBe("409 relation.recorded");
    expect(await refused(rig([view("t1"), view("t4", { unpaned: true })]), "t4", "t1")).toBe("409 relation.recorded");
  });

  test("the pane itself is 409 self", async () => {
    expect(await refused(rig([view("p1")]), "p1", "p1")).toBe("409 relation.self");
  });

  test("a parent that is in no session here is 404 unknown_parent; in another session of this machine, 409 other_space", async () => {
    expect(await refused(rig([view("p1")]), "p1", "nope")).toBe("404 relation.unknown_parent");
    expect(await refused(rig([view("p1")], [], ["there"]), "p1", "there")).toBe("409 relation.other_space");
  });

  test("a parent in another space is 409 other_space", async () => {
    expect(await refused(rig([view("p1", { workspaceId: "w2" }), view("p2")]), "p2", "p1")).toBe("409 relation.other_space");
  });

  test("a parent that stands under the pane, by the resolved tree of any source, is 409 cycle", async () => {
    const r = rig([
      view("a"),
      view("b", { relation: { parent: { paneId: "a" }, source: "tag" } }),
      view("c", { relation: { parent: { paneId: "b" }, source: "mux" } }),
    ]);
    expect(await refused(r, "a", "c")).toBe("409 relation.cycle");
    expect(await refused(r, "a", "b")).toBe("409 relation.cycle");
  });

  test("a parent whose chain leaves the session is no cycle", async () => {
    const r = rig([view("a"), view("b", { relation: { parent: { paneId: "a", host: "laptop", session: "s" }, source: "tag" } })]);
    expect(codeOf(await setParent("a", request("b"), r.deps))).toBe("set/under");
  });
});

describe("one at a time", () => {
  test("two choices in a row each read what the one before left", async () => {
    const r = rig([view("a"), view("b")]);
    const [first, second] = await Promise.all([setParent("b", request("a"), r.deps), setParent("a", request("b", "req-000002"), r.deps)]);
    expect(codeOf(first)).toBe("set/under");
    // After the first, `b` stands under `a`, so `a` under `b` is a loop.
    expect(codeOf(second)).toBe("409 relation.cycle");
  });
});

// A store failure is not a bad request (counsel, 2026-12-04): the body was right, so the answer is
// `relation.unavailable`, and a throw anywhere in the write ends as that refusal, never as a rejection.
describe("a failure on this machine is relation.unavailable", () => {
  test("a store that keeps no such key (set answers false): 404 unavailable, no audit line, nobody told", async () => {
    const r = rig([view("p1"), view("p2")]);
    const store: ParentDeps["store"] = { get: (session, paneId) => r.store.get(session, paneId), set: () => Promise.resolve(false) };
    const result = await setParent("p2", request("p1"), { ...r.deps, store });
    expect(result).toEqual({ status: 404, body: { ok: false, code: "relation.unavailable", error: "this machine cannot keep a session under another one" } });
    expect(r.calls).toEqual([]);
    expect(r.audits).toEqual([]);
  });

  for (const [what, broken] of [
    ["the rows read throws", (deps: ParentDeps): ParentDeps => ({ ...deps, rows: () => { throw new Error("rows gone"); } })],
    ["the store's set throws", (deps: ParentDeps): ParentDeps => ({ ...deps, store: { get: deps.store.get.bind(deps.store), set: () => Promise.reject(new Error("disk")) } })],
    ["the store's get throws", (deps: ParentDeps): ParentDeps => ({ ...deps, store: { get: () => { throw new Error("memory"); }, set: deps.store.set.bind(deps.store) } })],
    ["the apply throws", (deps: ParentDeps): ParentDeps => ({ ...deps, applyNow: () => { throw new Error("engine"); } })],
  ] as const) {
    test(`${what}: 404 unavailable, and the lane takes the next write`, async () => {
      const r = rig([view("p1"), view("p2"), view("p3")]);
      const result = await setParent("p2", request("p1"), broken(r.deps));
      expect(codeOf(result)).toBe("404 relation.unavailable");
      // The lane is not wedged: the next write, with the deps whole, goes through.
      expect(codeOf(await setParent("p3", request("p1", "req-000002"), r.deps))).toBe("set/under");
    });
  }
});
