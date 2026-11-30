// The outline hash of a "Cannot read a dialog" trouble signal (ping v4): what kind of dialog it was, as 8
// hex characters, also when its key-hint row gave no screen hash (lib/report/screen.ts).
//
// THE INPUT IS A SKELETON, NEVER THE TEXT. The rows are the ones the card was drawn from, the same last
// {@link OUTLINE_TAIL_ROWS} non-blank rows its signature holds (lib/harness/unread-dialog-model.ts). Each
// row becomes one class token from the closed set {@link OUTLINE_CLASSES}. Words of the fixed list
// {@link OUTLINE_WORDS} survive in two places only, and a word counts only when a whole token (cut at
// white space, its non-letters trimmed from both ends) is exactly a listed word, so `exit-codes.md`,
// `no_tab_space` or `/home/x/back/` is one token that never matches:
//   - a key-hint row (`keys`) keeps its listed words in order. A row is a key-hint row only when at
//     least half of its tokens are keys or listed words, so a sentence with two key words is `text`;
//   - an option or checkbox row keeps words only when its whole label is listed words (`Yes`, `No`,
//     `Yes, allow always`). Any other label, such as an agent's own `1. Skip the tests`, keeps none.
// Every other word, every number, path, symbol and glyph is dropped, and a row of any other class keeps
// no word at all: a prompt echo, a transcript row or a question is where a person's or an agent's own
// words sit. So the skeleton holds only words from the two lists in this file, and the hash is taken
// over the skeleton, never over a row.
//
// THE SAME DIALOG, THE SAME OUTLINE. A plain text row right after a text, option, checkbox or cursor row
// is folded into it and adds no token: a wrapped paragraph, a wrapped option label, an option's
// description line and the unmarked rows of a picker are one token at any width. Key-hint rows in a row
// are one `keys` line, and so are the text rows after them that, joined to them, still read as key hints
// by the same half rule: a footer wrapped at a narrow width reads as the wide one. A cursor mark on a numbered or checkbox
// option is dropped, so moving the cursor in a numbered list keeps the outline. The digits of a
// numbered option are never kept, only its class.
//
// THE HASH IS PINNED. {@link OUTLINE_FORMAT}, the first hashed line, names the rules' version and the
// two numbers they borrow (the tail and the row cap), and outline-golden.test.ts pins the skeleton and
// the hash of fixtures of three agents. A change here or in what it borrows from screen.ts moves a
// golden hash, and the fix is a new format version, so old and new hashes never meet.
//
// Pure, synchronous and shared: the phone hashes the card's rows, scripts/trouble-screens.ts hashes the
// fixtures the same way. The lists name interface words and row classes, never an agent: this file
// stays harness-agnostic.

import { SIGNATURE_TAIL_LINES, type UnreadDialogModel } from "../harness/unread-dialog-model";
import { fnv1a32, keyOnlyTokens, keyTokens, normalizeRow, SCREEN_ROW_MAX } from "./screen";

/**
 * The row classes, the whole closed set. `blank`: nothing but spaces. `rule`: a rule or box border,
 * a row mostly of box glyphs. `option`: a numbered option (`1. Yes`). `check`: a checkbox option
 * (`[ ] Cheese`, `☐ Fruit`), numbered or not. `cursor`: a row marked with a cursor (`❯`, `›`, `>`) that
 * is not an option. `keys`: a row of key hints (`esc`, `⏎`, `ctrl+g`, or two key words, and at least
 * half of its tokens keys or listed words). `text`: any other row.
 */
export const OUTLINE_CLASSES = ["blank", "rule", "option", "check", "cursor", "keys", "text"] as const;
export type OutlineClass = (typeof OUTLINE_CLASSES)[number];

/**
 * The only words a skeleton keeps, and only on a `keys` row or as a whole `option` or `check` label.
 * Each is a key name or a verb an agent's own dialog chrome prints on its options and key hints
 * (`Yes`, `Esc to cancel`, `Enter to select`). Together they tell a yes/no permission from a pick list
 * and a confirm from an exit prompt, which is what an outline is for. They are common English that says
 * nothing about the person: a word that could name a thing, a place, a file or a project is not on the
 * list, and the list stays short. A new word here changes every outline that holds it, so it needs a new
 * {@link OUTLINE_FORMAT}.
 */
export const OUTLINE_WORDS = [
  "esc",
  "enter",
  "tab",
  "space",
  "ctrl",
  "shift",
  "yes",
  "no",
  "allow",
  "deny",
  "always",
  "cancel",
  "select",
  "submit",
  "continue",
  "back",
  "skip",
  "approve",
  "reject",
  "trust",
  "exit",
  "confirm",
] as const;

