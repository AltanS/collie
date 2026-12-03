import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { fixtureViews } from "./fixture-views.ts";
import { asList, asObject, asString, type JsonValue } from "./json.ts";
import { MAX_DEPTH, SPARK_LAST, textForm, type TextForm } from "./text-form.ts";
import { validateNodes } from "./validate.ts";

const PINS = join(import.meta.dir, "text-form.pins");
const UPDATE = process.env.UPDATE_PINS === "1";

/** A form as the pinned file holds it: the lines, then the targets one JSON line each. */
function pinText(form: TextForm): string {
  const body = form.lines.length === 0 ? "" : `${form.lines.join("\n")}\n`;
  if (form.targets.length === 0) return body;
  return `${body}=== targets\n${form.targets.map((t) => JSON.stringify(t)).join("\n")}\n`;
}

const pinPath = (name: string): string => join(PINS, `${name}.txt`);
/** Every string a document holds, so the words it owns can be told. */
function stringsOf(value: JsonValue | undefined): string[] {
  const object = asObject(value);
  if (object !== undefined) return Object.values(object).flatMap(stringsOf);
  const list = asList(value);
  if (list !== undefined) return list.flatMap(stringsOf);
  const text = asString(value);
  return text === undefined ? [] : [text];
}

/** Whether a line holds a control character: below the space, or from DEL through the C1 range. */
function hasControl(line: string): boolean {
  for (const char of line) {
    const code = char.codePointAt(0) ?? 0;
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) return true;
  }
  return false;
}

const form = (node: JsonValue): TextForm => textForm(node);
const lines = (node: JsonValue): string[] => textForm(node).lines;

describe("the pinned text forms", () => {
  if (UPDATE) mkdirSync(PINS, { recursive: true });
  for (const view of fixtureViews()) {
    test(`${view.name} reads as its pin`, () => {
      const actual = pinText(textForm([...view.nodes]));
      if (UPDATE) writeFileSync(pinPath(view.name), actual);
      expect(existsSync(pinPath(view.name)), `no pin for ${view.name}: run UPDATE_PINS=1 bun test tree/text-form.test.ts`).toBe(true);
      expect(actual).toBe(readFileSync(pinPath(view.name), "utf8"));
    });
  }

  test("a pin file has a fixture, and every fixture with a view has a pin", () => {
    const names = fixtureViews().map((view) => `${view.name}.txt`);
    expect(new Set(names).size).toBe(names.length);
    expect(readdirSync(PINS).toSorted()).toEqual(names.toSorted());
  });

  test("a pin holds one line per string, no trailing space, no control character", () => {
    for (const file of readdirSync(PINS)) {
      const text = readFileSync(join(PINS, file), "utf8");
      for (const line of text.split("\n")) {
        expect(line, file).toBe(line.trimEnd());
        expect(hasControl(line), file).toBe(false);
      }
    }
  });
});

describe("every fixture, read live", () => {
  for (const view of fixtureViews()) {
    const nodes = [...view.nodes];
    const result = textForm(nodes);

    test(`${view.name}: the fixture is valid, the form is clean and the numbers run 1 to N in document order`, () => {
      expect(validateNodes(nodes, "tricks")).toEqual([]);
      for (const line of result.lines) {
        expect(line).toBe(line.trimEnd());
        expect(hasControl(line)).toBe(false);
      }
      const marks = result.lines.flatMap((line) => [...line.matchAll(/\[(\d+|-)\]/g)].map((m) => m[1]));
      const numbered = marks.filter((mark) => mark !== "-").map(Number);
      expect(numbered).toEqual(result.targets.map((target) => target.number));
      expect(numbered).toEqual(numbered.map((_, i) => i + 1));
    });

    test(`${view.name}: it adds no word, it is deterministic, and it does not touch the node`, () => {
      const before = JSON.stringify(nodes);
      const own = new Set(stringsOf(nodes).flatMap((text) => text.match(/\p{L}+/gu) ?? []));
      for (const line of result.lines) for (const word of line.match(/\p{L}+/gu) ?? []) expect(own.has(word), `${view.name}: "${word}"`).toBe(true);
      expect(textForm(nodes)).toEqual(result);
      expect(JSON.stringify(nodes)).toBe(before);
    });
  }
});

