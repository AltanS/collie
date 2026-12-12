// The pi adapter. Herdr reports stock pi and OmO (the Senpi engine) alike as exactly `pi`, so this one
// adapter reads both, and every pi question extension through one reader (ask.ts, .adr/0098).
//
// Registering it moves every pi pane off the one-step send onto the guarded one (lib/reply-action.ts),
// which types only when `composerReady` says yes and submits only when the draft reads back. So the
// editor of every layout must be read (composer.ts), or a pi send is refused.
//
// Every reader below reads `piView(lines)`: the screen, or the screen cropped at OmO's side panel
// (panel.ts) or at Gentle Shell's side rail (rail.ts). Rows keep their indices. A question read from a
// cropped view binds to the columns it was read from (`bindColumns`); the editor beside the panel binds
// nothing. Beside the rail the editor readers read the screen as it is (`PiView.editor`).
import { trimTrailingBlank, type Block, type StyledLine } from "../../blocks";
import type { DialogDetector, HarnessAdapter } from "../types";
import { detectPiQuestion, piModalOnScreen, piQuestionBanner, type PiQuestion } from "./ask";
import { composerDraft, composerPrompt, composerStatusLines, locateComposer } from "./composer";
import { piView, type PiView } from "./panel";
import { detectPiTrust } from "./trust";
import { detectPiPermission } from "./permission";
import { requireProfile } from "../../surface/profile";
import { detectSignInCard } from "../sign-in-card";

/** pi's profile, whose sign-in layout (`idle.frameAlternates`, `secret`) finds the `/login` field. */
const PI_IDLE = requireProfile("pi").idle;

export function piBuildBlocks(lines: StyledLine[]): Block[] {
  const view = piView(lines);
  const question = boundQuestion(view, lines);
  if (question !== null) {
    const before = trimTrailingBlank(lines.slice(0, question.startLine));
    const blocks: Block[] = before.length > 0 ? [{ kind: "raw", lines: before }] : [];
    // The card's own rows are the view's: beside the side panel they end at the panel's column.
    const region = view.lines.slice(question.startLine);
    blocks.push(
      question.kind === "prompt-select"
        ? { kind: "prompt-select", prompt: question.model, lines: region }
        : { kind: "wizard", wizard: question.model, lines: region },
    );
    return blocks;
  }
  const dialog = trustOn(view, lines) ?? permissionOn(view, lines);
  if (dialog !== null) {
    const before = trimTrailingBlank(lines.slice(0, dialog.startLine));
    const blocks: Block[] = before.length > 0 ? [{ kind: "raw", lines: before }] : [];
    blocks.push({ kind: "prompt-select", prompt: dialog.model, lines: lines.slice(dialog.startLine) });
    return blocks;
  }
  // The `/login` panel over its sign-in field (sign-in-card.ts): pi draws it between the editor's rules.
  // The card holds the address as one link; the field is the composer's.
  const signIn = wholeScreen(view) ? detectSignInCard(lines, PI_IDLE) : null;
  if (signIn !== null) {
    const before = trimTrailingBlank(lines.slice(0, signIn.startLine));
    const blocks: Block[] = before.length > 0 ? [{ kind: "raw", lines: before }] : [];
    blocks.push({ kind: "box-text", boxText: signIn.model, lines: lines.slice(signIn.startLine) });
    return blocks;
  }
  // The editor comes off the mirror only when it is the editor: a modal can fill the same rules with
  // rows the stock layout would accept (pi's `/model` picker opens with its `>` search row,
  // pi--v110-core-selector.txt), and the mirror must keep it.
  const composer = ready(view) ? locateComposer(view.editor) : null;
  return [{ kind: "raw", lines: composer === null ? lines : trimTrailingBlank(lines.slice(0, composer.top)) }];
}

/**
 * The question on the view, bound to the columns it was read from. Beside OmO's side panel the rows
 * are the screen's first W columns, so a question there carries `bindColumns` 0 to W and the bridge
 * compares only those columns; the panel ticks beside it and must not refuse the tap. Only a
 * question card takes the range: a Submit page beside the panel has no capture and stays raw with
 * the Escape card.
 */
