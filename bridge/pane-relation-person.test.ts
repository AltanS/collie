import { describe, expect, test } from "bun:test";

import type { JsonValue } from "./json.ts";
import { asJsonNumber, asJsonObject, asJsonString } from "../web/src/lib/json.ts";
import { memberPaneTree } from "./mux/pane-tree.ts";
import { leadReadsRelations, memberPaneRelation, memberPersonClaim, memberRelationClaim, PANE_RELATION_PERSON, paneRelationServed, resolveRelations, withoutRelationFields, type RelationRow } from "./pane-relation.ts";
import type { RelationClaim } from "./types.ts";

// A person's choice as a third source (ADR 0205): the precedence mux > person > tag, a `root` over a tag, a parent
// only in the same space, no tag fallback while the person's parent is gone, the mixed cycle rule, the claim read
// again on the lead, and the skew both ways.

type Row = RelationRow;

function row(paneId: string, claim?: Partial<RelationClaim>, where: { host?: string; session?: string; workspaceId?: string } = {}): Row {
  const placed = { paneId, workspaceId: "w1", ...where };
  return claim === undefined ? placed : { ...placed, relationClaim: { ageMs: 0, ...claim } };
}

function resolved(rows: readonly Row[]): Map<string, Row> {
  const [out] = resolveRelations([rows]);
  return new Map((out ?? []).map((r) => [`${r.host ?? ""}/${r.session ?? ""}/${r.paneId}`, r]));
}

describe("the precedence per child: mux, then person, then tag", () => {
  test("a person's parent joins a row of the same space, and is never quiet when done", () => {
    const out = resolved([row("p1"), row("p2", { person: { parent: "p1" } })]);
    expect(out.get("//p2")?.relation).toEqual({ parent: { paneId: "p1" }, source: "person" });
    expect(out.get("//p2")?.quietWhenDone).toBeUndefined();
  });

  test("mux over person: the multiplexer's record stands, quiet when done", () => {
    const out = resolved([row("t1"), row("t3"), row("t2", { muxParent: "t1", person: { parent: "t3" } })]);
    expect(out.get("//t2")?.relation).toEqual({ parent: { paneId: "t1" }, source: "mux" });
    expect(out.get("//t2")?.quietWhenDone).toBe(true);
  });

  test("a claimed mux parent that is not in the answer still decides: no person edge, no tag edge", () => {
    const out = resolved([row("t3", { tag: { id: "T3" } }), row("t2", { muxParent: "gone", person: { parent: "t3" }, tag: { id: "k", parent: "T3" } })]);
    expect(out.get("//t2")?.relation).toBeUndefined();
  });

  test("person over tag: the person's parent wins and the role still rides", () => {
    const out = resolved([row("p1"), row("p3", { tag: { id: "lead" } }), row("p2", { person: { parent: "p1" }, tag: { id: "w", parent: "lead", role: "worker" } })]);
    expect(out.get("//p2")?.relation).toEqual({ parent: { paneId: "p1" }, source: "person", role: "worker" });
  });

  test("root over tag: the row is a root whatever its tag says", () => {
    const out = resolved([row("p3", { tag: { id: "lead" } }), row("p2", { person: { root: true }, tag: { id: "w", parent: "lead" } })]);
    expect(out.get("//p2")?.relation).toBeUndefined();
    expect(out.get("//p2")?.quietWhenDone).toBeUndefined();
  });

  test("tag alone, as before", () => {
    const out = resolved([row("p3", { tag: { id: "lead" } }), row("p2", { tag: { id: "w", parent: "lead" } })]);
    expect(out.get("//p2")?.relation).toEqual({ parent: { paneId: "p3" }, source: "tag" });
  });

  test("a person's parent in another space is no edge, and the tag is no fallback", () => {
    const out = resolved([row("p1", undefined, { workspaceId: "w2" }), row("p3", { tag: { id: "lead" } }), row("p2", { person: { parent: "p1" }, tag: { id: "w", parent: "lead" } })]);
    expect(out.get("//p2")?.relation).toBeUndefined();
  });

  test("a person's parent that is gone is no edge, and the tag is no fallback: the row is a root until it is back", () => {
    const out = resolved([row("p3", { tag: { id: "lead" } }), row("p2", { person: { parent: "gone" }, tag: { id: "w", parent: "lead" } })]);
    expect(out.get("//p2")?.relation).toBeUndefined();
    const back = resolved([row("gone"), row("p2", { person: { parent: "gone" } })]);
    expect(back.get("//p2")?.relation).toEqual({ parent: { paneId: "gone" }, source: "person" });
  });

  test("a person's parent joins only within its own host and session", () => {
    const out = resolved([
      row("p1", undefined, { host: "a", session: "s" }),
      row("p2", { person: { parent: "p1" } }, { host: "b", session: "s" }),
      row("p4", { person: { parent: "p1" } }, { host: "a", session: "t" }),
      row("p5", { person: { parent: "p1" } }, { host: "a", session: "s" }),
    ]);
    expect(out.get("b/s/p2")?.relation).toBeUndefined();
    expect(out.get("a/t/p4")?.relation).toBeUndefined();
    expect(out.get("a/s/p5")?.relation).toEqual({ parent: { paneId: "p1" }, source: "person" });
  });

  test("a person's self link is no edge; a row with no space joins nothing", () => {
    expect(resolved([row("p1", { person: { parent: "p1" } })]).get("//p1")?.relation).toBeUndefined();
    const spaceless: Row = { paneId: "p2", relationClaim: { ageMs: 0, person: { parent: "p1" } } };
    expect(resolved([{ paneId: "p1" }, spaceless]).get("//p2")?.relation).toBeUndefined();
  });
});

