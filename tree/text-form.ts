// The text form of a node: plain lines, with no width. One pure function from a node, or a list of
// nodes, to `{ version, lines, targets, notes, truncated }`. It serves a client that does not draw a
// kind, a narrow terminal, a screen reader, and an agent that reads a document.
//
// THE CONTRACT.
//   * `targets` is the only authority for what is a control. `lines` is for reading and is not a
//     format to parse: a line that looks like `[3] Rerun` in an author's own text is only text.
//   * A number is valid only for the form it came from. A client that acts later acts by `id` when
//     the node has one, and reads the form again when it has not.
//   * The form is lossy and not for round trips. It leaves out what has no words, it collapses white
//     space in a paragraph, and it cannot be turned back into a tree.
//   * An input (`field`, `select`, `composer`) gives its text and never a target.
//   * The form is not stable until a client uses it. `version` says which form this is; it moves when
//     a line shape changes, and a client that reads another version reads the lines as text only.
//
// THE RULES.
//   * A line is a string with no wrapping, no padding to a column, no colour and no markup. An empty
//     string is a blank line. A line has no trailing space and no control character, with one
//     exception, a fenced line, below. The whole form has no blank line at its start or its end.
//   * Only the node's own words, and ASCII punctuation. The function adds no word of any language: the
//     app is translated, and a pure function has no catalogue. `[3]`, `-`, `*`, `#`, `>`, `:`, `|`,
//     `->`, `/`, `%`, a count in brackets and a fence of three backticks are the punctuation it adds.
//   * Characters that do not show as themselves (the controls, the direction marks, the zero-width
//     characters and the tag block, `INVISIBLE_RANGES`) are removed. A tab becomes spaces up to the
//     next stop of 4, except in a fenced line.
//   * Inline pieces join into their parent's line. Runs carry their own spacing (the web view draws them
//     side by side with nothing between), so two runs sit together exactly as written. Two chips join
//     with `, `. Any other neighbours (a chip next to a run, a link next to a run) get one space,
//     unless one side already has white space at that edge. In a paragraph white space then collapses
//     to one space and the ends are trimmed, as the web view lets it; a paragraph keeps its own line
//     breaks and a blank line inside it, and has none at its start or its end. In a fixed-width line
//     every inner space is kept and only the end is trimmed.
//   * A control is a numbered piece: a button is `[n] label`, a link is `[n] label <address>`, an
//     address in angle brackets, never in parentheses, so a badge `(2)` and an address never look
//     alike. A link or a run with an address inside a `para` or a `line` stays in its line, in place.
//     Only a block-level link, row or button gets its own line. The numbers count up from 1 in
//     document order across the whole form. A control that is off, or does nothing when tapped
//     (nothing on it makes it act, `Attr.acts` in the table), is `[-] label`, with the reason in
//     parentheses when `disabled` has text, and has no target and no number.
//   * `targets` lists each number with its line (an index into `lines`), the node's id when it has one,
//     its kind, the words of the control, the title of the container it sits in (a group's label, a
//     card's heading, a row's words, a sheet's title; none at the top), and what a client needs to act on
//     it: every attribute of the node the table marks as making a control act, and the value, the
//     second label and the toggle state of a button, and what an address names.
//   * `notes` is a side channel. Some attributes have a meaning and no words: a toggle state, a warn or
//     danger tone, a state, a current step, who spoke, a second label before a tap. A note carries the
//     RAW value (`{ line, kind, attr, value }`) on the first line of its node, and the function adds
//     no English word for it. A client translates a note with its own catalogue. A node that gives no
//     line has no notes.
//   * `truncated` is true when the depth cap, MAX_DEPTH, cut something.
//   * A value carries its label: `label: value`.
//   * A list item starts with `- `. A group, a titled card or a sheet gives its title line and then its
//     children, indented by two spaces. A paragraph with the role of a heading starts with `# `, one
//     with the role of a quote with `> ` on each line. A selected option of a select starts with `* `,
//     the others with `- `. Neighbouring chips are `a, b`.
//   * A table gives one line per row, cells joined by ` | `, with a line `--- | --- | ---` after its
//     head row. A `|` in a cell is written `\|`. Every cell is written, so an empty last cell leaves
//     `x |` at the end of its row.
//   * Code and a diff are fenced: a line of three backticks, then the lines as given, then a line of
//     three backticks. The opening fence is followed by the language of the code, or the file of the
//     diff, when there is one. Inside the fence nothing is added and nothing is cut: no indent, the
//     trailing spaces kept, tabs kept as tabs. A container still indents its whole fence with the
//     rest of its lines. The fence is not escaped: a line of three backticks in the code ends it early.
//   * A node with no words for the text form gives no line, and the function invents no placeholder.
//     So a chip that is only a clock, an image with no alt and no caption, a mark, an empty table, a
//     spark or a meter with no label and no value give nothing. What a person sees that has no words
//     (an icon, a fold, a role, a look, a cut, a short text, a hint, a dot badge, a live time) is left
//     out, and the form is silent on it.
//   * An unknown kind (a newer sender's) gives its own text, and then the lines of its children, so a
//     control inside a newer container is not lost. A slot the client fills itself (the terminal view,
//     the input field) gives no line.
//   * It is total: it never throws, on a node that passed the check or any other JSON. It reads at most
//     MAX_DEPTH levels down, and in time that grows with the size of the input.
//
// NOT THIS FUNCTION'S JOB: quoting. A reader that is an agent must see program text between the quote
// marks every quoted text gets, and never more than that reader's level may see. That is the reader's
// layer, built on these lines. This function returns the words as they are.

