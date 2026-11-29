// The outline hash of a "Cannot read a dialog" trouble signal (ping v4): what kind of dialog it was, as 8
// hex characters, also when its key-hint row gave no screen hash (lib/report/screen.ts).
//
// THE INPUT IS A SKELETON, NEVER THE TEXT. The rows are the ones the card was drawn from, the same last
// {@link OUTLINE_TAIL_ROWS} non-blank rows its signature holds (lib/harness/unread-dialog-model.ts). Each
// row becomes one class token from the closed set {@link OUTLINE_CLASSES}. A row of an interface class
// (a numbered option, a checkbox option, a key-hint row) also keeps the words of the fixed list
// {@link OUTLINE_WORDS} it holds, in order, lower case. Every other word, every number, path, symbol and
// glyph is dropped, and a row of any other class keeps no word at all: a prompt echo, a transcript row
// or a question is where a person's or an agent's own words sit. So the skeleton holds only words from
// the two lists in this file, and the hash is taken over the skeleton, never over a row.
//
// THE SAME DIALOG, THE SAME OUTLINE. A plain text row right after a text, option, checkbox or cursor row
// is folded into it and adds no token: a wrapped paragraph, a wrapped option label, an option's
// description line and the unmarked rows of a picker are one token at any width, and key-hint rows in a
// row are one `keys` line, so a footer wrapped at a narrow width reads as the wide one. A cursor mark on a
// numbered or checkbox option is dropped, so moving the cursor in a numbered list keeps the outline. The
// digits of a numbered option are never kept, only its class.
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
 * is not an option. `keys`: a row that names keys (`esc`, `⏎`, `ctrl+g`, or two key words). `text`:
 * any other row.
 */
export const OUTLINE_CLASSES = ["blank", "rule", "option", "check", "cursor", "keys", "text"] as const;
export type OutlineClass = (typeof OUTLINE_CLASSES)[number];

/**
 * The only words a skeleton keeps, and only on an `option`, `check` or `keys` row. Each is a key name
 * or a verb an agent's own dialog chrome prints on its options and key hints (`Yes, and don't ask
 * again`, `Esc to cancel`, `Enter to select`, `Do you trust the files`). Together they tell a
 * yes/no permission from a pick list, an ask from a trust prompt, and a confirm from an exit prompt,
 * which is what an outline is for. They are common English that says nothing about the person: a word
 * that could name a thing, a place, a file or a project is not on the list, and the list stays short.
 * A new word here changes every outline that holds it, so the hashes of older builds no longer match.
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

/** The first line of every hashed skeleton. A change to the classes or the rules moves it, so old and new hashes never meet. */
export const OUTLINE_FORMAT = "outline/1";

const WORDS: ReadonlySet<string> = new Set(OUTLINE_WORDS);

/** Box drawing and block element glyphs. */
const BOX = /[\u2500-\u259F]/gu;

/** A cursor mark at the start of a row, and the space after it. */
const CURSOR = /^[❯›▶▸➤>]\s*/u;

/** A numbered option's number at the start of a row: one or two digits, then `.` or `)`. */
const NUMBER = /^\d{1,2}[.)](?:\s+|$)/u;

/** A checkbox at the start of a row: `[ ]`, `[x]`, `[✔]`, or a box or circle glyph. */
const CHECKBOX = /^(?:\[[ xX✔✓*]?\]|[☐☑☒◯◉○◻◼□])(?:\s+|$)/u;

/** The classes after which a plain text row adds no token of its own. */
const FOLDS_TEXT: ReadonlySet<OutlineClass> = new Set(["text", "option", "check", "cursor"]);

/** One row of the skeleton: its class, and the listed words it keeps. */
export interface OutlineRow {
  readonly cls: OutlineClass;
  readonly words: readonly string[];
}

/** The listed words a text holds, in order, lower case. Nothing else of it survives. */
export function outlineWords(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z]+/u)
    .filter((word) => WORDS.has(word));
}

/** Whether a row is mostly box glyphs: at least three, and no fewer than its other visible characters. */
function isRule(row: string): boolean {
  const visible = row.replace(/\s+/gu, "");
  const box = visible.match(BOX)?.length ?? 0;
  return box >= 3 && box * 2 >= Array.from(visible).length;
}

/** Whether a normalized row names keys: one key that is a key and nothing else, or two key words. */
function isKeys(core: string): boolean {
  if (Array.from(core).length > SCREEN_ROW_MAX) return false;
  return keyOnlyTokens(core).size > 0 || keyTokens(core).size >= 2;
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
  if (CHECKBOX.test(label)) return { cls: "check", words: outlineWords(label.replace(CHECKBOX, "")) };
  if (numbered) return { cls: "option", words: outlineWords(label) };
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
  const lines: string[] = [];
  let last: OutlineClass | null = null;
  for (const row of tail) {
    const { cls, words } = outlineRow(row);
    if (cls === "text" && last !== null && FOLDS_TEXT.has(last)) continue;
    // A key-hint footer wrapped onto two rows is one footer: its words join the row above.
    if (cls === "keys" && last === "keys") {
      lines[lines.length - 1] = [lines.at(-1) ?? cls, ...words].join(" ");
      continue;
    }
    lines.push([cls, ...words].join(" "));
    last = cls;
  }
  return lines;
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
