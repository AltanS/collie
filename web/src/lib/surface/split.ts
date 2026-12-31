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

// Art beside the box (issue 1001): Claude Code's buddy (`/buddy`) stands right of the input box, on the
// box's own rows, so its rules end in `.---.` and read as no edge. No separator runs down the screen, so
// the split above does not see it. The box says where it ends instead: both rules stop in the same
// column. The buddy's cells start in that column, so a wide one leaves no gap after the rule.

/** A bare rule from column 0, with nothing after it or with art that holds no rule cell. */
const BOTTOM_RULE = /^(─{8,})[^─]*$/u;
/** A top rule, which may carry a label (`── name ──`). */
const TOP_RULE = /^─.*─$/u;
/** A top rule whose label says the draft runs on above it (`── ↑ 3 more ──`): no prompt row is in view. */
const SCROLLED_RULE = /^─+ ↑ /u;
/** The columns right of the box while a buddy shows: its 12, and one more to the pane's edge. A row that
 *  runs further says that something else stands there: pi's side panel takes 32. */
const WIDEST = 13;
/** Art stands off from the draft's own text by two blank columns: asked for when neither rule has art after it. */
const OFFSET = /^\s{2}/u;

/** What a row holds from `column` on. */
function beyond(text: string, column: number): string {
  return text.slice(cropText(text, column).length).trimEnd();
}

/**
 * Where a box with something beside it ends: its top and bottom rows and the display column right of its
 * rules, or null when nothing stands beside a box. The bottom rule is the lowest bare rule, as the frame
 * walk takes it; the top rule is the nearest one above it that ends in the same column. Straight under it
 * stands the prompt glyph, in column 0. A dialog between two rules indents its rows, and is never cut:
 * pi draws one beside a side panel, and its readers judge that screen whole.
 */
export function besideBox(lines: readonly StyledLine[]): { top: number; bottom: number; column: number } | null {
  const texts = lines.map(lineText);
  let bottom = texts.length - 1;
  while (bottom >= 0 && !BOTTOM_RULE.test(texts[bottom]!)) bottom--;
  if (bottom < 0) return null;
  const column = BOTTOM_RULE.exec(texts[bottom]!)![1]!.length;
  /** What stands right of the box, from its bottom rule up. */
  const beside = [beyond(texts[bottom]!, column)];
  for (let top = bottom - 1; top >= 0; top--) {
    const text = texts[top]!;
    const left = cropText(text, column);
    const right = beyond(text, column);
    beside.push(right);
    if (displayWidth(left) !== column || !TOP_RULE.test(left) || right.includes("─")) continue;
    const boxed = top < bottom - 1 && (/^\S/u.test(texts[top + 1]!) || SCROLLED_RULE.test(left));
    const byRule = beside[0] !== "" || right !== "";
    const byRow = beside.some((ink) => ink !== "") && beside.every((ink) => ink === "" || OFFSET.test(ink));
    const fits = texts.slice(top).every((row) => displayWidth(row.trimEnd()) <= column + WIDEST);
    return boxed && fits && (byRule || byRow) ? { top, bottom, column } : null;
  }
  return null;
}

/** The rows with what stands beside the box cut off, from the box's top rule down. A row under the box
 *  that runs on past it (a status line wider than the box) is kept whole. */
export function cutBeside(lines: StyledLine[]): StyledLine[] {
  const box = besideBox(lines);
  if (box === null) return lines;
  return lines.map((line, i) => {
    const inBox = i >= box.top && i <= box.bottom;
    const below = i > box.bottom && !/^\S/u.test(beyond(lineText(line), box.column - 1));
    return inBox || below ? cropLine(line, box.column) : line;
  });
}

/** A pane read as the rows a reader reads: parsed, split into rows, cut at a split, and cut beside the box. */
export function readRows(raw: string): StyledLine[] {
  return cutBeside(cutSplit(splitLines(parseAnsi(raw))).rows);
}