import { asList, asObject, asString, type JsonObject, type JsonValue } from "./json.ts";
import { INVISIBLE_RANGES, MAX_DEPTH, NUMBER_PATTERN, attrOf, isKindName, type KindName } from "./vocabulary.ts";

/** Which form this is. It moves when a line shape changes. */
export const TEXT_FORM_VERSION = 1;
/** A spark gives at most its last this many values. */
export const SPARK_LAST = 12;
/** A tab stop: the web view draws a screen line with `tab-size: 4`. */
export const TAB_STOP = 4;

/** What a client needs to act on a numbered line. Only the fields that are set are there. */
export interface Target {
  number: number;
  /** The index of its line in `lines`. */
  line: number;
  /** The node's id, when it has one. A client acts by it. */
  id?: string;
  kind: string;
  /** The words of the control, without the number. */
  label: string;
  /** The title of the container the control sits in, when there is one. */
  context?: string;
  intent?: string;
  value?: string;
  does?: string;
  confirm?: string;
  pressed?: string;
  href?: string;
  rel?: string;
  opens?: string;
  pref?: string;
  key?: string;
  holds?: string;
  repeat?: string;
  to?: string;
}

/** The fields of a target that come from the node's attributes, in the order a target holds them. */
export const TARGET_FIELDS = ["intent", "value", "does", "confirm", "pressed", "href", "rel", "opens", "pref", "key", "holds", "repeat", "to"] as const satisfies readonly (keyof Target)[];

/** A value that has a meaning and no words, by the line of its node. */
export interface Note {
  line: number;
  kind: string;
  attr: string;
  /** The raw value, as the node holds it. */
  value: string;
}

/** The attributes read into notes, by name. `tone` only when it is `warn` or `danger`. */
export const NOTED_ATTRS = ["pressed", "tone", "state", "current", "who", "confirm"] as const;
/** The tones that are read into a note: the others are looks. */
export const NOTED_TONES: ReadonlySet<string> = new Set(["warn", "danger"]);

export interface TextForm {
  version: number;
  lines: string[];
  targets: Target[];
  notes: Note[];
  truncated: boolean;
}

// ---------------------------------------------------------------------------------------------- rows
/** A line while the form is built: its text, and the targets and notes that sit on it. */
interface Row {
  readonly text: string;
  /** A fenced line: its trailing space is kept. */
  readonly verbatim: boolean;
  readonly targets: readonly Target[];
  readonly notes: readonly Note[];
}

const plain = (text: string): Row => ({ text, verbatim: false, targets: [], notes: [] });
const fenced = (text: string): Row => ({ text, verbatim: true, targets: [], notes: [] });
const withText = (row: Row, text: string): Row => ({ text, verbatim: row.verbatim, targets: row.targets, notes: row.notes });
const rowWith = (row: Row, targets: readonly Target[], notes: readonly Note[]): Row => ({ text: row.text, verbatim: row.verbatim, targets, notes });

interface Cx {
  readonly targets: Target[];
  /** The levels down from the root of the list: the root is 0. */
  depth: number;
  /** The titles of the containers around the node being read, the nearest last. */
  readonly titles: string[];
  truncated: boolean;
}

// ---------------------------------------------------------------------------------------------- words
function inRanges(code: number): boolean {
  return INVISIBLE_RANGES.some((range) => code >= range.from && code <= range.to);
}

/** A character a line never shows: a control character, or one of the invisible ones. */
function isHidden(code: number): boolean {
  return code < 0x20 || (code >= 0x7f && code <= 0x9f) || inRanges(code);
}

