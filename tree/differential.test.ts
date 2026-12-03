// The differential test: the trick schema is the gate for a trick, the shared check in `validate.ts`
// is the shape of the vocabulary. A node the trick schema accepts must pass the shared check in the
// open scope. The other direction is not true, and every place it is not is listed here by name, so a
// widening or a narrowing of either side shows up as a failure with a name on it.

import { describe, expect, test } from "bun:test";

import { NODE_FIXTURES, REFUSED } from "../web/src/lib/tricks/fixtures/index.ts";
import { NODE_ATTRS, NODE_KIDS, NODE_KINDS, parseTrickDocument } from "../web/src/lib/tricks/schema.ts";
import { fixtureViews } from "./fixture-views.ts";
import { asList, asObject, type JsonObject, type JsonValue } from "./json.ts";
import { validateNodes } from "./validate.ts";
import { KINDS, openChildren } from "./vocabulary.ts";

/** Whether the trick schema takes a node, as written: no refusal and no note, in a session part. */
function trickAccepts(node: JsonValue): boolean {
  const result = parseTrickDocument({ v: 1, parts: [{ at: "session", id: "p", view: [node] }] });
  return !result.documentRefused && result.refusals.length === 0 && result.notes.length === 0;
}

const sharedAccepts = (node: JsonValue): boolean => validateNodes([node], "open").length === 0;

/** The first node of a kind in a tree, the root included. */
function findKind(node: JsonObject, kind: string): JsonObject | undefined {
  if (node.kind === kind) return node;
  for (const kid of asList(node.kids) ?? []) {
    const own = asObject(kid);
    const found = own === undefined ? undefined : findKind(own, kind);
    if (found !== undefined) return found;
  }
  return undefined;
}

/** A copy of a node that a test may change. */
function copy(node: JsonValue): JsonObject {
  const parsed: JsonValue = JSON.parse(JSON.stringify(node));
  const object = asObject(parsed);
  if (object === undefined) throw new Error("a node is an object");
  return object;
}

/** The view nodes of the documents the schema's refusal fixtures hold: the corpus of documents that are not all good. */
function refusedViewNodes(): { name: string; node: JsonValue }[] {
  const out: { name: string; node: JsonValue }[] = [];
  for (const [name, fixture] of Object.entries(REFUSED)) {
    for (const part of asList(asObject(fixture.doc)?.parts) ?? []) {
      (asList(asObject(part)?.view) ?? []).forEach((node, i) => out.push({ name: `${name}[${i}]`, node }));
    }
  }
  return out;
}

describe("every node the trick schema accepts passes the shared check in the open scope", () => {
  test("every node of every trick fixture", () => {
    for (const view of fixtureViews()) {
      for (const node of view.nodes) {
        expect(trickAccepts(node), `${view.name} is a trick fixture`).toBe(true);
        expect(validateNodes([node], "open"), view.name).toEqual([]);
      }
    }
  });

  test("every node of the documents of the refusal fixtures that the schema takes on its own", () => {
    const nodes = refusedViewNodes();
    expect(nodes.length).toBeGreaterThan(40);
    let taken = 0;
    for (const { name, node } of nodes) {
      if (!trickAccepts(node)) continue;
      taken += 1;
      expect(validateNodes([node], "open"), name).toEqual([]);
    }
    expect(taken).toBeGreaterThan(20);
  });

  /** Values written into an attribute, from every shape of value there is. */
  const POOL = ["", "0", "1", "2", "3", "-1", "+3", ".5", "0.5", "1e3", "1 2", "3 5 4.5 -2", "10 20 2", "12 34", "x", "Hello world", "https://example.org", "home", "s:abc", "lodge:w6X:3", "media/a.png", "bold", "fg-red", "check", "go", "true"];

  test("every attribute of every kind with every value of the pool and of its closed list", () => {
    let accepted = 0;
    for (const kind of NODE_KINDS) {
      for (const attr of NODE_ATTRS[kind]) {
        const written = KINDS[kind].attrs[attr]?.value;
        const listed = Array.isArray(written) ? written : [];
        for (const value of [...POOL, ...listed]) {
          const root = copy(NODE_FIXTURES[kind]);
          const target = findKind(root, kind);
          if (target === undefined) throw new Error(`no ${kind} in its fixture`);
          target.attrs = { ...asObject(target.attrs), [attr]: value };
          if (!trickAccepts(root)) continue;
          accepted += 1;
          expect(validateNodes([root], "open"), `${kind}.${attr} = ${JSON.stringify(value)}`).toEqual([]);
        }
      }
    }
    expect(accepted).toBeGreaterThan(300);
  });

  test("every kind with no text, an empty text, a text of two lines, and an empty list of kids", () => {
    for (const kind of NODE_KINDS) {
      for (const text of [undefined, "", "x", "a\nb"]) {
        for (const kids of [undefined, []]) {
          const root = copy(NODE_FIXTURES[kind]);
          const target = findKind(root, kind);
          if (target === undefined) throw new Error(`no ${kind} in its fixture`);
          if (text === undefined) delete target.text;
          else target.text = text;
          if (kids !== undefined && asList(target.kids) === undefined) target.kids = kids;
          if (trickAccepts(root)) expect(validateNodes([root], "open"), `${kind} ${JSON.stringify(text)}`).toEqual([]);
        }
      }
    }
  });
});

