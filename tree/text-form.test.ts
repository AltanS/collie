import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { isHiddenChar } from "../web/src/lib/hidden-chars.ts";
import { SMALL_CASES } from "./corpus-cases.ts";
import { fixtureViews } from "./fixture-views.ts";
import { asList, asObject, asString, type JsonValue } from "./json.ts";
import { NOTED_ATTRS, SPARK_LAST, TARGET_FIELDS, TEXT_FORM_KINDS, TEXT_FORM_VERSION, textForm, type TextForm } from "./text-form.ts";
import { validateNodes } from "./validate.ts";
import { INVISIBLE_RANGES, KINDS, KIND_NAMES, MAX_DEPTH, type KindName, type ValueTag } from "./vocabulary.ts";

const CORPUS = join(import.meta.dir, "corpus");
const UPDATE = process.env.UPDATE_CORPUS === "1";

// ---------------------------------------------------------------------------------------------- the corpus
/** One case of the corpus: the trick fixtures first, then the small cases of the rules. */
const CASES: { name: string; nodes: JsonValue[] }[] = [...fixtureViews().map((view) => ({ name: view.name, nodes: [...view.nodes] })), ...SMALL_CASES.map((c) => ({ name: c.name, nodes: [...c.nodes] }))];

/** The characters a corpus file shows as an escape, so a reader of the file sees what is in it: DEL and the C1 controls, the soft hyphen, the format characters, the line and paragraph separators, the byte order mark, the tag block. */
const ESCAPED_RANGES: readonly (readonly [number, number])[] = [
  [0x7f, 0x9f],
  [0xad, 0xad],
  [0x61c, 0x61c],
  [0x180e, 0x180e],
  [0x200b, 0x200f],
  [0x2028, 0x202e],
  [0x2060, 0x206f],
  [0xfeff, 0xfeff],
  [0xfff9, 0xfffb],
  [0xe0000, 0xe0fff],
];

/** JSON for a file: two spaces, and every character of ESCAPED_RANGES written as an escape. */
function jsonFile(value: JsonValue): string {
  let out = "";
  for (const char of JSON.stringify(value, null, 2)) {
    const code = char.codePointAt(0) ?? 0;
    out += ESCAPED_RANGES.some(([from, to]) => code >= from && code <= to) ? surrogates(char) : char;
  }
  return `${out}\n`;
}

/** A character as the escapes of its UTF-16 units. */
function surrogates(char: string): string {
  let out = "";
  for (let i = 0; i < char.length; i++) out += `${String.fromCharCode(92)}u${char.charCodeAt(i).toString(16).padStart(4, "0")}`;
  return out;
}

/** The lines as the `.txt` file holds them: one per line, and a final line break when there is a line. */
const linesFile = (lines: readonly string[]): string => (lines.length === 0 ? "" : `${lines.join("\n")}\n`);
const linesOfFile = (file: string): string[] => (file === "" ? [] : file.slice(0, -1).split("\n"));

/** The rest of a result, as the `.out.json` file holds it. */
const outOf = (form: TextForm): JsonValue => JSON.parse(JSON.stringify({ version: form.version, truncated: form.truncated, targets: form.targets, notes: form.notes }));

const path = (name: string, ending: string): string => join(CORPUS, `${name}.${ending}`);

describe("the corpus: input, lines and the rest, one file each, for a client in any language", () => {
  if (UPDATE) {
    rmSync(CORPUS, { recursive: true, force: true });
    mkdirSync(CORPUS, { recursive: true });
    for (const { name, nodes } of CASES) {
      const form = textForm(nodes);
      writeFileSync(path(name, "json"), jsonFile(nodes));
      writeFileSync(path(name, "txt"), linesFile(form.lines));
      writeFileSync(path(name, "out.json"), jsonFile(outOf(form)));
    }
  }

  for (const { name, nodes } of CASES) {
    test(`${name}: the input, the lines and the rest are the files`, () => {
      for (const ending of ["json", "txt", "out.json"]) expect(existsSync(path(name, ending)), `no ${name}.${ending}: run UPDATE_CORPUS=1 bun test tree/text-form.test.ts`).toBe(true);
      expect(JSON.parse(readFileSync(path(name, "json"), "utf8")), "the input file is the case").toEqual(JSON.parse(JSON.stringify(nodes)));
      const form = textForm(JSON.parse(readFileSync(path(name, "json"), "utf8")));
      expect(form.lines).toEqual(linesOfFile(readFileSync(path(name, "txt"), "utf8")));
      expect(readFileSync(path(name, "txt"), "utf8")).toBe(linesFile(form.lines));
      expect(readFileSync(path(name, "out.json"), "utf8")).toBe(jsonFile(outOf(form)));
    });
  }

  test("the folder holds the three files of every case and nothing else, and the old pins are gone", () => {
    const names = CASES.map((c) => c.name);
    expect(new Set(names).size).toBe(names.length);
    expect(readdirSync(CORPUS).toSorted()).toEqual(names.flatMap((name) => [`${name}.json`, `${name}.out.json`, `${name}.txt`]).toSorted());
    expect(existsSync(join(import.meta.dir, "text-form.pins"))).toBe(false);
  });

  test("a case file holds no hidden character, and a line file no control character but the tab", () => {
    for (const file of readdirSync(CORPUS)) {
      const text = readFileSync(join(CORPUS, file), "utf8");
      for (const char of text) {
        const code = char.codePointAt(0) ?? 0;
        if (char === "\n" || char === "\t") continue;
        expect(isHiddenChar(char), `${file}: U+${code.toString(16)}`).toBe(false);
      }
    }
  });

  test("every rule has a case, and a case holds one thing: there are small cases for the rules of the header", () => {
    const names = SMALL_CASES.map((c) => c.name);
    for (const rule of ["inline-link", "block-controls", "off-with-reason", "inert-button", "fence-code", "fence-diff", "table", "chips", "heading-and-quote", "select", "hidden-characters", "unknown-container", "tabs", "meter", "notes", "context", "target-fields", "blank-ends", "depth-cap", "depth-edge", "para-line-breaks"]) {
      expect(names, rule).toContain(`rule.${rule}`);
    }
  });
});

