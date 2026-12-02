import { describe, expect, test } from "bun:test";

import { maskTerminalTitle } from "./answer-mask.ts";
import { memberPaneRelation, memberRelationClaim, PANE_RELATION_VERSION, resolveRelations, withoutRelationClaims, type RelationRow } from "./pane-relation.ts";
import type { RelationClaim } from "./types.ts";

type Row = RelationRow & { readonly label?: string };
type Body = { agents: Row[]; shellPanes: Row[] };

function row(paneId: string, claim?: Partial<RelationClaim>, where: { host?: string; session?: string } = {}): Row {
  return claim === undefined ? { paneId, ...where } : { paneId, ...where, relationClaim: { ageMs: 0, ...claim } };
}

function resolved(rows: readonly Row[]): Map<string, Row> {
  const [out] = resolveRelations([rows]);
  return new Map((out ?? []).map((r) => [`${r.host ?? ""}/${r.session ?? ""}/${r.paneId}`, r]));
}

describe("resolveRelations (ADR 0204)", () => {
  test("a tag names its parent by id; the parent is a row of the same answer", () => {
    const out = resolved([row("p1", { tag: { id: "lead" } }), row("p2", { tag: { id: "w1", parent: "lead", role: "worker" } })]);
    expect(out.get("//p2")?.relation).toEqual({ parent: { paneId: "p1" }, source: "tag", role: "worker" });
    expect(out.get("//p2")?.quietWhenDone).toBeUndefined();
    expect(out.get("//p1")?.relation).toBeUndefined();
  });

  test("a mux parent joins only within its own host and session, and is quiet when done", () => {
    const out = resolved([
      row("t1", undefined, { host: "a" }),
      row("t2", { muxParent: "t1" }, { host: "a" }),
      row("t1", undefined, { host: "b" }),
      row("t3", { muxParent: "t9" }, { host: "b" }),
    ]);
    expect(out.get("a//t2")?.relation).toEqual({ parent: { paneId: "t1" }, source: "mux" });
    expect(out.get("a//t2")?.quietWhenDone).toBe(true);
    expect(out.get("b//t3")?.relation).toBeUndefined();
  });

  test("a tag crosses machines and names the parent's host only when it differs", () => {
    const out = resolved([row("p1", { tag: { id: "lead" } }, { host: "a" }), row("p1", { tag: { id: "w", parent: "lead" } }, { host: "b" })]);
    expect(out.get("b//p1")?.relation).toEqual({ parent: { paneId: "p1", host: "a" }, source: "tag" });
  });

  test("a parent on another machine names its session always: its own, else the one its machine's rows live in", () => {
    const rows = [row("p1", { tag: { id: "lead" } }, { host: "a" }), row("p1", { tag: { id: "w", parent: "lead" } }, { host: "b", session: "main" })];
    const [named] = resolveRelations([rows], { sessionOf: (r) => (r.host === "a" ? "main" : undefined) });
    // The same session name as the child's, and still named: the child's session names nothing on `a`.
    expect(named?.[1]?.relation?.parent).toEqual({ paneId: "p1", host: "a", session: "main" });
    const tagged = [row("p1", { tag: { id: "lead" } }, { host: "a", session: "s1" }), row("p1", { tag: { id: "w", parent: "lead" } }, { host: "b", session: "s1" })];
    expect(resolveRelations([tagged])[0]?.[1]?.relation?.parent).toEqual({ paneId: "p1", host: "a", session: "s1" });
  });

  test("a mux parent wins over the row's tag parent, and a tag never matches a mux pane id", () => {
    const out = resolved([
      row("t1"),
      row("t5", { tag: { id: "other" } }),
      row("t2", { muxParent: "t1", tag: { id: "kid", parent: "other", role: "w" } }),
      // `t1` is a mux pane id, never a tag id: no edge.
      row("t3", { tag: { id: "x", parent: "t1" } }),
    ]);
    expect(out.get("//t2")?.relation).toEqual({ parent: { paneId: "t1" }, source: "mux", role: "w" });
    expect(out.get("//t3")?.relation).toBeUndefined();
  });

  test("a duplicate tag id goes to the older pane, then to the smaller row id", () => {
    const older = resolved([
      row("p1", { tag: { id: "dup" }, ageMs: 10 }),
      row("p2", { tag: { id: "dup" }, ageMs: 90 }),
      row("p3", { tag: { id: "kid", parent: "dup" } }),
    ]);
    expect(older.get("//p3")?.relation?.parent).toEqual({ paneId: "p2" });
    const tied = resolved([
      row("p9", { tag: { id: "dup" }, ageMs: 5 }),
      row("p1", { tag: { id: "dup" }, ageMs: 5 }),
      row("p3", { tag: { id: "kid", parent: "dup" } }),
    ]);
    expect(tied.get("//p3")?.relation?.parent).toEqual({ paneId: "p1" });
  });

  test("a cycle is cut at the edge that points to the youngest pane, whatever the place order", () => {
    const rows = [
      row("a", { tag: { id: "A", parent: "C" }, ageMs: 300 }),
      row("b", { tag: { id: "B", parent: "A" }, ageMs: 200 }),
      row("c", { tag: { id: "C", parent: "B" }, ageMs: 100 }),
    ];
    for (const order of [rows, rows.toReversed(), [...rows.slice(1), ...rows.slice(0, 1)]]) {
      const out = resolved(order);
      // `c` is the youngest; the edge that points to it (a -> c) goes, so `a` is the root.
      expect(out.get("//a")?.relation).toBeUndefined();
      expect(out.get("//b")?.relation?.parent).toEqual({ paneId: "a" });
      expect(out.get("//c")?.relation?.parent).toEqual({ paneId: "b" });
    }
  });

  test("a self link is no edge", () => {
    expect(resolved([row("t1", { muxParent: "t1" })]).get("//t1")?.relation).toBeUndefined();
  });

  test("an old resolution is dropped when the claim no longer supports it, and a plain row stays the same object", () => {
    const plain = row("p0");
    const stale: Row = { paneId: "p1", relation: { parent: { paneId: "gone" }, source: "mux" }, quietWhenDone: true };
    const [out] = resolveRelations([[plain, stale]]);
    expect(out?.[0]).toBe(plain);
    expect(out?.[1]).toEqual({ paneId: "p1" });
  });

  test("agents and shell panes resolve together and keep their lists", () => {
    const [agents, shells] = resolveRelations<Row>([[row("p2", { tag: { id: "k", parent: "sh" } })], [row("p1", { tag: { id: "sh" } })]]);
    expect(agents?.[0]?.relation?.parent).toEqual({ paneId: "p1" });
    expect(shells?.length).toBe(1);
  });
});

