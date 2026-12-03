// The text form of a node: plain lines, with no width. One pure function from a node, or a list of
// nodes, to `{ lines, targets }`. It serves a client that does not draw a kind, a narrow terminal, a
// screen reader, and an agent that reads a document.
//
// THE RULES.
//   * A line is a string with no wrapping, no padding to a column, no colour and no markup. An empty
//     string is a blank line. A line has no trailing space and no control character.
//   * Only the node's own words, and ASCII punctuation. The function adds no word of any language: the
//     app is translated, and a pure function has no catalogue. `[3]`, `-`, `:`, `|`, `->`, `/`, `%` and
//     a count in brackets are the punctuation it adds.
//   * Inline pieces join into their parent's line. Runs carry their own spacing (the web view draws them
//     side by side with nothing between), so two runs sit together exactly as written. Any other
//     neighbours (a chip next to a run, two chips) get one space, unless one side already has white
//     space at that edge. In a paragraph white space then collapses to one space and the ends are
//     trimmed, as the web view lets it; in a fixed-width line every inner space is kept and only the
//     end is trimmed. A run with an address is a control and splits the line in place.
//   * A control is a numbered line: a button is `[n] label`, a link is `[n] label (address)`. The
//     numbers count up from 1 in document order across the whole form. `targets` lists each number with
//     the node's id (when it has one), its kind and what a client needs to act on it, the fields the
//     web renderer uses for the tap. A control that is off is `[-] label` and has no target.
//   * A value carries its label: `label: value`.
//   * A list item starts with `- `. A group, a titled card or a sheet gives its title line and then its
//     children, indented by two spaces. A table gives one line per row, cells joined by ` | `, the head
//     first. A diff keeps its `+`, `-` and space prefixes. A code line is indented by four spaces.
//   * A node with no words for the text form gives no line, and the function invents no placeholder.
//     So a chip that is only a clock, an image with no alt and no caption, a mark, an empty table, a
//     spark or a meter with no label and no value give nothing. What a person sees that has no words
//     (a tone, an icon, a state, a current step, a fold, a role, a look, a cut, a short text, a hint,
//     the reason a control is off, a dot badge, a live time) is left out, and the form is silent on it.
//   * An unknown kind (a newer sender's) gives its own text if it has one, else nothing. A slot the
//     client fills itself (the terminal view, the input field) gives no line.
//   * It is total: it never throws, on a node that passed the check or any other JSON. It reads at most
//     MAX_DEPTH levels down.
//
// NOT THIS FUNCTION'S JOB: quoting. A reader that is an agent must see program text between the quote
// marks every quoted text gets, and never more than that reader's level may see. That is the reader's
// layer, built on these lines. This function returns the words as they are.

import { asList, asObject, asString, type JsonObject, type JsonValue } from "./json.ts";

/** The fields a client needs to act on a numbered line: the ones the web renderer reads at the tap. */
export interface Target {
  number: number;
  /** The node's id, when it has one. */
  id?: string;
  kind: string;
  /** The words of the line, without the number. */
  label: string;
  /** A button: what a tap sends, the value it carries, what it does on the phone, its second label, its toggle state. */
  intent?: string;
  value?: string;
  does?: string;
  confirm?: string;
  pressed?: string;
  /** A link, a row or a run with an address: where it goes, and what the address names. */
  href?: string;
  rel?: string;
}

export interface TextForm {
  lines: string[];
  targets: Target[];
}

/** A tree is read at most this many levels down. A real view is far shallower. */
export const MAX_DEPTH = 64;
/** A spark gives at most its last this many values. */
export const SPARK_LAST = 12;

interface Cx {
  readonly targets: Target[];
  depth: number;
}

// ---------------------------------------------------------------------------------------------- words
/** A character a line never holds: a control character, other than the tab and the line break the caller already took. */
function isControl(code: number): boolean {
  return code < 0x20 || (code >= 0x7f && code <= 0x9f);
}

/** The width of a tab stop: the web view draws a screen line with `tab-size: 4`. */
const TAB = 4;