describe("the places where the shared check takes more than the trick schema, by name", () => {
  /** The attributes the table takes values for that the trick schema refuses: a trick's own rule is narrower (a link opens a web page or a session, a count has a cap, a text has a length). */
  const WIDER_ATTRS = [
    "row.href",
    "row.icon",
    "chip.icon",
    "chip.at",
    "chip.short",
    "button.icon",
    "button.value",
    "para.bullet",
    "line.style",
    "run.style",
    "run.at",
    "code.lang",
    "code.max",
    "link.href",
    "link.icon",
    "image.src",
    "image.w",
    "image.h",
    "image.ref",
    "meter.value",
    "meter.max",
  ];

  test("the attributes with a value the table takes and the trick schema refuses are exactly the listed ones", () => {
    const POOL = ["", "0", "1", "2", "3", "-1", "+3", ".5", "0.5", "1e3", "1 2", "3 5 4.5 -2", "10 20 2", "12 34", "x", "Hello world", "https://example.org", "home", "s:abc", "lodge:w6X:3", "media/a.png", "bold", "fg-red", "check", "go", "true"];
    const wider = new Set<string>();
    for (const kind of NODE_KINDS) {
      for (const attr of NODE_ATTRS[kind]) {
        for (const value of POOL) {
          const root = copy(NODE_FIXTURES[kind]);
          const target = findKind(root, kind);
          if (target === undefined) throw new Error(`no ${kind} in its fixture`);
          target.attrs = { ...asObject(target.attrs), [attr]: value };
          if (!trickAccepts(root) && sharedAccepts(root)) wider.add(`${kind}.${attr}`);
        }
      }
    }
    expect([...wider].toSorted()).toEqual([...WIDER_ATTRS].toSorted());
  });

  /** Per change of the node's own words or kids, the kinds where the shared check takes the changed node and the trick schema refuses it. */
  const WIDER_NODE = {
    // A chip with no text is a clock alone, which the table takes; the schema wants a text.
    "no text": ["chip"],
    // The table needs a text to be there, not to hold a character; the schema wants one.
    "empty text": ["row", "chip", "line", "run", "link", "number", "col", "diff"],
    // The table does not read a line break in a text as a problem; the schema keeps a single line in a kind that is one.
    "text of two lines": ["row", "chip", "line", "run", "link", "number", "col", "cell"],
    // An empty list of kids says nothing in the table; the schema refuses kids beside a text, and kids on a leaf.
    "kids: [] on a node that holds none": ["chip", "button", "line", "run", "link", "image", "meter", "spacer", "number", "col", "cell", "diff", "spark"],
  } satisfies Record<string, string[]>;

  test("the node itself: no text, an empty text, a text of two lines, and an empty list of kids, one change at a time, by kind", () => {
    const changes = {
      "no text": (node) => {
        delete node.text;
      },
      "empty text": (node) => {
        node.text = "";
      },
      "text of two lines": (node) => {
        node.text = "a\nb";
      },
      "kids: [] on a node that holds none": (node) => {
        if (asList(node.kids) === undefined) node.kids = [];
      },
    } satisfies Record<string, (node: JsonObject) => void>;
    const wider: Record<string, string[]> = {};
    for (const [name, change] of Object.entries(changes)) {
      const list: string[] = [];
      wider[name] = list;
      for (const kind of NODE_KINDS) {
        const root = copy(NODE_FIXTURES[kind]);
        const target = findKind(root, kind);
        if (target === undefined) throw new Error(`no ${kind} in its fixture`);
        change(target);
        if (!trickAccepts(root) && sharedAccepts(root)) list.push(kind);
      }
    }
    expect(wider).toEqual(WIDER_NODE);
  });

  test("the children: the table is wider in one place, a para may hold an image", () => {
    const wider: Record<string, string[]> = {};
    for (const kind of NODE_KINDS) {
      const trick: readonly string[] = Object.entries(NODE_KIDS).find(([name]) => name === kind)?.[1] ?? [];
      const extra = openChildren(kind).filter((child) => !trick.includes(child));
      if (extra.length > 0) wider[kind] = extra;
    }
    expect(wider).toEqual({ para: ["image"] });
  });

  test("a number is the table's rule: the schema takes fewer written numbers than the table", () => {
    for (const value of [".5", "1e3", "+3"]) {
      const meter = { kind: "meter", attrs: { value, max: "5", role: "progress" } };
      expect(sharedAccepts(meter), value).toBe(true);
    }
    expect(trickAccepts({ kind: "meter", attrs: { value: "+3", max: "5" } })).toBe(false);
    expect(trickAccepts({ kind: "meter", attrs: { value: ".5" } })).toBe(false);
    expect(trickAccepts({ kind: "meter", attrs: { value: "0.5" } })).toBe(true);
  });
});
