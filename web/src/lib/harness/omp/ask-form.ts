// The omp 19 `ask` FORM (issue #866), read off six pane reads of omp 19.1.1 and 19.2.0 that a reporter
// attached on 2026-11-25 (`omp--v19-*-ask-*--w89.txt`, neutral text in the same shape). omp 19 replaced
// the 18.x Ask dialog (ask.ts) with a form: a box with no divider and no key-hint footer, its questions
// one after another, and a `Submit` row of its own.
//
//     ╭─ Ask ──────────────────────────────╮     the title; a form of several questions adds
//     │ Target platform                    │       ` · N of M answered` after `Ask`
//     │ ❯ ◉ Small: the quick path          │     an option: pointer column, radio, label
//     │   ○ Large: the full set            │       (`◉` marks the chosen answer, the agent's default)
//     │   ○ Other: type your own           │     always the last option
//     │                                    │
//     │   Submit                           │     the form's own button
//     ╰────────────────────────────────────╯
//
//      ⎋ Asking …                                omp's working row, its keycap the interrupt key
//      <statusline>
//     ╰─                                         the composer's last row, empty while the form has the keys
//
// A form of several questions draws the question that holds the pointer as above and every other
// question folded to one heading row with a mark (`✓` answered, `○` not yet), and the folded
// question's value or placeholder on the rows under it, two columns in. A checkbox question folds its
// choices into one row of chips told apart by background.
//
// WHO HOLDS THE KEYS. The pointer is the evidence. While the form has the keyboard exactly one option row
// carries the preset's pointer and the composer's last row is empty. After Ctrl+C the keys go to the
// composer: the pointer is gone and the composer prints `↑ answer the questions above, or type here to
// skip them` (`omp--v19-*-ask-multi-composer--w89.txt`). So a form with no pointer is `focused: false`,
// and the composer readers stay in charge of that screen.
//
// WHAT THIS GRAMMAR DOES NOT DO: ANSWER. The form prints no key at all. There is no footer, and no
// capture shows what any key does on it: not an arrow, not Space, not Enter on an option, not Enter on
// `Submit`. The 18.x recipe (walk, verify, Enter) is not evidence for 19, and Enter on a radio could as
// well submit the answer that is marked, not the one the pointer is on. So no option becomes a button.
// A focused form takes the unread-dialog card instead (ADR 0053), with omp's declared Escape, the key
// omp's working row under the form prints as its keycap (`⎋`, or U+F12B7 in the Nerd Font preset). See
// ASK_NOTES.md, "omp 19: the Ask form", for what a later capture must show before a tap may answer.
//
// FAIL CLOSED. Everything below is required, or the result is null:
//   * the title `╭─ Ask ─╮` (or with ` · N of M answered`, 1 ≤ M, N ≤ M) and the bottom `╰─╯`, every row
//     between them `│ … │`, all of the same display width (a form cut at the pane's right edge loses its
//     side and declines; one taller than the pane has no title in the read and declines);
//   * under the bottom border, after at most three blank rows: the working row, opening with an escape
//     keycap, then at most two more rows, the last of them the composer's `╰─` row. Nothing else: a form
//     that scrolled up into the transcript is no form at the tail;
//   * one open question first: one to four heading rows, then option rows in one glyph preset, the last
//     of them exactly `Other: type your own` and no other; at most one `◉`; at most one pointer;
//   * then, for a form of several questions only, folded questions: a `✓`/`○` heading row and one or more
//     rows two columns in, with blank rows between; their count plus the open one is M;
//   * then the `Submit` row, with no pointer, and only blank rows after it.
//
// Pure functions over `StyledLine[]`, tail-anchored like every other omp grammar.

import type { StyledLine } from "../../blocks";
import { displayWidth } from "../../text-width";
import { hasHiddenCharacter } from "../bound-region";
import { OMP_GLYPH_PRESETS, type OmpGlyphPreset } from "./keycaps";
import { isBlank, lineText, rstrip } from "./markers";