/** Take the control characters out of one line, and turn a tab into spaces up to the next tab stop. */
function clean(line: string): string {
  let out = "";
  let column = 0;
  for (const char of line) {
    const code = char.codePointAt(0) ?? 0;
    if (char === "\t") {
      const pad = TAB - (column % TAB);
      out += " ".repeat(pad);
      column += pad;
    } else if (!isControl(code)) {
      out += char;
      column += 1;
    }
  }
  return out.trimEnd();
}

/** A text as lines: split at every kind of line break, cleaned, no trailing space. */
function linesOf(text: string): string[] {
  return text.split(/\r\n|[\n\r\u2028\u2029\u0085]/).map(clean);
}

/** A text as one line: its lines joined with a space, the ends trimmed. */
function oneLine(text: string | undefined): string {
  if (text === undefined) return "";
  return linesOf(text)
    .map((line) => line.trim())
    .filter((line) => line !== "")
    .join(" ");
}

function indent(lines: readonly string[], by: number): string[] {
  const pad = " ".repeat(by);
  return lines.map((line) => (line === "" ? "" : `${pad}${line}`));
}

// ---------------------------------------------------------------------------------------------- reads
const attrOf = (node: JsonObject, name: string): string | undefined => asString(asObject(node.attrs)?.[name]);
const words = (node: JsonObject, name: string): string => oneLine(attrOf(node, name));
const kidsOf = (node: JsonObject): JsonValue[] => asList(node.kids) ?? [];

/** A count badge, ` (3)`. A dot (the empty badge) has no words. */
function badgeOf(node: JsonObject): string {
  const badge = attrOf(node, "badge");
  return badge === undefined || badge === "" ? "" : ` (${oneLine(badge)})`;
}

/** `head: tail`, or the one that is not empty. */
function pair(head: string, tail: string): string {
  if (head === "") return tail;
  return tail === "" ? head : `${head}: ${tail}`;
}

/** A title, then the body under it by two spaces. With no title the body stays where it is. */
function titled(title: string, body: readonly string[]): string[] {
  return title === "" ? [...body] : [title, ...indent(body, 2)];
}

/** Add a prefix to the first line only. */
function lead(prefix: string, lines: readonly string[]): string[] {
  const [first, ...rest] = lines;
  return first === undefined ? [] : [`${prefix}${first}`, ...rest];
}

/** A target with only the fields that are set. */
function target(cx: Cx, node: JsonObject, kind: string, label: string, fields: readonly (readonly [keyof Target, string | undefined])[]): string {
  const made: Target = { number: cx.targets.length + 1, kind, label };
  const id = asString(node.id);
  if (id !== undefined) made.id = id;
  for (const [name, value] of fields) {
    if (value !== undefined && name !== "number") Object.assign(made, { [name]: value });
  }
  cx.targets.push(made);
  return `[${made.number}]`;
}

// ---------------------------------------------------------------------------------------------- kinds
/**
 * How inline words are read. `flow` is a paragraph's way (the web view lets white space collapse to one
 * space); `line` is the fixed-width kind's (the web view keeps every space, `whitespace-pre`).
 */
type Mode = "flow" | "line";

interface Inline {
  readonly text: string;
  /** A run carries its own spacing and sits against its neighbour runs with nothing between. */
  readonly run: boolean;
}

/** The inline words of a chip or a run with no address, or undefined when the kind is a block or a control. */
function inlineOf(node: JsonValue): Inline | undefined {
  const obj = asObject(node);
  const kind = asString(obj?.kind);
  if (obj === undefined || (kind !== "chip" && kind !== "run")) return undefined;
  if (kind === "run") return attrOf(obj, "href") === undefined ? { text: asString(obj.text) ?? "", run: true } : undefined;
  return { text: oneLine(asString(obj.text)), run: false };
}

