// The omp 19 `ask` FORM (issue #866), read off six pane reads of omp 19.1.1 and 19.2.0 that a reporter
// attached on 2026-11-25 (`omp--v19-*-ask-*--w89.txt`, neutral text in the same shape), then live labs on
// omp 19.0.0, 19.1.1 and 19.9.0 (`omp--v19-0-0-ask-*`, `omp--v19-1-1-ask-*--w120.txt`,
// `omp--v19-9-0-ask-*`). omp 19 replaced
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
// question folded to its heading with a mark (`✓` answered, `○` not yet), and the folded question's value,
// placeholder or choices on the last row under it. The open question may stand between folded ones. A
// checkbox question draws `☐`/`☑` where a radio question draws `○`/`◉`. A heading or an option label too
// long for its row goes on under its own text: two columns in for a folded heading, four for an option.
//
// WHO HOLDS THE KEYS. The pointer is the evidence. While the form has the keyboard exactly one option row
// carries the preset's pointer and the composer's last row is empty. After Ctrl+C the keys go to the
// composer: the pointer is gone and the composer prints `↑ answer the questions above, or type here to
// skip them` (`omp--v19-*-ask-multi-composer--w89.txt`). So a form with no pointer is `focused: false`,
// and the composer readers stay in charge of that screen.
//
// WHAT A TAP SENDS. The form prints no key. Live labs on omp 19.0.0 and 19.1.1 recorded what each key
// does, so a one-question, single-choice form is answered from the question card: on 19.1.1 its one tap
// submits (Enter on an option of a one-field form submits it), on 19.0.0 the review card's Submit follows
// (see "The review page and the two cards" below, ADR 0151 rule 3h). A checkbox question and a form of
// several questions have their own cards (see "Checkboxes and several questions" below). A form with the
// keys that no card answers (an open text question, a deck of cards, the pointer on `Other`) takes the
// unread-dialog card instead (ADR 0053), with omp's declared Escape, the key omp's working row under the
// form prints as its keycap (`⎋`, or U+F12B7 in the Nerd Font preset).
//
// FAIL CLOSED. Everything below is required, or the result is null:
//   * the title `╭─ Ask ─╮` (or with ` · N of M answered`, 1 ≤ M, N ≤ M) and the bottom `╰─╯`, every row
//     between them `│ … │`, all of the same display width (a form cut at the pane's right edge loses its
//     side and declines; one taller than the pane has no title in the read and declines);
//   * under the bottom border, after at most three blank rows: the working row, opening with an escape
//     keycap, then at most two more rows, the last of them the composer's `╰─` row, then at most two rows
//     an extension added as a footer, each with its parts split by ` │ `. The statusline is blank only over
//     such a footer. In omp's other composer shapes the working row stands over that shape's own empty
//     composer instead (composer-bottom.ts). Nothing else: a form that scrolled up into the transcript is no form
//     at the tail;
//   * one open question: one to four heading rows, then option rows in one glyph preset, all radios or all
//     checkboxes, the last of them exactly `Other: type your own` and no other; at most one `◉`; at most
//     one pointer;
//   * for a form of several questions only, folded questions before or after it: a `✓`/`○` heading row and
//     the rows two or three columns in under it, with blank rows between; their count plus the open one is M;
//   * then the `Submit` row, with no pointer, and only blank rows after it.
//
// Pure functions over `StyledLine[]`, tail-anchored like every other omp grammar.

import type { StyledLine } from "../../blocks";
import { displayWidth } from "../../text-width";
import { hasHiddenCharacter } from "../bound-region";
import { MAX_REGION_CHARS } from "../bound-region";
import { pointerWalk } from "../menu-hints";
import type { MultiSelectModel } from "../multi-select-model";
import type { PromptModel, PromptOption } from "../prompt-model";
import { readComposerBottom, tailUnder } from "./composer-bottom";
import { OMP_GLYPH_PRESETS } from "./keycaps";
import { isBlank, lineText, rstrip } from "./markers";

/** One option of the open question. */
export interface AskFormOption {
  label: string;
  /** The row carries `◉`, or `☑` on a checkbox question: the answer the form holds now (the agent's `checked` default, or a choice). */
  selected: boolean;
  /** The row carries the pointer. */
  pointed: boolean;
}