/**
 * Take the hidden characters out of one line. A tab becomes spaces up to the next stop, or stays a tab
 * in a fenced line. The end is trimmed, except in a fenced line.
 */
function clean(line: string, keep: boolean): string {
  let out = "";
  let column = 0;
  for (const char of line) {
    const code = char.codePointAt(0) ?? 0;
    if (char === "\t") {
      const pad = keep ? 1 : TAB_STOP - (column % TAB_STOP);
      out += keep ? char : " ".repeat(pad);
      column += pad;
    } else if (!isHidden(code)) {
      out += char;
      column += 1;
    }
  }
  return keep ? out : out.trimEnd();
}

const BREAK = /\r\n|[\n\r\u2028\u2029\u0085]/;
const BREAKS = /\r\n|[\n\r\u2028\u2029\u0085]/g;

/** A text split at every kind of line break. */
const splitLines = (text: string): string[] => text.split(BREAK);

/** How many line breaks a text holds. */
function countBreaks(text: string): number {
  return [...text.matchAll(BREAKS)].length;
}

/** A text as one line: its lines joined with a space, the ends trimmed. */
function oneLine(text: string | undefined): string {
  if (text === undefined) return "";
  return splitLines(text)
    .map((line) => clean(line, false).trim())
    .filter((line) => line !== "")
    .join(" ");
}

const isBlank = (row: Row): boolean => row.text.trim() === "";

// ---------------------------------------------------------------------------------------------- reads
const attrText = (node: JsonObject, name: string): string | undefined => asString(asObject(node.attrs)?.[name]);
const words = (node: JsonObject, name: string): string => oneLine(attrText(node, name));
const kidsOf = (node: JsonObject): JsonValue[] => asList(node.kids) ?? [];

/** A count badge, ` (3)`. A dot (the empty badge) has no words. */
function badgeOf(node: JsonObject): string {
  const badge = attrText(node, "badge");
  return badge === undefined || badge === "" ? "" : ` (${oneLine(badge)})`;
}

/** `head: tail`, or the one that is not empty. */
function pair(head: string, tail: string): string {
  if (head === "") return tail;
  return tail === "" ? head : `${head}: ${tail}`;
}

function indent(rows: readonly Row[], by: number): Row[] {
  const pad = " ".repeat(by);
  return rows.map((row) => (row.text === "" ? row : withText(row, `${pad}${row.text}`)));
}

/** A title, then the body under it by two spaces. With no title the body stays where it is. */
function titled(title: string, body: readonly Row[]): Row[] {
  return title === "" ? [...body] : [plain(title), ...indent(body, 2)];
}

/** Add a prefix to the first row only. */
function lead(prefix: string, rows: readonly Row[]): Row[] {
  const [first, ...rest] = rows;
  return first === undefined ? [] : [withText(first, `${prefix}${first.text}`), ...rest];
}

/** Add a prefix to every row. */
function prefixed(prefix: string, rows: readonly Row[]): Row[] {
  return rows.map((row) => withText(row, row.text === "" ? prefix.trimEnd() : `${prefix}${row.text}`));
}

function push(into: Row[], rows: readonly Row[]): void {
  for (const row of rows) into.push(row);
}

// ---------------------------------------------------------------------------------------------- targets and notes
/** The nearest title above the node being read. */
function contextOf(cx: Cx): string | undefined {
  return cx.titles.at(-1);
}

/** Whether a node has an attribute the table marks as making a control act. */
function actsOn(node: JsonObject, kind: string): boolean {
  if (!isKindName(kind)) return false;
  return Object.keys(asObject(node.attrs) ?? {}).some((name) => attrOf(kind, name)?.attr.acts === true);
}

/** The address a control opens: `href`, or `to` on a picture. */
function addressOf(node: JsonObject, kind: string): string | undefined {
  return attrText(node, kind === "image" ? "to" : "href");
}

interface Numbered {
  readonly mark: string;
  readonly target: Target;
}

/** A numbered target, with the fields the node holds. The number is the next in document order. */
function numbered(cx: Cx, node: JsonObject, kind: string, label: string): Numbered {
  const id = asString(node.id);
  const number = cx.targets.length + 1;
  const target: Target = id === undefined ? { number, line: -1, kind, label } : { number, line: -1, id, kind, label };
  const context = contextOf(cx);
  if (context !== undefined) target.context = context;
  const known = isKindName(kind) ? kind : undefined;
  for (const field of TARGET_FIELDS) {
    const value = attrText(node, field);
    if (value === undefined || known === undefined || attrOf(known, field) === undefined) continue;
    target[field] = value;
  }
  cx.targets.push(target);
  return { mark: `[${target.number}]`, target };
}

