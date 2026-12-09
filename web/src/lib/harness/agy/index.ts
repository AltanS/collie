import { trimTrailingBlank, type Block, type StyledLine } from "../../blocks";
import type { DialogDetector, HarnessAdapter } from "../types";
import { detectAgyAlertRegion } from "./alert";
import { detectArtifactRegion } from "./artifact";
import { extractInputDraft, extractStatusLines, hasInputBox, normalizeAgyScreenRows, stripChrome } from "./chrome";
import { detectConversationsRegion } from "./conversations";
import { lineText } from "./markers";
import { detectAgyModalRegion } from "./modals";
import { detectModelRegion } from "./model";
import { detectPromptSelectRegion } from "./prompt-select";
import { detectAgySurveyRegion } from "./survey";

/** The conversations picker, read off the rows' text. */
function conversationsRegion(lines: StyledLine[]) {
  return detectConversationsRegion(lines.map((l) => lineText(l).trimEnd()));
}

/** The detectors `agyBuildBlocks` runs, in its order, for the unread-dialog card's report (ADR 0123). */
const AGY_DIALOG_DETECTORS: readonly DialogDetector[] = [
  { name: "prompt-select", detect: detectPromptSelectRegion },
  { name: "model", detect: detectModelRegion },
  { name: "conversations", detect: conversationsRegion },
  { name: "artifact", detect: detectArtifactRegion },
  { name: "modal", detect: detectAgyModalRegion },
  { name: "alert", detect: detectAgyAlertRegion },
  { name: "survey", detect: detectAgySurveyRegion },
];

export function agyBuildBlocks(lines: StyledLine[]): Block[] {
  const region = detectPromptSelectRegion(lines);
  if (region) {
    const before = trimTrailingBlank(lines.slice(0, region.startLine));
    const blocks: Block[] = [];
    if (before.length > 0) blocks.push({ kind: "raw", lines: before });
    blocks.push({ kind: "prompt-select", prompt: region.model, lines: lines.slice(region.startLine) });
    return blocks;
  }

  const picker =
    detectModelRegion(lines) ??
    conversationsRegion(lines) ??
    detectArtifactRegion(lines) ??
    detectAgyModalRegion(lines);
  if (picker) {
    const before = trimTrailingBlank(lines.slice(0, picker.startLine));
    const blocks: Block[] = [];
    if (before.length > 0) blocks.push({ kind: "raw", lines: before });
    blocks.push({ kind: "menu", menu: picker.model, lines: lines.slice(picker.startLine, picker.statusStartLine) });
    return blocks;
  }

  // A subagent that waits on the person, over the live box (alert.ts): the card holds the key row's one
  // proven key, and the pane reads blocked while it stands.
  const alert = detectAgyAlertRegion(lines);
  if (alert) {
    const before = trimTrailingBlank(lines.slice(0, alert.startLine));
    const blocks: Block[] = [];
    if (before.length > 0) blocks.push({ kind: "raw", lines: before });
    blocks.push({ kind: "menu", menu: alert.model, lines: lines.slice(alert.startLine, alert.endLine + 1) });
    return blocks;
  }

  // The feedback survey agy draws in place of its box (survey.ts): a card with its four answers.
  const survey = detectAgySurveyRegion(lines);
  if (survey) {
    const before = trimTrailingBlank(lines.slice(0, survey.startLine));
    const blocks: Block[] = [];
    if (before.length > 0) blocks.push({ kind: "raw", lines: before });
    blocks.push({ kind: "menu", menu: survey.model, lines: lines.slice(survey.startLine, survey.endLine + 1) });
    return blocks;
  }

  return [{ kind: "raw", lines: stripChrome(lines) }];
}

/** The box takes the keys, and no alert over it waits on the person: the alert's card owns the pane. The
 *  survey stands in place of the box, so there is no box and the composer is not ready. */
function agyComposerReady(lines: StyledLine[]): boolean {
  return hasInputBox(lines) && detectAgyAlertRegion(lines) === null && detectAgySurveyRegion(lines) === null;
}

export { extractStatusLines, extractInputDraft, normalizeAgyScreenRows };

export const agyAdapter: HarnessAdapter = {
  agent: "agy",
  buildBlocks: agyBuildBlocks,
  extractStatusLines,
  extractInputDraft,
  composerReady: agyComposerReady,
  // The way OUT of an AGY modal, for the unread-dialog card (.adr/0053). Its captures print the
  // Claude-style footer: `fixtures/panes/agy--permission-bash.txt`, `agy--permission-edit.txt`,
  // `agy--plan-approval.txt` and `agy--select-menu.txt` all print `esc to cancel`.
  cancelKey: "Escape",
  dialogDetectors: AGY_DIALOG_DETECTORS,
};

export const antigravityAdapter: HarnessAdapter = {
  agent: "antigravity",
  buildBlocks: agyBuildBlocks,
  extractStatusLines,
  extractInputDraft,
  composerReady: agyComposerReady,
  // Same harness, same registration, same declaration — see `agyAdapter` above.
  cancelKey: "Escape",
  dialogDetectors: AGY_DIALOG_DETECTORS,
};
