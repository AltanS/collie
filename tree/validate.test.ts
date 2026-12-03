import { describe, expect, test } from "bun:test";

import { fixtureViews } from "./fixture-views.ts";
import type { JsonObject, JsonValue } from "./json.ts";
import { MAX_PROBLEMS, validateNode, validateNodes, type ProblemCode } from "./validate.ts";
import { KINDS, KIND_NAMES, OPEN_KIND_NAMES } from "./vocabulary.ts";

const codes = (node: JsonValue, scope: "all" | "tricks" = "all"): ProblemCode[] => validateNode(node, scope).map((problem) => problem.code);

describe("the check accepts what tricks write today", () => {
  for (const view of fixtureViews()) {
    test(`${view.name} is valid, as the whole vocabulary and as a trick`, () => {
      expect(validateNodes([...view.nodes], "all")).toEqual([]);
      expect(validateNodes([...view.nodes], "tricks")).toEqual([]);
    });
  }

  test("there is a view for every open kind", () => {
    const names = fixtureViews().map((view) => view.name);
    for (const kind of OPEN_KIND_NAMES) expect(names).toContain(`nodes.${kind}`);
  });
});

describe("an id", () => {
  test("is optional: a node with none is valid, and so is one with a good id", () => {
    expect(validateNode({ kind: "para", text: "x" })).toEqual([]);
    expect(validateNode({ id: "case-24", kind: "para", text: "x" })).toEqual([]);
    expect(validateNode({ id: "s:abc_1", kind: "spacer" })).toEqual([]);
  });

  test("is refused when it is not a lower case word, is empty, too long, or not text", () => {
    for (const id of ["Case", "", "a b", "1x", "a".repeat(65)]) expect(codes({ id, kind: "spacer" })).toEqual(["id"]);
    expect(codes({ id: 7, kind: "spacer" })).toEqual(["id"]);
  });

  test("is used once in a tree, and once across a list of nodes", () => {
    const twice: JsonValue = { kind: "list", kids: [{ id: "a", kind: "row", text: "x" }, { id: "a", kind: "row", text: "y" }] };
    expect(validateNode(twice)).toEqual([{ path: "$.kids[1].id", code: "id", text: "the id a is used twice" }]);
    expect(validateNodes([{ id: "a", kind: "spacer" }, { id: "a", kind: "spacer" }]).map((p) => p.code)).toEqual(["id"]);
  });
});