/** A row that holds a target. */
function targetRow(text: string, target: Target): Row {
  return { text, verbatim: false, targets: [target], notes: [] };
}

/** The notes of a node: the raw values of what has a meaning and no words. */
function notesOf(node: JsonObject, kind: string): Note[] {
  const out: Note[] = [];
  for (const attr of NOTED_ATTRS) {
    const value = attrText(node, attr);
    if (value === undefined) continue;
    if (attr === "tone" && !NOTED_TONES.has(value)) continue;
    out.push({ line: -1, kind, attr, value });
  }
  return out;
}

/** Put the notes on the first row that has words. A node with no such row has no notes. */
function withNotes(rows: readonly Row[], notes: readonly Note[]): Row[] {
  if (notes.length === 0) return [...rows];
  const at = rows.findIndex((row) => !isBlank(row));
  return rows.map((row, i) => (i === at ? rowWith(row, row.targets, [...row.notes, ...notes]) : row));
}

/** The reason a control is off, in parentheses, when `disabled` has text. */
function reasonOf(node: JsonObject): string {
  const reason = words(node, "disabled");
  return reason === "" ? "" : ` (${reason})`;
}

// ---------------------------------------------------------------------------------------------- inline
/**
 * How inline words are read. `flow` is a paragraph's way (the web view lets white space collapse to one
 * space); `line` is the fixed-width kind's (the web view keeps every space, `whitespace-pre`); `fence`
 * is `line` with the trailing space and the tabs kept, inside a fence.
 */
type Mode = "flow" | "line" | "fence";

type PieceKind = "run" | "chip" | "link";

interface Piece {
  readonly kind: PieceKind;
  readonly text: string;
  readonly targets: readonly Target[];
  readonly notes: readonly Note[];
}

/** A control as one inline piece: `[n] label <address>`, in place. */
function controlPiece(cx: Cx, node: JsonObject, kind: "run" | "link", label: string, piece: PieceKind): Piece | undefined {
  const href = addressOf(node, kind);
  if (href === undefined) return label === "" ? undefined : { kind: piece, text: label, targets: [], notes: [] };
  if (label === "") return undefined;
  const { mark, target } = numbered(cx, node, kind, label);
  return { kind: piece, text: `${mark} ${label} <${oneLine(href)}>`, targets: [target], notes: [] };
}

/** The inline piece of a node, or undefined when it is a block. A chip or a run is inline; a link or a run with an address is inline only inside a paragraph or a line. */
function pieceOf(value: JsonValue, cx: Cx, inlineControls: boolean): Piece | undefined {
  const node = asObject(value);
  const kind = asString(node?.kind);
  if (node === undefined) return undefined;
  if (kind === "chip") {
    const text = oneLine(asString(node.text));
    return { kind: "chip", text, targets: [], notes: text === "" ? [] : notesOf(node, "chip") };
  }
  if (kind === "run" && addressOf(node, "run") === undefined) return { kind: "run", text: asString(node.text) ?? "", targets: [], notes: [] };
  if (!inlineControls) return undefined;
  if (kind === "run") return controlPiece(cx, node, "run", oneLine(asString(node.text)), "run") ?? { kind: "run", text: "", targets: [], notes: [] };
  if (kind === "link") return controlPiece(cx, node, "link", `${oneLine(asString(node.text))}${badgeOf(node)}`, "link") ?? { kind: "link", text: "", targets: [], notes: [] };
  return undefined;
}

const isWhite = (char: string): boolean => char !== "" && /\s/.test(char);

/** The pieces joined so far, and what the next one needs to know. Only the last character is kept, so a join does not rescan. */
interface Joined {
  text: string;
  last: string;
  lastKind: PieceKind | "";
  /** Line breaks in `text` so far: the line a next piece starts on. */
  breaks: number;
  readonly marks: { line: number; targets: readonly Target[]; notes: readonly Note[] }[];
}

const startJoin = (): Joined => ({ text: "", last: "", lastKind: "", breaks: 0, marks: [] });

function separator(joined: Joined, piece: Piece): string {
  if (joined.lastKind === "") return "";
  if (joined.lastKind === "run" && piece.kind === "run") return "";
  if (joined.lastKind === "chip" && piece.kind === "chip") return ", ";
  return isWhite(joined.last) || isWhite(piece.text.charAt(0)) ? "" : " ";
}

