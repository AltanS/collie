// The DeepSeek Harness TUI (dsh-tui) adapter: Tier-1 chrome stripping, composer/draft/status
// probing, positive modal evidence for the unread-dialog Escape card, and Tier-2 dialog lifts
// (approval panel, AskUserQuestion single-select and multi-select, plan review, and text-marked
// /plan and /effort overlays).
//
// `/permission` (sandbox preset) and colour-only screens such as `/model` stay raw with the
// unread-dialog Escape card.

import { trimTrailingBlank, type Block, type StyledLine } from "../../blocks";
import type { DialogDetector, HarnessAdapter } from "../types";
import { detectApprovalRegion } from "./approval";
import {
  composerPrompt,
  composerReady,
  extractInputDraft,
  extractStatusLines,
  modalOnScreen,
  overlayHoldsKeyboard,
  stripChrome,
} from "./chrome";
import { detectPickerRegion } from "./picker";
import { detectPlanReviewRegion } from "./plan-review";
import { detectQuestionRegion } from "./question";

/** The detectors `dshTuiBuildBlocks` runs, in the exact same order, for the unread-dialog report. */
const DSH_TUI_DIALOG_DETECTORS: readonly DialogDetector[] = [
  { name: "approval", detect: detectApprovalRegion },
  { name: "question", detect: detectQuestionRegion },
  { name: "plan-review", detect: detectPlanReviewRegion },
  { name: "picker", detect: detectPickerRegion },
];

function dshTuiBuildBlocks(lines: StyledLine[]): Block[] {
  const approval = detectApprovalRegion(lines);
  if (approval !== null) {
    return [
      { kind: "raw", lines: trimTrailingBlank(lines.slice(0, approval.startLine)) },
      { kind: "prompt-select", prompt: approval.model, lines: lines.slice(approval.startLine) },
    ];
  }

  const question = detectQuestionRegion(lines);
  if (question !== null) {
    const raw: Block = { kind: "raw", lines: trimTrailingBlank(lines.slice(0, question.startLine)) };
    const rest = lines.slice(question.startLine);
    return question.kind === "multi-select"
      ? [raw, { kind: "multi-select", multi: question.model, lines: rest }]
      : [raw, { kind: "prompt-select", prompt: question.model, lines: rest }];
  }

  const plan = detectPlanReviewRegion(lines);
  if (plan !== null) {
    return [
      { kind: "raw", lines: trimTrailingBlank(lines.slice(0, plan.startLine)) },
      { kind: "prompt-select", prompt: plan.model, lines: lines.slice(plan.startLine) },
    ];
  }

  const picker = detectPickerRegion(lines);
  if (picker !== null) {
    const raw: Block = { kind: "raw", lines: trimTrailingBlank(lines.slice(0, picker.startLine)) };
    const rest = lines.slice(picker.startLine);
    return picker.kind === "menu"
      ? [raw, { kind: "menu", menu: picker.model, lines: rest }]
      : [raw, { kind: "prompt-select", prompt: picker.model, lines: rest }];
  }

  return [{ kind: "raw", lines: stripChrome(lines) }];
}

/** Exact `dsh-tui` registration matching Herdr / herdr-core's reported agent name. */
export const dshTuiAdapter: HarnessAdapter = {
  agent: "dsh-tui",
  buildBlocks: dshTuiBuildBlocks,
  extractStatusLines,
  extractInputDraft,
  composerReady,
  // dsh-tui modals print Esc as their way out: `Esc cancel` (/model, ask_user_question),
  // `Esc to exit` (/permission, /plan, /rewind), `Enter/Esc to done` (/effort),
  // `Esc close` (/help), `Esc reject` (approval), and `Esc dismiss` (plan review), verified on
  // dsh-tui 0.20.2 captures (web/src/fixtures/panes/dsh--v0202-*.txt).
  cancelKey: "Escape",
  modalOnScreen,
  dialogDetectors: DSH_TUI_DIALOG_DETECTORS,
  overlayHoldsKeyboard,
  composerPrompt,
};
