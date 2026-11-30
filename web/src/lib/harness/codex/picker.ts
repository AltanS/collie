// Codex's settings pickers: `/model` and `/permissions`. Captured on 0.162.1 (2026-10-15, the M56 lab,
// `codex--v0162-picker-model.txt` and `codex--v0162-picker-permissions.txt`) and on 0.172.0 (2026-11-30,
// `codex--v0172-picker-*.txt`); the "Cannot read a dialog" reports show the same footer on 0.167.0 to
// 0.172.0 (screen hash 500ed9d6, scripts/trouble-screens.ts). Both draw one list widget:
//
//   Select Model and Effort
//
//
//     1. GPT-6.1-Sol           Latest workhorse model for coding and everyday work.
//   › 4. GPT-6-Luna (current)  Fast and affordable model for easier tasks.
//     …
//
//     enter select · esc back
//
// a title, then numbered rows with the pointer `› ` on the highlighted one (drawn in reverse video as
// well, but the glyph is in the text), each row a label and, after a run of two or more spaces, a
// description. A description too long for the pane wraps onto rows that hold only spaces up to the
// description's column (`/permissions`, `1. Ask for approval`); those rows belong to the row above and
// are never options. `(current)` is part of the label as Codex prints it: it marks the model in use, and
// does not move with the pointer.
//
// THE WINDOW (0.172.0). The `/model` list holds 11 models and Codex draws a window of 8 rows. At the top
// of the list the title is followed by two blank rows, rows `1.` to `8.`, then a row that holds only `↓`
// right above the footer, with no blank row between. Scrolled, the title is followed by one blank row, a
// row that holds only `↑`, the window (`2.` to `9.`, `3.` to `9.` and one more, …), the `↓` row and the
// footer. At the end of the list the `↑` row stays and the `↓` row is a blank row. Codex prints numbers
// up to 9 only: rows 10 and 11 have no number, the number column is blank (`›` or a space, then five
// spaces, then the label, one column right of a numbered row's label; the description column is the
// same). The reader accepts one optional `↑` row between the title gap and the first option, and one
// optional `↓` row right above the footer; each is a row that holds only that glyph. A window starts
// above 1 only under a `↑` row. An unnumbered row is read only after a row numbered `9.` or another
// unnumbered row, and its label is its identity. The card lists the visible rows only, plus `Back`; a
// row off screen is not offered, and nothing signals that the list goes on. The list WRAPS: Down on the
// last row goes to row 1 (captured), yet `clampedEnds` stays unset, because a sticky edge arrow would
// walk a wrapped list the wrong way.
//
// WHAT A TAP SENDS. The rows are numbered, but no digit was ever pressed on this widget in a capture or a
// probe, and in Claude's `/model` picker a digit confirms and persists the default (.adr/0009). So each
// row sends what the footer names: the arrow walk the pointer implies (relative, so it holds inside a
// window too), then Enter (`enter select`), the recipe of the hook-trust and folder-trust prompts
// (hooks.ts, trust.ts, .adr/0055). The action layer splits the plan (.adr/0080): the arrows first, then
// Enter only after a fresh read shows the pointer on the tapped row. A walk inside the window never
// scrolls it (the window moves only when the pointer leaves it). The last option is the footer's way out
// (`esc back`), labelled `Back`, sending Escape.
//
// WHAT ENTER DOES. Whatever it does at the desk on the highlighted row: the card adds nothing to it. On
// `/model` Codex then shows a second list for the reasoning effort (captured on 0.172.0, 2026-11-30,
// `codex--v0172-picker-effort.txt`): the same list widget under the title `Select Reasoning Level for
// <model label>` and its own footer, `enter default · s session · esc back`: five rows (`1. Low` to
// `5. More reasoning…`, the current effort pointed and marked `(current)`), the description column
// shared. Enter on a row sets that effort as the default. `s` sets it for this session only; the card
// never sends it and adds no second button (the Keys sheet reaches it). Esc goes back to the model list.
// A tap sends the same plan as everywhere here: the walk, then Enter, the first key the footer names. The
// effort title is read only over the effort footer, and the two older titles only over the old footer.
// `5. More reasoning…` is a row like any other: what Codex shows after Enter on it is not captured and
// keeps the unread-dialog card.
//
// FAIL CLOSED. Any piece missing returns null, which leaves the raw mirror and the unread-dialog card:
// the last non-blank row is exactly one of the two footers (`enter select · esc back`, or the effort
// list's `enter default · s session · esc back`); one or two blank rows above it, or none
// under a `↓` row; a block of option rows and their wrapped rows with no blank row inside it; the
// numbers run 1, 2, 3 … from the top, or from a higher number under a `↑` row; exactly one pointer; at
// most a few rows between the block and a title that fits that footer (the two captured titles over the
// old footer, `Select Reasoning Level for <label>` of 1 to 40 characters over the effort footer; the `↑`
// row counts); no hidden character; a region the bridge can bind. Pure; no pane access.