describe("a cycle that holds a mux edge is cut at a person or tag edge", () => {
  test("mux and person: the person edge goes, also when it does not point to the youngest pane", () => {
    // a -> b is mux, b -> a is person, and `b` is the youngest: the old rule alone would cut a's mux edge.
    const rows = [row("a", { muxParent: "b", ageMs: 300 }), row("b", { person: { parent: "a" }, ageMs: 100 })];
    for (const order of [rows, rows.toReversed()]) {
      const out = resolved(order);
      expect(out.get("//a")?.relation).toEqual({ parent: { paneId: "b" }, source: "mux" });
      expect(out.get("//b")?.relation).toBeUndefined();
    }
  });

  test("mux and tag: the tag edge goes", () => {
    const rows = [row("a", { muxParent: "b", tag: { id: "A" }, ageMs: 300 }), row("b", { tag: { id: "B", parent: "A" }, ageMs: 100 })];
    const out = resolved(rows);
    expect(out.get("//a")?.relation?.source).toBe("mux");
    expect(out.get("//b")?.relation).toBeUndefined();
  });

  test("mux, person and tag in one cycle: the youngest rule picks among the person and tag edges", () => {
    // a -mux-> b -person-> c -tag-> a. Ages: a 300, b 200, c 100.
    const rows = [
      row("a", { muxParent: "b", tag: { id: "A" }, ageMs: 300 }),
      row("b", { person: { parent: "c" }, ageMs: 200 }),
      row("c", { tag: { id: "C", parent: "A" }, ageMs: 100 }),
    ];
    for (const order of [rows, rows.toReversed(), [...rows.slice(1), ...rows.slice(0, 1)]]) {
      const out = resolved(order);
      // Candidates: b -> c (parent c, age 100) and c -> a (parent a, age 300). The youngest parent is c: cut b -> c.
      expect(out.get("//a")?.relation?.source).toBe("mux");
      expect(out.get("//b")?.relation).toBeUndefined();
      expect(out.get("//c")?.relation).toEqual({ parent: { paneId: "a" }, source: "tag" });
    }
  });

  test("person and tag only: the old rule, the edge that points to the youngest pane", () => {
    const rows = [row("a", { tag: { id: "A" }, person: { parent: "b" }, ageMs: 300 }), row("b", { tag: { id: "B", parent: "A" }, ageMs: 100 })];
    const out = resolved(rows);
    // b is the youngest; the edge that points to it (a -> b, person) goes.
    expect(out.get("//a")?.relation).toBeUndefined();
    expect(out.get("//b")?.relation).toEqual({ parent: { paneId: "a" }, source: "tag" });
  });

  test("mux only: the old rule still cuts one", () => {
    const out = resolved([row("a", { muxParent: "b", ageMs: 300 }), row("b", { muxParent: "a", ageMs: 100 })]);
    expect(out.get("//a")?.relation).toBeUndefined();
    expect(out.get("//b")?.relation?.source).toBe("mux");
  });
});

describe("purity", () => {
  test("a herd with no person entry keeps its objects", () => {
    const plain = row("p0");
    const tagged = row("p1", { tag: { id: "lone" } });
    const [out] = resolveRelations([[plain, tagged]]);
    expect(out?.[0]).toBe(plain);
    expect(out?.[1]).toBe(tagged);
  });
});

