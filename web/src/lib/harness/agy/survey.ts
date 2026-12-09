// agy's feedback survey (Antigravity CLI 1.5.26 and 1.5.27, seen on an operator's phone 2026-12-09). agy
// draws it IN PLACE of its input box now and then (the two rules and the `>` row are gone) and takes a
// digit as the answer, under the last transcript rows:
//
//    How's the CLI experience so far? Help us improve:
//    [1] Good  [2] Fine  [3] Bad  [0] Skip
//
//   ? for shortcuts
//
// The words are in the agy binary. The survey is rare (a 5 percent sample and a 30 day cooldown), so no
// lab could raise it: the fixtures are rebuilt from the operator's screenshot, not captured, and their
// README note says so. What a key does is known from the row itself, which prints each digit, and from
// the operator's own tap of `0` on the phone's Keys tray, which closed a live survey.
//
// The card is the four answers, each its own printed digit. A digit is no key the menu whitelist
// (`menuKeyFor`) can derive, and ADR 0009 bans a digit an adapter invents; these are printed on the
// row, the same ground as the digits of Claude's survey notice (claude/above-prompt-notice.ts), and the
// conformance suite checks that a menu digit stands printed in its own rows. Skip is the card's cancel
// action. The survey stands in place of the box, so the card owns the pane: the composer is not ready.
//
// The head and the choices must stand together at the bottom of the screen, with only blank rows and
// agy's `? for shortcuts` row under them. The same words quoted in the transcript above a live box lift
// nothing. "Bad" probably opens a follow-up question; that screen is unseen and is read by no one here.
import { lineText, type StyledLine } from "../../blocks";
import type { MenuAction, MenuModel } from "../menu-model";
import { tailLinesFor } from "../../tail-lines";
import { isBlank } from "./markers";

export interface AgySurveyRegion {
  model: MenuModel;
  /** The survey's head row. */
  startLine: number;
  /** The survey's row of choices. */
  endLine: number;
}

/** The head row, as agy prints it, up to the spaces round it and the apostrophe's form. */
const HEAD = /^\s*How['\u2019]s the CLI experience so far\? Help us improve:\s*$/u;
/** One printed choice: `[1] Good`. */
const CHOICE = /\[(\d)\] (\S+)/gu;
/** The choices row: the four choices and spaces, nothing else. */
const CHOICES_ROW = /^\s*(?:\[\d\] \S+\s*)+$/u;
/** The answers in the order agy prints them: the digit and the word it prints for it. */
const ANSWERS: readonly { readonly digit: string; readonly word: string }[] = [
  { digit: "1", word: "Good" },
  { digit: "2", word: "Fine" },
  { digit: "3", word: "Bad" },
  { digit: "0", word: "Skip" },
];
/** The status row under the survey: agy's `? for shortcuts`, with its right-hand field after a gap. */
const STATUS = /^\? for shortcuts(?:\s{2,}.*)?$/u;

function answersOf(row: string): MenuAction[] | null {
  if (!CHOICES_ROW.test(row)) return null;
  const printed = [...row.matchAll(CHOICE)].map((match) => ({ digit: match[1]!, word: match[2]! }));
  if (printed.length !== ANSWERS.length) return null;
  if (!ANSWERS.every((answer, at) => printed[at]!.digit === answer.digit && printed[at]!.word === answer.word)) return null;
  return printed.map((choice) => {
    const action: MenuAction = { label: choice.word, keys: [choice.digit] };
    // Skip closes the survey with no answer: the card's cancel action.
    if (choice.word === "Skip") action.cancel = true;
    return action;
  });
}

/**
 * The survey in place of agy's input box, as a menu card with its four answers, or null. The head row
 * stands right over the choices row, and under the choices come blank rows and at most the status row.
 */
export function detectAgySurveyRegion(lines: StyledLine[]): AgySurveyRegion | null {
  const texts = lines.map((line) => lineText(line).trimEnd());
  let end = texts.length;
  while (end > 0 && isBlank(texts[end - 1]!)) end--;
  // The status row, when there is one, is the last non-blank row.
  const statusRow = end > 0 && STATUS.test(texts[end - 1]!.trim()) ? end - 1 : null;
  let endLine = statusRow ?? end;
  while (endLine > 0 && isBlank(texts[endLine - 1]!)) endLine--;
  endLine -= 1;
  if (endLine < 1) return null;

  const actions = answersOf(texts[endLine]!);
  if (actions === null) return null;
  const startLine = endLine - 1;
  if (!HEAD.test(texts[startLine]!)) return null;

  const model: MenuModel = {
    title: texts[startLine]!.trim(),
    actions,
    nav: { upDown: false },
    signature: texts.slice(startLine, endLine + 1).join("\n"),
  };
  // The status row stands under the survey: the window the region ends in.
  const tail = tailLinesFor(texts.slice(endLine + 1, end).filter((text) => !isBlank(text)).length);
  if (tail !== undefined && tail !== null) model.bindTail = tail;
  return { startLine, endLine, model };
}