/** One option of the open question. */
export interface AskFormOption {
  label: string;
  /** The row carries `◉`: the answer the form holds now (the agent's `checked` default, or a choice). */
  selected: boolean;
  /** The row carries the pointer. */
  pointed: boolean;
}

export interface AskForm {
  /** The open question's heading rows, joined with a space. */
  question: string;
  /** Its options in screen order; the last is `Other: type your own`. */
  options: AskFormOption[];
  /** ` · N of M answered` from the title; null on a form of one question. */
  answered: { done: number; total: number } | null;
  /** The folded questions' headings, in screen order. Empty on a form of one question. */
  folded: { label: string; answered: boolean }[];
}

export interface AskFormRegion {
  form: AskForm;
  /** Exactly one option row carries the pointer: the form, not the composer, has the keys. */
  focused: boolean;
  /** The title row; the region runs to {@link endLine}, the bottom border. */
  startLine: number;
  endLine: number;
}

const TITLE = /^╭─ Ask(?: · (\d+) of (\d+) answered)? ─+╮$/;
const BOTTOM = /^╰─+╯$/;
const BOX_ROW = /^│ ([\s\S]*)│$/;
/** omp's own free-text option, `Other: ` then a dim `type your own`. */
const OTHER_LABEL = "Other: type your own";
const SUBMIT = "  Submit";
const FOLDED_HEADING = /^([✓○]) (\S[\s\S]*)$/;
const FOLDED_DETAIL = /^ {2,3}\S/;
/** The escape keycap omp's working row opens with, in either preset. The 19.2.0 captures draw the
 *  form in the `unicode` glyphs and the working row in the Nerd Font one, so either is accepted. */
const ESCAPE_KEYCAPS: readonly string[] = OMP_GLYPH_PRESETS.map((p) => p.escape);
const MAX_QUESTION_ROWS = 4;
const MAX_BODY_ROWS = 200;
const MAX_TAIL_BLANKS = 3;

/** The omp 19 Ask form at the tail of `lines`, or null. See the header for every requirement. */
export function detectAskFormRegion(lines: StyledLine[]): AskFormRegion | null {
  const texts = lines.map((l) => rstrip(lineText(l)));
  const endLine = formBottom(texts);
  if (endLine === null) return null;
  const width = displayWidth(texts[endLine]!);
  let startLine = endLine - 1;
  const body: string[] = [];
  while (startLine >= 0 && !TITLE.test(texts[startLine]!)) {
    const row = texts[startLine]!;
    if (body.length === MAX_BODY_ROWS || displayWidth(row) !== width) return null;
    const inner = BOX_ROW.exec(row)?.[1];
    if (inner === undefined || hasHiddenCharacter(inner)) return null;
    body.unshift(rstrip(inner));
    startLine--;
  }
  if (startLine < 0 || displayWidth(texts[startLine]!) !== width) return null;
  const title = TITLE.exec(texts[startLine]!)!;
  const answered = title[1] === undefined ? null : { done: Number(title[1]), total: Number(title[2]) };
  if (answered !== null && (answered.total < 1 || answered.done > answered.total)) return null;
  const read = readBody(body, answered !== null);
  if (read === null) return null;
  if (answered !== null && read.form.folded.length + 1 !== answered.total) return null;
  return { form: { ...read.form, answered }, focused: read.pointers === 1, startLine, endLine };
}

/**
 * omp 19's Ask form holds the keys: its pointer is on one of its options. The composer under it is drawn
 * and empty then, but a key typed lands in the form, so no input is ready (index.ts `composerReady`), and
 * the form is the modal the unread-dialog card stands over (modal.ts `ompModalOnScreen`). A form with no
 * pointer leaves the keys to the composer, and this answers false.
 */
export function askFormHasKeys(lines: StyledLine[]): boolean {
  return detectAskFormRegion(lines)?.focused === true;
}