describe("a member's person claim, read again on the lead", () => {
  test("keeps exactly a parent pane id or root", () => {
    expect(memberPersonClaim({ parent: "w1:p2" })).toEqual({ parent: "w1:p2" });
    expect(memberPersonClaim({ root: true })).toEqual({ root: true });
  });

  test("drops every other shape alone", () => {
    // SAFETY: every entry is a JSON literal or undefined, the shapes a member's body gives.
    for (const bad of [undefined, null, "p1", [], {}, { root: false }, { root: "true" }, { parent: "" }, { parent: 3 }, { parent: "a\u0007b" }, { parent: "p".repeat(129) }, { parent: "p1", root: true }, { parent: "p1", extra: 1 }, { under: "p1" }] as JsonValue[]) {
      expect({ bad, read: memberPersonClaim(bad) }).toEqual({ bad, read: undefined });
    }
  });

  test("a claim that holds only `person` is a claim; a bad person leaves the other sources standing", () => {
    expect(memberRelationClaim({ person: { parent: "p1" }, ageMs: 5 })).toEqual({ person: { parent: "p1" }, ageMs: 5 });
    expect(memberRelationClaim({ person: { root: true } })).toEqual({ person: { root: true }, ageMs: 0 });
    expect(memberRelationClaim({ person: { parent: "p\u0000" }, tag: { id: "ok" }, ageMs: 1 })).toEqual({ tag: { id: "ok" }, ageMs: 1 });
    expect(memberRelationClaim({ person: { nope: 1 } })).toBeUndefined();
  });
});

/**
 * The lead's claim parser of the build before ADR 0205, kept verbatim here (bridge/pane-relation.ts at the 1.32
 * staging head) so the skew is proven against what an older lead runs, not against today's code.
 */
function olderLeadClaim(value: JsonValue | undefined): RelationClaim | undefined {
  const record = asJsonObject(value);
  if (record === undefined) return undefined;
  const tag = memberPaneTree(record.tag);
  const named = asJsonString(record.muxParent);
  // eslint-disable-next-line no-control-regex -- the rule IS "no control byte"
  const muxParent = named !== undefined && named !== "" && named.length <= 128 && !/[\u0000-\u001f\u007f-\u009f]/u.test(named) ? named : undefined;
  if (tag === undefined && muxParent === undefined) return undefined;
  const age = asJsonNumber(record.ageMs);
  const ageMs = age !== undefined && Number.isFinite(age) && age >= 0 ? Math.floor(age) : 0;
  let claim: RelationClaim = { ageMs };
  if (tag !== undefined) claim = { ...claim, tag };
  if (muxParent !== undefined) claim = { ...claim, muxParent };
  return claim;
}

describe("the skew, both ways", () => {
  test("a new member's claim on an older lead: `person` is dropped, a person-only claim is no claim, and the lead draws what it drew before", () => {
    expect(olderLeadClaim({ person: { parent: "p1" }, ageMs: 9 })).toBeUndefined();
    const both = olderLeadClaim({ person: { root: true }, tag: { id: "w", parent: "lead" }, ageMs: 9 });
    expect(both).toEqual({ tag: { id: "w", parent: "lead" }, ageMs: 9 });
    // What the older lead draws: the tag, as before the person's choice existed.
    const lead: Row = { paneId: "p3", workspaceId: "w1", relationClaim: { ageMs: 50, tag: { id: "lead" } } };
    if (both === undefined) throw new Error("the older lead kept no claim");
    const kid: Row = { paneId: "p2", workspaceId: "w1", relationClaim: both };
    const out = resolved([lead, kid]);
    expect(out.get("//p2")?.relation).toEqual({ parent: { paneId: "p3" }, source: "tag" });
  });

  test("an older member's claim on a new lead reads as it did: no person, the same edges", () => {
    const old = { tag: { id: "w", parent: "lead" }, muxParent: "t1", ageMs: 3 };
    expect(memberRelationClaim(old)).toEqual(olderLeadClaim(old));
    expect(memberRelationClaim({ tag: { id: "w", parent: "lead" }, ageMs: 3 })).toEqual({ tag: { id: "w", parent: "lead" }, ageMs: 3 });
  });

  test("a member still sends nothing of the contract to a lead that does not read it, `person` included", () => {
    const agents: Row[] = [{ paneId: "p2", relationClaim: { ageMs: 1, person: { parent: "p1" } } }];
    expect(leadReadsRelations(null)).toBe(false);
    const bare: Row = { paneId: "p2" };
    expect(withoutRelationFields({ agents, shellPanes: agents.slice(0, 0) }).agents[0]).toEqual(bare);
    // A lead of the 1.32 relation contract (number 1) reads claims; it drops `person` itself, by its own parser.
    expect(leadReadsRelations(new Map([["paneRelation", 1]]))).toBe(true);
  });

  test("the number: 2 where the route is served, 1 where it is not; a lead forwards the route only from 2", () => {
    expect(paneRelationServed(true)).toBe(2);
    expect(paneRelationServed(false)).toBe(1);
    expect(PANE_RELATION_PERSON).toBe(2);
    // An older member that says 1 is published as 1: its rows nest, and the app offers it no hand placing.
    expect(memberPaneRelation(1)).toBe(1);
    expect(memberPaneRelation(2)).toBe(2);
  });
});
