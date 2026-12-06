// The DeepSeek Harness TUI (dsh-tui) Tier-1 adapter: chrome stripping, composer/draft/status
// probing, and positive modal evidence for the unread-dialog Escape card. No Tier-2 dialog lifts
// live here yet; every recognised modal stays on the raw mirror with an Escape card.

import type { Block, StyledLine } from "../../blocks";
import type { HarnessAdapter } from "../types";
import {
  composerPrompt,
  composerReady,
  extractInputDraft,
  extractStatusLines,
  modalOnScreen,
  overlayHoldsKeyboard,
  stripChrome,
} from "./chrome";

function dshTuiBuildBlocks(lines: StyledLine[]): Block[] {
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
  overlayHoldsKeyboard,
  composerPrompt,
};
