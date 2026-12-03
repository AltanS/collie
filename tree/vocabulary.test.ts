import { describe, expect, test } from "bun:test";

import * as kinds from "./kinds.ts";
import {
  CLOSED_KIND_NAMES,
  ID_PATTERN,
  INVISIBLE_RANGES,
  KIND_NAMES,
  KINDS,
  MAX_DEPTH,
  NUMBER_PATTERN,
  OPEN_KIND_NAMES,
  RICH_KIND_NAMES,
  TIERS,
  UNIVERSAL_OWN,
  VALUE_RULES,
  attrOf,
  isKindName,
  isOpenKindName,
  kindsOfTier,
  openChildren,
  tierOf,
  type AttrTable,
  type ValueTag,
} from "./vocabulary.ts";

/** The 22 open kinds as the trick schema listed them before the table existed: the oracle for the order and the names. */
const OPEN_KINDS_BEFORE = ["card", "group", "list", "row", "bar", "chip", "button", "para", "line", "run", "code", "link", "image", "meter", "spacer", "number", "compare", "table", "col", "cell", "diff", "spark"];
/** A list of names as plain strings, so a test compares it with a written-out list. */
const strings = (list: readonly string[]): string[] => [...list];
const VALUE_TAGS: readonly ValueTag[] = ["text", "free", "flag", "whole", "number", "numbers", "instant", "address", "url", "id", "scope", "look", "icon", "intent", "badge", "focus", "pref"];

