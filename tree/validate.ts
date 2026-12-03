// The check over the table in `vocabulary.ts`: is this node, with everything under it, a node of the
// vocabulary? Every node has a known kind with only its attributes, values, text and children, and an
// id, when it has one, is well formed and used once. It reports at most MAX_PROBLEMS problems and
// stops, and it never throws. The walk is iterative, so a deep tree cannot overflow the stack.
//
// Two scopes. `all` is the whole vocabulary. `tricks` is what a trick may write: only the kinds that
// are open, and only the attributes in `attrs`. The trick schema keeps its own narrower rules (caps,
// kid counts, the lists a trick may name) and stays the gate for a trick; this check is the shape of
// the vocabulary, the same for a client that draws a tree it was sent.

import { asList, asObject, asString, type JsonValue } from "./json.ts";
import {
  ICON_PATTERN,
  ID_PATTERN,
  INTENT_PATTERN,
  KINDS,
  PREFS,
  PREF_HINT_PREFIX,
  SCOPE_PATTERN,
  UNIVERSAL_OWN,
  isKindName,
  type AttrTable,
  type KindName,
  type KindSpec,
  type ValueSpec,
  type ValueTag,
} from "./vocabulary.ts";

export const MAX_PROBLEMS = 50;

export type ProblemCode = "node" | "kind" | "attr" | "value" | "child" | "text" | "id" | "own-attr" | "client-attr";

export interface Problem {
  /** `$` is the node passed in, then `.kids[2]`, `.attrs.tone`, `.id`. */
  readonly path: string;
  readonly code: ProblemCode;
  readonly text: string;
}

export type Scope = "all" | "tricks";

const NODE_KEYS = new Set(["id", "kind", "text", "attrs", "kids"]);

const list = (values: readonly string[]): string => values.join(", ");

/** A text holds no control character; a tab and a line break pass. */
function hasControl(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c <= 8 || (c >= 0x0b && c <= 0x1f && c !== 0x0d) || (c >= 0x7f && c <= 0x9f)) return true;
  }
  return false;
}

const NUMBER = /^-?[0-9]+(?:\.[0-9]+)?$/;
const WHOLE = /^[0-9]+$/;
const BLANK = /\s/;
const URL = /^https?:\/\/\S+$/;

/** Why a value breaks its type, or null. */
function tagProblem(tag: ValueTag, value: string): string | null {
  switch (tag) {
    case "free":
      return hasControl(value) ? "must not contain control characters" : null;
    case "text":
      if (value === "") return "must not be empty";
      return hasControl(value) ? "must not contain control characters" : null;
    case "flag":
      return value === "" ? null : "is a flag: its value is the empty text";
    case "whole":
      return WHOLE.test(value) ? null : "must be digits only";
    case "instant":
      return WHOLE.test(value) ? null : "must be an instant in epoch milliseconds, as digits";
    case "number":
      return NUMBER.test(value) ? null : "must be a number";
    case "numbers": {
      const parts = value.split(" ");
      return parts.length >= 2 && parts.every((part) => NUMBER.test(part)) ? null : "must be two or more numbers with one space between";
    }
    case "address":
      return value !== "" && !BLANK.test(value) && !hasControl(value) ? null : "must be an address with no blank in it";
    case "url":
      return URL.test(value) ? null : "must be an http or https address";
    case "id":
      return ID_PATTERN.test(value) ? null : `must be a node id, ${ID_PATTERN.source}`;
    case "scope":
      return SCOPE_PATTERN.test(value) ? null : "must be a scope key: home or s:<id>";
    case "look": {
      const words = value.split(" ");
      return words.every((word) => word !== "" && !BLANK.test(word)) ? null : "must be look words with one space between";
    }
    case "icon":
      return ICON_PATTERN.test(value) ? null : "must be one icon word, lower case";
    case "intent":
      return INTENT_PATTERN.test(value) ? null : "must be 1 to 48 of: lower case letters, digits, '.', '_' and '-'";
    case "badge":
      return value === "" || WHOLE.test(value) ? null : "must be a count, or the empty text for a dot";
    case "focus": {
      const parts = value.split(" ");
      return (parts.length === 2 || parts.length === 3) && parts.every((part) => NUMBER.test(part)) ? null : "must be '<x> <y>' or '<x> <y> <zoom>'";
    }
    case "pref":
      if (PREFS.some((pref) => pref === value)) return null;
      return value.startsWith(PREF_HINT_PREFIX) && ID_PATTERN.test(value.slice(PREF_HINT_PREFIX.length)) ? null : `must be one of ${list(PREFS)} or hint.<name>`;
  }
}