/** How many non-blank rows at the bottom of the screen an outline is taken over: the signature's rows. */
export const OUTLINE_TAIL_ROWS = SIGNATURE_TAIL_LINES;

/**
 * The first line of every hashed skeleton: the rules' version, the tail and the longest key-hint row.
 * A change to the classes, the lists or the rules bumps the version, and a change to either number
 * moves the line by itself, so old and new hashes never meet.
 */
export const OUTLINE_FORMAT = `outline/2 tail=${OUTLINE_TAIL_ROWS} row=${SCREEN_ROW_MAX}`;

const WORDS: ReadonlySet<string> = new Set(OUTLINE_WORDS);

/** Words that join two hints (`Esc to cancel`, `enter or esc`): a key-hint row's count leaves them out. */
const JOINERS: ReadonlySet<string> = new Set(["to", "or"]);

/** Box drawing and block element glyphs. */
const BOX = /[─-▟]/gu;

/** A cursor mark at the start of a row, and the space after it. */
const CURSOR = /^[❯›▶▸➤>]\s*/u;

/** A numbered option's number at the start of a row: one or two digits, then `.` or `)`. */
const NUMBER = /^\d{1,2}[.)](?:\s+|$)/u;

/** A checkbox at the start of a row: `[ ]`, `[x]`, `[✔]`, or a box or circle glyph. */
const CHECKBOX = /^(?:\[[ xX✔✓*]?\]|[☐☑☒◯◉○◻◼□])(?:\s+|$)/u;

/** A letter or a digit. */
const LETTER_OR_DIGIT = /[\p{L}\p{N}]/u;

/** The non-letters at either end of a token. */
const TOKEN_EDGES = /^\P{L}+|\P{L}+$/gu;

/** The classes after which a plain text row adds no token of its own. */
const FOLDS_TEXT: ReadonlySet<OutlineClass> = new Set(["text", "option", "check", "cursor"]);

/** One row of the skeleton: its class, and the listed words it keeps. */
export interface OutlineRow {
  readonly cls: OutlineClass;
  readonly words: readonly string[];
}

/** A text cut at white space, empty tokens dropped. */
const tokens = (text: string): string[] => text.split(/\s+/u).filter((token) => token !== "");

/** A token lower case, its non-letters cut from both ends: `Esc:` is `esc`, `exit-codes.md` stays whole. */
const bare = (token: string): string => token.toLowerCase().replace(TOKEN_EDGES, "");

/** Whether a token holds no letter and no digit: a separator or a glyph (`·`, `│`, `—`). */
const isMark = (token: string): boolean => !LETTER_OR_DIGIT.test(token);

/** Whether a whole token is keys and nothing else: `esc`, `Esc:`, `↑/↓`, `(ctrl+o`, `escape/ctrl+c`. */
function isKeyToken(token: string): boolean {
  const keys = [...keyTokens(token)].toSorted((a, b) => b.length - a.length);
  if (keys.length === 0) return false;
  const rest = keys.reduce((left, key) => left.replaceAll(key, " "), token.toLowerCase());
  return !LETTER_OR_DIGIT.test(rest);
}

/** The listed words a text holds, whole tokens only, in order, lower case. Nothing else of it survives. */
export function outlineWords(text: string): string[] {
  return tokens(text)
    .map(bare)
    .filter((word) => WORDS.has(word));
}

/**
 * The listed words of an option or checkbox label, only when the label is listed words and separators
 * and nothing else: `Yes, allow always` keeps three words, `Yes, delete it` and `Skip the tests` none.
 */
export function labelWords(label: string): string[] {
  const words: string[] = [];
  for (const token of tokens(label)) {
    if (isMark(token)) continue;
    const word = bare(token);
    if (!WORDS.has(word)) return [];
    words.push(word);
  }
  return words;
}

/** Whether a row is mostly box glyphs: at least three, and no fewer than its other visible characters. */
function isRule(row: string): boolean {
  const visible = row.replace(/\s+/gu, "");
  const box = visible.match(BOX)?.length ?? 0;
  return box >= 3 && box * 2 >= Array.from(visible).length;
}

/**
 * Whether at least half of a row's tokens are keys or listed words. Separators and the joiners `to` and
 * `or` are not counted: `Esc to cancel · Tab to amend` is four of four, `Read 1 file (ctrl+o to expand)`
 * one of four.
 */
