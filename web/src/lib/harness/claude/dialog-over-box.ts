// A select dialog Claude Code draws ABOVE its live input box, the box still on screen under it: the
// "Teach auto mode about your environment?" prompt of Claude Code 2.1.348 in auto mode.
//
//   ────────────────────────────────────────
//     Teach auto mode about your environment?
//     …
//     ❯ 1. Yes
//       2. Not now
//       3. Don't show again
//
//     enter to confirm · esc to cancel
//   ────────────────────────────────────────   ← the input box's top edge
//   ❯
//   ────────────────────────────────────────
//     <statusline rows>
//
// Unlike the notice (above-prompt-notice.ts), the dialog holds the keys (lab, 2.1.348: a typed letter
// does not reach the box, Down moves the pointer, Esc answers "Not now"). The generic menu
// (menu.ts) reads such a dialog when it ends the screen, so this reads the screen cut at the box's top
// edge with it, and the card takes only the keys the footer prints (ADR 0009).
//
// Two answers come from one read. Whether a dialog of this layout holds the keys (dialogOverBoxShown)
// is what keeps the composer from typing into it, so it asks the layout alone. Whether a card lifts
// (detectDialogOverBox) asks more: a title a capture shows (ADR 0151 rule 1), and few enough rows under
// the box for the bridge to bind a tap. A dialog that passes the first and not the second gets no card
// and no typing: the person answers it on the terminal.

import type { StyledLine } from "../../blocks";
import { findInputFrame, type Frame } from "../../surface/frame";
import type { MenuModel } from "../menu-model";
import { DEFAULT_TAIL_LINES } from "../../tail-lines";
import { CLAUDE_IDLE, isBlank, lineText } from "./markers";
import { detectMenuRegion, type MenuRegion } from "./menu";
import { regionSignature } from "./prompt-select";

/**
 * The titles of the dialogs a capture shows drawn over the live box. A card lifts only for one of them
 * (ADR 0151 rule 1: a dialog becomes a card by its own words). Another dialog of the same shape still
 * holds the keys, so the composer stays off for it (dialogOverBoxShown), and the person answers it on
 * the terminal: no card, and nothing typed into it.
 */
const KNOWN_TITLES: ReadonlySet<string> = new Set([
  // Claude Code 2.1.348, auto mode: the offer to set auto mode up for this environment.
  "Teach auto mode about your environment?",
]);

// A row of nothing but the box-drawing rule, from the first column.
const FULL_RULE = /^─+$/u;
// A numbered option under the select's pointer: "❯ 1. Yes".
const POINTED_OPTION = /^\s*❯\s*\d+\.\s+\S/u;

/** A dialog found over the box: its rows, `startLine` to `endLine` inclusive, and its card. */
export interface DialogOverBoxRegion {
  startLine: number;
  endLine: number;
  model: MenuModel;
}

/** A select dialog over the live box, as read: the box's frame and the generic menu read above it. */
interface OverBoxDialog {
  frame: Frame;
  region: MenuRegion;
}

/**
 * A select dialog drawn over Claude's live input box, read by its layout alone, or null. It says the
 * dialog holds the keys, so it bounds nothing by its title or the rows under the box: the card does
 * that (detectDialogOverBox).
 */
function readOverBoxDialog(lines: StyledLine[]): OverBoxDialog | null {
  const frame = findInputFrame(lines, CLAUDE_IDLE);
  if (frame === null) return null;
  // The footer sits on the row right above the box's top edge, as Claude draws this dialog: a footer
  // with a gap under it is text the transcript printed, not a dialog over the box.
  if (frame.top === 0 || isBlank(lineText(lines[frame.top - 1]!))) return null;
  const region = detectMenuRegion(lines.slice(0, frame.top));
  if (region === null) return null;
  // The dialog opens with a full-width rule from the first column, as wide as the box's own bare bottom
  // edge (the box's top edge may carry the session's name, so the bottom one is the measure). A rule
  // the transcript prints is indented or shorter, so a region that opens with one is not this dialog.
  const edge = lineText(lines[region.startLine]!).trimEnd();
  const boxEdge = lineText(lines[frame.bottom]!).trimEnd();
  if (!FULL_RULE.test(edge) || edge.length !== boxEdge.length) return null;
  // The footer names both a way to answer and a way out: Enter and Esc (ADR 0053).
  const keys = new Set(region.model.actions.map((action) => action.keys.join(" ")));
  if (!keys.has("Enter") || !keys.has("Escape")) return null;
  // A select: a numbered option the pointer is on. Only that shape is known to hold the keys over a
  // live box, so a region over the box with no pointed option stays unread.
  let pointed = false;
  for (let i = region.startLine + 1; i < frame.top - 1; i++) if (POINTED_OPTION.test(lineText(lines[i]!))) pointed = true;
  if (!pointed) return null;
  return { frame, region };
}

/**
 * Whether a select dialog is drawn over Claude's live input box: the box is on screen, and still not
 * what a key reaches. The composer's pre-flight asks this, whether or not a card lifts.
 */
export function dialogOverBoxShown(lines: StyledLine[]): boolean {
  return readOverBoxDialog(lines) !== null;
}

/** The card for a select dialog drawn over Claude's live input box, or null. */
export function detectDialogOverBox(lines: StyledLine[]): DialogOverBoxRegion | null {
  const dialog = readOverBoxDialog(lines);
  if (dialog === null) return null;
  const { frame, region } = dialog;
  if (!KNOWN_TITLES.has(region.model.title)) return null;
  const texts = lines.map(lineText);
  // The bridge binds a tap only to a region that ends inside the last DEFAULT_TAIL_LINES non-blank rows
  // of its fresh read, the footer run the profile names under the box (`Frame.volatile.named`) not
  // counted. The region ends at the box's bottom edge, so with that many rows under the box a tap could
  // only be refused, and no card lifts. Output that runs on under a dialog the screen no longer holds
  // reads as rows under the box, so this also bounds how long a stale card can stand.
  const underEnd = frame.volatile.named[0]?.row ?? texts.length;
  const rowsUnder = texts.slice(frame.bottom + 1, underEnd).filter((text) => text.trim().length > 0).length;
  if (rowsUnder >= DEFAULT_TAIL_LINES) return null;
  // The tap binds to the dialog and the box under it, down to the box's bottom edge, as the notice's
  // card does (above-prompt-notice.ts): the bridge's fresh read must still show the box where it was,
  // so a tap on a dialog that has gone is refused. The statusline under the box is left out: it is the
  // person's own text and it ticks, which would refuse every tap.
  const signature = regionSignature(texts, region.startLine, frame.bottom);
  return { startLine: region.startLine, endLine: frame.top - 1, model: { ...region.model, signature, overBox: true } };
}