function isList(spec: ValueSpec): spec is readonly string[] {
  return Array.isArray(spec);
}

function valueProblem(spec: ValueSpec, value: string): string | null {
  if (!isList(spec)) return tagProblem(spec, value);
  return spec.includes(value) ? null : `must be one of ${list(spec)}`;
}

function lookup(table: AttrTable, name: string): ValueSpec | undefined {
  return Object.hasOwn(table, name) ? table[name] : undefined;
}

/** The spec of an attribute name for a kind, and which group holds it. */
function attrSpec(spec: KindSpec, name: string): { value: ValueSpec; group: "attrs" | "own" } | undefined {
  const open = lookup(spec.attrs, name);
  if (open !== undefined) return { value: open, group: "attrs" };
  const own = lookup(spec.own, name) ?? lookup(UNIVERSAL_OWN, name);
  return own === undefined ? undefined : { value: own, group: "own" };
}

interface Walk {
  readonly scope: Scope;
  readonly problems: Problem[];
  /** Every id seen so far: a duplicate is a problem. */
  readonly ids: Set<string>;
}

interface Item {
  readonly node: JsonValue | undefined;
  readonly path: string;
}

function add(walk: Walk, path: string, code: ProblemCode, text: string): void {
  if (walk.problems.length < MAX_PROBLEMS) walk.problems.push({ path, code, text });
}

const full = (walk: Walk): boolean => walk.problems.length >= MAX_PROBLEMS;

function checkId(walk: Walk, path: string, id: JsonValue | undefined): void {
  if (id === undefined) return;
  const text = asString(id);
  if (text === undefined || !ID_PATTERN.test(text)) {
    add(walk, `${path}.id`, "id", `an id is text that matches ${ID_PATTERN.source}`);
    return;
  }
  if (walk.ids.has(text)) {
    add(walk, `${path}.id`, "id", `the id ${text} is used twice`);
    return;
  }
  walk.ids.add(text);
}

function checkAttrs(walk: Walk, path: string, name: KindName, spec: KindSpec, attrs: JsonValue | undefined): void {
  if (attrs === undefined) {
    for (const need of spec.required) add(walk, `${path}.attrs`, "attr", `${name} needs the attribute ${need}`);
    return;
  }
  const given = asObject(attrs);
  if (given === undefined) {
    add(walk, `${path}.attrs`, "value", "attrs is an object of text");
    return;
  }
  for (const [attr, raw] of Object.entries(given)) {
    const at = `${path}.attrs.${attr}`;
    const value = asString(raw);
    if (value === undefined) {
      add(walk, at, "value", "an attribute value is text");
      continue;
    }
    if (spec.client.includes(attr)) {
      add(walk, at, "client-attr", `${attr} is the client's own state, a sender never sends it`);
      continue;
    }
    const found = attrSpec(spec, attr);
    if (found === undefined) {
      add(walk, at, "attr", `${name} has no attribute ${attr}`);
      continue;
    }
    if (found.group === "own" && walk.scope === "tricks") {
      add(walk, at, "own-attr", `${attr} is set by Collie's own screens only`);
      continue;
    }
    const problem = valueProblem(found.value, value);
    if (problem !== null) add(walk, at, "value", `${attr} ${problem}`);
  }
  for (const need of spec.required) {
    if (!Object.hasOwn(given, need)) add(walk, `${path}.attrs`, "attr", `${name} needs the attribute ${need}`);
  }
}

