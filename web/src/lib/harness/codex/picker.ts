// Codex's settings pickers: `/model` and `/permissions`. Captured on 0.162.1 (2026-10-15, the M56 lab,
// `codex--v0162-picker-model.txt` and `codex--v0162-picker-permissions.txt`); the "Cannot read a dialog"
// reports show the same footer on 0.167.0 to 0.172.0 (screen hash 500ed9d6, scripts/trouble-screens.ts).
// Both draw one list widget:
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
// WHAT A TAP SENDS. The rows are numbered, but no digit was ever pressed on this widget in a capture or a
// probe, and in Claude's `/model` picker a digit confirms and persists the default (.adr/0009). So each
// row sends what the footer names: the arrow walk the pointer implies, then Enter (`enter select`), the
// recipe of the hook-trust and folder-trust prompts (hooks.ts, trust.ts, .adr/0055). The action layer
// splits the plan (.adr/0080): the arrows first, then Enter only after a fresh read shows the pointer on
// the tapped row. The list's ends are not declared clamped (`clampedEnds`): nothing in the corpus proves
// whether Codex's list wraps, so no sticky edge arrow is sent. The last option is the footer's way out
// (`esc back`), labelled `Back`, sending Escape.
//
// WHAT ENTER DOES. Whatever it does at the desk on the highlighted row: the card adds nothing to it. On
// `/model` Codex may then show a second list for the reasoning effort (docs/configure.md: Codex's
// `/model` picker also sets the effort). That second list is not captured, so its title is not read
// here and it keeps the unread-dialog card.
//
// FAIL CLOSED. Any piece missing returns null, which leaves the raw mirror and the unread-dialog card:
// the last non-blank row is exactly `enter select · esc back`; one or two blank rows above it; a block of
// option rows and their wrapped rows with no blank row inside it; the numbers run 1, 2, 3 … from the
// top (a scrolled list declines); exactly one pointer; at most a few rows between the block and a title
// that is exactly one of the two captured titles; no hidden character; a region the bridge can bind.
// Pure; no pane access.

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
/** The footer's way out, in its own word (`esc back`). */
const WAY_OUT = capitaliseMenuLabel("back");
/** The titles captured over that footer. Another title (the effort list, a new picker) declines. */
const TITLES: ReadonlySet<string> = new Set(["Select Model and Effort", "Update Model Permissions"]);
// Pointer column, number, label, then the description after a run of two or more spaces.
const OPTION = /^(› | {2})(\d+)\. (\S(?:.*?\S)?)(?: {2,}(\S.*))?$/;
const POINTER = "› ";
// Blank rows between the option block and the footer: one in the captures, two allowed.
const FOOTER_GAP = 2;
// Rows between the title and the first option: two blank rows in the captures, room for a subtitle.
const TITLE_REACH = 6;

interface Row {
  /** The screen row the option's own line is on. */
  line: number;
  number: number;
  pointed: boolean;
  label: string;
  /** The column the description starts in, or -1 when the row has none. */
  descriptionColumn: number;
  description: string[];
}

/** One of the two settings pickers at the tail, or null. */
export function detectPickerRegion(lines: StyledLine[]): PickerRegion | null {
  const texts = lines.map((l) => rstrip(lineText(l)));
  const fi = lastNonBlankIndex(texts);
  if (fi < 3 || !FOOTER.test(texts[fi]!)) return null;

  let bottom = fi - 1;
  while (bottom >= 0 && isBlank(texts[bottom]!)) bottom--;
  const gap = fi - 1 - bottom;
  if (bottom < 0 || gap < 1 || gap > FOOTER_GAP) return null;

  // The option block: the non-blank run that ends at `bottom`.
  let first = bottom;
  while (first > 0 && !isBlank(texts[first - 1]!)) first--;
  const rows = readBlock(texts, first, bottom);
  if (rows === null) return null;

  // The title sits above the block, across blank rows and at most a subtitle.
  let titleRow = -1;
  for (let i = first - 1; i >= 0 && first - i <= TITLE_REACH; i--) {
    const text = texts[i]!.trim();
    if (TITLES.has(text)) {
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
 * under one with a description, numbers that do not run 1, 2, 3 …, or not exactly one pointer.
 */
function readBlock(texts: readonly string[], first: number, bottom: number): Row[] | null {
  const rows: Row[] = [];
  for (let line = first; line <= bottom; line++) {
    const text = texts[line]!;
    const option = OPTION.exec(text);
    if (option !== null) {
      const description = option[4];
      rows.push({
        line,
        number: Number(option[2]),
        pointed: option[1] === POINTER,
        label: option[3]!,
        descriptionColumn: description === undefined ? -1 : text.length - description.length,
        description: description === undefined ? [] : [description],
      });
      continue;
    }
    const last = rows.at(-1);
    if (last === undefined || last.descriptionColumn < 0) return null;
    const indent = /^ */.exec(text)![0].length;
    if (indent !== last.descriptionColumn) return null;
    last.description.push(text.slice(indent));
  }
  if (rows.length === 0) return null;
  if (!rows.every((row, i) => row.number === i + 1)) return null;
  if (rows.filter((row) => row.pointed).length !== 1) return null;
  return rows;
}