import { trimTrailingBlank, type StyledLine } from "../../blocks";
import { hasHiddenCharacter, MAX_REGION_CHARS } from "../bound-region";
import { capitaliseMenuLabel, pointerWalk } from "../menu-hints";
import type { PromptModel, PromptOption } from "../prompt-model";
import { isBlank, lastNonBlankIndex, lineText, regionSignature, rstrip } from "./markers";

export interface PickerRegion {
  model: PromptModel;
  startLine: number;
}

const FOOTER = /^\s*enter select · esc back$/;
/** The effort list's footer: Enter sets the default, `s` this session only. */
const EFFORT_FOOTER = /^\s*enter default · s session · esc back$/;
/** The effort list's title, over its own footer only: a model label of 1 to 40 characters. */
const EFFORT_TITLE = /^Select Reasoning Level for (\S.{0,39})$/;
/** The footer's way out, in its own word (`esc back`). */
const WAY_OUT = capitaliseMenuLabel("back");
/** The titles captured over that footer. Another title (the effort list, a new picker) declines. */
const TITLES: ReadonlySet<string> = new Set(["Select Model and Effort", "Update Model Permissions"]);
// Pointer column, number, label, then the description after a run of two or more spaces.
const OPTION = /^(› | {2})(\d+)\. (\S(?:.*?\S)?)(?: {2,}(\S.*))?$/;
// The same row past number 9, where Codex prints no number: the label starts one column right of a
// numbered row's label, as in the 0.172.0 captures.
const UNNUMBERED = /^(› | {2}) {4}(\S(?:.*?\S)?)(?: {2,}(\S.*))?$/;
// The window's scroll markers: a row of nothing but the glyph.
const UP_MARKER = /^ *↑$/;
const DOWN_MARKER = /^ *↓$/;
const POINTER = "› ";
// Blank rows between the option block and the footer: one in the captures, two allowed.
const FOOTER_GAP = 2;
// Rows between the title and the first option: two blank rows in the captures, room for a subtitle.
const TITLE_REACH = 6;

interface Row {
  /** The screen row the option's own line is on. */
  line: number;
  /** The printed number, or null on a row past 9 (Codex prints no number there). */
  number: number | null;
  pointed: boolean;
  label: string;
  /** The column the description starts in, or -1 when the row has none. */
  descriptionColumn: number;
  description: string[];
}