describe("numbering", () => {
  test("counts up across a whole list of nodes, in document order", () => {
    const result = textForm([
      { kind: "button", attrs: { label: "One", intent: "a" } },
      { kind: "group", attrs: { label: "G" }, kids: [{ kind: "link", text: "Two", attrs: { href: "https://example.org" } }, { kind: "button", attrs: { label: "Three", intent: "c" } }] },
      { kind: "row", text: "Four", attrs: { href: "https://example.org/4" } },
    ]);
    expect(result.lines).toEqual(["[1] One", "G", "  [2] Two (https://example.org)", "  [3] Three", "[4] Four (https://example.org/4)"]);
    expect(result.targets.map((t) => t.number)).toEqual([1, 2, 3, 4]);
    expect(result.targets.map((t) => t.kind)).toEqual(["button", "link", "button", "row"]);
  });

  test("a target carries the node's id and what the tap needs", () => {
    const result = form({ id: "rerun", kind: "button", attrs: { label: "Rerun", intent: "rerun", value: "red", confirm: "Sure?", pressed: "true" } });
    expect(result.targets).toEqual([{ number: 1, id: "rerun", kind: "button", label: "Rerun", intent: "rerun", value: "red", confirm: "Sure?", pressed: "true" }]);
    const copy = form({ kind: "button", attrs: { label: "Copy", does: "copy", value: "text" } });
    expect(copy.targets).toEqual([{ number: 1, kind: "button", label: "Copy", does: "copy", value: "text" }]);
    const link = form({ kind: "link", text: "Pane", attrs: { href: "lodge:w6X:3", rel: "pane" } });
    expect(link.targets).toEqual([{ number: 1, kind: "link", label: "Pane", href: "lodge:w6X:3", rel: "pane" }]);
  });

  test("a control that is off is [-] with no target, and takes no number", () => {
    const result = textForm([
      { kind: "button", attrs: { label: "Off", intent: "x", disabled: "" } },
      { kind: "button", attrs: { label: "On", intent: "y" } },
      { kind: "row", text: "Row off", attrs: { href: "https://example.org", disabled: "later" } },
      { kind: "button", attrs: { label: "Does nothing" } },
    ]);
    expect(result.lines).toEqual(["[-] Off", "[1] On", "[-] Row off", "[-] Does nothing"]);
    expect(result.targets).toHaveLength(1);
  });

  test("a run with an address splits its paragraph and numbers its place", () => {
    const result = form({ kind: "para", kids: [{ kind: "run", text: "See" }, { kind: "run", text: "the log", attrs: { href: "https://example.org/l" } }, { kind: "run", text: "for it." }] });
    expect(result.lines).toEqual(["See", "[1] the log (https://example.org/l)", "for it."]);
    expect(result.targets[0]?.kind).toBe("run");
  });
});