function append(joined: Joined, piece: Piece): void {
  const between = separator(joined, piece);
  if (piece.targets.length > 0 || piece.notes.length > 0) joined.marks.push({ line: joined.breaks, targets: piece.targets, notes: piece.notes });
  joined.text += between + piece.text;
  joined.breaks += countBreaks(piece.text);
  joined.last = piece.text.at(-1) ?? "";
  joined.lastKind = piece.kind;
}

/** The rows of a text, with the offset of the first row that was kept. */
interface TextRows {
  readonly rows: Row[];
  readonly first: number;
}

/** The rows of a text, cleaned by the mode. */
function textRows(text: string, mode: Mode): TextRows {
  const lines = splitLines(text);
  if (mode !== "flow") {
    const rows = lines.map((line) => (mode === "fence" ? fenced(clean(line, true)) : plain(clean(line, false))));
    return rows.every(isBlank) ? { rows: [], first: 0 } : { rows, first: 0 };
  }
  const rows = lines.map((line) => plain(clean(line, false).replace(/\s+/g, " ").trim()));
  const first = rows.findIndex((row) => !isBlank(row));
  if (first < 0) return { rows: [], first: 0 };
  const last = rows.findLastIndex((row) => !isBlank(row));
  return { rows: rows.slice(first, last + 1), first };
}

/** The rows of joined pieces: white space collapsed in a paragraph, kept in a screen line, with each target and note on its row. */
function finish(joined: Joined, mode: Mode): Row[] {
  const { rows, first } = textRows(joined.text, mode);
  if (rows.length === 0) return [];
  const targets = rows.map((): Target[] => []);
  const notes = rows.map((): Note[] => []);
  for (const mark of joined.marks) {
    const at = Math.min(rows.length - 1, Math.max(0, mark.line - first));
    for (const target of mark.targets) targets[at]?.push(target);
    for (const note of mark.notes) notes[at]?.push(note);
  }
  return rows.map((row, i) => rowWith(row, targets[i] ?? [], notes[i] ?? []));
}

/**
 * The rows of a list of nodes, in order. Neighbouring inline pieces share one line. Two runs sit
 * together exactly as written, because a run carries its own spaces; two chips are `a, b`; any other
 * neighbours get one space between them, unless one side already has white space at that edge.
 */
function renderKids(kids: readonly JsonValue[], cx: Cx, mode: Mode, inlineControls: boolean): Row[] {
  const out: Row[] = [];
  let joined = startJoin();
  const flush = (): void => {
    push(out, finish(joined, mode));
    joined = startJoin();
  };
  for (const kid of kids) {
    const piece = pieceOf(kid, cx, inlineControls);
    if (piece === undefined) {
      flush();
      push(out, blockRows(kid, cx));
      continue;
    }
    if (piece.text === "") continue;
    append(joined, piece);
  }
  flush();
  return out;
}

/** Whether the node being read at this depth may read its children; a cut is noted when it cuts something. */
function mayDescend(cx: Cx, kids: readonly JsonValue[]): boolean {
  if (cx.depth + 1 < MAX_DEPTH) return true;
  if (kids.length > 0) cx.truncated = true;
  return false;
}

/** The rows of a node's children, one level down. At MAX_DEPTH nothing more is read. */
function children(node: JsonObject, cx: Cx, mode: Mode = "flow", inlineControls = false): Row[] {
  const kids = kidsOf(node);
  if (!mayDescend(cx, kids)) return [];
  cx.depth += 1;
  const rows = renderKids(kids, cx, mode, inlineControls);
  cx.depth -= 1;
  return rows;
}

/** The rows of a node's children read with a title above them: the title is the context of any control inside. */
function underTitle(cx: Cx, title: string, read: () => Row[]): Row[] {
  if (title === "") return read();
  cx.titles.push(title);
  const rows = read();
  cx.titles.pop();
  return rows;
}

// ---------------------------------------------------------------------------------------------- kinds
function buttonRows(node: JsonObject, cx: Cx): Row[] {
  const label = words(node, "label");
  if (label === "") return [];
  const named = `${label}${badgeOf(node)}`;
  // A button with nothing on it that makes it act does nothing when tapped.
  if (attrText(node, "disabled") !== undefined || !actsOn(node, "button")) return [plain(`[-] ${named}${reasonOf(node)}`)];
  const { mark, target } = numbered(cx, node, "button", label);
  return [targetRow(`${mark} ${named}`, target)];
}