describe("a member's claim, read again on the lead", () => {
  test("keeps a valid tag, a short mux parent and a finite age", () => {
    expect(memberRelationClaim({ tag: { id: "a1", parent: "b2", role: "worker" }, muxParent: "t1", ageMs: 1234.7 })).toEqual({
      tag: { id: "a1", parent: "b2", role: "worker" },
      muxParent: "t1",
      ageMs: 1234,
    });
  });

  test("drops what is not a claim", () => {
    expect(memberRelationClaim(undefined)).toBeUndefined();
    expect(memberRelationClaim("x")).toBeUndefined();
    expect(memberRelationClaim({ ageMs: 5 })).toBeUndefined();
    expect(memberRelationClaim({ tag: { id: "a b" } })).toBeUndefined();
    expect(memberRelationClaim({ muxParent: "t\u00071" })).toBeUndefined();
    expect(memberRelationClaim({ muxParent: "t".repeat(200) })).toBeUndefined();
    expect(memberRelationClaim({ tag: { id: "ok", role: "line\nbreak" }, ageMs: -1 })).toEqual({ tag: { id: "ok" }, ageMs: 0 });
  });
});

describe("what leaves for a client", () => {
  test("the raw claim is stripped; the resolved relation stays", () => {
    const body: Body = { agents: [{ paneId: "p1", relationClaim: { ageMs: 1, tag: { id: "x" } }, relation: { parent: { paneId: "p0" }, source: "tag" } }], shellPanes: [] };
    const kept: Row = { paneId: "p1", relation: { parent: { paneId: "p0" }, source: "tag" } };
    expect(withoutRelationClaims(body).agents[0]).toEqual(kept);
    const none: Body = { agents: [{ paneId: "p1" }], shellPanes: [] };
    expect(withoutRelationClaims(none)).toBe(none);
  });

  test("the role takes the title's mask in the relation and in the claim", () => {
    const secret = "sk-ant-api03-" + "a".repeat(40);
    const masked = maskTerminalTitle({
      relation: { parent: { paneId: "p0" }, source: "tag" as const, role: secret },
      relationClaim: { ageMs: 0, tag: { id: "x", role: secret } },
    });
    expect(masked.relation?.role).not.toBe(secret);
    expect(masked.relationClaim?.tag?.role).not.toBe(secret);
  });

  test("a member's capability number is capped at this build's", () => {
    expect(memberPaneRelation(null)).toBeUndefined();
    expect(memberPaneRelation(7)).toBe(PANE_RELATION_VERSION);
  });
});