/** The lines of words joined from inline pieces: white space collapsed in a paragraph, kept in a screen line. */
function finish(joined: string, mode: Mode): string[] {
  const lines = linesOf(joined);
  const result = mode === "line" ? lines : lines.map((line) => line.replace(/\s+/g, " ").trim());
  return result.every((line) => line.trim() === "") ? [] : result;
}

/**
 * The lines of a list of nodes, in order. Neighbouring inline pieces share one line. Two runs sit
 * together exactly as written, because a run carries its own spaces. Any other neighbours (a chip and
 * a run, two chips) get one space between them, unless one side already has white space at that edge.
 */
function renderKids(kids: readonly JsonValue[], cx: Cx, mode: Mode): string[] {
  const out: string[] = [];
  let joined = "";
  let lastRun = false;
  const flush = (): void => {
    out.push(...finish(joined, mode));
    joined = "";
  };
  for (const kid of kids) {
    const inline = inlineOf(kid);
    if (inline === undefined) {
      flush();
      out.push(...blockLines(kid, cx));
      continue;
    }
    if (inline.text === "") continue;
    const apart = joined !== "" && !(lastRun && inline.run) && !/\s$/.test(joined) && !/^\s/.test(inline.text);
    joined += apart ? ` ${inline.text}` : inline.text;
    lastRun = inline.run;
  }
  flush();
  return out;
}

/** The lines of a node's children, one level down. Past MAX_DEPTH nothing is read. */
function children(node: JsonObject, cx: Cx, mode: Mode = "flow"): string[] {
  if (cx.depth >= MAX_DEPTH) return [];
  cx.depth += 1;
  const lines = renderKids(kidsOf(node), cx, mode);
  cx.depth -= 1;
  return lines;
}

function buttonLines(node: JsonObject, cx: Cx): string[] {
  const label = words(node, "label");
  if (label === "") return [];
  const named = `${label}${badgeOf(node)}`;
  // A button with neither an intent nor an action on the phone does nothing when tapped.
  const inert = attrOf(node, "intent") === undefined && attrOf(node, "does") === undefined;
  if (attrOf(node, "disabled") !== undefined || inert) return [`[-] ${named}`];
  const mark = target(cx, node, "button", label, [
    ["intent", attrOf(node, "intent")],
    ["value", attrOf(node, "value")],
    ["does", attrOf(node, "does")],
    ["confirm", attrOf(node, "confirm")],
    ["pressed", attrOf(node, "pressed")],
  ]);
  return [`${mark} ${named}`];
}

/** A link, a row with an address, or a run with an address: one numbered line. */
function addressLines(node: JsonObject, cx: Cx, kind: string, label: string, off: boolean): string[] {
  const href = attrOf(node, "href");
  if (href === undefined) return label === "" ? [] : [label];
  if (label === "") return [];
  if (off) return [`[-] ${label}`];
  const mark = target(cx, node, kind, label, [
    ["href", href],
    ["rel", attrOf(node, "rel")],
  ]);
  return [`${mark} ${label} (${oneLine(href)})`];
}

function rowLines(node: JsonObject, cx: Cx): string[] {
  const label = `${pair(oneLine(asString(node.text)), words(node, "end"))}${badgeOf(node)}`;
  const first = addressLines(node, cx, "row", label, attrOf(node, "disabled") !== undefined);
  return [...first, ...indent(children(node, cx), 2)];
}

function paraLines(node: JsonObject, cx: Cx): string[] {
  const own = asString(node.text);
  const body = own === undefined ? children(node, cx) : finish(own, "flow");
  const term = words(node, "term");
  const bullet = words(node, "bullet");
  const head = [bullet, term === "" ? "" : `${term}:`].filter((part) => part !== "").join(" ");
  if (head === "") return body;
  return body.length === 0 ? (term === "" ? [] : [head]) : lead(`${head} `, body);
}

function lineLines(node: JsonObject, cx: Cx): string[] {
  const own = asString(node.text);
  if (own !== undefined) return linesOf(own);
  const body = children(node, cx, "line");
  // A mono screen line with no words is a blank line.
  return body.length === 0 ? [""] : body;
}