/** A link, a row with an address, a run with an address or a picture that opens one: one numbered line. */
function addressRows(node: JsonObject, cx: Cx, kind: string, label: string, off: boolean): Row[] {
  const href = addressOf(node, kind);
  if (href === undefined) return label === "" ? [] : [plain(label)];
  if (label === "") return [];
  if (off) return [plain(`[-] ${label}${reasonOf(node)}`)];
  const { mark, target } = numbered(cx, node, kind, label);
  return [targetRow(`${mark} ${label} <${oneLine(href)}>`, target)];
}

function rowRows(node: JsonObject, cx: Cx): Row[] {
  const text = oneLine(asString(node.text));
  const label = `${pair(text, words(node, "end"))}${badgeOf(node)}`;
  const first = addressRows(node, cx, "row", label, attrText(node, "disabled") !== undefined);
  return [...first, ...indent(underTitle(cx, text, () => children(node, cx)), 2)];
}

const HEADING = "heading";
const QUOTE = "quote";

function paraRows(node: JsonObject, cx: Cx): Row[] {
  const own = asString(node.text);
  const body = own === undefined ? children(node, cx, "flow", true) : textRows(own, "flow").rows;
  const term = words(node, "term");
  const bullet = words(node, "bullet");
  const head = [bullet, term === "" ? "" : `${term}:`].filter((part) => part !== "").join(" ");
  const rows = head === "" ? body : body.length === 0 ? (term === "" ? [] : [plain(head)]) : lead(`${head} `, body);
  const role = attrText(node, "role");
  if (role === HEADING) return prefixed("# ", rows);
  if (role === QUOTE) return prefixed("> ", rows);
  return rows;
}

/** A screen line: its own text, or its runs and links joined; a line with no words is a blank line. */
function lineRows(node: JsonObject, cx: Cx, mode: "line" | "fence"): Row[] {
  const own = asString(node.text);
  if (own !== undefined) return splitLines(own).map((line) => (mode === "fence" ? fenced(clean(line, true)) : plain(clean(line, false))));
  const body = children(node, cx, mode, true);
  return body.length === 0 ? [mode === "fence" ? fenced("") : plain("")] : body;
}

/** A fence around rows: three backticks and the label, the rows, three backticks. */
function fence(label: string, body: readonly Row[]): Row[] {
  return [plain(`\`\`\`${label}`), ...body, plain("```")];
}

function codeRows(node: JsonObject, cx: Cx): Row[] {
  const kids = kidsOf(node);
  const lines: JsonObject[] = [];
  for (const kid of kids) {
    const own = asObject(kid);
    if (own !== undefined) lines.push(own);
  }
  if (lines.length === 0 || !mayDescend(cx, kids)) return [];
  cx.depth += 1;
  const body: Row[] = [];
  for (const line of lines) push(body, lineRows(line, cx, "fence"));
  cx.depth -= 1;
  return fence(words(node, "lang"), body);
}

function diffRows(node: JsonObject): Row[] {
  const text = asString(node.text) ?? "";
  const body = splitLines(text).map((line) => fenced(clean(line, true)));
  if (text === "" || body.every(isBlank)) return [];
  return fence(words(node, "file"), body);
}

/** A meter's number, as the table reads it. `undefined` when the text is not a number. */
function numberOf(text: string | undefined): number | undefined {
  if (text === undefined || !NUMBER_PATTERN.test(text)) return undefined;
  const value = Number(text);
  return Number.isFinite(value) ? value : undefined;
}

/** What the web view takes for a meter with no `max`. */
const METER_MAX_DEFAULT = 1;

function meterRows(node: JsonObject): Row[] {
  const label = words(node, "label");
  const value = attrText(node, "value");
  const max = attrText(node, "max");
  let figure = "";
  if (value !== undefined && max !== undefined) figure = `${oneLine(value)}/${oneLine(max)}`;
  else {
    const read = numberOf(value);
    if (read !== undefined) figure = `${Math.round(Math.min(100, Math.max(0, (read / METER_MAX_DEFAULT) * 100)))}%`;
  }
  const line = pair(label, figure);
  return line === "" ? [] : [plain(line)];
}

function numberRows(node: JsonObject): Row[] {
  const figure = [oneLine(asString(node.text)), words(node, "unit")].filter((part) => part !== "").join(" ");
  const line = pair(words(node, "label"), figure);
  return line === "" ? [] : [plain(line)];
}

function sparkRows(node: JsonObject): Row[] {
  const values = (attrText(node, "values") ?? "")
    .split(" ")
    .filter((value) => value !== "")
    .slice(-SPARK_LAST)
    .map(oneLine);
  const line = pair(words(node, "label"), values.join(" "));
  return line === "" ? [] : [plain(line)];
}