describe("the rules of a line", () => {
  test("inline kinds join with one space; an empty chip adds nothing", () => {
    expect(lines({ kind: "bar", kids: [{ kind: "chip", text: "a" }, { kind: "chip", text: "b" }, { kind: "chip", attrs: { at: "1", clock: "ago" } }, { kind: "chip", text: "c" }] })).toEqual(["a b c"]);
  });

  test("a para's runs sit together as written: a run carries its own spaces", () => {
    const para = (...runs: string[]): JsonValue => ({ kind: "para", kids: runs.map((text) => ({ kind: "run", text })) });
    expect(lines(para("case 24 red", ": draft"))).toEqual(["case 24 red: draft"]);
    expect(lines(para("a ", "b"))).toEqual(["a b"]);
    expect(lines(para("ab", "cd"))).toEqual(["abcd"]);
    expect(lines(para("The core leg replays ", "recorded", " turns. "))).toEqual(["The core leg replays recorded turns."]);
  });

  test("a para collapses white space to one space and trims its ends, as the web view lets it", () => {
    const para = (...runs: string[]): JsonValue => ({ kind: "para", kids: runs.map((text) => ({ kind: "run", text })) });
    expect(lines(para("a  ", "  b"))).toEqual(["a b"]);
    expect(lines(para("  a\tb  "))).toEqual(["a b"]);
    expect(lines({ kind: "para", text: "x   y" })).toEqual(["x y"]);
    expect(lines(para("   ", "  "))).toEqual([]);
  });

  test("a line keeps every inner space and trims only its end", () => {
    const line = (...runs: string[]): JsonValue => ({ kind: "line", kids: runs.map((text) => ({ kind: "run", text })) });
    expect(lines(line("make   ", "ok"))).toEqual(["make   ok"]);
    expect(lines(line("  indent", "   x   "))).toEqual(["  indent   x"]);
  });

  test("a chip next to a run gets one space unless an edge already has white space", () => {
    const bar = (...kids: JsonValue[]): JsonValue => ({ kind: "para", kids });
    const run = (text: string): JsonValue => ({ kind: "run", text });
    const chip = (text: string): JsonValue => ({ kind: "chip", text });
    expect(lines(bar(run("Status"), chip("ok")))).toEqual(["Status ok"]);
    expect(lines(bar(run("Status "), chip("ok")))).toEqual(["Status ok"]);
    expect(lines(bar(chip("ok"), run(" now")))).toEqual(["ok now"]);
    expect(lines(bar(chip("a"), chip("b")))).toEqual(["a b"]);
    expect(lines(bar(run("a"), chip("b"), run("c")))).toEqual(["a b c"]);
  });

  test("a run with an address splits the text in place, and the text around it loses nothing but the ends", () => {
    const run = (text: string, href?: string): JsonValue => ({ kind: "run", text, attrs: href === undefined ? undefined : { href } });
    const result = form({ kind: "para", kids: [run("See "), run("the log", "https://example.org/l"), run(", then  "), run("go.")] });
    expect(result.lines).toEqual(["See", "[1] the log (https://example.org/l)", ", then go."]);
    const mono = form({ kind: "line", kids: [run("a  "), run("x", "https://example.org/x"), run("  b   ")] });
    expect(mono.lines).toEqual(["a", "[1] x (https://example.org/x)", "  b"]);
  });

  test("a list item starts with a dash, and its next lines sit under it", () => {
    const result = lines({ kind: "list", kids: [{ kind: "row", text: "One", attrs: { end: "x" }, kids: [{ kind: "para", text: "second line" }] }, { kind: "row", text: "Two" }] });
    expect(result).toEqual(["- One: x", "    second line", "- Two"]);
  });

  test("a group gives its title and then its children indented by two spaces; a count badge follows", () => {
    expect(lines({ kind: "group", attrs: { label: "Due", badge: "3" }, kids: [{ kind: "row", text: "a" }, { kind: "group", attrs: { label: "Older" }, kids: [{ kind: "row", text: "b" }] }] })).toEqual(["Due (3)", "  a", "  Older", "    b"]);
    expect(lines({ kind: "group", attrs: { badge: "" }, kids: [{ kind: "row", text: "a" }] })).toEqual(["a"]);
  });

  test("a card with a heading is titled by it", () => {
    expect(lines({ kind: "card", kids: [{ kind: "para", text: "Deploy", attrs: { role: "heading" } }, { kind: "para", text: "green" }] })).toEqual(["Deploy", "  green"]);
    expect(lines({ kind: "card", kids: [{ kind: "para", text: "green" }, { kind: "para", text: "done" }] })).toEqual(["green", "done"]);
  });

  test("a table is one line per row, cells joined by a bar, the head first; an empty row gives no line", () => {
    const col = (text: string): JsonValue => ({ kind: "col", text });
    const cell = (text?: string): JsonValue => ({ kind: "cell", text });
    expect(lines({ kind: "table", kids: [col("A"), col("B"), cell("1"), cell("2"), cell(), cell(), cell("x"), cell()] })).toEqual(["A | B", "1 | 2", "x |"]);
  });

  test("a diff keeps its prefixes and names its file; code lines are indented by four spaces and keep their own indent", () => {
    expect(lines({ kind: "diff", text: "@@ -1 +1 @@\n-old\n+new\n same", attrs: { file: "a.ts" } })).toEqual(["a.ts", "@@ -1 +1 @@", "-old", "+new", " same"]);
    expect(lines({ kind: "code", kids: [{ kind: "line", text: "if (x) {" }, { kind: "line", text: "  y();" }, { kind: "line" }, { kind: "line", text: "}" }] })).toEqual(["    if (x) {", "      y();", "", "    }"]);
  });

  test("a value carries its label: a number with its unit, a meter, a compare, a spark", () => {
    expect(lines({ kind: "number", text: "68", attrs: { label: "Load", unit: "%" } })).toEqual(["Load: 68 %"]);
    expect(lines({ kind: "number", text: "3" })).toEqual(["3"]);
    expect(lines({ kind: "meter", attrs: { label: "Disk", value: "0.5" } })).toEqual(["Disk: 50%"]);
    expect(lines({ kind: "meter", attrs: { label: "Disk", value: "3", max: "7" } })).toEqual(["Disk: 3/7"]);
    expect(lines({ kind: "meter", attrs: { label: "Wait", role: "progress" } })).toEqual(["Wait"]);
    expect(lines({ kind: "compare", kids: [{ kind: "image", attrs: { caption: "old" } }, { kind: "image", attrs: { caption: "new" } }] })).toEqual(["old -> new"]);
    const values = Array.from({ length: 20 }, (_, i) => String(i)).join(" ");
    expect(lines({ kind: "spark", attrs: { label: "T", values } })).toEqual([`T: ${Array.from({ length: SPARK_LAST }, (_, i) => String(i + 8)).join(" ")}`]);
  });

  test("a spacer is a blank line, an image gives its text", () => {
    expect(lines({ kind: "spacer" })).toEqual([""]);
    expect(lines({ kind: "image", attrs: { src: "media/a.png", alt: "A chart", w: "1", h: "1" } })).toEqual(["A chart"]);
  });

  test("no trailing space, no control character, a tab and a line break become words, not marks", () => {
    expect(lines({ kind: "para", text: "one  \ntwo\u0007\t" })).toEqual(["one", "two"]);
    expect(lines({ kind: "line", text: "a\tb" })).toEqual(["a   b"]);
    expect(lines({ kind: "line", text: "abcd\te" })).toEqual(["abcd    e"]);
    expect(lines({ kind: "para", text: "a\u001b[31mred" })).toEqual(["a[31mred"]);
    expect(lines({ kind: "para", text: "a b" })).toEqual(["a", "b"]);
  });

  test("no wrapping: a long line stays one string", () => {
    const long = "word ".repeat(300).trim();
    expect(lines({ kind: "para", text: long })).toEqual([long]);
  });

  test("a bullet and a term lead a paragraph", () => {
    expect(lines({ kind: "para", text: "text", attrs: { bullet: "-", term: "Term" } })).toEqual(["- Term: text"]);
  });
});