function codeLines(node: JsonObject, cx: Cx): string[] {
  const out: string[] = [];
  for (const kid of kidsOf(node)) {
    const kidNode = asObject(kid);
    const lines = kidNode === undefined ? [] : lineLines(kidNode, cx);
    out.push(...lines);
  }
  return indent(out, 4);
}

function meterLines(node: JsonObject): string[] {
  const label = words(node, "label");
  const value = attrOf(node, "value");
  const max = attrOf(node, "max");
  let figure = "";
  if (value !== undefined && max !== undefined) figure = `${oneLine(value)}/${oneLine(max)}`;
  else if (value !== undefined) {
    const percent = Number(value) * 100;
    figure = Number.isFinite(percent) ? `${Math.round(Math.min(100, Math.max(0, percent)))}%` : "";
  }
  const line = pair(label, figure);
  return line === "" ? [] : [line];
}

function numberLines(node: JsonObject): string[] {
  const figure = [oneLine(asString(node.text)), words(node, "unit")].filter((part) => part !== "").join(" ");
  const line = pair(words(node, "label"), figure);
  return line === "" ? [] : [line];
}

function sparkLines(node: JsonObject): string[] {
  const values = (attrOf(node, "values") ?? "")
    .split(" ")
    .filter((value) => value !== "")
    .slice(-SPARK_LAST)
    .map(oneLine);
  const line = pair(words(node, "label"), values.join(" "));
  return line === "" ? [] : [line];
}

function diffLines(node: JsonObject): string[] {
  const file = words(node, "file");
  const body = linesOf(asString(node.text) ?? "");
  return file === "" ? body : [file, ...body];
}

function imageLines(node: JsonObject): string[] {
  const alt = words(node, "alt");
  const caption = words(node, "caption");
  return [alt, caption].filter((line, i, all) => line !== "" && all.indexOf(line) === i);
}

function compareLines(node: JsonObject): string[] {
  const sides = kidsOf(node).map((kid) => {
    const image = asObject(kid);
    return image === undefined ? "" : words(image, "caption") || words(image, "alt");
  });
  const [first = "", second = ""] = sides;
  if (first !== "" && second !== "") return [`${first} -> ${second}`];
  const one = first || second;
  return one === "" ? [] : [one];
}

function tableLines(node: JsonObject): string[] {
  const kids: JsonObject[] = [];
  for (const kid of kidsOf(node)) {
    const own = asObject(kid);
    if (own !== undefined) kids.push(own);
  }
  const heads = kids.filter((kid) => asString(kid.kind) === "col").map((col) => oneLine(asString(col.text)));
  const cells = kids.filter((kid) => asString(kid.kind) === "cell").map((cell) => oneLine(asString(cell.text)));
  const width = Math.max(1, heads.length);
  const rows: string[][] = [heads];
  for (let i = 0; i < cells.length; i += width) rows.push(cells.slice(i, i + width));
  return rows.filter((row) => row.some((cell) => cell !== "")).map((row) => row.join(" | ").trimEnd());
}

function listLines(node: JsonObject, cx: Cx): string[] {
  const out: string[] = [];
  if (cx.depth >= MAX_DEPTH) return out;
  cx.depth += 1;
  for (const kid of kidsOf(node)) {
    const lines = blockLines(kid, cx);
    if (lines.length > 0) out.push(...lead("- ", lines.map((line, i) => (i === 0 ? line : `  ${line}`.trimEnd()))));
  }
  cx.depth -= 1;
  return out;
}

function cardLines(node: JsonObject, cx: Cx): string[] {
  const kids = kidsOf(node);
  const first = asObject(kids[0]);
  const heading = first !== undefined && asString(first.kind) === "para" && attrOf(first, "role") === "heading" ? oneLine(asString(first.text)) : "";
  if (heading === "") return children(node, cx);
  if (cx.depth >= MAX_DEPTH) return [heading];
  cx.depth += 1;
  const rest = renderKids(kids.slice(1), cx, "flow");
  cx.depth -= 1;
  return titled(heading, rest);
}

