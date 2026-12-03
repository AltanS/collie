import { describe, expect, test } from "bun:test";

import { NODE_ATTRS, NODE_KIDS, NODE_KINDS, nodeTier, type NodeKind } from "../web/src/lib/tricks/schema.ts";
import { KINDS, OPEN_KIND_NAMES, kindsOfTier, openChildren, tierOf, type KindName } from "./vocabulary.ts";

// The two tiers as the design lists them. A client draws every base kind itself on its first day; a rich
// kind it may draw or show as its text form.
const BASE = ["para", "line", "run", "spacer", "chip", "row", "list", "group", "card", "button", "bar", "link", "meter", "number"] as const satisfies readonly KindName[];
const RICH = ["table", "col", "cell", "diff", "code", "spark", "image", "compare"] as const satisfies readonly KindName[];

describe("the tiers", () => {
  test("the base kinds are the fourteen listed", () => {
    expect(kindsOfTier("base").toSorted()).toEqual([...BASE].toSorted());
    expect(BASE).toHaveLength(14);
  });

  test("the rich kinds are the eight listed", () => {
    expect(kindsOfTier("rich").toSorted()).toEqual([...RICH].toSorted());
    expect(RICH).toHaveLength(8);
  });

  test("the two lists are the 22 open kinds, with no kind in both", () => {
    expect(new Set([...BASE, ...RICH]).size).toBe(22);
    expect([...BASE, ...RICH].toSorted()).toEqual([...OPEN_KIND_NAMES].toSorted());
  });

  test("a kind only Collie's own screens use has the tier own, and no kind of the two lists does", () => {
    expect(kindsOfTier("own")).toHaveLength(15);
    for (const name of [...BASE, ...RICH]) expect(tierOf(name)).not.toBe("own");
  });
});

/** The kids a trick's own rules allow under a kind: none for a kind that holds none. */
function trickKids(kind: NodeKind): readonly string[] {
  return Object.entries(NODE_KIDS).find(([name]) => name === kind)?.[1] ?? [];
}

describe("the trick schema takes its kinds and tiers from the table", () => {
  test("its kinds are the open kinds of the table, in the order it has always listed them", () => {
    expect([...NODE_KINDS]).toEqual(OPEN_KIND_NAMES.filter((name) => KINDS[name].open));
    expect([...NODE_KINDS]).toEqual([...OPEN_KIND_NAMES]);
    expect(NODE_KINDS).toHaveLength(22);
  });

  test("its tier of a kind is the table's", () => {
    for (const kind of NODE_KINDS) {
      expect(String(nodeTier(kind))).toBe(String(tierOf(kind)));
      expect(["base", "rich"]).toContain(nodeTier(kind));
    }
  });

  test("a trick's attributes are the table's attributes for a trick, kind by kind", () => {
    for (const kind of NODE_KINDS) expect(Object.keys(KINDS[kind].attrs).toSorted(), kind).toEqual([...NODE_ATTRS[kind]].toSorted());
  });

  test("a trick's kids are allowed by the table, and the table is wider in one place only: a para may hold an image", () => {
    const wider: Record<string, string[]> = {};
    for (const kind of NODE_KINDS) {
      const trick = trickKids(kind);
      const table: readonly string[] = openChildren(kind);
      for (const child of trick) expect(table, `${kind} > ${child}`).toContain(child);
      const extra = table.filter((child) => !trick.includes(child));
      if (extra.length > 0) wider[kind] = extra;
    }
    expect(wider).toEqual({ para: ["image"] });
  });
});