// ---------------------------------------------------------------------------------------------- helpers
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

interface Fenced {
  readonly outside: string[];
  readonly inside: string[];
}

/** The lines outside every fence, and the lines inside them. */
function fenceSplit(lines: readonly string[]): Fenced {
  const outside: string[] = [];
  const inside: string[] = [];
  let open = false;
  for (const line of lines) {
    const mark = line.trimStart().startsWith("```");
    if (mark) {
      open = !open;
      outside.push(line);
    } else (open ? inside : outside).push(line);
  }
  return { outside, inside };
}

const form = (node: JsonValue): TextForm => textForm(node);
const lines = (node: JsonValue): string[] => textForm(node).lines;
const run = (text: string, href?: string): JsonValue => ({ kind: "run", text, attrs: href === undefined ? undefined : { href } });

// ---------------------------------------------------------------------------------------------- every fixture
describe("every fixture, read live", () => {
  for (const view of fixtureViews()) {
    const nodes = [...view.nodes];
    const result = textForm(nodes);

    test(`${view.name}: the fixture is valid, the form is clean and the numbers run 1 to N in document order`, () => {
      expect(validateNodes(nodes, "open")).toEqual([]);
      const { outside } = fenceSplit(result.lines);
      for (const line of outside) {
        expect(line).toBe(line.trimEnd());
        expect(hasControl(line)).toBe(false);
      }
      const marks = outside.flatMap((line) => [...line.matchAll(/\[(\d+|-)\]/g)].map((m) => m[1]));
      const numbered = marks.filter((mark) => mark !== "-").map(Number);
      expect(numbered).toEqual(result.targets.map((target) => target.number));
      expect(numbered).toEqual(numbered.map((_, i) => i + 1));
    });

    test(`${view.name}: every target and every note sits on a line that exists, and the form says its version`, () => {
      expect(result.version).toBe(TEXT_FORM_VERSION);
      for (const target of result.targets) expect(result.lines[target.line], `target ${target.number}`).toContain(`[${target.number}]`);
      for (const note of result.notes) {
        expect(note.line).toBeGreaterThanOrEqual(0);
        expect(note.line).toBeLessThan(result.lines.length);
      }
      expect(result.notes.map((note) => note.line)).toEqual(result.notes.map((note) => note.line).toSorted((a, b) => a - b));
      expect(result.truncated).toBe(false);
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

// ---------------------------------------------------------------------------------------------- the contract
describe("the contract of the result", () => {
  test("the result holds the version, the lines, the targets, the notes and whether the depth cap cut something", () => {
    expect(TEXT_FORM_VERSION).toBe(1);
    expect(Object.keys(textForm([]))).toEqual(["version", "lines", "targets", "notes", "truncated"]);
    expect(textForm([])).toEqual({ version: 1, lines: [], targets: [], notes: [], truncated: false });
    expect(textForm(undefined)).toEqual({ version: 1, lines: [], targets: [], notes: [], truncated: false });
  });

  test("a target carries its number, its line, its id, its kind, its words, the title of its container and what makes it act", () => {
    const result = form({ kind: "group", attrs: { label: "Legs" }, kids: [{ kind: "row", text: "case 24", kids: [{ id: "rerun", kind: "button", attrs: { label: "Rerun", intent: "rerun", value: "red", confirm: "Sure?", pressed: "true" } }] }] });
    expect(result.lines).toEqual(["Legs", "  case 24", "    [1] Rerun"]);
    expect(result.targets).toEqual([{ number: 1, line: 2, id: "rerun", kind: "button", label: "Rerun", context: "case 24", intent: "rerun", value: "red", confirm: "Sure?", pressed: "true" }]);
    expect(result.notes).toEqual([
      { line: 2, kind: "button", attr: "pressed", value: "true" },
      { line: 2, kind: "button", attr: "confirm", value: "Sure?" },
    ]);
    const copy = form({ kind: "button", attrs: { label: "Copy", does: "copy", value: "text" } });
    expect(copy.targets).toEqual([{ number: 1, line: 0, kind: "button", label: "Copy", does: "copy", value: "text" }]);
    const link = form({ kind: "link", text: "Pane", attrs: { href: "lodge:w6X:3", rel: "pane" } });
    expect(link.targets).toEqual([{ number: 1, line: 0, kind: "link", label: "Pane", href: "lodge:w6X:3", rel: "pane" }]);
  });

  test("every attribute of the table that makes a control act is a field of a target; an input acts through its own, and gives no target", () => {
    const acting = new Set<string>();
    for (const name of ["button", "link", "row", "run", "image"] as const) {
      for (const table of [KINDS[name].attrs, KINDS[name].own]) {
        for (const [attr, spec] of Object.entries(table)) if (spec.acts) acting.add(attr);
      }
    }
    const fields: readonly string[] = TARGET_FIELDS;
    for (const attr of acting) expect(fields, attr).toContain(attr);
    for (const extra of ["value", "confirm", "pressed", "rel"]) expect(fields).toContain(extra);
  });

  test("a control is a node with an attribute that makes it act: a button with none is off, whatever its other attributes", () => {
    for (const attr of ["intent", "does", "key", "opens", "pref", "holds", "repeat"]) {
      const value = attr === "does" ? "copy" : attr === "pref" ? "theme" : attr === "repeat" ? "" : "go";
      expect(form({ kind: "button", attrs: { label: "Go", [attr]: value } }).lines, attr).toEqual(["[1] Go"]);
    }
    for (const attr of ["value", "confirm", "pressed", "tone", "icon", "hint", "badge"]) {
      expect(form({ kind: "button", attrs: { label: "Go", [attr]: attr === "badge" ? "" : "x" } }).lines, attr).toEqual(["[-] Go"]);
    }
  });

  test("an input gives its text and never a target", () => {
    const result = textForm([{ kind: "field", attrs: { label: "Name", value: "Rex", intent: "save", pref: "theme" } }, { kind: "select", attrs: { label: "L", value: "a", intent: "x" }, kids: [{ kind: "option", text: "a" }] }, { kind: "composer", attrs: { intent: "send" } }]);
    expect(result.targets).toEqual([]);
    expect(result.lines).toEqual(["Name: Rex", "L: a", "  * a"]);
  });

  test("the notes are raw values for what has a meaning and no words, on the first line of the node", () => {
    expect([...NOTED_ATTRS]).toEqual(["pressed", "tone", "state", "current", "who", "confirm"]);
    const result = form({ kind: "group", attrs: { label: "G" }, kids: [{ kind: "row", text: "x", attrs: { tone: "danger", state: "working", current: "" } }, { kind: "row", text: "y", attrs: { tone: "ok" } }, { kind: "turn", attrs: { who: "agent" }, kids: [{ kind: "para", text: "said" }] }] });
    expect(result.lines).toEqual(["G", "  x", "  y", "  said"]);
    expect(result.notes).toEqual([
      { line: 1, kind: "row", attr: "tone", value: "danger" },
      { line: 1, kind: "row", attr: "state", value: "working" },
      { line: 1, kind: "row", attr: "current", value: "" },
      { line: 3, kind: "turn", attr: "who", value: "agent" },
    ]);
    // A node with no line has no notes.
    expect(form({ kind: "mark", attrs: { state: "lost" } }).notes).toEqual([]);
    expect(form({ kind: "chip", attrs: { tone: "warn", at: "1", clock: "ago" } }).notes).toEqual([]);
  });

  test("a chip's note sits on the line of the chips it joined", () => {
    const result = form({ kind: "bar", kids: [{ kind: "chip", text: "a" }, { kind: "chip", text: "b", attrs: { state: "done" } }] });
    expect(result.lines).toEqual(["a, b"]);
    expect(result.notes).toEqual([{ line: 0, kind: "chip", attr: "state", value: "done" }]);
  });
});

// ---------------------------------------------------------------------------------------------- the rules
describe("numbering", () => {
  test("counts up across a whole list of nodes, in document order", () => {
    const result = textForm([
      { kind: "button", attrs: { label: "One", intent: "a" } },
      { kind: "group", attrs: { label: "G" }, kids: [{ kind: "link", text: "Two", attrs: { href: "https://example.org" } }, { kind: "button", attrs: { label: "Three", intent: "c" } }] },
      { kind: "row", text: "Four", attrs: { href: "https://example.org/4" } },
    ]);
    expect(result.lines).toEqual(["[1] One", "G", "  [2] Two <https://example.org>", "  [3] Three", "[4] Four <https://example.org/4>"]);
    expect(result.targets.map((t) => t.number)).toEqual([1, 2, 3, 4]);
    expect(result.targets.map((t) => t.line)).toEqual([0, 2, 3, 4]);
    expect(result.targets.map((t) => t.kind)).toEqual(["button", "link", "button", "row"]);
  });

  test("a control that is off is [-] with no target, and takes no number; the reason follows in parentheses", () => {
    const result = textForm([
      { kind: "button", attrs: { label: "Off", intent: "x", disabled: "" } },
      { kind: "button", attrs: { label: "On", intent: "y" } },
      { kind: "row", text: "Row off", attrs: { href: "https://example.org", disabled: "later" } },
      { kind: "button", attrs: { label: "Does nothing" } },
      { kind: "button", attrs: { label: "Rerun", intent: "r", badge: "2", disabled: "no free runner" } },
    ]);
    expect(result.lines).toEqual(["[-] Off", "[1] On", "[-] Row off (later)", "[-] Does nothing", "[-] Rerun (2) (no free runner)"]);
    expect(result.targets).toHaveLength(1);
  });

  test("a run or a link with an address inside a para or a line stays in its line, with the address in angle brackets", () => {
    const result = form({ kind: "para", kids: [run("See "), run("the log", "https://example.org/l"), run(" for details.")] });
    expect(result.lines).toEqual(["See [1] the log <https://example.org/l> for details."]);
    expect(result.targets[0]).toEqual({ number: 1, line: 0, kind: "run", label: "the log", href: "https://example.org/l" });
    const link = form({ kind: "para", kids: [run("Open"), { kind: "link", text: "the pane", attrs: { href: "lodge:w6X:3", rel: "pane" }, id: "pane" }, run(" now")] });
    expect(link.lines).toEqual(["Open [1] the pane <lodge:w6X:3> now"]);
    expect(link.targets[0]).toEqual({ number: 1, line: 0, id: "pane", kind: "link", label: "the pane", href: "lodge:w6X:3", rel: "pane" });
    const mono = form({ kind: "line", kids: [run("  at "), run("a.ts:3", "https://example.org/a"), run("  (here)")] });
    expect(mono.lines).toEqual(["  at [1] a.ts:3 <https://example.org/a>  (here)"]);
  });

  test("an inline control on a later line of its paragraph says that line", () => {
    const result = form({ kind: "para", kids: [run("first\nsecond "), run("here", "https://example.org/l")] });
    expect(result.lines).toEqual(["first", "second [1] here <https://example.org/l>"]);
    expect(result.targets[0]?.line).toBe(1);
  });

  test("only a block-level link or button gets its own line: a link in a bar does", () => {
    const result = form({ kind: "bar", kids: [{ kind: "chip", text: "a" }, { kind: "link", text: "Docs", attrs: { href: "https://example.org" } }, { kind: "chip", text: "b" }] });
    expect(result.lines).toEqual(["a", "[1] Docs <https://example.org>", "b"]);
  });
});

describe("the rules of a line", () => {
  test("two chips join with a comma; a chip next to a run gets one space; an empty chip adds nothing", () => {
    expect(lines({ kind: "bar", kids: [{ kind: "chip", text: "a" }, { kind: "chip", text: "b" }, { kind: "chip", attrs: { at: "1", clock: "ago" } }, { kind: "chip", text: "c" }] })).toEqual(["a, b, c"]);
    const para = (...kids: JsonValue[]): JsonValue => ({ kind: "para", kids });
    const chip = (text: string): JsonValue => ({ kind: "chip", text });
    expect(lines(para(run("Status"), chip("ok")))).toEqual(["Status ok"]);
    expect(lines(para(run("Status "), chip("ok")))).toEqual(["Status ok"]);
    expect(lines(para(chip("ok"), run(" now")))).toEqual(["ok now"]);
    expect(lines(para(chip("a"), chip("b")))).toEqual(["a, b"]);
    expect(lines(para(run("a"), chip("b"), run("c")))).toEqual(["a b c"]);
  });

  test("a para's runs sit together as written: a run carries its own spaces", () => {
    const para = (...runs: string[]): JsonValue => ({ kind: "para", kids: runs.map((text) => run(text)) });
    expect(lines(para("case 24 red", ": draft"))).toEqual(["case 24 red: draft"]);
    expect(lines(para("a ", "b"))).toEqual(["a b"]);
    expect(lines(para("ab", "cd"))).toEqual(["abcd"]);
    expect(lines(para("The core leg replays ", "recorded", " turns. "))).toEqual(["The core leg replays recorded turns."]);
  });

  test("a para collapses white space to one space and trims its ends, as the web view lets it, and keeps its own line breaks", () => {
    const para = (...runs: string[]): JsonValue => ({ kind: "para", kids: runs.map((text) => run(text)) });
    expect(lines(para("a  ", "  b"))).toEqual(["a b"]);
    expect(lines(para("  a\tb  "))).toEqual(["a b"]);
    expect(lines({ kind: "para", text: "x   y" })).toEqual(["x y"]);
    expect(lines(para("   ", "  "))).toEqual([]);
    expect(lines({ kind: "para", text: "a\n\n\nb" })).toEqual(["a", "", "", "b"]);
    expect(lines({ kind: "para", text: "\n\nlead\ntrail\n\n" })).toEqual(["lead", "trail"]);
  });

  test("a line keeps every inner space and trims only its end", () => {
    const line = (...runs: string[]): JsonValue => ({ kind: "line", kids: runs.map((text) => run(text)) });
    expect(lines(line("make   ", "ok"))).toEqual(["make   ok"]);
    expect(lines(line("  indent", "   x   "))).toEqual(["  indent   x"]);
  });

  test("a list item starts with a dash, and its next lines sit under it", () => {
    const result = lines({ kind: "list", kids: [{ kind: "row", text: "One", attrs: { end: "x" }, kids: [{ kind: "para", text: "second line" }] }, { kind: "row", text: "Two" }] });
    expect(result).toEqual(["- One: x", "    second line", "- Two"]);
  });

  test("a group gives its title and then its children indented by two spaces; a count badge follows", () => {
    expect(lines({ kind: "group", attrs: { label: "Due", badge: "3" }, kids: [{ kind: "row", text: "a" }, { kind: "group", attrs: { label: "Older" }, kids: [{ kind: "row", text: "b" }] }] })).toEqual(["Due (3)", "  a", "  Older", "    b"]);
    expect(lines({ kind: "group", attrs: { badge: "" }, kids: [{ kind: "row", text: "a" }] })).toEqual(["a"]);
  });

  test("a card with a heading is titled by it, and a heading elsewhere starts with a hash", () => {
    expect(lines({ kind: "card", kids: [{ kind: "para", text: "Deploy", attrs: { role: "heading" } }, { kind: "para", text: "green" }] })).toEqual(["Deploy", "  green"]);
    expect(lines({ kind: "card", kids: [{ kind: "para", text: "green" }, { kind: "para", text: "Deploy", attrs: { role: "heading" } }] })).toEqual(["green", "# Deploy"]);
    expect(lines({ kind: "para", text: "Title", attrs: { role: "heading" } })).toEqual(["# Title"]);
    expect(lines({ kind: "para", text: "a\n\nb", attrs: { role: "quote" } })).toEqual(["> a", ">", "> b"]);
  });

  test("a table has a separator after its head row, and a bar in a cell is written with a backslash", () => {
    const col = (text: string): JsonValue => ({ kind: "col", text });
    const cell = (text?: string): JsonValue => ({ kind: "cell", text });
    expect(lines({ kind: "table", kids: [col("A"), col("B"), cell("1"), cell("2"), cell(), cell(), cell("x"), cell()] })).toEqual(["A | B", "--- | ---", "1 | 2", "x |"]);
    expect(lines({ kind: "table", kids: [col("a|b"), cell("x|y")] })).toEqual(["a\\|b", "---", "x\\|y"]);
    expect(lines({ kind: "table", kids: [cell("one"), cell("two")] })).toEqual(["one", "two"]);
  });

  test("code and a diff are fenced, with the language or the file after the opening fence, and the lines as given", () => {
    expect(lines({ kind: "diff", text: "@@ -1 +1 @@\n-old  \n+new\n same", attrs: { file: "a.ts" } })).toEqual(["```a.ts", "@@ -1 +1 @@", "-old  ", "+new", " same", "```"]);
    expect(lines({ kind: "code", attrs: { lang: "ts" }, kids: [{ kind: "line", text: "if (x) {" }, { kind: "line", text: "\ty();  " }, { kind: "line" }, { kind: "line", text: "}" }] })).toEqual(["```ts", "if (x) {", "\ty();  ", "", "}", "```"]);
    expect(lines({ kind: "code", kids: [{ kind: "line", text: "x" }] })).toEqual(["```", "x", "```"]);
    expect(lines({ kind: "code", kids: [] })).toEqual([]);
    expect(lines({ kind: "diff", text: "" })).toEqual([]);
  });

  test("a fence still has no control or hidden character, and a container indents the whole fence", () => {
    expect(lines({ kind: "code", kids: [{ kind: "line", text: "a\u0007b\u200bc\td" }] })).toEqual(["```", "abc\td", "```"]);
    expect(lines({ kind: "group", attrs: { label: "G" }, kids: [{ kind: "code", kids: [{ kind: "line", text: "x  " }] }] })).toEqual(["G", "  ```", "  x  ", "  ```"]);
  });

  test("a selected option starts with a star and the others with a dash", () => {
    const select = { kind: "select", attrs: { label: "Lang", value: "de" }, kids: [{ kind: "option", text: "English", attrs: { value: "en" } }, { kind: "option", text: "Deutsch", attrs: { value: "de" } }] };
    expect(lines(select)).toEqual(["Lang: de", "  - English", "  * Deutsch"]);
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

  test("a meter with no max reads its value as the web view does: a part of 1, clamped, rounded half up, by the table's number rule", () => {
    const percent = (value: string): string[] => lines({ kind: "meter", attrs: { value } });
    expect(percent("0.125")).toEqual(["13%"]);
    expect(percent("0.005")).toEqual(["1%"]);
    expect(percent("0.004")).toEqual(["0%"]);
    expect(percent(".5")).toEqual(["50%"]);
    expect(percent("+0.25")).toEqual(["25%"]);
    expect(percent("1e-1")).toEqual(["10%"]);
    expect(percent("1e3")).toEqual(["100%"]);
    expect(percent("-1")).toEqual(["0%"]);
    expect(percent("abc")).toEqual([]);
    expect(percent("0x10")).toEqual([]);
    expect(percent("")).toEqual([]);
    expect(percent("1e999")).toEqual([]);
  });

  test("a spacer is a blank line, an image gives its text, and the whole form has no blank line at either end", () => {
    expect(lines({ kind: "spacer" })).toEqual([]);
    expect(lines([{ kind: "spacer" }, { kind: "para", text: "a" }, { kind: "spacer" }, { kind: "para", text: "b" }, { kind: "spacer" }])).toEqual(["a", "", "b"]);
    expect(lines({ kind: "image", attrs: { src: "media/a.png", alt: "A chart", w: "1", h: "1" } })).toEqual(["A chart"]);
  });

  test("no trailing space, no control character, a tab and a line break become words, not marks", () => {
    expect(lines({ kind: "para", text: "one  \ntwo\u0007\t" })).toEqual(["one", "two"]);
    expect(lines({ kind: "line", text: "a\tb" })).toEqual(["a   b"]);
    expect(lines({ kind: "line", text: "abcd\te" })).toEqual(["abcd    e"]);
    expect(lines({ kind: "para", text: "a\u001b[31mred" })).toEqual(["a[31mred"]);
    expect(lines({ kind: "para", text: "a b" })).toEqual(["a b"]);
    expect(lines({ kind: "para", text: "a\r\nb\rc\u2028d\u2029e\u0085f" })).toEqual(["a", "b", "c", "d", "e", "f"]);
  });

  test("no wrapping: a long line stays one string", () => {
    const long = "word ".repeat(300).trim();
    expect(lines({ kind: "para", text: long })).toEqual([long]);
  });

  test("a bullet and a term lead a paragraph", () => {
    expect(lines({ kind: "para", text: "text", attrs: { bullet: "-", term: "Term" } })).toEqual(["- Term: text"]);
  });
});

describe("hidden characters", () => {
  test("the bidi and zero-width format characters, the isolates, the byte order mark and the tag block are removed", () => {
    const hidden = ["\u200b", "\u200c", "\u200d", "\u200e", "\u200f", "\u202a", "\u202b", "\u202c", "\u202d", "\u202e", "\u2060", "\u2066", "\u2067", "\u2068", "\u2069", "\ufeff", "\u{e0000}", "\u{e0041}", "\u{e007f}"];
    for (const char of hidden) expect(lines({ kind: "para", text: `a${char}b` }), `U+${char.codePointAt(0)?.toString(16)}`).toEqual(["ab"]);
    expect(lines({ kind: "chip", text: "\u200b\u200b" })).toEqual([]);
  });

  test("this folder's list of them is held to web/src/lib/hidden-chars.ts: every code point of it is hidden there", () => {
    for (const range of INVISIBLE_RANGES) {
      for (let code = range.from; code <= range.to; code++) expect(isHiddenChar(String.fromCodePoint(code)), `U+${code.toString(16)}`).toBe(true);
    }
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
    expect(lines({ kind: "select", attrs: { label: "Lang", value: "en" }, kids: [{ kind: "option", text: "en" }, { kind: "option", text: "de" }] })).toEqual(["Lang: en", "  * en", "  - de"]);
    expect(lines({ kind: "toast", text: "Saved" })).toEqual(["Saved"]);
  });

  test("the form reads every kind of the table by an explicit rule, and a kind added to the table without one fails here", () => {
    expect([...TEXT_FORM_KINDS].toSorted()).toEqual([...KIND_NAMES].toSorted());
  });
});

describe("an unknown kind and a bad node", () => {
  test("an unknown kind gives its own text, and then its children, so a control in a newer container is not lost", () => {
    expect(lines({ kind: "carousel", text: "Hello" })).toEqual(["Hello"]);
    expect(lines({ kind: "carousel", kids: [{ kind: "para", text: "inner" }] })).toEqual(["inner"]);
    expect(lines({ kind: "carousel" })).toEqual([]);
    const result = form({ kind: "carousel", text: "Newer", kids: [{ kind: "button", attrs: { label: "Inside", intent: "go" } }] });
    expect(result.lines).toEqual(["Newer", "  [1] Inside"]);
    expect(result.targets).toHaveLength(1);
  });

  test("it never throws on anything that is JSON", () => {
    const junk: JsonValue[] = [null, 1, "x", true, [], {}, { kind: 3 }, { kind: "para", text: 5 }, { kind: "list", kids: "x" }, { kind: "list", kids: [null, 1, "x", {}] }, { kind: "row", attrs: "x" }, { kind: "button", attrs: { label: 4 } }, { kind: "table", kids: [1, { kind: "col" }, { kind: "cell", text: 4 }] }];
    for (const value of junk) expect(() => textForm(value)).not.toThrow();
  });

  test("it reads at most MAX_DEPTH levels down, says so when it cuts, and a very deep tree does not overflow", () => {
    let deep: JsonValue = { kind: "para", text: "bottom" };
    for (let i = 0; i < 5000; i++) deep = { kind: "group", kids: [deep] };
    expect(() => textForm(deep)).not.toThrow();
    expect(textForm(deep).truncated).toBe(true);
    const chain = (count: number): JsonValue => {
      let node: JsonValue = { kind: "para", text: "bottom" };
      for (let i = 1; i < count; i++) node = { kind: "group", kids: [node] };
      return node;
    };
    expect(textForm(chain(MAX_DEPTH))).toMatchObject({ lines: ["bottom"], truncated: false });
    expect(textForm(chain(MAX_DEPTH + 1))).toMatchObject({ lines: [], truncated: true });
    expect(textForm([chain(MAX_DEPTH), chain(MAX_DEPTH + 1)]).truncated).toBe(true);
  });
});

describe("hints: the lines read no hint attribute", () => {
  /** A value for an attribute that the table takes, by its type or its list. */
  const SAMPLE = { text: "zz", free: "zz", flag: "", whole: "3", number: "0.5", numbers: "1 2", instant: "1700000000000", address: "zz", url: "https://example.org", id: "zz", scope: "home", look: "bold", icon: "check", intent: "go", badge: "2", focus: "1 1", pref: "theme" } satisfies Record<ValueTag, string>;

  /** A node of each kind that gives lines, with the words a hint could be mistaken for. */
  const NODES = {
    card: { kind: "card", kids: [{ kind: "para", text: "x" }] },
    group: { kind: "group", attrs: { label: "G" }, kids: [{ kind: "para", text: "x" }] },
    list: { kind: "list", kids: [{ kind: "row", text: "x" }] },
    row: { kind: "row", text: "x", kids: [{ kind: "para", text: "y" }] },
    bar: { kind: "bar", kids: [{ kind: "chip", text: "x" }, { kind: "button", attrs: { label: "B", intent: "go" } }] },
    chip: { kind: "chip", text: "x" },
    button: { kind: "button", attrs: { label: "B", intent: "go" } },
    para: { kind: "para", text: "x" },
    line: { kind: "line", text: "x" },
    run: { kind: "run", text: "x" },
    code: { kind: "code", kids: [{ kind: "line", text: "x" }] },
    link: { kind: "link", text: "x", attrs: { href: "https://example.org" } },
    image: { kind: "image", attrs: { alt: "x" } },
    meter: { kind: "meter", attrs: { label: "L", value: "0.5" } },
    spacer: { kind: "spacer", attrs: { label: "x" } },
    number: { kind: "number", text: "1" },
    compare: { kind: "compare", kids: [{ kind: "image", attrs: { caption: "a" } }, { kind: "image", attrs: { caption: "b" } }] },
    table: { kind: "table", kids: [{ kind: "col", text: "c" }, { kind: "cell", text: "d" }] },
    col: { kind: "col", text: "x" },
    cell: { kind: "cell", text: "x" },
    diff: { kind: "diff", text: "-a\n+b" },
    spark: { kind: "spark", attrs: { values: "1 2" } },
    screen: { kind: "screen", attrs: { title: "T" }, kids: [{ kind: "para", text: "x" }] },
    mark: { kind: "mark" },
    pane: { kind: "pane" },
    chat: { kind: "chat", kids: [{ kind: "turn", kids: [{ kind: "para", text: "x" }] }] },
    turn: { kind: "turn", kids: [{ kind: "para", text: "x" }] },
    think: { kind: "think", attrs: { label: "L" }, kids: [{ kind: "para", text: "x" }] },
    tool: { kind: "tool", attrs: { name: "N" }, kids: [{ kind: "para", text: "x" }] },
    prompt: { kind: "prompt", attrs: { subject: "S" }, kids: [{ kind: "para", text: "x" }] },
    field: { kind: "field", attrs: { label: "F", value: "v" } },
    select: { kind: "select", attrs: { label: "S", value: "a" }, kids: [{ kind: "option", text: "a" }] },
    option: { kind: "option", text: "x" },
    form: { kind: "form", kids: [{ kind: "field", attrs: { label: "F" } }] },
    composer: { kind: "composer" },
    sheet: { kind: "sheet", attrs: { title: "T" }, kids: [{ kind: "para", text: "x" }] },
    toast: { kind: "toast", text: "x" },
  } satisfies Record<KindName, JsonValue>;

  test("every kind has a node here, so a kind added to the table has to be thought about", () => {
    expect(Object.keys(NODES).toSorted()).toEqual([...KIND_NAMES].toSorted());
  });

  test("setting any hint attribute of a kind, to any of its values, changes no line", () => {
    let tried = 0;
    for (const kind of KIND_NAMES) {
      const base = NODES[kind];
      const expected = lines(base);
      for (const table of [KINDS[kind].attrs, KINDS[kind].own]) {
        for (const [attr, spec] of Object.entries(table)) {
          if (!spec.hint) continue;
          const values = Array.isArray(spec.value) ? spec.value : Object.entries(SAMPLE).filter(([tag]) => tag === spec.value).map(([, sample]) => sample);
          for (const value of values) {
            tried += 1;
            const node = asObject(JSON.parse(JSON.stringify(base)));
            if (node === undefined) throw new Error(`no object for ${kind}`);
            node.attrs = { ...asObject(node.attrs), [attr]: value };
            expect(lines(node), `${kind}.${attr} = ${value}`).toEqual(expected);
          }
        }
      }
    }
    expect(tried).toBeGreaterThan(80);
  });

  test("the hint attributes of the table, by kind, are the listed ones", () => {
    const hints: string[] = [];
    for (const kind of KIND_NAMES) {
      for (const table of [KINDS[kind].attrs, KINDS[kind].own]) {
        for (const [attr, spec] of Object.entries(table)) if (spec.hint) hints.push(`${kind}.${attr}`);
      }
    }
    expect(hints).toEqual([
      "card.tone", "card.announce", "group.fold", "group.hue", "row.tone", "row.cut", "row.icon", "row.anchor", "row.hue", "bar.role", "bar.scroll", "chip.tone", "chip.icon", "chip.short", "chip.anchor", "chip.hue",
      "button.tone", "button.icon", "button.hint", "button.across", "para.anchor", "para.announce", "line.style", "line.role", "line.anchor", "run.style", "run.anchor", "code.max", "link.icon", "image.w", "image.h",
      "image.fit", "image.focus", "image.anchor", "meter.tone", "meter.role", "number.tone", "col.align", "cell.tone", "spark.tone", "mark.anchor", "tool.icon", "field.entry", "field.submit", "field.fill", "field.caps",
      "field.focused", "select.look", "select.icon", "option.icon", "sheet.place", "toast.tone", "toast.ttl",
    ]);
  });
});

// ---------------------------------------------------------------------------------------------- size
describe("size", () => {
  test("20,000 runs in one paragraph and 20,000 children of one group are read in time that grows with the input", () => {
    const runs: JsonValue = { kind: "para", kids: Array.from({ length: 20_000 }, (_, i) => run(i % 2 === 0 ? "word " : "more")) };
    const started = performance.now();
    const joined = textForm(runs);
    expect(joined.lines).toHaveLength(1);
    expect(joined.lines[0]?.length).toBeGreaterThan(80_000);
    const many: JsonValue = { kind: "group", attrs: { label: "Many" }, kids: Array.from({ length: 20_000 }, (_, i) => ({ kind: "para", text: `item ${i}` })) };
    const big = textForm(many);
    expect(big.lines).toHaveLength(20_001);
    const chips: JsonValue = { kind: "bar", kids: Array.from({ length: 20_000 }, (_, i) => ({ kind: "chip", text: `c${i}` })) };
    expect(textForm(chips).lines[0]).toStartWith("c0, c1, c2");
    // A generous bound: a quadratic join of this size takes minutes, a linear one a fraction of a second.
    expect(performance.now() - started).toBeLessThan(5000);
  });

  test("a very large list of controls is numbered once each", () => {
    const buttons: JsonValue = { kind: "bar", kids: Array.from({ length: 5000 }, (_, i) => ({ kind: "button", attrs: { label: `b${i}`, intent: "go" } })) };
    const result = textForm(buttons);
    expect(result.targets).toHaveLength(5000);
    expect(result.targets.at(-1)?.line).toBe(5001 - 1 - 1 + 1 - 1);
  });
});
