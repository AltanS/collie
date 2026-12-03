// The generated node vocabulary (tree/vocabulary.json) matches the table, so a change of a kind, an attribute,
// a mark or a rule fails here until `bun scripts/tree-vocabulary.ts --write` runs again.
import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { KIND_NAMES, VALUE_RULES } from "../tree/vocabulary.ts";
import { VOCABULARY_FILE, vocabulary, vocabularyFile } from "./tree-vocabulary.ts";

const onDisk = (): string => readFileSync(resolve(import.meta.dir, "..", VOCABULARY_FILE), "utf8");

describe("tree-vocabulary", () => {
  it("the generated file is current: run `bun scripts/tree-vocabulary.ts --write` when this fails", () => {
    expect(onDisk()).toBe(vocabularyFile());
  });

  it("it holds the 37 kinds, every attribute with its marks, the value rules in words, and the depth cap", () => {
    const data = JSON.parse(onDisk());
    expect(Object.keys(data.kinds)).toEqual([...KIND_NAMES]);
    expect(data.maxDepth).toBe(64);
    expect(data.tiers).toEqual(["base", "rich", "closed"]);
    expect(Object.keys(data.valueTags).toSorted()).toEqual(Object.keys(VALUE_RULES).toSorted());
    expect(data.kinds.button.attrs.intent).toEqual({ tag: "intent", hint: false, acts: true });
    expect(data.kinds.card.attrs.tone).toEqual({ oneOf: ["plain", "accent", "warn", "danger", "ok", "muted"], hint: true, acts: false });
    expect(data.kinds.row.children).toEqual(["para", "chip", "button"]);
    expect(data.invisibleRanges[0]).toEqual({ from: 0x200b, to: 0x200f, why: "zero-width space, joiners and direction marks" });
    expect(data.textForm.version).toBe(1);
  });

  it("it is plain ASCII, so no reader depends on an encoding, and it has no function or pattern in it", () => {
    for (const char of onDisk()) expect(char.codePointAt(0) ?? 0).toBeLessThan(0x7f);
    expect(JSON.parse(JSON.stringify(vocabulary()))).toEqual(vocabulary());
  });
});
