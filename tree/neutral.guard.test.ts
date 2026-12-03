// A guard: the shared table holds meaning only. A web element, a markup attribute or a terminal cell
// attribute that enters it fails here. The table says what a node is; a client keeps its own table from
// a kind to its drawing. See the header of `vocabulary.ts`.
//
// THE TWO ALLOW LISTS below are the whole of what is let through, and each entry is tied to a fact:
//   * `KIND_NAME_ALLOW`: a kind name that is also an element name, a name a trick document uses today
//     or one that means what it says. An attribute name or a value may be a plain word that is also an
//     element (`label`, `summary`, `time`); only markup-only elements are refused there.
//   * `TRICK_MARKUP_ATTRS`: attribute names a trick's JSON uses today that are also markup attributes.
//     They stay as they are, because a trick document must not change. The test below ties the list to
//     the trick schema, so it is exactly the names a trick writes, no more.
// An entry that no longer matches anything fails too, so a list never keeps a name it no longer needs.

import { describe, expect, test } from "bun:test";

import { NODE_ATTRS, NODE_KINDS } from "../web/src/lib/tricks/schema.ts";
import { CLOSED_KIND_NAMES, KIND_NAMES, KINDS, UNIVERSAL_OWN, type KindName, type ValueSpec, type ValueTag } from "./vocabulary.ts";

/** Elements that mean markup and nothing else: a box, a run of text, a heading, a list item, a form control. */
const MARKUP_ELEMENTS = new Set([
  "a", "abbr", "article", "aside", "b", "body", "br", "canvas", "circle", "div", "details", "dialog", "em", "fieldset", "figure", "footer", "g", "h1", "h2", "h3", "h4", "h5", "h6", "head", "header", "hgroup", "hr", "html", "i", "iframe", "img", "input", "kbd", "li", "main", "nav", "ol", "optgroup", "p", "path", "picture", "pre", "rect", "s", "samp", "script", "section", "slot", "small", "source", "span", "strong", "sub", "sup", "svg", "tbody", "td", "template", "textarea", "tfoot", "th", "thead", "tr", "u", "ul", "var", "video", "wbr",
]);

/** Elements whose names are also plain words: a label, a table, a meter, a code line, a mark. */
const WORD_ELEMENTS = new Set([
  "address", "area", "audio", "base", "bdi", "bdo", "blockquote", "button", "caption", "cite", "code", "col", "colgroup", "data", "datalist", "dd", "del", "dfn", "dl", "dt", "embed", "figcaption", "form", "ins", "label", "legend", "link", "map", "mark", "menu", "meta", "meter", "noscript", "object", "option", "output", "param", "progress", "q", "rp", "rt", "ruby", "search", "select", "summary", "table", "text", "time", "title", "track",
]);

/** Attributes that exist because of markup: a style hook, an address, a media source, an input hint, an ARIA role. */
const MARKUP_ATTRS = new Set([
  "class", "classname", "style", "id", "href", "src", "srcset", "alt", "rel", "role", "tabindex", "inputmode", "enterkeyhint", "autocomplete", "autocapitalize", "autofocus", "readonly", "pattern", "minlength", "maxlength", "target", "width", "height", "for", "htmlfor", "hidden", "contenteditable", "draggable", "spellcheck", "placeholder", "accept", "download", "action", "method", "type", "onclick", "onchange", "oninput", "onsubmit", "dangerouslysetinnerhtml",
]);

/** Terminal cell words: a colour of a cell, a weight of a cell. A `look` word belongs to a client, not here. */
const CELL_WORDS = new Set(["fg", "bg", "bold", "dim", "italic", "underline", "inverse", "strike", "blink", "reverse", "box"]);
const CELL_PREFIXES = ["fg", "bg", "syn"];

/**
 * A kind name that is also an element's name. These are names a trick's document uses today (`button`,
 * `code`, `col`, `link`, `meter`, `table`) or Collie's own screens' kinds that mean what they say.
 */
const KIND_NAME_ALLOW = ["button", "code", "col", "form", "link", "mark", "meter", "option", "select", "table"];

/**
 * `kind.attribute` pairs a trick's JSON writes today whose name is a markup attribute. One line per
 * word, for what it means here:
 *   href   where a control goes: an address, or a session's key. It makes a control act.
 *   src    which picture of the trick's own media folder an image shows.
 *   alt    the words that stand in for a picture.
 *   rel    what a link's address names: a web page, a file or a pane. It is no link relation.
 *   role   a placement or a part, never an accessibility role: where a bar sits, what a screen line is
 *          for, a meter or a progress (all hints), and a heading or a quote on a paragraph (meaning).
 *   style  the look words of a line or a run. They belong to a client, and `style` is the one name to
 *          rename if the trick format ever gets a version.
 */
const TRICK_MARKUP_ATTRS = ["bar.role", "image.alt", "image.src", "line.role", "line.style", "link.href", "link.rel", "meter.role", "para.role", "row.href", "run.href", "run.style"];

function groupsOf(name: KindName) {
  const spec = KINDS[name];
  return [
    ["attrs", spec.attrs],
    ["own", spec.own],
  ] as const;
}