/** One of the settings pickers at the tail (the two lists, or the effort list), or null. */
export function detectPickerRegion(lines: StyledLine[]): PickerRegion | null {
  const texts = lines.map((l) => rstrip(lineText(l)));
  const fi = lastNonBlankIndex(texts);
  if (fi < 3) return null;
  const effort = EFFORT_FOOTER.test(texts[fi]!);
  if (!effort && !FOOTER.test(texts[fi]!)) return null;

  // A `↓` row stands right above the footer when the list goes on below the window.
  const down = DOWN_MARKER.test(texts[fi - 1]!);
  const listEnd = down ? fi - 1 : fi;
  let bottom = listEnd - 1;
  while (bottom >= 0 && isBlank(texts[bottom]!)) bottom--;
  const gap = listEnd - 1 - bottom;
  if (bottom < 0 || gap < (down ? 0 : 1) || gap > FOOTER_GAP) return null;

  // The option block: the non-blank run that ends at `bottom`, led by a `↑` row when the list goes on
  // above the window.
  let first = bottom;
  while (first > 0 && !isBlank(texts[first - 1]!)) first--;
  const up = UP_MARKER.test(texts[first]!);
  const firstOption = up ? first + 1 : first;
  const rows = readBlock(texts, firstOption, bottom, up);
  if (rows === null) return null;

  // The title sits above the block, across blank rows and at most a subtitle. The `↑` row counts
  // toward the reach.
  let titleRow = -1;
  for (let i = first - 1; i >= 0 && firstOption - i <= TITLE_REACH; i--) {
    const text = texts[i]!.trim();
    if (effort ? EFFORT_TITLE.test(text) : TITLES.has(text)) {
      titleRow = i;
      break;
    }
    if (OPTION.test(texts[i]!)) return null;
  }
  if (titleRow < 0) return null;

  const region = texts.slice(titleRow, fi + 1);
  if (region.some(hasHiddenCharacter)) return null;
  const signature = regionSignature(lines, titleRow, fi + 1);
  if (signature === "" || signature.length > MAX_REGION_CHARS) return null;

  const pointedAt = rows.findIndex((r) => r.pointed);
  const pointedRow = rows[pointedAt]!.line;
  const options: PromptOption[] = rows.map((row, i) => {
    const option: PromptOption = {
      label: row.label,
      keys: pointerWalk(pointedAt, i),
      // The footer names the arrows, not a row key, so the pointed row shows the pointer and every
      // other row shows no badge, as omp's pointed pickers do (omp/switch.ts, omp/resume.ts).
      keyLabel: i === pointedAt ? POINTER.trim() : "",
    };
    if (row.description.length > 0) option.description = row.description.join(" ");
    return option;
  });
  options.push({ label: WAY_OUT, keys: ["Escape"], keyLabel: "Esc" });

  // The core signature blanks the one thing a walk changes on this screen: the pointer glyph. The
  // reverse video moves with it, but the text does not hold it.
  const coreSignature = region.map((row, i) => (titleRow + i === pointedRow ? `  ${row.slice(POINTER.length)}` : row)).join("\n");

  const title = texts[titleRow]!.trim();
  // A subtitle between the title and the list, when Codex prints one (none in the captures).
  const between = lines.slice(titleRow + 1, first);
  const lead = between.findIndex((l) => !isBlank(lineText(l)));
  const subject = lead < 0 ? [] : trimTrailingBlank(between.slice(lead));
  const model: PromptModel = { question: title, caption: title, options, family: "select", coreSignature, signature };
  if (subject.length > 0) model.subject = subject;
  return { startLine: titleRow, model };
}

/**
 * The option rows of the block, each with its wrapped description rows, or null when the block is not
 * this widget: a first row that is not an option, a row that is neither an option nor a wrapped row
 * under one with a description, numbers that do not run consecutively (from 1, or from a higher number
 * under a `↑` row), an unnumbered row that does not follow a row numbered 9 or another unnumbered row,
 * or not exactly one pointer.
 */
function readBlock(texts: readonly string[], first: number, bottom: number, scrolledDown: boolean): Row[] | null {
  const rows: Row[] = [];
  for (let line = first; line <= bottom; line++) {
    const text = texts[line]!;
    const row = readOption(text, line, rows.at(-1));
    if (row === null) return null;
    if (row !== "wrapped") {
      rows.push(row);
      continue;
    }
    const last = rows.at(-1);
    if (last === undefined || last.descriptionColumn < 0) return null;
    const indent = /^ */.exec(text)![0].length;
    if (indent !== last.descriptionColumn) return null;
    last.description.push(text.slice(indent));
  }
  if (rows.length === 0) return null;
  const lead = rows[0]!.number;
  if (lead === null) return null;
  if (scrolledDown ? lead < 2 : lead !== 1) return null;
  if (rows.filter((row) => row.pointed).length !== 1) return null;
  return rows;
}

/**
 * One option row, "wrapped" for a row that is none (the caller tests it as a description row), or null
 * when the row is an option the grammar refuses: a number that does not follow the row before it, or an
 * unnumbered row anywhere but after a row numbered 9 or another unnumbered row.
 */
function readOption(text: string, line: number, before: Row | undefined): Row | "wrapped" | null {
  const numbered = OPTION.exec(text);
  if (numbered !== null) {
    const number = Number(numbered[2]);
    if (before !== undefined && (before.number === null || number !== before.number + 1)) return null;
    return makeRow(text, line, number, numbered[1]!, numbered[3]!, numbered[4]);
  }
  const unnumbered = UNNUMBERED.exec(text);
  const followsNine = before !== undefined && (before.number === 9 || before.number === null);
  if (unnumbered === null || !followsNine) return "wrapped";
  return makeRow(text, line, null, unnumbered[1]!, unnumbered[2]!, unnumbered[3]);
}

function makeRow(text: string, line: number, number: number | null, pointer: string, label: string, description: string | undefined): Row {
  return {
    line,
    number,
    pointed: pointer === POINTER,
    label,
    descriptionColumn: description === undefined ? -1 : text.length - description.length,
    description: description === undefined ? [] : [description],
  };
}
