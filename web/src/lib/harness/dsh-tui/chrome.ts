// Chrome probing and stripping for dsh-tui (DeepSeek Harness TUI, verified on 0.20.2).
//
// Two composer shapes exist in dsh-tui:
//   1. Chat screen: rounded box at column 2 (`  ╭─...─╮`, `  ⌸ ❯ <draft> ... ⛶`, `  ╰─...─╯`) with
//      1 to 3 status rows below (usage gauge, model/effort/cache/ctx bar, optional `esc to interrupt`).
//   2. Launchpad screen: centered 72-column box (`╭─...─╮`, `│ ❯ Say something... │`, `╰─...─╯`)
//      with the parameter chip row directly below and version/kernel rows at the bottom.
//
// Overlays (/model, /permission, /plan, /effort, /rewind, /help) paint above the chat box while
// leaving the box visible underneath. When one is open, `overlayHoldsKeyboard` returns true,
// `composerReady` returns false, `stripChrome` leaves the full modal screen visible, and
// `extractStatusLines` returns [] so the status strip never doubles rows shown in the mirror.

import { lastNonBlankIndex, lineText, trimTrailingBlank, type StyledLine } from "../../blocks";
import { coveredFrame, findInputFrame, wholeDraft, type Frame } from "../../surface/frame";
import { DSH_TUI_IDLE, frameRows, hasInFlowModal, isChatPromptRow } from "./markers";

const OVERLAY_RULE = /^ +─{12,}$/u;
const RIGHT_TOAST = /^ {10,}\S/u;
const POLICY_HINT = /^ {4}(?:Current filesystem policy is rooted at the working directory:|\/\S+)/u;

/**
 * Locate the live composer frame when no overlay owns the keyboard above it. Returns null when no
 * composer box is drawn or when an overlay (/model, /help, /rewind, /permission, /plan, /effort)
 * stands over the chat box.
 */
export function locateComposer(lines: StyledLine[]): { frame: Frame; chat: boolean } | null {
  const frame = findInputFrame(lines, DSH_TUI_IDLE);
  if (frame === null || coveredFrame(lines, frame, DSH_TUI_IDLE)) return null;
  return { frame, chat: isChatPromptRow(lineText(lines[frame.interior.prompt]!)) };
}

/**
 * Positive evidence that a dsh-tui overlay sits above the chat composer and owns the keyboard
 * (/model, /permission, /plan, /effort, /rewind, /help).
 */
export function overlayHoldsKeyboard(lines: StyledLine[]): boolean {
  const frame = findInputFrame(lines, DSH_TUI_IDLE);
  return frame !== null && coveredFrame(lines, frame, DSH_TUI_IDLE);
}

/** Whether dsh-tui's free-text composer is live and ready to accept typed text. */
export function composerReady(lines: StyledLine[]): boolean {
  return locateComposer(lines) !== null;
}

/** Positive evidence that a dsh-tui modal (overlay above composer or in-flow panel) is on screen. */
export function modalOnScreen(lines: StyledLine[]): boolean {
  const rows = frameRows(lines);
  const frame = findInputFrame(lines, DSH_TUI_IDLE);
  if (frame === null) return hasInFlowModal(rows);
  if (!coveredFrame(lines, frame, DSH_TUI_IDLE)) return false;
  // A quoted key hint can withhold typing, but it does not earn an Escape button over a draft.
  // Read the overlay layouts that have captures (/help, /rewind, /model, /permission, /plan, /effort).
  // Leave unfamiliar layouts raw.
  const above = rows.slice(0, frame.top).filter((row) => row !== "");
  if (RIGHT_TOAST.test(above.at(-1) ?? "")) above.pop(); // right-aligned chat toast
  const last = above.at(-1)?.trim();
  if (last === "↑/↓ scroll · PgUp/PgDn page · Home/End jump · Esc close") {
    return above.slice(-24).some((row) => /^ +\/ for commands\s+esc to clear input/u.test(row));
  }
  const rule = above.findLastIndex((row) => OVERLAY_RULE.test(row));
  if (rule < 0) return false;
  const rawPanel = above.slice(rule + 1);
  const panel = rawPanel.map((row) => row.trim());
  if (panel[0] === "Rewind") return last === "Enter to select · Esc to exit";
  if (panel[0] === "Plan mode") return last === "Enter to confirm · Esc to exit";
  if (panel[0] === "Reasoning effort") return last === "←/→ to adjust · Enter/Esc to done";
  if (panel[0] === "Permission preset") {
    let end = rawPanel.length - 1;
    let skipped = 0;
    while (end > 0 && skipped < 2 && POLICY_HINT.test(rawPanel[end] ?? "")) {
      end--;
      skipped++;
    }
    return panel[end] === "Enter to confirm · Esc to exit";
  }
  return (
    panel[0] === "Model" &&
    panel[1] === "Tab / Shift+Tab providers · ↑/↓ model · Enter select · Esc cancel" &&
    panel.some((row) => row.startsWith("❯ ")) &&
    /^Reasoning effort\s+←\/→ adjust$/u.test(panel.at(-2) ?? "")
  );
}

/**
 * Re-surface the status rows stripped off the mirror tail:
 * - On the chat screen, every non-blank row under `╰───╯` (usage gauge, model/effort/cache/ctx,
 *   and `esc to interrupt` while working).
 * - On the launchpad screen, the parameter chip row directly below `╰───╯` (model, effort, mode,
 *   permission).
 * Returns [] whenever no live composer is ready (overlays, modals, shell frames).
 */
export function extractStatusLines(lines: StyledLine[]): StyledLine[] {
  const found = locateComposer(lines);
  if (found === null) return [];
  const { frame, chat } = found;
  if (chat) {
    return lines.slice(frame.bottom + 1).filter((line) => lineText(line).trim().length > 0);
  }
  const chip = lines[frame.bottom + 1];
  return chip !== undefined && lineText(chip).trim().length > 0 ? [chip] : [];
}

/**
 * Re-surface a stranded user draft inside the composer box. Returns null when no live composer is
 * present, when the box is empty, or when it shows only the launchpad placeholder.
 */
export function extractInputDraft(lines: StyledLine[]): string | null {
  const found = locateComposer(lines);
  if (found === null) return null;
  const { frame } = found;
  // The terminal renders hard line breaks and soft wraps alike. Take over needs the original text.
  if (frame.interior.last > frame.interior.prompt) return null;
  return wholeDraft(frame) || null;
}

/**
 * Literal on-screen rows from the live composer tail (prompt through bottom edge) so destructive
 * pre-clear sweeps can bind against the live composer.
 */
export function composerPrompt(lines: StyledLine[]): string | null {
  const found = locateComposer(lines);
  if (found === null) return null;
  const { frame, chat } = found;
  const rows = frameRows(lines);
  // On the launchpad, up to 7 non-blank rows (chips, links, tips, footer) sit below the centered
  // box, past the bridge's 6-row tail window. Extending the binding through the last non-blank row
  // keeps the match anchored to the tail while still covering the prompt row itself.
  const end = chat ? frame.bottom : Math.max(frame.bottom, lastNonBlankIndex(rows));
  return rows.slice(frame.interior.prompt, end + 1).join("\n");
}

/** Strip the live composer box and everything under it from the raw mirror; leave modals intact. */
export function stripChrome(lines: StyledLine[]): StyledLine[] {
  const found = locateComposer(lines);
  if (found === null) return lines;
  const { frame } = found;
  // A draft we cannot copy stays readable in its original box.
  const end = frame.interior.last > frame.interior.prompt ? frame.bottom + 1 : frame.top;
  return trimTrailingBlank(lines.slice(0, end));
}
