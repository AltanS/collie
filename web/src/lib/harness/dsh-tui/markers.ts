// Shared row markers for dsh-tui (DeepSeek Harness TUI). Reads the same input profile the bridge's
// Send Protocol uses (`lib/surface/profiles/dsh-tui.json`) so the phone and bridge frame the exact
// same composer box and recognize the same overlays. Pure functions over parsed lines, no I/O.

import { lastNonBlankIndex, lineText, type StyledLine } from "../../blocks";
import type { IdleProfile } from "../../surface/frame";
import { requireProfile } from "../../surface/profile";

/** The dsh-tui profile's input-frame anchors and overlay markers. */
export const DSH_TUI_IDLE: IdleProfile = requireProfile("dsh-tui").idle;

/** Plain terminal rows with trailing spaces removed, preserving leading column offsets. */
export function frameRows(lines: StyledLine[]): string[] {
  return lines.map((line) => lineText(line).replace(/ +$/, ""));
}

/** Whether a row is the chat composer's prompt line (`  ⌸ ❯ ...` or `  ⌘ ❯ ...`). */
export function isChatPromptRow(row: string): boolean {
  return /^ {2}[⌸⌘] ❯/u.test(row);
}

const STATUS_ROWS = (DSH_TUI_IDLE.frame.tailRows ?? []).map((source) => new RegExp(source, "u"));

/** The same chat footer shapes that the input profile requires below its box. */
export function isDshStatusRow(row: string): boolean {
  return STATUS_ROWS.some((pattern) => pattern.test(row));
}

/** Every non-blank row strictly after `index`. */
export function nonBlankAfter(rows: readonly string[], index: number): string[] {
  const out: string[] = [];
  for (let i = index + 1; i < rows.length; i++) {
    const row = rows[i] ?? "";
    if (row.length > 0) out.push(row);
  }
  return out;
}

/**
 * Whether only dsh-tui's own bottom status rows (at most 3) sit below `footerEnd`. Fails closed
 * whenever ordinary transcript text appears below a dialog footer (tail-anchoring invariant).
 */
export function isTrailingDshStatusOnly(rows: readonly string[], footerEnd: number): boolean {
  const below = nonBlankAfter(rows, footerEnd);
  return below.length > 0 && below.length <= 3 && below.every(isDshStatusRow);
}

// In-flow modal footers that replace the chat composer box at the tail of the screen (with 1 to 3
// status rows painted underneath: usage gauge, model/ctx line, and `esc to interrupt`).
const APPROVAL_FOOTER = /^ {4}↑\/↓(?:\/Tab)? select · Enter confirm · .*Esc reject$/u;
const QUESTION_FOOTER = /^ {4}(?:↑\/↓ select|Type answer) · .*Ctrl\+K to fold/u;
const QUESTION_FOOTER_WRAP = /^ {4}· Esc (?:cancel|previous question) · .*Ctrl\+K to fold/u;
const PLAN_REVIEW_FOOTER = /^ {4}↑\/↓ select · 1\/2 quick-pick · .*Esc dismiss$/u;

/** Number of trailing non-blank rows at the tail to inspect for an in-flow dialog footer. */
const IN_FLOW_TAIL_SCAN = 6;

/**
 * Whether an in-flow dsh-tui dialog (approval, ask_user_question, or plan review) sits at the tail
 * of the screen. These panels replace the composer box while leaving 1 to 3 status rows below.
 */
export function hasInFlowModal(rows: readonly string[]): boolean {
  const end = lastNonBlankIndex(rows);
  if (end < 0) return false;
  let seen = 0;
  for (let i = end; i >= 0 && seen < IN_FLOW_TAIL_SCAN; i--) {
    const text = rows[i] ?? "";
    if (text.length === 0) continue;
    seen++;
    if (
      APPROVAL_FOOTER.test(text) ||
      QUESTION_FOOTER.test(text) ||
      QUESTION_FOOTER_WRAP.test(text) ||
      PLAN_REVIEW_FOOTER.test(text)
    ) {
      return isTrailingDshStatusOnly(rows, i);
    }
  }
  return false;
}