function mostlyHints(core: string): boolean {
  let hints = 0;
  let counted = 0;
  for (const token of tokens(core)) {
    if (isKeyToken(token)) {
      hints += 1;
      counted += 1;
      continue;
    }
    if (isMark(token)) continue;
    const word = bare(token);
    if (JOINERS.has(word)) continue;
    counted += 1;
    if (WORDS.has(word)) hints += 1;
  }
  return hints * 2 >= counted;
}

/**
 * Whether a normalized row is key hints: one key that is a key and nothing else, or two key words, and
 * at least half of its tokens keys or listed words.
 */
function isKeys(core: string): boolean {
  if (Array.from(core).length > SCREEN_ROW_MAX) return false;
  if (keyOnlyTokens(core).size === 0 && keyTokens(core).size < 2) return false;
  return mostlyHints(core);
}

/** One screen row as its class and kept words. Pure. */
export function outlineRow(row: string): OutlineRow {
  if (row.trim() === "") return { cls: "blank", words: [] };
  if (isRule(row)) return { cls: "rule", words: [] };
  const core = normalizeRow(row);
  // Nothing but box glyphs and spaces, too few to read as a rule: a box's side.
  if (core === "") return { cls: "rule", words: [] };
  const marked = CURSOR.test(core);
  const rest = core.replace(CURSOR, "");
  const numbered = NUMBER.test(rest);
  const label = rest.replace(NUMBER, "");
  if (CHECKBOX.test(label)) return { cls: "check", words: labelWords(label.replace(CHECKBOX, "")) };
  if (numbered) return { cls: "option", words: labelWords(label) };
  if (marked) return { cls: "cursor", words: [] };
  if (isKeys(core)) return { cls: "keys", words: outlineWords(core) };
  return { cls: "text", words: [] };
}

/**
 * The skeleton of the rows a dialog card was drawn from: the last {@link OUTLINE_TAIL_ROWS} non-blank
 * rows, one line per row that adds a token (`option yes`, `keys esc cancel`, `rule`), top to bottom.
 * Every line is a class from {@link OUTLINE_CLASSES} and then only words from {@link OUTLINE_WORDS}. Pure.
 */
export function dialogSkeleton(rows: readonly string[]): string[] {
  const tail = rows.filter((row) => row.trim() !== "").slice(-OUTLINE_TAIL_ROWS);
  const classes = tail.map((row) => outlineRow(row).cls);
  const lines: string[] = [];
  let last: OutlineClass | null = null;
  for (let index = 0; index < tail.length; index += 1) {
    const cls = classes[index]!;
    // A lone key on the row below an option is that option's own hint wrapped (`3. No, and stop` over
    // `(esc)`): it folds into the option like any wrapped label.
    if (cls === "keys" && (last === "option" || last === "check") && tokens(normalizeRow(tail[index]!)).length === 1) continue;
    if (cls === "keys") {
      const end = footerEnd(tail, classes, index);
      lines.push(["keys", ...outlineWords(tail.slice(index, end + 1).map(normalizeRow).join(" "))].join(" "));
      last = cls;
      index = end;
      continue;
    }
    if (cls === "text" && last !== null && FOLDS_TEXT.has(last)) continue;
    lines.push([cls, ...outlineRow(tail[index]!).words].join(" "));
    last = cls;
  }
  return lines;
}

/**
 * The last row of the key-hint footer that starts at a `keys` row. A footer wrapped at a narrow width is
 * one footer: the `keys` rows right below it join it, and so does a run of rows that, joined to it, still
 * reads as key hints (the half rule of {@link isKeys} over the joined text), so the wrapped footer keeps
 * the words of the wide one and nothing more.
 */
function footerEnd(rows: readonly string[], classes: readonly OutlineClass[], start: number): number {
  let end = start;
  let joined = normalizeRow(rows[start]!);
  for (let index = start + 1; index < rows.length; index += 1) {
    const cls = classes[index]!;
    if (cls !== "keys" && cls !== "text") break;
    joined = `${joined} ${normalizeRow(rows[index]!)}`;
    if ((cls === "keys" && end === index - 1) || isKeys(joined)) end = index;
  }
  return end;
}

/** The outline hash of a dialog's rows: FNV-1a 32 over the skeleton, as 8 lower-case hex. Null for no rows. */
export function dialogOutlineHash(rows: readonly string[]): string | null {
  const skeleton = dialogSkeleton(rows);
  if (skeleton.length === 0) return null;
  return fnv1a32([OUTLINE_FORMAT, ...skeleton].join("\n"));
}

/** The outline hash of an unread-dialog card, over the rows its signature holds and nothing else. */
export function unreadDialogOutline(cancel: Pick<UnreadDialogModel, "signature">): string | null {
  return dialogOutlineHash(cancel.signature.split("\n"));
}