function toolLines(node: JsonObject, cx: Cx): string[] {
  return titled(pair(words(node, "name"), oneLine(attrOf(node, "summary"))), children(node, cx));
}

function fieldLines(node: JsonObject): string[] {
  // A secret field gives its label only: its value is never put into a line.
  const value = attrOf(node, "kind") === "secret" ? "" : oneLine(attrOf(node, "value"));
  const line = pair(words(node, "label"), value);
  return line === "" ? [] : [line];
}

function selectLines(node: JsonObject): string[] {
  const options = kidsOf(node).flatMap((kid) => {
    const option = asObject(kid);
    const text = option === undefined ? "" : oneLine(asString(option.text));
    return text === "" ? [] : [`- ${text}`];
  });
  return titled(pair(words(node, "label"), oneLine(attrOf(node, "value"))), options);
}

/** The lines of one node, by its kind. */
function blockLines(value: JsonValue | undefined, cx: Cx): string[] {
  const node = asObject(value);
  const kind = asString(node?.kind);
  if (node === undefined || kind === undefined) return [];
  switch (kind) {
    case "card":
      return cardLines(node, cx);
    case "group":
      return titled(words(node, "label") === "" ? "" : `${words(node, "label")}${badgeOf(node)}`, children(node, cx));
    case "list":
      return listLines(node, cx);
    case "row":
      return rowLines(node, cx);
    case "bar":
      return titled(words(node, "label"), children(node, cx));
    case "chip":
      return oneLine(asString(node.text)) === "" ? [] : [oneLine(asString(node.text))];
    case "button":
      return buttonLines(node, cx);
    case "para":
      return paraLines(node, cx);
    case "line":
      return lineLines(node, cx);
    case "run":
      return addressLines(node, cx, "run", oneLine(asString(node.text)), false);
    case "code":
      return codeLines(node, cx);
    case "link":
      return addressLines(node, cx, "link", `${oneLine(asString(node.text))}${badgeOf(node)}`, false);
    case "image":
      return imageLines(node);
    case "meter":
      return meterLines(node);
    case "spacer": {
      const label = words(node, "label");
      return label === "" ? [""] : ["", label];
    }
    case "number":
      return numberLines(node);
    case "compare":
      return compareLines(node);
    case "table":
      return tableLines(node);
    case "col":
    case "cell":
      return oneLine(asString(node.text)) === "" ? [] : [oneLine(asString(node.text))];
    case "diff":
      return diffLines(node);
    case "spark":
      return sparkLines(node);
    // The kinds only Collie's own screens use. A mark, the terminal view and the input field give no line.
    case "mark":
    case "pane":
    case "composer":
      return [];
    case "screen":
      return [...(words(node, "title") === "" ? [] : [words(node, "title")]), ...children(node, cx)];
    case "chat":
    case "turn":
    case "form":
      return children(node, cx);
    case "think":
      return titled(words(node, "label"), children(node, cx));
    case "tool":
      return toolLines(node, cx);
    case "prompt":
      return titled(words(node, "subject"), children(node, cx));
    case "field":
      return fieldLines(node);
    case "select":
      return selectLines(node);
    case "option":
    case "toast":
      return linesOf(asString(node.text) ?? "").filter((line) => line !== "");
    case "sheet":
      return titled(words(node, "title"), children(node, cx));
    default:
      // A kind of a newer sender: its own text, if it has one.
      return linesOf(asString(node.text) ?? "").filter((line) => line !== "");
  }
}

/**
 * The text form of a node, or of a list of nodes (a part's `view`). The lines come back in document
 * order with no trailing space, and the targets in the order of their numbers.
 */
export function textForm(input: JsonValue | undefined): TextForm {
  const cx: Cx = { targets: [], depth: 0 };
  const list = asList(input);
  const nodes = list ?? (input === undefined ? [] : [input]);
  const lines = renderKids(nodes, cx, "flow").map((line) => line.trimEnd());
  return { lines, targets: cx.targets };
}