function imageRows(node: JsonObject, cx: Cx): Row[] {
  const texts = [words(node, "alt"), words(node, "caption")].filter((line, i, all) => line !== "" && all.indexOf(line) === i);
  const [first, ...rest] = texts;
  if (first === undefined) return [];
  return [...addressRows(node, cx, "image", first, false), ...rest.map(plain)];
}

function compareRows(node: JsonObject): Row[] {
  const sides = kidsOf(node).map((kid) => {
    const image = asObject(kid);
    return image === undefined ? "" : words(image, "caption") || words(image, "alt");
  });
  const [first = "", second = ""] = sides;
  if (first !== "" && second !== "") return [plain(`${first} -> ${second}`)];
  const one = first || second;
  return one === "" ? [] : [plain(one)];
}

/** A table cell: its words, a bar written `\|`. */
const cellText = (node: JsonObject): string => oneLine(asString(node.text)).replaceAll("|", "\\|");

function tableRows(node: JsonObject): Row[] {
  const kids: JsonObject[] = [];
  for (const kid of kidsOf(node)) {
    const own = asObject(kid);
    if (own !== undefined) kids.push(own);
  }
  const heads = kids.filter((kid) => asString(kid.kind) === "col").map(cellText);
  const cells = kids.filter((kid) => asString(kid.kind) === "cell").map(cellText);
  const width = Math.max(1, heads.length);
  const out: Row[] = [];
  if (heads.some((head) => head !== "")) {
    out.push(plain(heads.join(" | ").trimEnd()));
    out.push(plain(heads.map(() => "---").join(" | ")));
  }
  for (let i = 0; i < cells.length; i += width) {
    const row = cells.slice(i, i + width);
    if (row.some((cell) => cell !== "")) out.push(plain(row.join(" | ").trimEnd()));
  }
  return out;
}

function listRows(node: JsonObject, cx: Cx): Row[] {
  const out: Row[] = [];
  const kids = kidsOf(node);
  if (!mayDescend(cx, kids)) return out;
  cx.depth += 1;
  for (const kid of kids) {
    const rows = blockRows(kid, cx);
    if (rows.length > 0) push(out, lead("- ", indentRest(rows)));
  }
  cx.depth -= 1;
  return out;
}

/** The rows after the first move in by two spaces, so they sit under the dash. */
function indentRest(rows: readonly Row[]): Row[] {
  const [first, ...rest] = rows;
  return first === undefined ? [] : [first, ...indent(rest, 2)];
}

function cardRows(node: JsonObject, cx: Cx): Row[] {
  const kids = kidsOf(node);
  const first = asObject(kids[0]);
  const heading = first !== undefined && asString(first.kind) === "para" && attrText(first, "role") === HEADING ? oneLine(asString(first.text)) : "";
  if (heading === "") return children(node, cx);
  if (!mayDescend(cx, kids)) return [plain(heading)];
  cx.depth += 1;
  const rest = underTitle(cx, heading, () => renderKids(kids.slice(1), cx, "flow", false));
  cx.depth -= 1;
  return titled(heading, rest);
}

/** A container with a title: the title line, the children under it, and the title as their context. */
function containerRows(node: JsonObject, cx: Cx, title: string, shown = title): Row[] {
  return titled(shown, underTitle(cx, title, () => children(node, cx)));
}

function groupRows(node: JsonObject, cx: Cx): Row[] {
  const label = words(node, "label");
  return containerRows(node, cx, label, label === "" ? "" : `${label}${badgeOf(node)}`);
}

function toolRows(node: JsonObject, cx: Cx): Row[] {
  const title = pair(words(node, "name"), oneLine(attrText(node, "summary")));
  return containerRows(node, cx, title);
}

function fieldRows(node: JsonObject): Row[] {
  // A secret field gives its label only: its value is never put into a line.
  const value = attrText(node, "kind") === "secret" ? "" : oneLine(attrText(node, "value"));
  const line = pair(words(node, "label"), value);
  return line === "" ? [] : [plain(line)];
}

function selectRows(node: JsonObject): Row[] {
  const chosen = attrText(node, "value");
  const options = kidsOf(node).flatMap((kid) => {
    const option = asObject(kid);
    const text = option === undefined ? "" : oneLine(asString(option.text));
    if (option === undefined || text === "") return [];
    const own = attrText(option, "value") ?? asString(option.text);
    return [plain(`${chosen !== undefined && own === chosen ? "*" : "-"} ${text}`)];
  });
  return titled(pair(words(node, "label"), oneLine(chosen)), options);
}

