// Where a Claude modal's REGION starts: the upward scan the generic menu grammar (menu.ts) and the
// Effort slider grammar (effort.ts) share.
//
// Claude marks the top of a full-screen modal in one of two ways.
//
//   * A `─` RULE or box border. The scan has always taken the nearest one within REGION_SCAN_WINDOW
//     rows of the footer (any rule-glyph row, isHorizontalRule, or a U+2500 border, isBoxBorder). A U+2500
//     border alone counts out to BORDER_SCAN_WINDOW (a tall `/rewind` list opens under one).
//   * The MODAL EDGE. Claude Code 2.1.27x and later open every slash-command modal with a row of
//     U+2594 (`▔`) across the pane, often with a label spliced in near its right end:
//       `▔▔▔…▔ ● high · /effort ▔`, `▔▔▔ You've used 89% of your weekly limit · … ▔`.
//     A notice longer than the box takes the whole row and leaves only a trailing `▔` (MODAL_EDGE).
//     The labelled form is not a horizontal rule (isHorizontalRule wants rule glyphs only), and a tall
//     modal (`/hooks`, `/config`) puts it 37 rows or more above its footer, past the window. On a live
//     2.1.283 screen with no other rule in reach, both grammars declined and the phone showed the
//     unread-dialog card. The lab corpus passed only because an unrelated transcript rule happened to
//     sit inside the window (`claude-lab--menu-rewind--w82.txt`).
//
// So the region's top is the NEAREST of: a rule within REGION_SCAN_WINDOW, or a modal edge within
// MODAL_EDGE_WINDOW. A U+2500 box border beyond BORDER_SCAN_WINDOW ends the search: it belongs to
// something drawn before the modal (a box, a transcript separator), so a `▔` above it is not this
// modal's edge. Between the two windows a rounded box or a plain rule-glyph row is stepped over.
// A row of `╌` alone, a dashed frame drawn inside the modal, is neither: the scan steps over it.
//
// Pure functions over row texts.

import { displayWidth } from "../../text-width";
import { isBoxBorder, isHorizontalRule } from "./markers";

/** How far above the footer a `─` rule / box border may open the region. Generous enough for a tall
 *  picker, bounded so a borderless buffer can't be claimed unboundedly. */
export const REGION_SCAN_WINDOW = 30;

/** How far above the footer a `─` BORDER (a bare or labelled run of U+2500, `isBoxBorder`) may open the region:
 *  60 rows, the bound of the `/resume` title scan (resume.ts). Past
 *  REGION_SCAN_WINDOW only that border counts, not every rule-glyph row, because a tall modal draws rounded
 *  boxes inside (the `/config` search box `╭──╮`) that must not be taken for its top. A `/rewind` list holds
 *  three rows per turn under a plain `─` border, and ten turns put the border 48 rows over the footer, past 30:
 *  the menu grammar found no top and the phone showed the unread-dialog card. */
export const BORDER_SCAN_WINDOW = 60;

/** How far above the footer a MODAL EDGE may open the region. The edge spans the pane and nothing under it is
 *  wider, so it needs no near bound, and a list that fills its pane puts it a whole screen up: the `/changelog`
 *  picker of Claude Code 2.1.357 on a pane of 71 rows (2026-12-23) stood past the 60 rows this once was, and the
 *  phone drew no buttons. A bound all the same, for a pane read with its scrollback. */
export const MODAL_EDGE_WINDOW = 200;

// A modal edge, in two shapes.
//   * `▔` from column 0, optionally one label spliced in, closed by `▔` again.
//   * A NOTICE ROW that runs edge to edge: text, then whitespace, then `▔` at the very end, with no `▔`
//     (and maybe a space) at the start. Claude Code 2.1.318 fills the whole edge with the weekly-limit
//     notice when it is longer than the box: ` You've used 80% of your weekly limit · resets … · /usage-credits
//     to keep using Claude Code ▔`, one trailing glyph and nothing before the text. The first form needs the
//     glyph at column 0, so the picker read as no dialog for the seconds the notice stayed.
// The notice form takes one to three closing glyphs: a longer run after prose is a bar, not a notice.
// Nothing else: a row that does not end in the glyph, or holds it only in the middle, is prose. The
// full-width test in isModalEdge keeps a short text row that ends in ` ▔` from passing as an edge.
const MODAL_EDGE = /^(?:▔+(?:\s+\S.*?\s+▔+)?|\s*\S.*?\s+▔{1,3})$/u;

