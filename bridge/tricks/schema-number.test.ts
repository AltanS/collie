import { describe, expect, test } from "bun:test";

import type { JsonObject } from "../../web/src/lib/json.ts";
import { KIND_NAMES, RICH_KIND_NAMES, tierOf } from "../../tree/vocabulary.ts";
import { SCHEMA_DISABLED, TRICK_PARTS_SCHEMA, projectTrickRead, trickReadAnswer, trickReadHash, type ClientTricksSource, type PartSchemaNeed, type ReadPart, type TrickReadTier } from "./read.ts";

// THE FORM OF A PART for one client: a value or a text form, by its tier, its pictures and the schema number it
// needs. One function names the need of a part ({@link PartSchemaNeed}); raising it here shows what a newer
// part does on an older client: a text form, its controls marked off for the schema.

const STAMP = "2026-12-03T10:00:00.000Z";

function session(id: string, view: JsonObject[]): JsonObject {
  return { at: "session", id, name: `Page ${id}`, actions: [{ id: "go", label: "Go", intent: "go" }], view };
}

/** One part of each shape that decides the form. */
const VALUES = {
  belt: { at: "belt", id: "belt", mark: { label: "Legs", intent: "x" } },
  status: { at: "status", id: "status", chip: { text: "3 red" } },
  base: session("base", [{ kind: "card", kids: [{ kind: "para", text: "plain" }, { kind: "button", attrs: { label: "Rerun", intent: "rerun" } }] }]),
  rich: session("rich", [{ kind: "code", text: "x = 1", attrs: { lang: "ts" } }]),
  image: session("image", [{ kind: "image", attrs: { src: "media/a.png", alt: "a" } }]),
  float: { at: "float", id: "float" },
} satisfies Record<string, JsonObject>;

function source(): ClientTricksSource {
  const parts = Object.entries(VALUES).map(([part, value], i) => ({ host: "here", trick: "legs", part, rev: 1001 + i, value, asOf: STAMP }));
  const raw = { rev: 1009, tricks: [{ id: "legs", name: "Legs", icon: "plug", on: true, state: "ok", lastRunAt: STAMP, error: null }], parts, order: ["legs"] };
  // SAFETY: the projection reads its source as JSON, by name.
  return JSON.parse(JSON.stringify(raw)) as ClientTricksSource;
}

const formOf = (part: ReadPart): "value" | "text" => {
  expect("value" in part && "text" in part).toBe(false);
  return "value" in part ? "value" : "text";
};

function forms(tier: TrickReadTier, schema: number, need?: PartSchemaNeed): Record<string, string> {
  const body = projectTrickRead(source(), { tier, schema, places: null }, need);
  return Object.fromEntries(body.parts.map((part) => [part.part, formOf(part)]));
}

describe("the tiers", () => {
  test("the fixture's kinds are what the table says", () => {
    expect(tierOf("code")).toBe("rich");
    expect(tierOf("image")).toBe("rich");
    expect((["card", "para", "button"] as const).map(tierOf)).toEqual(["base", "base", "base"]);
    expect(RICH_KIND_NAMES.every((kind) => KIND_NAMES.includes(kind))).toBe(true);
  });

  test("text: a text form for every part; base: a value only of base kinds; rich: a value; a picture: text for all", () => {
    expect(forms("text", 1)).toEqual({ belt: "text", status: "text", base: "text", rich: "text", image: "text", float: "text" });
    expect(forms("base", 1)).toEqual({ belt: "value", status: "value", base: "value", rich: "text", image: "text", float: "text" });
    expect(forms("rich", 1)).toEqual({ belt: "value", status: "value", base: "value", rich: "value", image: "text", float: "text" });
  });

  test("a picture's text form names no file and no source", () => {
    const body = projectTrickRead(source(), { tier: "rich", schema: 1, places: null });
    const image = body.parts.find((p) => p.part === "image");
    expect(JSON.stringify(image)).not.toContain("media/a.png");
    const float = body.parts.find((p) => p.part === "float");
    expect(float?.text?.lines).toEqual([]);
  });
});

