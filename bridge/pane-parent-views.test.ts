import { describe, expect, test } from "bun:test";

import { maskTerminalTitle } from "./answer-mask.ts";
import { asJsonObject } from "../web/src/lib/json.ts";
import { parseJson } from "./claude-commands.ts";
import { localSnapshotView } from "./local-key.ts";
import { resolveRelations, withoutRelationClaims, type RelationRow } from "./pane-relation.ts";
import type { PaneRelation, RelationClaim } from "./types.ts";

// What a person's choice (ADR 0205) looks like in each view: every view that gets `relation` today gets
// `source: "person"`; the `see` level and the local door's view get the parent and the source and nothing else,
// exactly as for a tag; the raw claim, the person's entry with it, never leaves for a client; and the role a
// program wrote takes the title's mask under COLLIE_REDACT.

type Row = RelationRow & { readonly status?: string };

const SECRET = "sk-ant-api03-" + "a".repeat(40);

function answer() {
  const parent: Row = { paneId: "p1", workspaceId: "w1", status: "working" };
  const child: Row = {
    paneId: "p2",
    workspaceId: "w1",
    status: "done",
    relationClaim: { ageMs: 0, person: { parent: "p1" }, tag: { id: "kid", parent: "elsewhere", role: SECRET } },
  };
  const [agents] = resolveRelations([[parent, child]]);
  return { agents: agents ?? [], shellPanes: [] };
}

describe("the views of a person's relation", () => {
  test("the full answer carries source person and the role, and no raw claim", () => {
    const body = withoutRelationClaims(answer());
    const child = body.agents[1];
    expect(child?.relation).toEqual({ parent: { paneId: "p1" }, source: "person", role: SECRET });
    expect(child?.quietWhenDone).toBeUndefined();
    expect(body.agents.some((row) => row.relationClaim !== undefined)).toBe(false);
    expect(JSON.stringify(body)).not.toContain("\"person\":{");
  });

  test("the local view (the `see` level and the local door) keeps the parent and the source, never the role or the claim", () => {
    const body = answer();
    const wire = asJsonObject(parseJson(JSON.stringify(body)));
    if (wire === undefined) throw new Error("the answer is not an object");
    const view = localSnapshotView(wire);
    const text = JSON.stringify(view);
    expect(text).toContain("\"source\":\"person\"");
    expect(text).not.toContain(SECRET);
    expect(text).not.toContain("relationClaim");
    expect(text).not.toContain("\"person\":{");
  });

  test("under COLLIE_REDACT the role takes the title's mask, in the relation and in the claim", () => {
    const relation: PaneRelation = { parent: { paneId: "p1" }, source: "person", role: SECRET };
    const relationClaim: RelationClaim = { ageMs: 0, person: { parent: "p1" }, tag: { id: "kid", role: SECRET } };
    const masked = maskTerminalTitle({ relation, relationClaim });
    expect(masked.relation?.role).not.toBe(SECRET);
    expect(masked.relation?.source).toBe("person");
    expect(masked.relationClaim?.tag?.role).not.toBe(SECRET);
    // The person's entry is a pane id, no text: it rides unchanged.
    expect(masked.relationClaim?.person).toEqual({ parent: "p1" });
  });
});
