// A side panel: a coloured column some Claude Code plugins paint to the right of the conversation, with
// or without a `│` at its edge, every cell of it carrying a background. Over an idle chat it covers the
// rows of the conversation only: the input box and the status line under it run the full width, so the
// split-screen rule (surface/split.ts), which asks for the separator on every row, does not see it.
// Beside a question or a permission dialog it covers every row, the dialog's too.
//
// Left in, the panel's words mix into every row a reader reads, so no dialog beside it is read, and on a
// phone its cells wrap in between the lines of the reply. So the rows it covers are cut where it starts.
// Only the mirror with Wrap off, which pans over every column, keeps it (`uncutRows`).
//
// This is the one rule for it: the phone's blocks and cards (harness/index.ts), the re-read a tap is
// checked against (harness/guard.ts), the bridge's readers (surface/split.ts `readRows`) and the bridge's
// own check of a tap (bridge/prompt-binding.ts). A screen with no panel comes back as the same array, so
// nothing about it changes, its dialogs' hashes included.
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
  /** The column the paint ends at: the row's own width. */
  end: number;
}

/** Where a row's painted tail starts, with nothing painted just before it: a panel beside plain rows,
 *  not a line inside an app that paints every cell. */
function panelEdge({ segments }: StyledLine): Edge | null {
  let first = segments.length;
  while (first > 0 && segments[first - 1]!.bg !== undefined) first--;
  const start = segments[first];
  if (first === 0 || start?.bg === undefined) return null;
  const column = displayWidth(segments.slice(0, first).map((s) => s.text).join(""));
  if (column < MIN_MAIN_COLUMNS) return null;
  const end = column + displayWidth(segments.slice(first).map((s) => s.text).join(""));
  return { column, bg: start.bg, barred: EDGE.test(start.text), end };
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

/** The painted tails that reach the pane's right edge, as a panel does: a painted box or table that stops
 *  short of it is part of the output. The edge is the widest row from the first tail down, so a row kept
 *  above it from a wider pane does not count. */
function edgesAtPaneEdge(lines: StyledLine[]): Edge[] {
  const found = lines.map(panelEdge);
  const top = found.findIndex((e) => e !== null);
  if (top === -1) return [];
  const width = lines.slice(top).reduce((widest, line) => Math.max(widest, displayWidth(lineText(line))), 0);
  return found.flatMap((e) => (e !== null && e.end >= width - COLUMN_SLACK ? e : []));
}

/** The rows with any side panel cut off, each cut row carrying the column it was cut at and the row it was cut from.
 *  The same array when there is none, and when the rows are cut already. */
export function cutSidePanel(lines: StyledLine[]): StyledLine[] {
  if (hasCutPanel(lines)) return lines;
  const edges = edgesAtPaneEdge(lines);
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

/** Whether a side panel was cut off these rows. */
export function hasCutPanel(lines: readonly StyledLine[]): boolean {
  return lines.some((line) => line.cutAt !== undefined);
}

/** The rows with the side panel back on, for a mirror that keeps every column (Wrap off). The same array when nothing was cut. */
export function uncutRows(lines: StyledLine[]): StyledLine[] {
  return lines.some((line) => line.uncut !== undefined) ? lines.map((line) => line.uncut ?? line) : lines;
}

/** The last read cut: one tap checks the same text more than once, and parsing a whole pane is its cost. */
let lastCut = { raw: "", text: "" };

/** Raw pane text with any side panel cut off, escapes kept: the bridge's half of {@link cutSidePanel}, so
 *  the rows a tap names and the rows it is checked against are the same. The same text when there is none. */
export function cutSidePanelText(raw: string): string {
  if (raw !== lastCut.raw) lastCut = { raw, text: cutText(raw) };
  return lastCut.text;
}

function cutText(raw: string): string {
  const lines = splitLines(parseAnsi(raw));
  const cut = cutSidePanel(lines);
  if (cut === lines) return raw;
  return raw
    .split("\n")
    .map((row, i) => (cut[i]?.uncut === undefined ? row : cropRawColumns(row, { start: 0, end: displayWidth(lineText(cut[i])) })))
    .join("\n");
}
