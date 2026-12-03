import { describe, expect, test } from "bun:test";

import { CLOSED_KIND_NAMES, ID_PATTERN, KIND_NAMES, KINDS, OPEN_KIND_NAMES, TIERS, UNIVERSAL_OWN, isKindName, isOpenKindName, kindsOfTier, openChildren, tierOf, type AttrTable } from "./vocabulary.ts";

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
      expect(spec.open).toBe(spec.tier !== "own");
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
        if (!Array.isArray(spec)) continue;
        expect(spec.length).toBeGreaterThan(0);
        expect(new Set(spec).size).toBe(spec.length);
        expect(spec.every((word) => word !== "" && !/\s/.test(word))).toBe(true);
        expect(attr).not.toBe("");
      }
    }
  });

  test("an id pattern takes a lower case word with colons, dashes and underscores, and no more than 64 characters", () => {
    expect(ID_PATTERN.test("case-24")).toBe(true);
    expect(ID_PATTERN.test("s:abc_1")).toBe(true);
    expect(ID_PATTERN.test("Case")).toBe(false);
    expect(ID_PATTERN.test("")).toBe(false);
    expect(ID_PATTERN.test("a".repeat(65))).toBe(false);
  });

  test("the kinds of a tier, in table order", () => {
    expect(kindsOfTier("own")).toEqual([...CLOSED_KIND_NAMES]);
    expect(kindsOfTier("base").length + kindsOfTier("rich").length).toBe(22);
  });
});