function checkChildren(walk: Walk, path: string, name: KindName, spec: KindSpec, kids: JsonValue[], push: (item: Item) => void): void {
  const counts = new Map<string, number>();
  kids.forEach((kid, i) => {
    const at = `${path}.kids[${i}]`;
    const kidKind = asString(asObject(kid)?.kind);
    if (kidKind !== undefined && isKindName(kidKind)) {
      counts.set(kidKind, (counts.get(kidKind) ?? 0) + 1);
      if (!spec.children.includes(kidKind)) add(walk, at, "child", `${name} does not take ${kidKind} as a child`);
      // A row's button is its trailing one.
      if (name === "row" && kidKind === "button" && i !== kids.length - 1) add(walk, at, "child", "the button of a row is the last child");
    }
    push({ node: kid, path: at });
  });
  for (const [kidKind, most] of Object.entries(spec.limits)) {
    if ((counts.get(kidKind) ?? 0) > most) add(walk, `${path}.kids`, "child", `${name} takes at most ${most} ${kidKind}`);
  }
}

function checkNode(walk: Walk, item: Item, push: (item: Item) => void): void {
  const { path } = item;
  const node = asObject(item.node);
  if (node === undefined) {
    add(walk, path, "node", "a node is an object { id?, kind, text?, attrs?, kids? }");
    return;
  }
  for (const key of Object.keys(node)) {
    if (!NODE_KEYS.has(key)) add(walk, `${path}.${key}`, "node", `a node has no field ${key}`);
  }
  checkId(walk, path, node.id);
  const rawKind = asString(node.kind);
  if (rawKind === undefined || !isKindName(rawKind)) {
    add(walk, `${path}.kind`, "kind", rawKind === undefined ? "a node needs a kind" : `${rawKind} is not a kind of the vocabulary`);
    return;
  }
  const spec = KINDS[rawKind];
  if (walk.scope === "tricks" && !spec.open) {
    add(walk, `${path}.kind`, "kind", `${rawKind} is not open to tricks`);
    return;
  }
  checkAttrs(walk, path, rawKind, spec, node.attrs);
  const text = node.text === undefined ? undefined : asString(node.text);
  if (node.text !== undefined) {
    if (text === undefined) add(walk, `${path}.text`, "text", "text is a string");
    else if (!spec.text) add(walk, `${path}.text`, "text", `${rawKind} takes no text`);
    else if (hasControl(text)) add(walk, `${path}.text`, "text", "text must not contain control characters");
  }
  if (spec.textRequired && text === undefined) add(walk, `${path}.text`, "text", `${rawKind} needs a text`);
  if (node.kids === undefined) return;
  const kids = asList(node.kids);
  if (kids === undefined) {
    add(walk, `${path}.kids`, "child", "kids is a list of nodes");
    return;
  }
  if (spec.children.length === 0) {
    add(walk, `${path}.kids`, "child", `${rawKind} holds no children`);
    return;
  }
  if (text !== undefined && kids.length > 0 && !spec.mixed) {
    add(walk, path, "text", `${rawKind} holds text or children, never both`);
  }
  checkChildren(walk, path, rawKind, spec, kids, push);
}

/** Walk in document order: children are pushed in reverse, so the stack pops them first to last. */
function walkTree(walk: Walk, root: JsonValue | undefined, path: string): void {
  const stack: Item[] = [{ node: root, path }];
  const pending: Item[] = [];
  while (!full(walk)) {
    const item = stack.pop();
    if (item === undefined) return;
    pending.length = 0;
    checkNode(walk, item, (kid) => pending.push(kid));
    for (const kid of pending.toReversed()) stack.push(kid);
  }
}

/** Check one node, with everything under it. */
export function validateNode(node: JsonValue | undefined, scope: Scope = "all"): Problem[] {
  const walk: Walk = { scope, problems: [], ids: new Set() };
  walkTree(walk, node, "$");
  return walk.problems;
}

/** Check a list of nodes, as the `view` of a part holds them. An id is used once across the whole list. */
export function validateNodes(nodes: JsonValue | undefined, scope: Scope = "all"): Problem[] {
  const walk: Walk = { scope, problems: [], ids: new Set() };
  const given = asList(nodes);
  if (given === undefined) {
    add(walk, "$", "node", "a view is a list of nodes");
    return walk.problems;
  }
  given.forEach((node, i) => {
    if (!full(walk)) walkTree(walk, node, `$[${i}]`);
  });
  return walk.problems;
}