/** The words of a node's own text, one row per non-blank line. */
function textOnly(node: JsonObject): Row[] {
  return splitLines(asString(node.text) ?? "")
    .map((line) => clean(line, false))
    .filter((line) => line !== "")
    .map(plain);
}

function chipRows(node: JsonObject): Row[] {
  const text = oneLine(asString(node.text));
  return text === "" ? [] : [plain(text)];
}

function screenRows(node: JsonObject, cx: Cx): Row[] {
  const title = words(node, "title");
  const body = underTitle(cx, title, () => children(node, cx));
  return title === "" ? body : [plain(title), ...body];
}

/** The reader of one kind: the rows of a node of that kind. */
type Reader = (node: JsonObject, cx: Cx) => Row[];

const nothing: Reader = () => [];

/** One reader for every kind of the table. The type and `TEXT_FORM_KINDS` hold it exhaustive. */
const READERS = {
  card: cardRows,
  group: groupRows,
  list: listRows,
  row: rowRows,
  bar: (node, cx) => containerRows(node, cx, words(node, "label")),
  chip: chipRows,
  button: buttonRows,
  para: paraRows,
  line: (node, cx) => lineRows(node, cx, "line"),
  run: (node, cx) => addressRows(node, cx, "run", oneLine(asString(node.text)), false),
  code: codeRows,
  link: (node, cx) => addressRows(node, cx, "link", `${oneLine(asString(node.text))}${badgeOf(node)}`, false),
  image: imageRows,
  meter: meterRows,
  spacer: (node) => {
    const label = words(node, "label");
    return label === "" ? [plain("")] : [plain(""), plain(label)];
  },
  number: numberRows,
  compare: compareRows,
  table: tableRows,
  col: chipRows,
  cell: chipRows,
  diff: diffRows,
  spark: sparkRows,
  // The kinds only Collie's own screens use. A mark, the terminal view and the input field give no line.
  screen: screenRows,
  mark: nothing,
  pane: nothing,
  chat: (node, cx) => children(node, cx),
  turn: (node, cx) => children(node, cx),
  think: (node, cx) => containerRows(node, cx, words(node, "label")),
  tool: toolRows,
  prompt: (node, cx) => containerRows(node, cx, words(node, "subject")),
  field: fieldRows,
  select: selectRows,
  option: textOnly,
  form: (node, cx) => children(node, cx),
  composer: nothing,
  sheet: (node, cx) => containerRows(node, cx, words(node, "title")),
  toast: textOnly,
} satisfies { readonly [K in KindName]: Reader };

/** The kinds the form reads by an explicit rule. A test holds it equal to the table's kinds. */
export const TEXT_FORM_KINDS: readonly string[] = Object.keys(READERS);

function readerOf(kind: string): Reader | undefined {
  return isKindName(kind) ? READERS[kind] : undefined;
}

/** A kind of a newer sender: its own text, and then its children, so a control inside it is not lost. */
function unknownRows(node: JsonObject, cx: Cx): Row[] {
  const own = textOnly(node);
  const inside = children(node, cx);
  return own.length === 0 ? inside : [...own, ...indent(inside, 2)];
}

/** The rows of one node, by its kind, with its notes on its first line. */
function blockRows(value: JsonValue | undefined, cx: Cx): Row[] {
  const node = asObject(value);
  const kind = asString(node?.kind);
  if (node === undefined || kind === undefined) return [];
  const rows = (readerOf(kind) ?? unknownRows)(node, cx);
  return withNotes(rows, notesOf(node, kind));
}

// ---------------------------------------------------------------------------------------------- the form
/**
 * The text form of a node, or of a list of nodes (a part's `view`). The lines come back in document
 * order with no trailing space (but in a fence) and no blank line at either end, the targets in the
 * order of their numbers, and the notes in the order of their lines.
 */
export function textForm(input: JsonValue | undefined): TextForm {
  const cx: Cx = { targets: [], depth: 0, titles: [], truncated: false };
  const list = asList(input);
  const nodes = list ?? (input === undefined ? [] : [input]);
  const all = renderKids(nodes, cx, "flow", false);
  const first = all.findIndex((row) => !isBlank(row));
  const rows = first < 0 ? [] : all.slice(first, all.findLastIndex((row) => !isBlank(row)) + 1);
  const notes: Note[] = [];
  rows.forEach((row, i) => {
    for (const target of row.targets) target.line = i;
    for (const note of row.notes) {
      note.line = i;
      notes.push(note);
    }
  });
  return { version: TEXT_FORM_VERSION, lines: rows.map((row) => (row.verbatim ? row.text : row.text.trimEnd())), targets: cx.targets, notes, truncated: cx.truncated };
}
