// agy's alert for a subagent that waits on the person (agy 1.5.26, lab 2026-12-09): a block drawn
// ABOVE the main input box, every row of it led by a heavy rail at column 1, ` ┃`:
//
//    ┃ self needs approval for Bash           ┃ self has a question
//    ┃ ──────────────────────────────         ┃ ──────────────────────────────
//    ┃                                        ┃
//    ┃ ● Bash(ls /tmp)                        ┃ ? Which colour do you prefer?
//    ┃                                        ┃
//    ┃ ctrl+k approve · alt+j manage          ┃ ctrl+k answer · alt+j manage
//   ────────────────────────────────         ────────────────────────────────
//   >                                        >
//
// The subagent stops until someone acts, the main box stays live under it, and the multiplexer's
// status says nothing of it (Herdr reported `done` over three approvals that waited for hours). The
// card is the one key the lab proved on this screen, the key row's own word for its label:
//
//  - `ctrl+k approve`: approves the call at once and keeps a draft in the box
//    (agy--v1526-subagent-approval--w120.txt to agy--v1526-subagent-approved--w120.txt, and
//    agy--v1526-subagent-approval-draft--w120.txt to agy--v1526-subagent-approved-draft--w120.txt).
//  - `ctrl+k answer`: opens the subagent's view with agy's own question dialog at the bottom
//    (agy--v1526-subagent-question--w120.txt to agy--v1526-subagent-question-picker--w120.txt), which
//    prompt-select reads as a question card.
//
// `alt+j manage` opens the subagent's view (agy--v1526-subagent-view-approval--w120.txt). Its own
// picker, `1. Yes, approve` and `2. No, deny`, stands far above that view's footer, so no reader lifts
// it, and alt+j followed at once by a digit lost the digit to the main box
// (agy--v1526-subagent-approval-draft--w120.txt). So the card offers no Manage and no Deny: a key
// that leads to a screen the phone cannot answer is no button. The menu key whitelist has no alt key
// either. Any other head or key row lifts nothing. An alert whose head and rule are off the top of the
// screen (a call taller than the screen) lifts the same card, titled by its key row, bound to the rows on
// screen, as the terminal shows them.
import { lineText, type StyledLine } from "../../blocks";
import type { MenuModel } from "../menu-model";
import { menuKeyFor } from "../menu-hints";
import { tailLinesFor } from "../../tail-lines";
import { locateInputBox } from "./chrome";
import { isBlank, isHorizontalRule } from "./markers";

export interface AgyAlertRegion {
  model: MenuModel;
  /** The alert's head row. */
  startLine: number;
  /** The alert's key row, the last row before the box's top edge. */
  endLine: number;
}

/** One alert row: the rail at column 1, then its text after one space, or nothing. */
const RAIL_ROW = /^ ┃(?: (.*))?$/u;
/** The most rows an alert may take: a tall tool call wraps onto many rows. As many as the bridge reads of a
 *  screen (120), so an alert that fills the screen is read from the top row down. */
const MAX_ALERT_ROWS = 120;

/** The heads the lab saw, each with the one key-row segment proven on it and the card's label. */
const ALERTS: readonly { readonly head: RegExp; readonly segment: string; readonly label: string }[] = [
  { head: /^\S+ needs approval for \S+$/u, segment: "ctrl+k approve", label: "Approve" },
  { head: /^\S+ has a question$/u, segment: "ctrl+k answer", label: "Answer" },
];
/** The key row as agy 1.5.26 prints it under both heads: the proven segment, then `alt+j manage`. */
const MANAGE = "alt+j manage";

function railText(text: string): string | null {
  const match = RAIL_ROW.exec(text.trimEnd());
  return match === null ? null : (match[1] ?? "");
}

/**
 * The alert over agy's live input box, as a menu card with its one proven key, or null. The box must
 * stand right under the alert's key row, and the alert must read whole for the key: its head, the rule
 * under it, and a key row of the proven segment and `alt+j manage`, every row on the rail. With its head
 * and rule off the top of the screen, the same key row lifts the same card over the rows on screen.
 */
export function detectAgyAlertRegion(lines: StyledLine[]): AgyAlertRegion | null {
  const texts = lines.map((line) => lineText(line).trimEnd());
  let end = texts.length;
  while (end > 0 && isBlank(texts[end - 1]!)) end--;
  const box = locateInputBox(texts, end);
  if (box === null) return null;

  const endLine = box.top - 1;
  const keyRow = endLine >= 0 ? railText(texts[endLine]!) : null;
  if (keyRow === null) return null;
  let startLine = endLine;
  while (startLine > 0 && endLine - startLine < MAX_ALERT_ROWS && railText(texts[startLine - 1]!) !== null) startLine--;
  // More rail rows above the bound: an alert taller than the bridge's read. It lifts with no action below.
  const cut = startLine > 0 && railText(texts[startLine - 1]!) !== null;
  if (endLine - startLine < 2) return null;

  const alert = ALERTS.find((candidate) => keyRow === `${candidate.segment} · ${MANAGE}`);
  if (alert === undefined) return null;
  const key = menuKeyFor(alert.segment.split(" ")[0]!);
  if (key === null) return null;
  const head = railText(texts[startLine]!)!;
  const rule = railText(texts[startLine + 1]!)!;
  // A head and its rule that the lab did not see are another alert: nothing lifts, as before.
  const headed = isHorizontalRule(rule);
  if (!cut && headed && !alert.head.test(head)) return null;
  // A call taller than the screen pushes the head and the rule off the top, and agy draws the call's tail
  // and the key row alone (live 2026-12-09: a python heredoc over the whole screen). The terminal shows the
  // person those rows and takes the same ctrl+k, so the card offers the same one action, bound to the rows
  // on screen. Rail rows past the bound above it are rows the card would not show: no action there.
  const model: MenuModel = {
    title: headed && !cut ? head : keyRow,
    actions: cut ? [] : [{ label: alert.label, keys: [key] }],
    nav: { upDown: false },
    signature: texts.slice(startLine, endLine + 1).join("\n"),
    // The tap approves the tool call the alert prints, so the card shows it whole, wrapped.
    wrapRows: true,
  };
  // The box, the rail and the status rows stand under the alert: the window the region ends in. Past the
  // widest window (a tall draft) none is declared, and the guarded route refuses the tap; the Ask route
  // reads the alert again on its own read and binds to that.
  const tail = tailLinesFor(texts.slice(endLine + 1, end).filter((text) => !isBlank(text)).length);
  if (tail !== undefined && tail !== null) model.bindTail = tail;
  return { startLine, endLine, model };
}