describe("a wrong node is refused, with a path", () => {
  test("a child a kind does not take", () => {
    const problems = validateNode({ kind: "list", kids: [{ kind: "para", text: "x" }] });
    expect(problems).toEqual([{ path: "$.kids[0]", code: "child", text: "list does not take para as a child" }]);
    expect(codes({ kind: "table", kids: [{ kind: "row", text: "x" }] })).toEqual(["child"]);
  });

  test("an unknown attribute, and an attribute of another kind", () => {
    expect(validateNode({ kind: "para", text: "x", attrs: { colour: "red" } })).toEqual([{ path: "$.attrs.colour", code: "attr", text: "para has no attribute colour" }]);
    expect(codes({ kind: "para", text: "x", attrs: { tone: "ok" } })).toEqual(["attr"]);
  });

  test("an unknown kind, a missing kind, a field the node does not have", () => {
    expect(codes({ kind: "carousel" })).toEqual(["kind"]);
    expect(codes({ text: "x" })).toEqual(["kind"]);
    expect(codes({ kind: "spacer", style: "x" })).toEqual(["node"]);
    expect(codes("para")).toEqual(["node"]);
    expect(codes(null)).toEqual(["node"]);
  });

  test("a bad value: outside a closed list, a wrong type, not text", () => {
    expect(codes({ kind: "card", attrs: { tone: "loud" } })).toEqual(["value"]);
    expect(codes({ kind: "meter", attrs: { value: "lots" } })).toEqual(["value"]);
    expect(codes({ kind: "chip", text: "x", attrs: { current: "yes" } })).toEqual(["value"]);
    expect(codes({ kind: "chip", text: "x", attrs: { at: 5 } })).toEqual(["value"]);
    expect(codes({ kind: "button", attrs: { label: "Go", intent: "Not Valid" } })).toEqual(["value"]);
    expect(codes({ kind: "spark", attrs: { values: "3" } })).toEqual(["value"]);
    expect(codes({ kind: "image", attrs: { focus: "left" } })).toEqual(["value"]);
    expect(codes({ kind: "run", text: "x", attrs: { href: "ftp://example.org" } })).toEqual(["value"]);
  });

  test("a required attribute that is missing, and a required text", () => {
    expect(codes({ kind: "button" })).toEqual(["attr"]);
    expect(codes({ kind: "link", text: "x" })).toEqual(["attr"]);
    expect(codes({ kind: "spark" })).toEqual(["attr"]);
    expect(codes({ kind: "row" })).toEqual(["text"]);
    expect(codes({ kind: "number" })).toEqual(["text"]);
  });

  test("a text on a kind that takes none, and a text with children", () => {
    expect(codes({ kind: "spacer", text: "x" })).toEqual(["text"]);
    expect(codes({ kind: "para", text: "x", kids: [{ kind: "run", text: "y" }] })).toEqual(["text"]);
    expect(codes({ kind: "row", text: "x", kids: [{ kind: "para", text: "y" }] })).toEqual([]);
    expect(codes({ kind: "para", text: "bell\u0007" })).toEqual(["text"]);
  });

  test("children on a leaf, and kids that are not a list", () => {
    expect(codes({ kind: "chip", text: "x", kids: [{ kind: "run", text: "y" }] })).toEqual(["child"]);
    expect(codes({ kind: "list", kids: "x" })).toEqual(["child"]);
  });

  test("a row takes one para and one button, the button last", () => {
    const row = (kids: JsonValue[]): JsonValue => ({ kind: "row", text: "x", kids });
    const para: JsonValue = { kind: "para", text: "p" };
    const button: JsonValue = { kind: "button", attrs: { label: "Go" } };
    expect(codes(row([para, button]))).toEqual([]);
    expect(codes(row([para, para]))).toEqual(["child"]);
    expect(codes(row([button, para]))).toEqual(["child"]);
  });

  test("it reports at most MAX_PROBLEMS and stops, and it never throws on a deep tree", () => {
    const many: JsonValue = { kind: "list", kids: Array.from({ length: 200 }, () => ({ kind: "carousel" })) };
    expect(validateNode(many)).toHaveLength(MAX_PROBLEMS);
    let deep: JsonValue = { kind: "spacer" };
    for (let i = 0; i < 3000; i++) deep = { kind: "group", kids: [deep] };
    expect(validateNode(deep)).toEqual([]);
  });
});

describe("the scopes", () => {
  test("a closed kind is valid in the whole vocabulary and refused for a trick", () => {
    const sheet: JsonValue = { kind: "sheet", attrs: { title: "Move" }, kids: [{ kind: "button", attrs: { label: "Go", intent: "go" } }] };
    expect(validateNode(sheet, "all")).toEqual([]);
    expect(validateNode(sheet, "tricks")).toEqual([{ path: "$.kind", code: "kind", text: "sheet is not open to tricks" }]);
  });

  test("an attribute only Collie's own screens write is valid there, and refused for a trick", () => {
    const row: JsonValue = { kind: "row", text: "x", attrs: { state: "working", hue: "3" } };
    expect(validateNode(row, "all")).toEqual([]);
    expect(codes(row, "tricks")).toEqual(["own-attr", "own-attr"]);
    expect(codes({ kind: "para", text: "x", attrs: { needs: "push" } }, "tricks")).toEqual(["own-attr"]);
    expect(codes({ kind: "para", text: "x", attrs: { needs: "toast" } }, "all")).toEqual(["value"]);
  });

  test("the phone's own state is never sent, in either scope", () => {
    expect(codes({ kind: "button", attrs: { label: "Go", pending: "" } }, "all")).toEqual(["client-attr"]);
    expect(codes({ kind: "group", attrs: { open: "" } }, "tricks")).toEqual(["client-attr"]);
  });

  test("a closed kind holds the closed kinds a screen needs", () => {
    const form: JsonValue = { kind: "form", attrs: { intent: "save" }, kids: [{ kind: "field", attrs: { label: "Name", entry: "text", caps: "words" } }] };
    expect(validateNode(form)).toEqual([]);
  });
});

describe("every kind of the table can be written and read back as valid", () => {
  test("a bare node of each kind passes, when it needs nothing", () => {
    for (const name of KIND_NAMES) {
      const spec = KINDS[name];
      const attrs: JsonObject = {};
      if (spec.required.includes("label")) attrs.label = "x";
      if (spec.required.includes("href")) attrs.href = "https://example.org";
      if (spec.required.includes("values")) attrs.values = "1 2";
      const node: JsonValue = { kind: name, text: spec.textRequired ? "x" : undefined, attrs: Object.keys(attrs).length > 0 ? attrs : undefined };
      expect(validateNode(node)).toEqual([]);
    }
  });
});