export interface AskForm {
  /** The open question's heading rows, joined with a space. */
  question: string;
  /** Its options in screen order; the last is `Other: type your own`. */
  options: AskFormOption[];
  /** The options are checkboxes: any number of them may be ticked. */
  checkbox: boolean;
  /** ` · N of M answered` from the title; null on a form of one question. */
  answered: { done: number; total: number } | null;
  /** The folded questions' headings, in screen order. Empty on a form of one question. */
  folded: { label: string; answered: boolean }[];
  /** How many folded questions stand above the open one. */
  openAt: number;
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
/** The title of any form, a deck of cards (`Ask · 1 of 2`) included: enough to know who holds the keys. */
const ANY_TITLE = /^╭─ Ask(?: · \d+ of \d+(?: answered)?)? ─+╮$/;
const BOTTOM = /^╰─+╯$/;
const BOX_ROW = /^│ ([\s\S]*)│$/;
/** omp's own free-text option, `Other: ` then a dim `type your own`. */
const OTHER_LABEL = "Other: type your own";
const SUBMIT = "  Submit";
const FOLDED_HEADING = /^([✓○]) (\S[\s\S]*)$/;
const FOLDED_DETAIL = /^ {2,3}\S/;
/** An option label's next row: four columns in, under the label. A description is six columns in. */
const OPTION_WRAP = /^ {4}(\S[\s\S]*)$/;
/** The checkbox marks, the same in every glyph preset. */
const CHECKED = "☑";
const UNCHECKED = "☐";
/** The escape keycap omp's working row opens with, in either preset. The 19.2.0 captures draw the
 *  form in the `unicode` glyphs and the working row in the Nerd Font one, so either is accepted. */
const ESCAPE_KEYCAPS: readonly string[] = OMP_GLYPH_PRESETS.map((p) => p.escape);
const MAX_QUESTION_ROWS = 4;
const MAX_BODY_ROWS = 200;
const MAX_TAIL_BLANKS = 3;
/** The rows an extension may add as a footer under the composer's last row. */
const MAX_FOOTER_ROWS = 2;
/** The one shape of such a row that is known: a status line, its parts split by ` │ `, not a box's side.
 *  Output under a form left behind is not one. */
const FOOTER_ROW = /^\s*[^\s│╭╰├].* │ /u;
/** The composer's last row while the form has the keys. With the keys the composer prints there what was
 *  typed, or its skip hint. */
const EMPTY_COMPOSER = "╰─";

/** The omp 19 Ask form at the tail of `lines`, or null. See the header for every requirement. */
export function detectAskFormRegion(lines: StyledLine[]): AskFormRegion | null {
  const box = readCardBox(lines);
  if (box === null) return null;
  const { title, body, startLine, endLine } = box;
  const answered = title[1] === undefined ? null : { done: Number(title[1]), total: Number(title[2]) };
  if (answered !== null && (answered.total < 1 || answered.done > answered.total)) return null;
  const read = readBody(body, answered !== null);
  if (read === null) return null;
  if (answered !== null && read.form.folded.length + 1 !== answered.total) return null;
  return { form: { ...read.form, answered }, focused: read.pointers === 1, startLine, endLine };
}

/** The box at the tail: its title match, its inner rows (padding off), its first and last row. */
interface FormBox {
  title: RegExpExecArray;
  body: string[];
  /** The inner width of a row, in display columns: what a row that fills the box reaches. */
  innerWidth: number;
  startLine: number;
  endLine: number;
  /** The composer's last row is empty: the composer does not have the keys. */
  composerEmpty: boolean;
  /** A blank statusline with no footer under the composer: a tail no capture has, so no card is read. */
  blankStatusline: boolean;
}

/** The box a card may be read from, or null. */
function readCardBox(lines: StyledLine[]): FormBox | null {
  const box = readBox(lines);
  return box?.blankStatusline === false ? box : null;
}

/** omp 19's Ask box at the tail of `lines`, over its working row, statusline and composer row, or null. */
function readBox(lines: StyledLine[], titleRow: RegExp = TITLE): FormBox | null {
  const texts = lines.map((l) => rstrip(lineText(l)));
  const tail = formBottom(lines, texts);
  if (tail === null) return null;
  const { endLine, composerEmpty, blankStatusline } = tail;
  const width = displayWidth(texts[endLine]!);
  let startLine = endLine - 1;
  const body: string[] = [];
  while (startLine >= 0 && !titleRow.test(texts[startLine]!)) {
    const row = texts[startLine]!;
    if (body.length === MAX_BODY_ROWS || displayWidth(row) !== width) return null;
    const inner = BOX_ROW.exec(row)?.[1];
    if (inner === undefined || hasHiddenCharacter(inner)) return null;
    body.unshift(rstrip(inner));
    startLine--;
  }
  if (startLine < 0 || displayWidth(texts[startLine]!) !== width) return null;
  return { title: titleRow.exec(texts[startLine]!)!, body, innerWidth: width - 3, startLine, endLine, composerEmpty, blankStatusline };
}

/**
 * omp 19's Ask form holds the keys: its pointer is on one of its options. The composer under it is drawn
 * and empty then, but a key typed lands in the form, so no input is ready (index.ts `composerReady`), and
 * the form is the modal the dialog's card stands over (modal.ts `ompModalOnScreen`). The review page holds
 * the keys the same way, with its pointer on `Submit`. A form this file cannot read (a text question, a deck
 * of cards, the pointer on `Other`) has them when the composer's last row is empty. A form or review with no
 * pointer over a composer row that is not leaves the keys to the composer, and this answers false.
 */
export function askFormHasKeys(lines: StyledLine[]): boolean {
  const box = readBox(lines, ANY_TITLE);
  // `ANY_TITLE` takes every title the card readers do: no box here means none there either.
  if (box === null) return false;
  if (box.composerEmpty) return true;
  return detectAskFormRegion(lines)?.focused === true || detectAskReviewRegion(lines)?.focused === true;
}

/** The form's bottom border, when the rows under it are exactly omp's working row and the composer: its
 *  statusline and last row with at most an extension's footer rows, or the rows another shape draws
 *  (composer-bottom.ts). Null for any other tail. */
function formBottom(lines: StyledLine[], texts: string[]): Pick<FormBox, "endLine" | "composerEmpty" | "blankStatusline"> | null {
  let last = texts.length - 1;
  while (last >= 0 && isBlank(texts[last]!)) last--;
  let footers = 0;
  while (footers < MAX_FOOTER_ROWS && last > 0 && FOOTER_ROW.test(texts[last]!)) {
    footers++;
    last--;
  }
  if (last < 0 || !texts[last]!.startsWith("╰─") || texts[last]!.endsWith("╯")) {
    const composer = readComposerBottom(lines);
    if (composer === null) return null;
    const endLine = formOver(texts, composer.top, isBlank(texts[composer.top - 1] ?? "") ? composer.top - 2 : composer.top - 1);
    return endLine === null ? null : { endLine, composerEmpty: composer.empty, blankStatusline: false };
  }
  // An extension that moves the statusline into its footer leaves that row blank.
  const blankStatusline = footers === 0 && last > 0 && isBlank(texts[last - 1]!);
  // The working row sits one or two rows above the composer's last row, under the bottom border.
  const endLine = formOver(texts, last, last - 2);
  return endLine === null ? null : { endLine, composerEmpty: texts[last] === EMPTY_COMPOSER, blankStatusline };
}

/** The border over omp's working row, which is the lowest row under `below`, down to `first`, that opens
 *  with an escape keycap. At most {@link MAX_TAIL_BLANKS} blank rows stand between the two. */
function formOver(texts: string[], below: number, first: number): number | null {
  for (let working = below - 1; working >= first && working > 0; working--) {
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
  const folded: AskForm["folded"] = [];
  let open: OpenQuestion | null = null;
  let openAt = 0;
  let at = 0;
  while (body[at] !== SUBMIT) {
    const heading = several ? readFolded(body, at) : null;
    if (heading !== null) {
      folded.push({ label: heading.label, answered: heading.answered });
      at = heading.next;
    } else {
      if (open !== null) return null;
      open = readOpen(body, at);
      if (open === null) return null;
      openAt = folded.length;
      at = open.next;
    }
    const gap = at;
    while (at < body.length && body[at] === "") at++;
    if (at === gap || at === body.length) return null;
  }
  // Only blank rows after `Submit`.
  if (open === null || body.slice(at + 1).some((row) => row !== "")) return null;
  const { question, options, checkbox, pointers } = open;
  return { form: { question, options, checkbox, folded, openAt }, pointers };
}

interface OpenQuestion {
  question: string;
  options: AskFormOption[];
  checkbox: boolean;
  pointers: number;
  next: number;
}

/** The open question whose heading starts at `from`: its heading rows, then its options. */
function readOpen(body: string[], from: number): OpenQuestion | null {
  let at = from;
  const question: string[] = [];
  while (at < body.length && question.length <= MAX_QUESTION_ROWS && !isOptionRow(body[at]!)) {
    if (body[at]!.trim() === "" || body[at]!.startsWith(" ")) return null;
    question.push(body[at]!.trim());
    at++;
  }
  if (question.length === 0 || question.length > MAX_QUESTION_ROWS) return null;
  const marks = OPTION_MARKS.find((m) => readOption(body[at] ?? "", m) !== null);
  if (marks === undefined) return null;
  const options: AskFormOption[] = [];
  for (let option = readOption(body[at] ?? "", marks); option !== null; option = readOption(body[at] ?? "", marks)) {
    at++;
    for (let more = OPTION_WRAP.exec(body[at] ?? ""); more !== null; more = OPTION_WRAP.exec(body[at] ?? "")) {
      option.label += ` ${more[1]!}`;
      at++;
    }
    options.push(option);
  }
  if (options.length < 2 || options.at(-1)!.label !== OTHER_LABEL) return null;
  if (options.slice(0, -1).some((o) => o.label === OTHER_LABEL)) return null;
  const checkbox = marks.on === CHECKED;
  if (!checkbox && options.filter((o) => o.selected).length > 1) return null;
  const pointers = options.filter((o) => o.pointed).length;
  if (pointers > 1) return null;
  return { question: question.join(" "), options, checkbox, pointers, next: at };
}

/** A folded question: its heading, and the last row under it (its value, placeholder or choices). */
interface FoldedQuestion {
  label: string;
  answered: boolean;
  detail: string;
  next: number;
}

function readFolded(body: string[], from: number): FoldedQuestion | null {
  const heading = FOLDED_HEADING.exec(body[from] ?? "");
  if (heading === null) return null;
  let next = from + 1;
  while (next < body.length && FOLDED_DETAIL.test(body[next]!)) next++;
  const under = body.slice(from + 1, next).map((row) => row.trim());
  const detail = under.pop() ?? "";
  return { label: [heading[2]!.trim(), ...under].join(" "), answered: heading[1] === "✓", detail, next };
}

/** The marks of one kind of option row: a preset's pointer, and its radios or the checkboxes. */
interface OptionMarks {
  pointer: string;
  on: string;
  off: string;
}

const OPTION_MARKS: readonly OptionMarks[] = OMP_GLYPH_PRESETS.flatMap(({ pointer, radio, radioSelected }) => [
  { pointer, on: radioSelected, off: radio },
  { pointer, on: CHECKED, off: UNCHECKED },
]);

/** Whether a body row opens like an option row of any preset: the heading loop stops there. */
function isOptionRow(inner: string): boolean {
  return OPTION_MARKS.some((m) => readOption(inner, m) !== null);
}

function readOption(inner: string, { pointer, on, off }: OptionMarks): AskFormOption | null {
  const pointed = inner.startsWith(`${pointer} `);
  if (!pointed && !inner.startsWith("  ")) return null;
  const rest = inner.slice(pointed ? pointer.length + 1 : 2);
  const selected = rest.startsWith(`${on} `);
  if (!selected && !rest.startsWith(`${off} `)) return null;
  const label = rest.slice((selected ? on : off).length + 1);
  if (label.length === 0 || /^\s/.test(label)) return null;
  return { label, selected, pointed };
}

// ── The review page and the two cards (issue 866, the answer) ──────────────────────────────────────
//
// What each key does on the single-choice form was recorded in a live lab on omp 19.0.0 (2026-11-26,
// ASK_NOTES.md "omp 19: the answer", captures `omp--v19-0-0-ask-*`):
//
//   * Down and Up move the pointer one row and nothing else; they stop at both ends. Down on the last
//     option leaves the question for the review page, so a walk never targets a row below the last
//     option a card offers (`Other` is offered by no card).
//   * Enter on an option fills its radio and opens the review page, and submits nothing.
//   * The review page, the form's last tab:
//
//         ╭─ Ask ────────────────────────────╮
//         │ ✓ Pick a colour                  │     `✓` the question has an answer, `○` it has none
//         │    Red   ✓ Green   Blue          │     the options on one row, the answer marked `✓`
//         │                                  │
//         │ ❯ Submit                         │     the pointer on Submit
//         │                                  │     blank rows to the form's height
//         ╰──────────────────────────────────╯
//
//   * Enter there submits the marked answer, and the box collapses to `✔ <answer>`. With the `○` mark it
//     submits no answer at all, so that page is never a card: it keeps the Escape card.
//
// omp 19.1.1 (live lab, 2026-11-30, captures `omp--v19-1-1-ask-*--w120.txt`) keeps every key above but
// one. On a form of ONE field, Enter on an option SUBMITS it: the box collapses to `✔ <label>` at once and
// no review page opens (omp's `pi-tui/src/html-form/dialog.ts`: with exactly one field, `#sole`, Enter
// calls `#submit()`). The review page still follows on a form of more fields, and when the pointer walks
// Down past `Other`; Up from the review page returns to the question with the pointer on `Other`. A
// model-set default (`checked`) shows as `◉` and changes none of this.
//
// So an answer is one or two taps, one card each, the house's walk, verify, commit (ADR 0080) for each:
//
//   1. the question card: a tap on an option is the walk to it, the read back, then Enter. On 19.1.1 that
//      Enter is the answer; on 19.0.0 it opens the review page;
//   2. the review card, only with `✓`, exactly one marked answer and the pointer on Submit: its one row
//      is Enter. The card shows the page's own two rows, so the person sees the answer before Submit.
//
// Each card's option carries `echo`, the answer its Enter leaves in the collapsed box: the option's
// label, or the review's marked answer. The bridge reads the collapsed box after the commit
// (`detectAskFormEcho` below): one that names another answer is not reported as answered.
//
// The Enter of both is printed nowhere on the screen: ADR 0151 rule 3h names it, and conformance.ts
// matches it by the card's caption `Ask`, the box's own title. Both cards bind the box alone, title to
// bottom border; the working row and the statusline under it (its seconds tick) are outside the binding.
// A form with no pointer and every row this grammar does not know keep today's reading: the composer's, or
// the Escape card. Where a later version draws
// its review page differently the review reader declines and no Enter goes.

/** The card's caption: the box's own title word, and the name ADR 0151 rule 3h matches the cards by. */
export const ASK_FORM_CAPTION = "Ask";

/** The box's whole title: a form of several questions adds its count. */
function captionOf(answered: AskForm["answered"]): string {
  return answered === null ? ASK_FORM_CAPTION : `${ASK_FORM_CAPTION} · ${answered.done} of ${answered.total} answered`;
}

/** The pointed row's badge, as omp 18's cards draw it (ask.ts). */
const POINTER_BADGE = "❯";
const REVIEW_HEADING = /^✓ (\S[\s\S]*)$/;
const REVIEW_EMPTY_HEADING = /^○ \S/;
/** The answers row: two or three columns in, the options three spaces apart. */
const REVIEW_ANSWERS = /^ {2,3}(\S[\s\S]*)$/;
const REVIEW_GAP = "   ";
const REVIEW_CHOSEN = "✓ ";
/** omp's own words in the collapsed box for a question left open. */
const NO_ANSWER = "(no answer)";

/** The review page of a form of one question, as read; null for any other screen. */
export interface AskReviewRegion {
  /** The question, without its mark. */
  question: string;
  /** The page's own two rows, trimmed: the marked heading and the answers row. */
  rows: [string, string];
  /** The marked answer's label; null under the `○` mark. */
  chosen: string | null;
  /** The pointer is on `Submit`. */
  focused: boolean;
  startLine: number;
  endLine: number;
  /** The box verbatim, title to bottom border, padding off. */
  region: string;
}

/**
 * The review page of a one-question form at the tail, or null. Required, all of it: the plain `Ask` title
 * (no count), a heading row `✓ <question>` or `○ <question>`, one answers row whose items are three spaces
 * apart and of which at most one carries `✓ ` (exactly one under `✓`, none under `○`), a blank row,
 * `Submit` with any preset's pointer or with none, then only blank rows. An answers row that fills the
 * box may be cut, so it declines.
 */
export function detectAskReviewRegion(lines: StyledLine[]): AskReviewRegion | null {
  const box = readCardBox(lines);
  if (box === null || box.title[1] !== undefined) return null;
  const [heading, answers, gap, submit, ...rest] = box.body;
  if (heading === undefined || answers === undefined || gap !== "" || submit === undefined) return null;
  if (rest.some((row) => row !== "")) return null;
  const marked = REVIEW_HEADING.exec(heading);
  if (marked === null && !REVIEW_EMPTY_HEADING.test(heading)) return null;
  const listed = REVIEW_ANSWERS.exec(answers)?.[1];
  if (listed === undefined || displayWidth(answers) >= box.innerWidth) return null;
  const items = listed.split(REVIEW_GAP);
  if (items.some((item) => item.trim() === "" || item !== item.trim())) return null;
  const chosen = items.filter((item) => item.startsWith(REVIEW_CHOSEN));
  if (chosen.length !== (marked === null ? 0 : 1)) return null;
  const focused = OMP_GLYPH_PRESETS.some((p) => submit === `${p.pointer} Submit`);
  if (!focused && submit !== SUBMIT) return null;
  const texts = lines.slice(box.startLine, box.endLine + 1).map((l) => rstrip(lineText(l)));
  const region = texts.join("\n");
  if (region.length > MAX_REGION_CHARS) return null;
  return {
    question: marked === null ? heading.slice(2) : marked[1]!,
    rows: [heading, listed],
    chosen: chosen.length === 1 ? chosen[0]!.slice(REVIEW_CHOSEN.length) : null,
    focused,
    startLine: box.startLine,
    endLine: box.endLine,
    region,
  };
}

/** A card of the form: its model and its title row (the block runs from there to the tail). */
export interface AskFormPromptRegion {
  model: PromptModel;
  startLine: number;
}

/**
 * The list card of omp 19's Ask form at the tail, or null: the question card of an open single-choice
 * question with its pointer on an option, or the review card of a review page that shows one marked answer
 * with the pointer on Submit. See the section header above for the keys and why there are two cards.
 */
export function detectAskFormPromptRegion(lines: StyledLine[]): AskFormPromptRegion | null {
  return questionCard(lines) ?? reviewCard(lines);
}

function questionCard(lines: StyledLine[]): AskFormPromptRegion | null {
  const read = detectAskFormRegion(lines);
  if (read === null || !read.focused || read.form.checkbox) return null;
  const { options, answered } = read.form;
  const pointedAt = options.findIndex((o) => o.pointed);
  // The reader reads the pointer on `Other` as no form (its row then reads `Other:  type your own`).
  if (pointedAt < 0 || pointedAt === options.length - 1) return null;
  const texts = lines.slice(read.startLine, read.endLine + 1).map((l) => rstrip(lineText(l)));
  const signature = texts.join("\n");
  if (signature.length > MAX_REGION_CHARS) return null;
  const preset = OMP_GLYPH_PRESETS.find((p) => texts.some((row) => row.startsWith(`│ ${p.pointer} `)));
  if (preset === undefined) return null;
  const pointedRow = texts.findIndex((row) => row.startsWith(`│ ${preset.pointer} `));
  const coreSignature = texts.map((row, i) => (i === pointedRow ? row.replace(preset.pointer, " ") : row)).join("\n");
  // Every option but `Other`, the last: a walk and Enter, the pointed row Enter alone. `Other` is left
  // out: typing there fills it (the lab), and no card types into it. The screen's rows still show it.
  // On 19.1.1 the Enter submits the option and the box collapses to `✔ <label>`: `echo` is that label. In a
  // form of several questions the Enter opens the next question or the review page: nothing to echo.
  const promptOptions: PromptOption[] = options.slice(0, -1).map((option, i) => {
    const tap: PromptOption = { label: option.label, keys: pointerWalk(pointedAt, i), keyLabel: i === pointedAt ? POINTER_BADGE : "" };
    if (answered === null) tap.echo = option.label;
    return tap;
  });
  return {
    startLine: read.startLine,
    model: { question: read.form.question, caption: captionOf(answered), options: promptOptions, family: "select", signature, coreSignature, ...tailUnder(lines, read.endLine) },
  };
}

function reviewCard(lines: StyledLine[]): AskFormPromptRegion | null {
  const review = detectAskReviewRegion(lines);
  if (review === null || !review.focused || review.chosen === null) return null;
  return {
    startLine: review.startLine,
    model: {
      question: review.rows.join("\n"),
      caption: ASK_FORM_CAPTION,
      options: [{ label: "Submit", keys: ["Enter"], keyLabel: POINTER_BADGE, echo: review.chosen }],
      family: "select",
      signature: review.region,
      coreSignature: review.region,
      ...tailUnder(lines, review.endLine),
    },
  };
}

// ── Checkboxes and several questions (issue 866, live lab on omp 19.9.0, 2026-12-30) ────────────────
//
// What each key does there, one pane read after every key (ASK_NOTES.md "omp 19.9.0"):
//
//   * Up and Down move the pointer one option, however many rows its label takes;
//   * on a checkbox question Space flips the pointed row and nothing else. Enter submits a form of one
//     question and opens the next question of a form of several. With something ticked it leaves the ticks
//     as they are; with NOTHING ticked it ticks the pointed row first;
//   * in a form of several, Enter on a radio fills it and opens the next question, and Right opens the next
//     question and changes no answer;
//   * after the last question comes the review page: every question folded, the pointer on `Submit`. Enter
//     submits it, an unanswered question as `(no answer)`. Left opens the last question again. Escape
//     hands the keys to the composer and answers nothing.
//
// So a radio question of several is the question card above, a checkbox question the multi-select card
// (a toggle is a walk, a read back, then Space), and the review page the multi-select card's review.
// The checkbox card never sends the Enter that would answer for the person: in a form of several its Next is
// Right, and in a form of one question its Submit waits for a tick (`advanceNeedsTick`).
// `Other` is left out, as above. The title's count moves with the first tick, so it stands outside the
// checkbox card's identity; every write is still bound to the whole box.

/** A box row with the pointer blanked. */
function withoutPointer(row: string): string {
  return OMP_GLYPH_PRESETS.reduce((text, p) => (text.startsWith(`│ ${p.pointer} `) ? text.replace(p.pointer, " ") : text), row);
}

/** The mid-flight identity of a checkbox question: the box under its title, pointer and ticks blanked. */
function checkboxCore(rows: string[]): string {
  return rows.slice(1).map((row) => withoutPointer(row).replace(/^(│ {3})☑ /, `$1${UNCHECKED} `)).join("\n");
}

/** A card of the form in the multi-select shape. */
export interface AskFormMultiRegion {
  model: MultiSelectModel;
  startLine: number;
}

/** The checkbox card or the review card of a form of several answers at the tail, or null. */
export function detectAskFormMultiRegion(lines: StyledLine[]): AskFormMultiRegion | null {
  return checkboxCard(lines) ?? answersCard(lines);
}

function checkboxCard(lines: StyledLine[]): AskFormMultiRegion | null {
  const read = detectAskFormRegion(lines);
  if (read === null || !read.form.checkbox) return null;
  const { question, answered, folded, openAt } = read.form;
  const options = read.form.options.slice(0, -1);
  const pointedAt = options.findIndex((o) => o.pointed);
  // `Other` ticked is an answer typed at the desk, which its row then shows, and the reader declined it.
  if (pointedAt < 0 || read.form.options.at(-1)!.selected) return null;
  const rows = lines.slice(read.startLine, read.endLine + 1).map((l) => rstrip(lineText(l)));
  const regionSignature = rows.join("\n");
  if (regionSignature.length > MAX_REGION_CHARS) return null;
  const chips = folded.map((f) => ({ label: f.label, answered: f.answered, current: false }));
  chips.splice(openAt, 0, { label: question, answered: options.some((o) => o.selected), current: true });
  const model: MultiSelectModel = {
    phase: "checkbox",
    question,
    options: options.map((o, i) => ({ n: i + 1, label: o.label, checked: o.selected })),
    escape: null,
    pointer: "option",
    pointerRow: pointedAt + 1,
    steps: answered === null ? null : chips,
    advanceLabel: answered === null ? "Submit" : "Next",
    advanceKeys: [answered === null ? "Enter" : "Right"],
    toggle: "walk",
    signature: checkboxCore(rows),
    regionSignature,
    ...tailUnder(lines, read.endLine),
  };
  if (answered === null) model.advanceNeedsTick = true;
  return { startLine: read.startLine, model };
}

/** The review page of several questions, or of one checkbox question with two or more ticks (one marked
 *  answer is {@link detectAskReviewRegion}'s, and none is no card). */
function answersCard(lines: StyledLine[]): AskFormMultiRegion | null {
  const box = readCardBox(lines);
  if (box === null) return null;
  const { body, title, startLine, endLine } = box;
  const questions: FoldedQuestion[] = [];
  let at = 0;
  for (let read = readFolded(body, at); read !== null; read = readFolded(body, at)) {
    questions.push(read);
    if (body[read.next] !== "") return null;
    at = read.next + 1;
  }
  if (!OMP_GLYPH_PRESETS.some((p) => body[at] === `${p.pointer} Submit`)) return null;
  if (body.slice(at + 1).some((row) => row !== "")) return null;
  const several = title[1] !== undefined;
  if (several) {
    const done = questions.filter((q) => q.answered).length;
    if (questions.length !== Number(title[2]) || done !== Number(title[1])) return null;
  } else if (questions.length !== 1 || !questions[0]!.answered || ticksOf(questions[0]!.detail).length < 2) return null;
  const region = lines.slice(startLine, endLine + 1).map((l) => rstrip(lineText(l))).join("\n");
  if (region.length > MAX_REGION_CHARS) return null;
  const model: MultiSelectModel = {
    phase: "review",
    incomplete: questions.some((q) => !q.answered),
    pointer: "submit",
    answers: questions.map((q) => ({ question: q.label, answer: q.answered ? answerOf(q.detail) : NO_ANSWER })),
    submit: "keys",
    submitKeys: ["Enter"],
    cancelKeys: ["Escape"],
    cancelLabel: "To the composer",
    signature: region,
    regionSignature: region,
    ...tailUnder(lines, endLine),
  };
  if (several) model.backKeys = ["Left"];
  return { startLine, model };
}

/** The marked choices of a folded question's row. */
function ticksOf(detail: string): string[] {
  return detail.split(REVIEW_GAP).filter((item) => item.startsWith(REVIEW_CHOSEN)).map((item) => item.slice(REVIEW_CHOSEN.length));
}

/** A folded question's answer: its marked choices with omp's own `+N` for those the row leaves out, or
 *  the text itself where nothing is marked (a text question). */
function answerOf(detail: string): string {
  const ticks = ticksOf(detail);
  if (ticks.length === 0) return detail;
  const left = /(?:^| {3})(\+\d+)$/.exec(detail)?.[1];
  return [...ticks, ...(left === undefined ? [] : [left])].join(", ");
}

// ── The collapsed box: the answer omp took (omp 19.1.1 lab, 2026-11-30) ─────────────────────────────
//
// Once the form is submitted, omp redraws the box in place as its answer:
//
//     ╭─── ? Ask ──────────────────────────╮
//     │  Which colour?                     │     the question, two columns in
//     │  ✔ Green                           │     the answer omp took (`✓` on 19.9.0), or `    (no answer)`
//     ╰────────────────────────────────────╯
//
// The bridge reads it after the commit Enter (`HarnessAdapter.answerEcho`): a box that names another
// answer than the tapped one is not reported as answered. Only the newest box at the tail counts: the
// last row of the read that opens a box (`╭`) must be this title, so an earlier answer above a live form
// or review page is never read. A long label is cut at the row's width: one that ends in `…` is read as
// it shows, `…` kept, and the bridge matches it as a cut label (prompt-model.ts `echoNames`). A label
// that fills its row with no `…` may be cut unmarked, and declines like a hidden character, a wrapped
// answer or any other row (null); null leaves the bridge's generic rule.

const ECHO_TITLE = /^╭─+ \? Ask ─+╮$/;
const ECHO_ROW = /^│([\s\S]*)│$/;
const ECHO_QUESTION = /^ {2}\S/;
const ECHO_ANSWER = /^ {2}[✔✓] (\S[\s\S]*)$/;
const ECHO_NONE = `    ${NO_ANSWER}`;
const MAX_ECHO_ROWS = MAX_QUESTION_ROWS + 1;

/**
 * The answer the newest collapsed Ask box at the tail names: its label, `""` for `(no answer)`, or null
 * when the newest box in the read is not a collapsed Ask box of this shape.
 */
export function detectAskFormEcho(lines: StyledLine[]): string | null {
  const texts = lines.map((l) => rstrip(lineText(l)));
  let top = texts.length - 1;
  while (top >= 0 && !texts[top]!.startsWith("╭")) top--;
  if (top < 0 || !ECHO_TITLE.test(texts[top]!)) return null;
  const width = displayWidth(texts[top]!);
  const inner: string[] = [];
  let at = top + 1;
  for (; at < texts.length && !BOTTOM.test(texts[at]!); at++) {
    const row = ECHO_ROW.exec(texts[at]!)?.[1];
    if (row === undefined || displayWidth(texts[at]!) !== width || hasHiddenCharacter(row) || inner.length === MAX_ECHO_ROWS) return null;
    inner.push(rstrip(row));
  }
  if (at === texts.length || displayWidth(texts[at]!) !== width || inner.length < 2) return null;
  const answer = inner.at(-1)!;
  if (!inner.slice(0, -1).every((row) => ECHO_QUESTION.test(row))) return null;
  if (answer === ECHO_NONE) return "";
  const label = ECHO_ANSWER.exec(answer)?.[1];
  if (label === undefined) return null;
  // A label cut with `…` says so itself; one that reaches the box's last column without it may be cut there.
  if (!label.endsWith("…") && displayWidth(answer) >= width - 3) return null;
  return label;
}
