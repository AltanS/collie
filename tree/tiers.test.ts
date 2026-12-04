import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { join, relative, sep } from "node:path";

import { NODE_ATTRS, NODE_KIDS, NODE_KINDS, nodeTier, type NodeKind } from "../web/src/lib/tricks/schema.ts";
import { KINDS, KIND_NAMES, OPEN_KIND_NAMES, kindsOfTier, openChildren, tierOf, type KindName } from "./vocabulary.ts";

// The two tiers as the design lists them. A client draws every base kind itself on its first day; a rich
// kind it may draw or show as its text form.
const BASE = ["para", "line", "run", "spacer", "chip", "row", "list", "group", "card", "button", "bar", "link", "meter", "number"] as const satisfies readonly KindName[];
/** The kinds a trick may use, in the order the trick schema listed them before the table existed: the oracle, written out. */
const OPEN_KINDS_LISTED = ["card", "group", "list", "row", "bar", "chip", "button", "para", "line", "run", "code", "link", "image", "meter", "spacer", "number", "compare", "table", "col", "cell", "diff", "spark"];
/** A list of names as plain strings, so a test compares it with a written-out list. */
const strings = (list: readonly string[]): string[] => [...list];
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

  test("a kind only Collie's own screens use has the tier closed, and no kind of the two lists does", () => {
    expect(kindsOfTier("closed")).toHaveLength(15);
    for (const name of [...BASE, ...RICH]) expect(tierOf(name)).not.toBe("closed");
  });
});

/** The kids a trick's own rules allow under a kind: none for a kind that holds none. */
function trickKids(kind: NodeKind): readonly string[] {
  return Object.entries(NODE_KIDS).find(([name]) => name === kind)?.[1] ?? [];
}

describe("the trick schema takes its kinds and tiers from the table", () => {
  test("its kinds are the 22 listed, in the order it has always listed them, and the table's open kinds are the same", () => {
    expect(strings(NODE_KINDS)).toEqual(OPEN_KINDS_LISTED);
    expect(strings(OPEN_KIND_NAMES)).toEqual(OPEN_KINDS_LISTED);
    expect(strings(KIND_NAMES.filter((name) => KINDS[name].open))).toEqual(OPEN_KINDS_LISTED);
    expect(NODE_KINDS).toHaveLength(22);
  });

  test("its tier of a kind is base for the 14 and rich for the eight, as listed", () => {
    for (const kind of NODE_KINDS) expect(nodeTier(kind), kind).toBe(RICH.some((name) => name === kind) ? "rich" : "base");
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

describe("the web bundle carries the names and not the table", () => {
  /** Every source file of the web app that is not a test, with the path from the repository root. */
  function webSources(dir: string, out: string[] = []): string[] {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) webSources(path, out);
      else if (/\.(?:ts|tsx)$/.test(entry.name) && !/\.(?:test|spec)\.tsx?$/.test(entry.name)) out.push(path);
    }
    return out;
  }

  test("the only file of `tree/` a web source imports is `tree/kinds.ts`, and only the trick schema does", () => {
    const root = join(import.meta.dir, "..");
    const importers: Record<string, string[]> = {};
    for (const file of webSources(join(root, "web", "src"))) {
      for (const [, target = ""] of readFileSync(file, "utf8").matchAll(/from "((?:\.\.\/)+tree\/[^"]+)"/g)) {
        const name = target.slice(target.indexOf("tree/"));
        // One spelling on every platform: Windows joins a path with a backslash, and the list below is written with a slash.
        (importers[name] ??= []).push(relative(root, file).split(sep).join("/"));
      }
    }
    expect(importers).toEqual({ "tree/kinds.ts": ["web/src/lib/tricks/schema.ts"] });
    // The walk reads every source file of the web app: 80 ms on a warm Linux disk, 7 s on the cold Windows guest, so the limit is the file's own.
  }, 60_000);
});