describe("a node with no words gives no line", () => {
  test("a clock chip with no text, an image with no text, an empty meter, an icon-only mark, an empty table", () => {
    expect(lines({ kind: "chip", attrs: { at: "1", clock: "ago" } })).toEqual([]);
    expect(lines({ kind: "chip", attrs: { icon: "check" } })).toEqual([]);
    expect(lines({ kind: "image", attrs: { src: "media/a.png", alt: "", w: "1", h: "1" } })).toEqual([]);
    expect(lines({ kind: "meter" })).toEqual([]);
    expect(lines({ kind: "mark", own: {} })).toEqual([]);
    expect(lines({ kind: "table", kids: [] })).toEqual([]);
    expect(lines({ kind: "spark", attrs: { values: "" } })).toEqual([]);
    expect(lines({ kind: "button", attrs: { icon: "check", intent: "x" } })).toEqual([]);
  });

  test("a slot the client fills itself gives no line: the terminal view and the input field", () => {
    expect(lines({ kind: "pane", kids: [{ kind: "line", text: "hello" }] })).toEqual([]);
    expect(lines({ kind: "composer" })).toEqual([]);
  });

  test("a secret field gives its label and never its value", () => {
    expect(lines({ kind: "field", attrs: { label: "Token", value: "hunter2", kind: "secret" } })).toEqual(["Token"]);
    expect(lines({ kind: "field", attrs: { label: "Name", value: "Rex" } })).toEqual(["Name: Rex"]);
  });
});