/** The form's bottom border, when the rows under it are exactly omp's working row, its statusline and
 *  the composer's last row. Null for any other tail. */
function formBottom(texts: string[]): number | null {
  let last = texts.length - 1;
  while (last >= 0 && isBlank(texts[last]!)) last--;
  if (last < 0 || !texts[last]!.startsWith("╰─") || texts[last]!.endsWith("╯")) return null;
  // The working row sits one or two rows above the composer's last row, under the bottom border.
  for (let working = last - 1; working >= last - 2 && working > 0; working--) {
    if (!ESCAPE_KEYCAPS.some((keycap) => texts[working]!.trimStart().startsWith(`${keycap} `))) continue;
    let bottom = working - 1;
    while (bottom >= 0 && isBlank(texts[bottom]!) && working - bottom <= MAX_TAIL_BLANKS) bottom--;
    return bottom >= 0 && BOTTOM.test(texts[bottom]!) ? bottom : null;
  }
  return null;
}

interface Body {
  form: Omit<AskForm, "answered">;
  pointers: number;
}

function readBody(body: string[], several: boolean): Body | null {
  let at = 0;
  const question: string[] = [];
  while (at < body.length && question.length <= MAX_QUESTION_ROWS && !isOptionRow(body[at]!)) {
    if (body[at]!.trim() === "" || body[at]!.startsWith(" ")) return null;
    question.push(body[at]!.trim());
    at++;
  }
  if (question.length === 0 || question.length > MAX_QUESTION_ROWS) return null;
  const preset = OMP_GLYPH_PRESETS.find((p) => readOption(body[at] ?? "", p) !== null);
  if (preset === undefined) return null;
  const options: AskFormOption[] = [];
  for (let option = readOption(body[at] ?? "", preset); option !== null; option = readOption(body[at] ?? "", preset)) {
    options.push(option);
    at++;
  }
  if (options.length < 2 || options.at(-1)!.label !== OTHER_LABEL) return null;
  if (options.slice(0, -1).some((o) => o.label === OTHER_LABEL)) return null;
  if (options.filter((o) => o.selected).length > 1) return null;
  const pointers = options.filter((o) => o.pointed).length;
  if (pointers > 1) return null;

  const folded: AskForm["folded"] = [];
  for (;;) {
    const gap = at;
    while (at < body.length && body[at] === "") at++;
    if (at === gap || at === body.length) return null;
    if (body[at] === SUBMIT) break;
    const heading = several ? FOLDED_HEADING.exec(body[at]!) : null;
    if (heading === null) return null;
    at++;
    const detailFrom = at;
    while (at < body.length && FOLDED_DETAIL.test(body[at]!)) at++;
    if (at === detailFrom) return null;
    folded.push({ label: heading[2]!.trim(), answered: heading[1] === "✓" });
  }
  // Only blank rows after `Submit`.
  if (body.slice(at + 1).some((row) => row !== "")) return null;
  return { form: { question: question.join(" "), options, folded }, pointers };
}

/** Whether a body row opens like an option row of any preset: the heading loop stops there. */
function isOptionRow(inner: string): boolean {
  return OMP_GLYPH_PRESETS.some((p) => readOption(inner, p) !== null);
}

function readOption(inner: string, preset: OmpGlyphPreset): AskFormOption | null {
  const pointed = inner.startsWith(`${preset.pointer} `);
  if (!pointed && !inner.startsWith("  ")) return null;
  const rest = inner.slice(pointed ? preset.pointer.length + 1 : 2);
  const selected = rest.startsWith(`${preset.radioSelected} `);
  if (!selected && !rest.startsWith(`${preset.radio} `)) return null;
  const label = rest.slice((selected ? preset.radioSelected : preset.radio).length + 1);
  if (label.length === 0 || /^\s/.test(label)) return null;
  return { label, selected, pointed };
}
