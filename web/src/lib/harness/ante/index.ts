// The Ante harness adapter — Tier 1 chrome + Tier-2 approval / single-question AskUser / multi-question
// AskUser lifts for Ante 0.4.2 (agent string "ante").
//
// The TUI this reads (see the fixtures under web/src/fixtures/panes/ante--*.txt for the byte-faithful
// captures, and prompt-select.ts / wizard.ts for the verified keystroke recipes):
//
//     <transcript: `▎ ❯ <submitted prompt>` echoes, ●/◇/◈ status rows with live (Ns) timers>
//     <dialog — one of the three below, or nothing>
//     ────────────────────────────────            composer TOP rule
//       ❯ <suggestion | draft>▎                    prompt row (caret `▎`)
//     ────────────────────────────────            composer BOTTOM rule
//       <model>(<effort>) · <provider> · <cwd>(⑂ branch)   status row 1
//       ⏵⏵ <mode> mode on (shift+tab to cycle)            status row 2
//
//   - Approval REPLACES the composer: subject (tool header, command, description) + `Do you want to
//     proceed?` + five numbered options + `Esc to cancel · Tab to view command`. Digit alone commits.
//   - AskUser (single question) REPLACES the composer: rule, `□ <Chip>`, the question, the numbered
//     options (the last a `Type something.` free-text row and a `Chat about this` escape), rule,
//     `Enter to select · ↑/↓ to navigate · Esc to skip`. Digit alone selects AND submits.
//   - AskUser (multiple questions) is the WIZARD: the same shape plus a multi-chip header and the
//     `←/→ to switch questions` footer hint. Digit alone answers the current question and advances.
//
// Every digit answer drives a SINGLE key (probed), so the recipe is uniform and a trailing Enter is
// never sent. The free-text and escape rows are parsed into the model but emit no button here.
//
// ── WHY THIS ADAPTER ONLY FIRES ONCE ANTE REPORTS ITSELF ────────────────────────────────────────
//
// Collie registers adapters by the Herdr snapshot's `agent` string. Ante does not yet report an agent
// state to Herdr, so a pane running it reads as a plain shell and this adapter never runs. The
// companion change that makes it live is Ante calling `herdr pane report-agent … --agent ante` (see
// Ante's Herdr integration); this file is the Collie half and is inert until then. That is deliberate:
// registering the grammar early is harmless (it only ever reads the buffer when Herdr names the pane
// `ante`) and means the two halves can land and be reviewed independently.

import { lineText, trimTrailingBlank, type Block, type StyledLine } from "../../blocks";
import type { HarnessAdapter } from "../types";
import { composerReady, extractInputDraft, extractStatusLines, stripChrome } from "./chrome";
import { detectPromptSelectRegion } from "./prompt-select";
import { detectWizardRegion } from "./wizard";

export function anteBuildBlocks(lines: StyledLine[]): Block[] {
  // The wizard (multi-question AskUser) is checked first: its footer carries the same `Esc to skip`
  // as the single card plus the `←/→` hint, and prompt-select declines that hint, so the order only
  // documents intent. Each grammar is tail-anchored and fails closed.
  const wizard = detectWizardRegion(lines);
  if (wizard !== null) {
    const before = trimTrailingBlank(lines.slice(0, wizard.startLine));
    const dialog: Block = {
      kind: "wizard",
      wizard: wizard.model,
      lines: lines.slice(wizard.startLine),
    };
    return before.length > 0 ? [{ kind: "raw", lines: before }, dialog] : [dialog];
  }

  const prompt = detectPromptSelectRegion(lines);
  if (prompt !== null) {
    const before = trimTrailingBlank(lines.slice(0, prompt.startLine));
    const dialog: Block = {
      kind: "prompt-select",
      prompt: prompt.model,
      lines: lines.slice(prompt.startLine),
    };
    return before.length > 0 ? [{ kind: "raw", lines: before }, dialog] : [dialog];
  }

  return [{ kind: "raw", lines: stripChrome(lines) }];
}

/**
 * Whether a dialog is positively on screen — the unread-dialog card's guard (.adr/0053). Ante's
 * approval and AskUser screens carry the `Esc to cancel/skip` footer, so a tail row matching it is
 * positive evidence; the composer's absence alone is not (a shell prompt also has none).
 */
export function modalOnScreen(lines: StyledLine[]): boolean {
  const texts = lines.map(lineText);
  for (let i = texts.length - 1; i >= 0 && texts.length - i <= 3; i--) {
    if (/Esc to (?:cancel|skip)\b/.test(texts[i]!)) return true;
  }
  return false;
}

export { extractStatusLines, extractInputDraft };

export const anteAdapter: HarnessAdapter = {
  agent: "ante",
  buildBlocks: anteBuildBlocks,
  extractStatusLines,
  extractInputDraft,
  composerReady,
  // The way OUT of an Ante modal, for the unread-dialog card (.adr/0053). Every capture prints it:
  // `ante--approval-bash.txt` (`Esc to cancel · Tab to view command`), `ante--askuser-single.txt` and
  // `ante--askuser-multi-q1.txt` (`Enter to select · ↑/↓ to navigate … · Esc to skip`).
  cancelKey: "Escape",
  modalOnScreen,
};