/** Every attribute name of the table with where it sits, universal ones and the client's own state included. */
function attributeNames(): { where: string; name: string; spec: ValueSpec | undefined }[] {
  const out: { where: string; name: string; spec: ValueSpec | undefined }[] = [];
  for (const kind of KIND_NAMES) {
    for (const [, table] of groupsOf(kind)) {
      for (const [name, attr] of Object.entries(table)) out.push({ where: `${kind}.${name}`, name, spec: attr.value });
    }
    for (const name of KINDS[kind].client) out.push({ where: `${kind}.${name} (client)`, name, spec: undefined });
  }
  for (const [name, attr] of Object.entries(UNIVERSAL_OWN)) out.push({ where: `*.${name}`, name, spec: attr.value });
  return out;
}

function isList(spec: ValueSpec): spec is readonly string[] {
  return Array.isArray(spec);
}

function valuesOf(spec: ValueSpec | undefined): string[] {
  return spec === undefined || !isList(spec) ? [] : [...spec];
}

const TAGS: readonly ValueTag[] = ["text", "free", "flag", "whole", "number", "numbers", "instant", "address", "url", "id", "scope", "look", "icon", "intent", "badge", "focus", "pref"];

const isCellWord = (word: string): boolean => CELL_WORDS.has(word) || CELL_PREFIXES.some((prefix) => word.startsWith(`${prefix}-`));

describe("the shared table is neutral", () => {
  test("a kind holds no field that names a drawing: no element, no class, no style", () => {
    const fields = new Set(Object.keys(KINDS.card));
    expect([...fields].toSorted()).toEqual(["attrs", "children", "client", "limits", "mixed", "open", "own", "required", "text", "textRequired", "tier"]);
    for (const name of KIND_NAMES) expect(Object.keys(KINDS[name]).toSorted()).toEqual([...fields].toSorted());
  });

  test("a kind name that is also an element is one of the listed names", () => {
    const hits: string[] = KIND_NAMES.filter((name) => MARKUP_ELEMENTS.has(name) || WORD_ELEMENTS.has(name));
    expect(hits.toSorted()).toEqual([...KIND_NAME_ALLOW].toSorted());
  });

  test("an attribute name is no markup element and no markup attribute, but the names a trick writes", () => {
    const written = new Set<string>();
    for (const { where, name } of attributeNames()) {
      const [kind] = where.split(".");
      const pair = `${kind}.${name}`;
      if (MARKUP_ATTRS.has(name)) {
        expect(TRICK_MARKUP_ATTRS, `${where} is a markup attribute name`).toContain(pair);
        written.add(pair);
        continue;
      }
      expect(MARKUP_ELEMENTS.has(name), `${where} is an element name`).toBe(false);
    }
    // Every listed pair is in the table, so the list holds no name the table no longer has.
    expect([...written].toSorted()).toEqual([...TRICK_MARKUP_ATTRS].toSorted());
  });

  test("the names a trick writes that are markup attributes are exactly the allow list", () => {
    const fromSchema = Object.entries(NODE_ATTRS)
      .flatMap(([kind, names]) => names.map((name) => `${kind}.${name}`))
      .filter((pair) => MARKUP_ATTRS.has(pair.split(".")[1] ?? ""));
    expect(fromSchema.toSorted()).toEqual([...TRICK_MARKUP_ATTRS].toSorted());
  });

  test("every name a trick writes is in the table, on the same kind", () => {
    for (const kind of NODE_KINDS) {
      const names = NODE_ATTRS[kind];
      for (const name of names) expect(Object.hasOwn(KINDS[kind].attrs, name), `${kind}.${name}`).toBe(true);
      expect(Object.keys(KINDS[kind].attrs).toSorted(), kind).toEqual([...names].toSorted());
    }
  });

  test("a value in a closed list is no markup attribute, no markup element and no terminal cell word", () => {
    let count = 0;
    for (const { where, spec } of attributeNames()) {
      for (const value of valuesOf(spec)) {
        count += 1;
        expect(MARKUP_ATTRS.has(value), `${where} = ${value}`).toBe(false);
        expect(MARKUP_ELEMENTS.has(value), `${where} = ${value}`).toBe(false);
        expect(isCellWord(value), `${where} = ${value}`).toBe(false);
      }
    }
    expect(count).toBeGreaterThan(100);
  });

  test("no attribute name is a terminal cell word", () => {
    for (const { where, name } of attributeNames()) expect(isCellWord(name), where).toBe(false);
  });

  test("a value type that names a drawing does not exist: the look words and the icon words belong to a client", () => {
    for (const { where, spec } of attributeNames()) {
      if (spec === undefined || isList(spec)) continue;
      expect(TAGS, where).toContain(spec);
    }
    expect(KINDS.line.attrs.style?.value).toBe("look");
    expect(KINDS.run.attrs.style?.value).toBe("look");
  });

  test("the closed kinds are the ones Collie's own screens use: chrome, the agent's content, the terminal slot, the input slot", () => {
    expect([...CLOSED_KIND_NAMES].toSorted()).toEqual(["chat", "composer", "field", "form", "mark", "option", "pane", "prompt", "screen", "select", "sheet", "think", "toast", "tool", "turn"]);
  });

  test("the guard itself catches a web word: a planted attribute name, element and cell word are each refused", () => {
    expect(MARKUP_ATTRS.has("inputmode")).toBe(true);
    expect(MARKUP_ATTRS.has("class")).toBe(true);
    expect(MARKUP_ELEMENTS.has("div")).toBe(true);
    expect(MARKUP_ELEMENTS.has("span")).toBe(true);
    expect(isCellWord("fg-red")).toBe(true);
    expect(isCellWord("bold")).toBe(true);
    expect(isCellWord("syn-keyword")).toBe(true);
    expect(isCellWord("background")).toBe(false);
    expect(isCellWord("fgx")).toBe(false);
  });
});
