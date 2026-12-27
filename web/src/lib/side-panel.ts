// A side panel: a coloured column some Claude Code plugins paint to the right of the conversation, with
// or without a `│` at its edge, every cell of it carrying a background. Over an idle chat it covers the
// rows of the conversation only: the input box and the status line under it run the full width, so the
// split-screen rule (surface/split.ts), which asks for the separator on every row, does not see it.
// Beside a question or a permission dialog it covers every row, the dialog's too.
//
// Left in, the panel's words mix into every row a reader reads, so no dialog beside it is read. The rows
// it covers are cut where it starts, for reading only: the mirror a person sees keeps every column.
//
// This is the one rule for it: the phone's cards (harness/index.ts), the re-read a tap is checked against (harness/guard.ts), the bridge's readers
// (surface/split.ts `readRows`) and the bridge's own check of a tap (bridge/prompt-binding.ts).
//
// Pure, no harness name. Row for row: a cut row keeps its index.
import { parseAnsi, type AnsiSegment } from "./ansi";
import { lineText, splitLines, styledLine, type StyledLine } from "./blocks";
import { cropRawColumns } from "./column-range";
import { displayWidth } from "./text-width";

const EDGE = /^[│┃]/;
/** Fewer painted rows than this are a detail of the output, not a panel. */
const MIN_PANEL_ROWS = 4;
/** Left of a panel stands a conversation. A painted `│` nearer the left edge is a box or a message's own bar. */
const MIN_MAIN_COLUMNS = 40;
/** The columns two rows of one panel may differ by: a glyph whose width the terminal and this table disagree on. */
const COLUMN_SLACK = 2;

/** Without a `│` to say so, it takes this many rows painted from one column on to be a panel. */
const MIN_PLAIN_PANEL_ROWS = 8;

interface Edge {
  column: number;
  bg: string;
  barred: boolean;
}

/** Where a row's painted tail starts, with nothing painted just before it: a panel beside plain rows,
 *  not a line inside an app that paints every cell. */
function panelEdge({ segments }: StyledLine): Edge | null {
  let first = segments.length;
  while (first > 0 && segments[first - 1]!.bg !== undefined) first--;
  const start = segments[first];
  if (first === 0 || start?.bg === undefined) return null;
  const column = displayWidth(segments.slice(0, first).map((s) => s.text).join(""));
  return column < MIN_MAIN_COLUMNS ? null : { column, bg: start.bg, barred: EDGE.test(start.text) };
}

/** The segment of the row the panel starts at: painted like the panel from there, and painted to its end.
 *  The cells before it may carry a colour too, as one of the operator's own messages does. */
function panelStart({ segments }: StyledLine, column: number, bg: string): number {
  let at = 0;
  for (const [i, s] of segments.entries()) {
    if (at > column + COLUMN_SLACK) break;
    if (at >= column - COLUMN_SLACK && s.bg === bg && segments.slice(i).every((rest) => rest.bg !== undefined)) return i;
    at += displayWidth(s.text);
  }
  return -1;
}

/** The segments without the unpainted blanks at the row's end. */
function trimEndBlanks(segments: AnsiSegment[]): AnsiSegment[] {
  let end = segments.length;
  while (end > 0) {
    const s = segments[end - 1]!;
    if (s.bg !== undefined || s.underline) break;
    const text = s.text.trimEnd();
    if (text === s.text) break;
    if (text !== "") return [...segments.slice(0, end - 1), { ...s, text }];
    end--;
  }
  return end === segments.length ? segments : segments.slice(0, end);
}

/** One column and colour, the key two rows' edges are counted under. */
function placeOf(e: Edge): string {
  return `${e.column} ${e.bg}`;
}

/** The rows with any side panel cut off, each cut row carrying the column it was cut at and the row it was cut from.
 *  The same array when there is none, and when the rows are cut already. */
export function cutSidePanel(lines: StyledLine[]): StyledLine[] {
  if (lines.some((line) => line.cutAt !== undefined)) return lines;
  const edges = lines.flatMap((line) => panelEdge(line) ?? []);
  if (edges.length < MIN_PANEL_ROWS) return lines;
  const counts = new Map<string, number>();
  for (const e of edges) counts.set(placeOf(e), (counts.get(placeOf(e)) ?? 0) + 1);
  const { column, bg } = edges.toSorted((a, b) => counts.get(placeOf(b))! - counts.get(placeOf(a))! || a.column - b.column)[0]!;
  const panel = edges.filter((e) => e.bg === bg && Math.abs(e.column - column) <= COLUMN_SLACK);
  const barred = panel.filter((e) => e.barred).length;
  if (barred < MIN_PANEL_ROWS && panel.length < MIN_PLAIN_PANEL_ROWS) return lines;
  return lines.map((line) => {
    const start = panelStart(line, column, bg);
    return start === -1 ? line : { ...styledLine(trimEndBlanks(line.segments.slice(0, start))), cutAt: column, uncut: line };
  });
}

/** The rows with the side panel back on, for the mirror. The same array when nothing was cut. */
export function uncutRows(lines: StyledLine[]): StyledLine[] {
  return lines.some((line) => line.uncut !== undefined) ? lines.map((line) => line.uncut ?? line) : lines;
}

/** Raw pane text with any side panel cut off, escapes kept: the bridge's half of {@link cutSidePanel}, so
 *  the rows a tap names and the rows it is checked against are the same. The same text when there is none. */
export function cutSidePanelText(raw: string): string {
  const lines = splitLines(parseAnsi(raw));
  const cut = cutSidePanel(lines);
  if (cut === lines) return raw;
  return raw
    .split("\n")
    .map((row, i) => (cut[i]?.uncut === undefined ? row : cropRawColumns(row, { start: 0, end: displayWidth(lineText(cut[i])) })))
    .join("\n");
}
