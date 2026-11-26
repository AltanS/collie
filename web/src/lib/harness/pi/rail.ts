// Gentle Shell's side rail (issues 710, 778, 779). gentle-pi turns it on at 140 columns and wider: pi's
// own content is narrowed to W columns, two blank columns follow, and from column W + 2 the rail stacks
// its boxes down from the top of the screen (pi--v150-gentle-review-consent-rail-beside--w198.txt, the
// 4.6.0 capture of issue 712, 198 columns: W is 136, the boxes stand in columns 138 to 196):
//
//   Review consent                         │ 5h 3% · resets …    │
//   Gentle AI can review this change …     └─────────────────────┘
//   …                                      ┌─────────────────────┐
//   → 1. Run the review now                │ Music ▾             │
//
// The rail is as tall as its boxes, not as the pane, so on a short pane it runs down beside a dialog,
// and its rows sit after the dialog's rows: a framed dialog's top rule is no bare rule and a frameless
// dialog's rows are not column-0 rows, so neither lifts.
//
// The reader cuts the screen at W, as beside OmO's side panel (panel.ts), only when the screen proves
// the band. Every row of one contiguous run holds a pair of box glyphs of one painted colour at one
// left column C and one right column R (`╶╴`, `┌┐`, `││`, `└┘`), blank cells at C - 2 and C - 1 and
// nothing after R, and no glyph on the screen stands right of R; a corner row holds only `─` between
// its corners; the run holds at least one whole box, `┌` to `└`, with `│` rows only inside a box.
// W is C - 2. Every row under the run holds nothing past W. Rows
// above the run are not judged (Gentle Shell's tab row starts at column C too), so a dialog read from the
// cut screen must start inside the run (index.ts). When any of this fails the screen is read as it is,
// as before the rail was known.
//
// Read off the 4.6.0 capture only: 198 columns, square corners. Another pane width, or round corners,
// is not captured; a screen that differs reads as it is. The rows are text and paint, never the rail's
// card titles.
//
// Pure, no harness imports.
import { lineText, type StyledLine } from "../../blocks";
import { graphemeSegmenter } from "../../env";
import { displayWidth } from "../../text-width";

/** The rail's left glyphs and the right glyph each one pairs with. */
const PAIRS = new Map([
  ["╶", "╴"],
  ["┌", "┐"],
  ["│", "│"],
  ["└", "┘"],
]);
/** A corner row's last glyph. */
const CORNER_END = /[┐┘╴]$/;
/** The blank columns between the content and the rail. */
const GAP = 2;
/** The narrowest content a rail leaves: far below gentle-pi's 140-column switch. */
const MIN_CONTENT = 40;
/** The narrowest box: corners and one cell. */
const MIN_BOX = 3;

interface Cell {
  text: string;
  fg: string | undefined;
}

/** Where the rail stands: the content width W, and its first and last row. */
export interface PiRail {
  column: number;
  top: number;
  bottom: number;
}

/** One display column per entry; a wide glyph fills its second column with an empty cell. */
function cellsOf(line: StyledLine): Cell[] {
  const cells: Cell[] = [];
  const segmenter = graphemeSegmenter();
  for (const segment of line.segments) {
    const clusters = segmenter === null ? Array.from(segment.text) : Array.from(segmenter.segment(segment.text), (s) => s.segment);
    for (const cluster of clusters) {
      const width = displayWidth(cluster);
      if (width === 0) continue;
      cells.push({ text: cluster, fg: segment.fg });
      for (let i = 1; i < width; i++) cells.push({ text: "", fg: segment.fg });
    }
  }
  return cells;
}

function blank(cell: Cell | undefined): boolean {
  return cell === undefined || cell.text === " ";
}

/** The last column that holds a glyph, or -1. */
function lastFilled(cells: Cell[]): number {
  for (let c = cells.length - 1; c >= 0; c--) if (!blank(cells[c])) return c;
  return -1;
}

/** The rail's edges read off one corner row (`┌───┐`, `└───┘`, `╶───╴`), or null. */
function cornerRow(cells: Cell[]): { left: number; right: number } | null {
  const right = lastFilled(cells);
  if (right < 0) return null;
  const end = cells[right]!.text;
  let left = right - 1;
  while (left >= 0 && cells[left]!.text === "─") left--;
  if (left < 0 || right - left + 1 < MIN_BOX) return null;
  const start = cells[left]!.text;
  if (start === "│" || PAIRS.get(start) !== end) return null;
  return { left, right };
}

/** The row's kind when it is a rail row at `left` and `right` in `fg`, else null. */
function railRow(cells: Cell[], left: number, right: number, fg: string): string | null {
  const start = cells[left];
  const end = cells[right];
  if (start === undefined || end === undefined || PAIRS.get(start.text) !== end.text) return null;
  if (start.fg !== fg || end.fg !== fg) return null;
  for (let c = left - GAP; c < left; c++) if (!blank(cells[c])) return null;
  if (lastFilled(cells) !== right) return null;
  if (start.text !== "│") {
    for (let c = left + 1; c < right; c++) if (cells[c]!.text !== "─" || cells[c]!.fg !== fg) return null;
  }
  return start.text;
}

/** `╶` rows only outside a box, `┌` opens one, `│` only inside, `└` closes it; at least one whole box. */
function boxesInOrder(kinds: string[]): boolean {
  let open = false;
  let boxes = 0;
  for (const kind of kinds) {
    if (kind === "╶" && open) return false;
    if (kind === "┌") {
      if (open) return false;
      open = true;
    }
    if (kind === "│" && !open) return false;
    if (kind === "└") {
      if (!open) return false;
      open = false;
      boxes++;
    }
  }
  return !open && boxes > 0;
}

/** Gentle Shell's side rail as the screen proves it (see the header), or null. */
export function piRail(lines: StyledLine[]): PiRail | null {
  // A cheap first look before any row is split into cells: some row must end in a corner's right glyph.
  if (!lines.some((line) => CORNER_END.test(lineText(line).trimEnd()))) return null;
  const rows = lines.map(cellsOf);
  // The rail is the rightmost thing on the screen.
  const widest = Math.max(-1, ...rows.map(lastFilled));
  // The edges: each painted corner row's, at a column that leaves room for the content. A box in the
  // transcript gives edges too; only the rail's hold over the whole run.
  const tried = new Set<string>();
  for (const cells of rows) {
    const corner = cornerRow(cells);
    if (corner === null || corner.left < MIN_CONTENT + GAP || corner.right !== widest) continue;
    const fg = cells[corner.left]!.fg;
    const key = `${corner.left}:${corner.right}:${fg}`;
    if (fg === undefined || tried.has(key)) continue;
    tried.add(key);
    const rail = railAt(rows, corner.left, corner.right, fg);
    if (rail !== null) return rail;
  }
  return null;
}

function railAt(rows: Cell[][], left: number, right: number, fg: string): PiRail | null {
  const kinds = rows.map((cells) => railRow(cells, left, right, fg));
  const top = kinds.findIndex((kind) => kind !== null);
  const bottom = kinds.findLastIndex((kind) => kind !== null);
  if (top < 0) return null;
  const run = kinds.slice(top, bottom + 1).filter((kind) => kind !== null);
  if (run.length !== bottom - top + 1 || !boxesInOrder(run)) return null;
  const column = left - GAP;
  // Under the run the rows are pi's alone: nothing past W.
  for (let r = bottom + 1; r < rows.length; r++) {
    const last = lastFilled(rows[r]!);
    if (last >= column) return null;
  }
  return { column, top, bottom };
}