describe("the schema number", () => {
  test("today every part needs the one number, and the answer names it", () => {
    expect(TRICK_PARTS_SCHEMA).toBe(1);
    expect(projectTrickRead(source(), { tier: "rich", schema: 1, places: null }).schema).toBe(1);
  });

  const raised: PartSchemaNeed = () => TRICK_PARTS_SCHEMA + 1;

  test("a part above the client's schema is a text form whatever the tier, its controls marked off", () => {
    for (const tier of ["text", "base", "rich"] as const) {
      const body = projectTrickRead(source(), { tier, schema: 1, places: null }, raised);
      for (const part of body.parts) {
        expect({ tier, part: part.part, form: formOf(part) }).toEqual({ tier, part: part.part, form: "text" });
        const targets = part.text?.targets ?? [];
        // A picture is text for its own reason, not the schema's.
        const picture = part.part === "image" || part.part === "float";
        for (const target of targets) expect({ part: part.part, disabled: target.disabled }).toEqual({ part: part.part, disabled: picture ? undefined : SCHEMA_DISABLED });
      }
      // The controls are still listed, so the client can show them as off.
      expect(body.parts.find((p) => p.part === "base")?.text?.targets.length).toBeGreaterThan(0);
    }
  });

  test("a client at the raised number gets the forms of its tier again, and nothing is marked off", () => {
    expect(forms("rich", 2, raised)).toEqual(forms("rich", 1));
    expect(forms("base", 2, raised)).toEqual(forms("base", 1));
    const body = projectTrickRead(source(), { tier: "text", schema: 2, places: null }, raised);
    for (const part of body.parts) for (const target of part.text?.targets ?? []) expect(target.disabled).toBeUndefined();
  });

  test("the need is asked per part, of the part's copied value", () => {
    const seen: string[] = [];
    const need: PartSchemaNeed = (value) => {
      seen.push(String(value.id));
      return value.id === "rich" ? 2 : 1;
    };
    const body = projectTrickRead(source(), { tier: "rich", schema: 1, places: null }, need);
    expect(seen.toSorted()).toEqual(Object.keys(VALUES).toSorted());
    expect(Object.fromEntries(body.parts.map((p) => [p.part, formOf(p)]))).toEqual({ belt: "value", status: "value", base: "value", rich: "text", image: "text", float: "text" });
  });
});

describe("places", () => {
  test("only the places asked for", () => {
    const body = projectTrickRead(source(), { tier: "rich", schema: 1, places: new Set(["belt", "float"]) });
    expect(body.parts.map((p) => p.part)).toEqual(["belt", "float"]);
    expect(body.present).toEqual([
      { trick: "legs", part: "belt" },
      { trick: "legs", part: "float" },
    ]);
  });
});

describe("unchanged", () => {
  const ask = { tier: "base" as const, schema: 1, places: null, looks: false };

  test("both `since` and `hash` must match; then the answer is the rev and the hash alone", () => {
    const full = trickReadAnswer(source(), ask);
    if ("unchanged" in full) throw new Error("the first read is whole");
    const same = trickReadAnswer(source(), { ...ask, since: 1009, hash: full.hash });
    expect(same).toEqual({ ok: true, rev: 1009, hash: full.hash, unchanged: true });
    for (const query of [
      { ...ask, since: 1009 },
      { ...ask, hash: full.hash },
      { ...ask, since: 1008, hash: full.hash },
      { ...ask, since: 1009, hash: "0".repeat(64) },
    ]) {
      expect("unchanged" in trickReadAnswer(source(), query)).toBe(false);
    }
  });

  test("the hash is of the projected answer: another tier, another hash; another rev with the same content, the same hash", () => {
    const base = projectTrickRead(source(), { tier: "base", schema: 1, places: null });
    const rich = projectTrickRead(source(), { tier: "rich", schema: 1, places: null });
    expect(trickReadHash(base)).not.toBe(trickReadHash(rich));
    expect(trickReadHash({ ...base, rev: 2000 })).toBe(trickReadHash(base));
    expect(trickReadHash(base)).toMatch(/^[0-9a-f]{64}$/u);
  });
});
