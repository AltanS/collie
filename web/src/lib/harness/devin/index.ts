// The Devin adapter, Tier 1 only. It reads Devin CLI 3000.18.13's composer and names the three
// captured modal families, but deliberately wires no answer controls: recognized dialogs become
// `read-only-dialog` blocks, while an unrecognized select-shaped modal stays raw so the generic
// unread-dialog card can offer the declared Escape.
//
// Not declared here: `composerPrompt` and every input-profile member. Devin sends are still blind in
// this tier; a binding or paste/newline claim without the input-profile evidence would be a lie.
import { trimTrailingBlank, type Block, type StyledLine } from "../../blocks";
import type { HarnessAdapter } from "../types";
import { composerDraft, composerStatusLines, locateComposer } from "./composer";
import {
  detectPermission,
  detectSessionLock,
  detectWorkspaceTrust,
  devinModalOnScreen,
} from "./dialog";

/** The detectors `devinBuildBlocks` runs, in its order, for the unread-dialog card's report. */
const DEVIN_DIALOG_DETECTORS = [
  { name: "permission", detect: detectPermission },
  { name: "session-lock", detect: detectSessionLock },
  { name: "workspace-trust", detect: detectWorkspaceTrust },
] as const;

export function devinBuildBlocks(lines: StyledLine[]): Block[] {
  for (const { detect } of DEVIN_DIALOG_DETECTORS) {
    const dialog = detect(lines);
    if (dialog === null) continue;
    const before = trimTrailingBlank(lines.slice(0, dialog.startLine));
    const blocks: Block[] = before.length > 0 ? [{ kind: "raw", lines: before }] : [];
    const region = trimTrailingBlank(lines.slice(dialog.startLine));
    blocks.push({ kind: "read-only-dialog", readOnly: dialog.model, lines: region });
    return blocks;
  }
  const composer = locateComposer(lines);
  return [{ kind: "raw", lines: composer === null ? lines : trimTrailingBlank(lines.slice(0, composer.top)) }];
}

function composerReady(lines: StyledLine[]): boolean {
  return locateComposer(lines) !== null && !devinModalOnScreen(lines);
}

export const devinAdapter: HarnessAdapter = {
  agent: "devin",
  buildBlocks: devinBuildBlocks,
  extractStatusLines: (lines) => (composerReady(lines) ? composerStatusLines(lines) : []),
  extractInputDraft: (lines) => (composerReady(lines) ? composerDraft(lines) : null),
  composerReady,
  // Every captured Devin modal footer prints `esc cancel`: the permission prompt on both pointer
  // rows, the session-lock prompt and the workspace-trust prompt (devin--v30001813-* fixtures).
  cancelKey: "Escape",
  modalOnScreen: devinModalOnScreen,
  dialogDetectors: DEVIN_DIALOG_DETECTORS,
};