describe("the table of node kinds is well formed", () => {
  test("every name is listed once, and every listed name has an entry", () => {
    expect(new Set(KIND_NAMES).size).toBe(KIND_NAMES.length);
    expect(Object.keys(KINDS).toSorted()).toEqual([...KIND_NAMES].toSorted());
  });

  test("37 kinds: the 22 a trick may use and the 15 only Collie's own screens use", () => {
    expect(KIND_NAMES).toHaveLength(37);
    expect(OPEN_KIND_NAMES).toHaveLength(22);
    expect(CLOSED_KIND_NAMES).toHaveLength(15);
  });

  test("every kind has a tier, and a kind is open exactly when its tier is base or rich", () => {
    for (const name of KIND_NAMES) {
      const spec = KINDS[name];
      expect(TIERS).toContain(spec.tier);
      expect(spec.open).toBe(spec.tier !== "closed");
      expect(tierOf(name)).toBe(spec.tier);
    }
  });

  test("the open set is the 22 listed open kinds, and the closed set is the rest", () => {
    expect(KIND_NAMES.filter((name) => KINDS[name].open)).toEqual([...OPEN_KIND_NAMES]);
    expect(KIND_NAMES.filter((name) => !KINDS[name].open)).toEqual([...CLOSED_KIND_NAMES]);
    for (const name of OPEN_KIND_NAMES) expect(isOpenKindName(name)).toBe(true);
    for (const name of CLOSED_KIND_NAMES) expect(isOpenKindName(name)).toBe(false);
    expect(isKindName("nope")).toBe(false);
    expect(isKindName("toString")).toBe(false);
  });

  test("every child and every limit names a known kind, and a limit is a kind the node may hold", () => {
    for (const name of KIND_NAMES) {
      const spec = KINDS[name];
      expect(new Set(spec.children).size).toBe(spec.children.length);
      for (const child of spec.children) expect(isKindName(child)).toBe(true);
      const held: readonly string[] = spec.children;
      for (const limited of Object.keys(spec.limits)) expect(held).toContain(limited);
    }
  });

  test("a trick holds the open children of a kind, and a closed child is left out", () => {
    expect(openChildren("table")).toEqual(["col", "cell"]);
    expect(openChildren("compare")).toEqual(["image"]);
    expect(openChildren("list")).toEqual(["group", "row"]);
    // A group holds one closed kind in the table (a tool call), which a trick may not use.
    expect(KINDS.group.children).toContain("tool");
    expect(openChildren("group")).not.toContain("tool");
  });

  test("a kind that holds children is a container, and a leaf holds none", () => {
    for (const leaf of ["chip", "run", "button", "link", "image", "meter", "spacer", "number", "col", "cell", "diff", "spark", "mark", "field", "composer", "toast", "option"] as const) {
      expect(KINDS[leaf].children).toEqual([]);
    }
    for (const container of ["card", "group", "list", "row", "bar", "para", "line", "code", "compare", "table", "screen", "sheet"] as const) {
      expect(KINDS[container].children.length).toBeGreaterThan(0);
    }
  });

  test("a required attribute is one the kind may carry, and a client attribute is never one a sender may send", () => {
    for (const name of KIND_NAMES) {
      const spec = KINDS[name];
      const carried = new Set([...Object.keys(spec.attrs), ...Object.keys(spec.own)]);
      for (const need of spec.required) expect(carried.has(need)).toBe(true);
      for (const client of spec.client) expect(carried.has(client)).toBe(false);
    }
  });

  test("an attribute is in one group of a kind, never in both, and never one of the universal ones", () => {
    for (const name of KIND_NAMES) {
      const spec = KINDS[name];
      for (const attr of Object.keys(spec.attrs)) expect(Object.hasOwn(spec.own, attr)).toBe(false);
      for (const attr of Object.keys(UNIVERSAL_OWN)) expect(Object.hasOwn(spec.attrs, attr) || Object.hasOwn(spec.own, attr)).toBe(false);
    }
  });

  test("a closed kind has no attribute a trick may write", () => {
    for (const name of CLOSED_KIND_NAMES) expect(Object.keys(KINDS[name].attrs)).toEqual([]);
  });

  test("only a text kind has a required text, and only row is mixed", () => {
    for (const name of KIND_NAMES) {
      const spec = KINDS[name];
      if (spec.textRequired) expect(spec.text).toBe(true);
      if (spec.mixed) expect(name).toBe("row");
    }
  });

  test("a closed list of values is non-empty with no repeat, and a value type is a known tag", () => {
    const tables: AttrTable[] = KIND_NAMES.flatMap((name) => [KINDS[name].attrs, KINDS[name].own]);
    for (const table of [...tables, UNIVERSAL_OWN]) {
      for (const [attr, spec] of Object.entries(table)) {
        const values = spec.value;
        if (!Array.isArray(values)) {
          expect(VALUE_TAGS.map(String), `${attr}`).toContain(String(values));
          continue;
        }
        expect(values.length).toBeGreaterThan(0);
        expect(new Set(values).size).toBe(values.length);
        expect(values.every((word) => word !== "" && !/\s/.test(word))).toBe(true);
        expect(attr).not.toBe("");
      }
    }
  });

  test("the open kinds are the 22 the trick schema always listed, in that order, as a literal", () => {
    expect(strings(OPEN_KIND_NAMES)).toEqual(OPEN_KINDS_BEFORE);
    expect(OPEN_KINDS_BEFORE).toHaveLength(22);
    expect([...RICH_KIND_NAMES]).toEqual(["table", "col", "cell", "diff", "code", "spark", "image", "compare"]);
  });

  test("the lists of kind names are frozen, so a push on one cannot corrupt both sides", () => {
    for (const list of [kinds.OPEN_KIND_NAMES, kinds.CLOSED_KIND_NAMES, kinds.KIND_NAMES, kinds.RICH_KIND_NAMES]) {
      expect(Object.isFrozen(list)).toBe(true);
      expect(() => Array.prototype.push.call(list, "x")).toThrow();
    }
    expect(Object.isFrozen(INVISIBLE_RANGES)).toBe(true);
    expect(Object.isFrozen(VALUE_RULES)).toBe(true);
  });

  test("kinds.ts and the table agree: the rich list is the rich tier, the lists are the table's open and closed kinds", () => {
    expect(strings(kinds.RICH_KIND_NAMES).toSorted()).toEqual(strings(kindsOfTier("rich")).toSorted());
    expect(strings(kinds.OPEN_KIND_NAMES).toSorted()).toEqual(strings([...kindsOfTier("base"), ...kindsOfTier("rich")]).toSorted());
    expect(strings(kinds.CLOSED_KIND_NAMES)).toEqual(strings(kindsOfTier("closed")));
    for (const name of kinds.RICH_KIND_NAMES) expect(isOpenKindName(name)).toBe(true);
    expect([...KIND_NAMES]).toEqual([...kinds.KIND_NAMES]);
  });

  test("an attribute has a mark for a hint and a mark for what makes a control act, and nothing else", () => {
    for (const name of KIND_NAMES) {
      for (const table of [KINDS[name].attrs, KINDS[name].own]) {
        for (const [attr, spec] of Object.entries(table)) {
          expect(Object.keys(spec).toSorted(), `${name}.${attr}`).toEqual(["acts", "hint", "value"]);
          expect(spec.hint && spec.acts, `${name}.${attr} is a hint and acts`).toBe(false);
        }
      }
    }
    expect(attrOf("button", "intent")?.attr).toEqual({ value: "intent", hint: false, acts: true });
    expect(attrOf("card", "tone")?.attr.hint).toBe(true);
    expect(attrOf("card", "nope")).toBeUndefined();
    expect(attrOf("card", "when")?.group).toBe("own");
  });

  test("a control acts by an address, an intent or an action: the kinds with an acting attribute are the ones a person taps", () => {
    const acting = new Set<string>();
    for (const name of KIND_NAMES) {
      for (const table of [KINDS[name].attrs, KINDS[name].own]) {
        for (const [attr, spec] of Object.entries(table)) if (spec.acts) acting.add(`${name}.${attr}`);
      }
    }
    expect([...acting].toSorted()).toEqual(
      [
        "bar.opens",
        "button.does",
        "button.holds",
        "button.intent",
        "button.key",
        "button.opens",
        "button.pref",
        "button.repeat",
        "chip.holds",
        "field.filters",
        "field.intent",
        "field.pref",
        "form.intent",
        "composer.intent",
        "image.to",
        "link.holds",
        "link.href",
        "row.holds",
        "row.href",
        "run.href",
        "select.intent",
        "select.pref",
      ].toSorted(),
    );
  });

  test("a depth cap, a number rule and a value rule for every value type", () => {
    expect(MAX_DEPTH).toBe(64);
    expect(Object.keys(VALUE_RULES).toSorted()).toEqual([...VALUE_TAGS].toSorted());
    for (const rule of Object.values(VALUE_RULES)) expect(rule.length).toBeGreaterThan(10);
    for (const good of ["3", "-3", "+3", ".5", "0.5", "1e3", "-2.5E-4", "+.5e+2", "0"]) expect(NUMBER_PATTERN.test(good), good).toBe(true);
    for (const bad of ["", "e3", "1e", "1.", "..5", "1 2", "0x10", "NaN", "Infinity", "--3", "1,5", " 3"]) expect(NUMBER_PATTERN.test(bad), bad).toBe(false);
  });

  test("the invisible ranges are the bidi and zero-width format characters, the isolates, the byte order mark and the tag block", () => {
    expect(INVISIBLE_RANGES.map((range) => [range.from, range.to])).toEqual([
      [0x200b, 0x200f],
      [0x202a, 0x202e],
      [0x2060, 0x2060],
      [0x2066, 0x2069],
      [0xfeff, 0xfeff],
      [0xe0000, 0xe007f],
    ]);
  });

  test("an id pattern takes a lower case word with colons, dashes and underscores, and no more than 64 characters", () => {
    expect(ID_PATTERN.test("case-24")).toBe(true);
    expect(ID_PATTERN.test("s:abc_1")).toBe(true);
    expect(ID_PATTERN.test("Case")).toBe(false);
    expect(ID_PATTERN.test("")).toBe(false);
    expect(ID_PATTERN.test("a".repeat(65))).toBe(false);
  });

  test("the kinds of a tier, in table order", () => {
    expect(kindsOfTier("closed")).toEqual([...CLOSED_KIND_NAMES]);
    expect(kindsOfTier("base").length + kindsOfTier("rich").length).toBe(22);
  });
});