describe("a kind the table knows, outside a trick", () => {
  test("a sheet, a prompt, a tool call and a select read as titled blocks", () => {
    expect(lines({ kind: "sheet", attrs: { title: "Move" }, kids: [{ kind: "button", attrs: { label: "Go", intent: "go" } }] })).toEqual(["Move", "  [1] Go"]);
    expect(lines({ kind: "prompt", attrs: { subject: "Allow?" }, kids: [{ kind: "para", text: "ls" }] })).toEqual(["Allow?", "  ls"]);
    expect(lines({ kind: "tool", attrs: { name: "Read", summary: "a.ts" }, kids: [] })).toEqual(["Read: a.ts"]);
    expect(lines({ kind: "select", attrs: { label: "Lang", value: "en" }, kids: [{ kind: "option", text: "en" }, { kind: "option", text: "de" }] })).toEqual(["Lang: en", "  - en", "  - de"]);
    expect(lines({ kind: "toast", text: "Saved" })).toEqual(["Saved"]);
  });
});

describe("an unknown kind and a bad node", () => {
  test("an unknown kind gives its own text if it has one, else nothing, and does not throw", () => {
    expect(lines({ kind: "carousel", text: "Hello" })).toEqual(["Hello"]);
    expect(lines({ kind: "carousel", kids: [{ kind: "para", text: "inner" }] })).toEqual([]);
    expect(lines({ kind: "carousel" })).toEqual([]);
  });

  test("it never throws on anything that is JSON", () => {
    const junk: JsonValue[] = [null, 1, "x", true, [], {}, { kind: 3 }, { kind: "para", text: 5 }, { kind: "list", kids: "x" }, { kind: "list", kids: [null, 1, "x", {}] }, { kind: "row", attrs: "x" }, { kind: "button", attrs: { label: 4 } }, { kind: "table", kids: [1, { kind: "col" }, { kind: "cell", text: 4 }] }];
    for (const value of junk) expect(() => textForm(value)).not.toThrow();
    expect(textForm(undefined)).toEqual({ lines: [], targets: [] });
  });

  test("it reads at most MAX_DEPTH levels down, and a very deep tree does not overflow", () => {
    let deep: JsonValue = { kind: "para", text: "bottom" };
    for (let i = 0; i < 5000; i++) deep = { kind: "group", kids: [deep] };
    expect(() => textForm(deep)).not.toThrow();
    let shallow: JsonValue = { kind: "para", text: "bottom" };
    for (let i = 0; i < MAX_DEPTH - 2; i++) shallow = { kind: "group", kids: [shallow] };
    expect(textForm(shallow).lines).toEqual(["bottom"]);
  });
});