// The shortest edge worth the name, in display cells. The same floor as a bare input-box border
// (BARE_BORDER_MIN in markers.ts). Every real edge in the corpus spans the pane, 40 cells or more.
const MODAL_EDGE_MIN_WIDTH = 8;

// The top or bottom of a DASHED FRAME: a row of `╌` alone, Ink's `dashed` border. Claude Code draws it
// INSIDE a modal (2.1.307+ frames the focused denial's shell command on `/permissions` › Recently
// denied with it), so it never opens one. Taken as the region top, its bottom row two rows over the
// footer left no title, and the dialog stayed raw. The scan steps over it to the rule or edge above.
const DASHED_FRAME_ROW = /^\s*╌+\s*$/u;

/**
 * Whether row `i` is a MODAL EDGE for a footer at `footerLine`: the `▔` row shape above, at least
 * MODAL_EDGE_MIN_WIDTH cells, and FULL WIDTH, which here means no row between it and the footer is
 * wider. The region's rows are drawn at the pane's current width, so the edge, which spans the pane,
 * is the widest of them. A short `▔` run inside agent output is narrower than the rows under it.
 * Measured against the region alone, not the whole screen, so scrollback drawn at an older pane width
 * cannot disqualify a live edge.
 */
export function isModalEdge(texts: string[], i: number, footerLine: number): boolean {
  const row = texts[i]!.trimEnd();
  if (!MODAL_EDGE.test(row)) return false;
  const width = displayWidth(row);
  if (width < MODAL_EDGE_MIN_WIDTH) return false;
  for (let j = i + 1; j <= footerLine; j++) {
    if (displayWidth(texts[j]!.trimEnd()) > width) return false;
  }
  return true;
}

/** What one row means to the upward region scan (regionTopAt). */
export type RegionTopKind = "edge" | "rule" | "stop";

/**
 * Classify row `i`, `seen` rows above the footer at `footerLine`, for the upward region scan:
 *  - `edge`: a modal edge (isModalEdge), anywhere inside MODAL_EDGE_WINDOW;
 *  - `rule`: a rule or box border inside REGION_SCAN_WINDOW (the rule the scan always took), or a U+2500 box
 *    border (`isBoxBorder`) inside BORDER_SCAN_WINDOW;
 *  - `stop`: a U+2500 box border past BORDER_SCAN_WINDOW, which ends the search with no top;
 *  - null: keep scanning, a dashed frame row (DASHED_FRAME_ROW) included.
 * The caller bounds its loop by MODAL_EDGE_WINDOW. Callers with rows of their own to step over (the
 * Effort slider's marker and track rows) test those first, then ask this.
 */
export function regionTopAt(texts: string[], i: number, seen: number, footerLine: number): RegionTopKind | null {
  const t = texts[i]!;
  if (DASHED_FRAME_ROW.test(t)) return null;
  if (isModalEdge(texts, i, footerLine)) return "edge";
  if (seen < REGION_SCAN_WINDOW) return isBoxBorder(t) || isHorizontalRule(t) ? "rule" : null;
  if (seen < BORDER_SCAN_WINDOW) return isBoxBorder(t) ? "rule" : null;
  return isBoxBorder(t) ? "stop" : null;
}

/** The region's opening row, and whether it is a modal edge (`▔`) rather than a `─` rule. */
export interface RegionTop {
  line: number;
  edge: boolean;
}

/** The nearest region top above the footer at `footerLine`, or null (see the header). */
export function findRegionTop(texts: string[], footerLine: number): RegionTop | null {
  for (let i = footerLine - 1, seen = 0; i >= 0 && seen < MODAL_EDGE_WINDOW; i--, seen++) {
    const kind = regionTopAt(texts, i, seen, footerLine);
    if (kind === "stop") return null;
    if (kind !== null) return { line: i, edge: kind === "edge" };
  }
  return null;
}
