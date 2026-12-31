// The split-screen cut (ADR 0199 point 4): one rule, for every harness, applied where a read becomes
// rows. A screen split in two by a separator glyph (`│`, `┃`) painted in the same display column on
// every row, blank rows and rule rows included, is a split: the agent on the left, a panel on the
// right. Every row is cut at that column before a reader, the Surface or a compare sees it, so a box
// whose rules run into the panel is read as a box, and the panel's live values are no part of a
// compare.
//
// Never when the same rows carry a box-drawing glyph at column 0: that is a box filling the pane, not
// a split. Never when every row is blank left of the separator: that is a box with a margin. The
// leftmost such column is the cut, so a cut read cuts to itself again (the bridge cuts its read, and
// the readers it hands the rows to run the same cut).
//
// Readers only: the bridge's reads (the Send Protocol, the Surface, the clear, the stop, the asks, a
// held send's look, a report's shape) and the phone's probes of a pane (its draft, its status lines).
// The mirror a person sees stays whole, on the phone (harness/index.ts buildBlocks, with its dialog
// cards and the dialog guard that re-derives them) and in every other client, which draws
// `GET /api/pane` as it comes: the cut is never on the wire.
//
// Pure, no harness name.
import { parseAnsi } from "../ansi";
import { lineText, splitLines, type StyledLine } from "../blocks";
import { cropLine, cropText } from "../column-range";
import { graphemeSegmenter } from "../env";
import { displayWidth } from "../text-width";

const SEPARATORS: ReadonlySet<string> = new Set(["│", "┃"]);
/** A box-drawing glyph (U+2500 to U+257F) in column 0. */
const BOX_AT_COLUMN_0 = /^[─-╿]/u;
/** Fewer rows than this are no screen to call split: a short read says nothing about a layout. */
const MIN_ROWS = 3;

/** The display columns of a row that hold a separator glyph. */
function separatorColumns(text: string): Set<number> {
  const out = new Set<number>();
  // Most rows hold no separator at all, and one such row settles the screen: no need to segment it.
  if (!text.includes("│") && !text.includes("┃")) return out;
  const segmenter = graphemeSegmenter();
  const clusters = segmenter === null ? Array.from(text) : Array.from(segmenter.segment(text), (s) => s.segment);
  let column = 0;
  for (const cluster of clusters) {
    if (SEPARATORS.has(cluster)) out.add(column);
    column += displayWidth(cluster);
  }
  return out;
}

/**
 * The display column a split screen is cut at, or null when the rows are no split. The read's trailing
 * empty rows (the empty row after a final line feed) are no rows of the screen and are left out.
 */
export function splitColumn(lines: readonly StyledLine[]): number | null {
  const texts = lines.map(lineText);
  let end = texts.length;
  while (end > 0 && texts[end - 1] === "") end--;
  if (end < MIN_ROWS) return null;
  const rows = texts.slice(0, end);
  if (rows.every((text) => BOX_AT_COLUMN_0.test(text))) return null;
  let common: number[] | null = null;
  for (const text of rows) {
    const columns = separatorColumns(text);
    common = (common ?? [...columns]).filter((column) => column > 0 && columns.has(column));
    if (common.length === 0) return null;
  }
  const column = Math.min(...(common ?? []));
  return rows.some((text) => cropText(text, column).trim() !== "") ? column : null;
}

/** The rows a reader reads: cut at the split's column when the screen is split, else as they are.
 *  `column` is the cut, or null when nothing was cut. */
export function cutSplit(lines: StyledLine[]): { rows: StyledLine[]; column: number | null } {
  const column = splitColumn(lines);
  return column === null ? { rows: lines, column } : { rows: lines.map((line) => cropLine(line, column)), column };
}

// Claude Code draws its buddy right of the input box, on the box's own rows. Both rules still end in
// one column, and the rows are cut there, from the top rule down:
//
//     transcript, never cut           :
//     ────────────────────────────────:   .---.      top rule
//     ❯ draft                         :  ( o o )     prompt row
//     ────────────────────────────────:  /(   )\     bottom rule
//       status line                   :   ^^ ^^
//                                     ^ column

/** The columns Claude Code keeps for the buddy, from the box's end to the pane's edge. */
const BUDDY_COLUMNS = 13;
const BOTTOM_RULE = /^(─{8,})[^─]*$/u;
const LABELLED_RULE = /^─.*─$/u;
const SCROLLED_RULE = /^─+ ↑ /u;

interface Box {
  readonly top: number;
  readonly bottom: number;
  /** The display column right of both rules. */
  readonly column: number;
}

function rightOf(text: string, column: number): string {
  return text.slice(cropText(text, column).length).trimEnd();
}

function isRuleTo(text: string, column: number): boolean {
  const left = cropText(text, column);
  return displayWidth(left) === column && LABELLED_RULE.test(left) && !rightOf(text, column).includes("─");
}

/** The lowest prompt box whose rules end in one column. A dialog indents its rows and is no prompt box. */
function promptBox(texts: readonly string[]): Box | null {
  const bottom = texts.findLastIndex((text) => BOTTOM_RULE.test(text));
  if (bottom < 0) return null;
  const column = BOTTOM_RULE.exec(texts[bottom]!)![1]!.length;
  const top = texts.slice(0, bottom).findLastIndex((text) => isRuleTo(text, column));
  if (top < 0 || top === bottom - 1) return null;
  const isPrompt = /^\S/u.test(texts[top + 1]!) || SCROLLED_RULE.test(texts[top]!);
  return isPrompt ? { top, bottom, column } : null;
}

/** Whether a buddy stands beside the box: art after a rule, and nothing wider than a buddy. */
function hasBuddy(texts: readonly string[], { top, bottom, column }: Box): boolean {
  const isAlone = [top, bottom].every((row) => rightOf(texts[row]!, column) === "");
  if (isAlone) return false;
  return texts.slice(top).every((text) => displayWidth(text.trimEnd()) <= column + BUDDY_COLUMNS);
}

/** The rows without the buddy. With no buddy, the very rows that came in. */
export function cutBuddy(lines: StyledLine[]): StyledLine[] {
  const texts = lines.map(lineText);
  const box = promptBox(texts);
  if (box === null || !hasBuddy(texts, box)) return lines;
  return lines.map((line, row) => (row < box.top ? line : cropLine(line, box.column)));
}

/** A pane read as the rows a reader reads: parsed, split into rows, cut at a split, and cut at the buddy. */
export function readRows(raw: string): StyledLine[] {
  return cutBuddy(cutSplit(splitLines(parseAnsi(raw))).rows);
}