function boundQuestion(view: PiView, lines: StyledLine[]): PiQuestion | null {
  const question = detectPiQuestion(view.lines);
  // Beside Gentle Shell's rail the cut rows are proven from the rail's first row down (rail.ts). A
  // question that starts above that row, or under the rail, or none at all, is read from the screen
  // as it is, as before the rail was known.
  const rail = view.rail;
  if (rail !== null && (question === null || question.startLine < rail.top || question.startLine > rail.bottom)) {
    return detectPiQuestion(lines);
  }
  if (question === null || view.column === null) return question;
  if (question.kind !== "prompt-select") return null;
  return { ...question, model: { ...question.model, bindColumns: { start: 0, end: view.column } } };
}

/** The trust prompt fills the screen before any editor or side panel exists, so it is read whole. */
function trustOn(view: PiView, lines: StyledLine[]): ReturnType<typeof detectPiTrust> {
  return wholeScreen(view) ? detectPiTrust(lines) : null;
}

/** pi-permission-system's dialog replaces the editor at the foot of the screen, so it is read whole too. */
function permissionOn(view: PiView, lines: StyledLine[]): ReturnType<typeof detectPiPermission> {
  return wholeScreen(view) ? detectPiPermission(lines) : null;
}

/** No OmO panel cut the rows: the trust prompt and the sign-in field are read from the screen as it is,
 *  beside Gentle Shell's rail as before the rail was known. */
function wholeScreen(view: PiView): boolean {
  return view.column === null || view.rail !== null;
}

/** The detectors `piBuildBlocks` runs, in its order, for the unread-dialog card's report (ADR 0123). */
const PI_DIALOG_DETECTORS: readonly DialogDetector[] = [
  { name: "question", detect: (lines) => boundQuestion(piView(lines), lines) },
  { name: "trust", detect: (lines) => trustOn(piView(lines), lines) },
  { name: "permission", detect: (lines) => permissionOn(piView(lines), lines) },
  { name: "sign-in", detect: (lines) => (wholeScreen(piView(lines)) ? detectSignInCard(lines, PI_IDLE) : null) },
];

/** The editor is on screen and no pi modal is: the only screen a reply may be typed into. A question's
 *  inline answer editor is not a place the phone types (.adr/0098), so it answers false. Beside the rail
 *  a modal on the cut rows counts too. */
function ready(view: PiView): boolean {
  return locateComposer(view.editor) !== null && !modalOn(view);
}

/** A pi modal on the rows the dialog readers see, or on the editor's rows when those differ. */
function modalOn(view: PiView): boolean {
  return piModalOnScreen(view.lines) || (view.editor !== view.lines && piModalOnScreen(view.editor));
}

function composerReady(lines: StyledLine[]): boolean {
  return ready(piView(lines));
}

/** The editor frame to bind a write to. None on a cropped view: the bridge matches whole screen rows,
 *  so the write goes out unbound, and the read-back still guards Enter. */
function boundPrompt(lines: StyledLine[]): string | null {
  const view = piView(lines);
  return view.editor === lines && ready(view) ? composerPrompt(view.editor) : null;
}

/** Herdr reports stock pi and OmO as exactly `pi`; no prefix or executable-name inference. */
export const piAdapter: HarnessAdapter = {
  agent: "pi",
  buildBlocks: piBuildBlocks,
  // Only the rows piBuildBlocks took off the mirror, which it does on a ready editor alone. With a
  // question, picker or dialog open they stay in the mirror or the card, and a strip copy doubles them.
  extractStatusLines: (lines) => {
    const view = piView(lines);
    return ready(view) ? composerStatusLines(view.editor) : [];
  },
  extractInputDraft: (lines) => {
    const view = piView(lines);
    return ready(view) ? composerDraft(view.editor) : null;
  },
  composerReady,
  composerPrompt: boundPrompt,
  // The way out every pi question screen prints: `Esc to cancel` (stock question, pi--v0871-*),
  // `Esc cancel` (stock questionnaire), `esc cancel` (OmO, pi--omo-v5130-*), `Esc to go back` and
  // `esc discard` in the inline answer editors, and `Escape/Ctrl+C to cancel` on pi's own pickers
  // (pi--v110-core-selector.txt). Offered by name: on an answer editor it steps back, it does not end
  // the question.
  cancelKey: "Escape",
  // OmO's `? Question pending` banner over a ready editor: a cue in Chat, never a card (ask.ts).
  questionPending: (lines) => piQuestionBanner(piView(lines).editor),
  // The trust prompt ends at its bottom rule with no status rows under it, so it is not a pi frame.
  modalOnScreen: (lines) => modalOn(piView(lines)) || detectPiTrust(lines) !== null || detectPiPermission(lines) !== null,
  dialogDetectors: PI_DIALOG_DETECTORS,
};
