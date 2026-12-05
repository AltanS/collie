// The dsh-tui PlanReviewPanel grammar (`exit_plan_mode`): lifted as a walked `prompt-select` card
// showing the plan markdown above the Approve / Keep planning buttons. Captures and verified keys:
// PLAN_NOTES.md.

import { trimTrailingBlank, type StyledLine } from "../../blocks";
import { hasHiddenCharacter, MAX_REGION_CHARS } from "../bound-region";
import { pointerWalk } from "../menu-hints";
import type { PromptModel } from "../prompt-model";
import { frameRows, isTrailingDshStatusOnly } from "./markers";

/** A recognised dsh-tui plan review panel and its first row in the terminal buffer. */
export interface PlanReviewRegion {
  model: PromptModel;
  startLine: number;
}

const DIVIDER = /^ {4}─+ Plan review ─+$/u;
const OPTION_ROW = /^ {4}(?<ptr>❯ |  )(?<num>\d+)\. (?<label>.+)$/u;
const DESC_ROW = /^ {6}(?!\d+\. )(?<desc>\S.*)$/u;
const FEEDBACK_ROW = /^ {4}(?<ptr>❯| )✎(?<rest>.*)$/u;
const FEEDBACK_PLACEHOLDER = "  Tell the model what to change…";
const FOOTER_ROW = /^ {4}↑\/↓ select · 1\/2 quick-pick · type feedback · Ctrl\+V paste · Enter submit · Esc dismiss$/u;
const TAIL_SCAN = 6;
const MAX_OPTION_SCAN = 24;

/**
 * Detect dsh-tui's `PlanReviewPanel` at the tail of `lines`.
 *
 * Declines (returns null -> unread-dialog Escape card) whenever the feedback row has focus (`❯✎`)
 * or already holds typed feedback (dsh-tui refuses Approve while feedback is non-empty). Walks
 * options upward from the feedback row and stops at option `1.` so numbered steps inside the plan
 * markdown body are never mistaken for options.
 */
export function detectPlanReviewRegion(lines: StyledLine[]): PlanReviewRegion | null {
  const rows = frameRows(lines);
  let footer = -1;
  let seen = 0;
  for (let i = rows.length - 1; i >= 0 && seen < TAIL_SCAN; i--) {
    const row = rows[i] ?? "";
    if (row === "") continue;
    seen++;
    if (FOOTER_ROW.test(row)) {
      footer = i;
      break;
    }
  }
  if (footer < 0) return null;
  if (!isTrailingDshStatusOnly(rows, footer)) return null;

  // Feedback row directly above the footer.
  let cursor = footer - 1;
  while (cursor >= 0 && (rows[cursor] ?? "") === "") cursor--;
  if (cursor < 0) return null;
  const fbMatch = FEEDBACK_ROW.exec(rows[cursor] ?? "");
  if (fbMatch === null) return null;
  // Decline when the feedback row is focused or already holds typed feedback.
  if (fbMatch.groups!.ptr === "❯") return null;
  if (fbMatch.groups!.rest !== FEEDBACK_PLACEHOLDER) return null;
  const feedbackRow = cursor;
  cursor--;

  // Walk upward collecting options from N down to 1, stopping as soon as option `1.` is read so
  // numbered steps inside the plan markdown body above cannot be confused with options.
  interface ParsedOption {
    num: number;
    label: string;
    description?: string;
    pointed: boolean;
    rowIndex: number;
  }
  const collected: ParsedOption[] = [];
  let pendingDesc: string[] = [];
  while (cursor >= 0 && feedbackRow - cursor <= MAX_OPTION_SCAN) {
    const row = rows[cursor] ?? "";
    if (row === "") {
      if (pendingDesc.length > 0) return null;
      const prev = rows[cursor - 1] ?? "";
      if (OPTION_ROW.test(prev) || DESC_ROW.test(prev)) {
        cursor--;
        continue;
      }
      break;
    }
    const optMatch = OPTION_ROW.exec(row);
    if (optMatch !== null) {
      const num = Number(optMatch.groups!.num);
      const description = pendingDesc.length > 0 ? pendingDesc.toReversed().join(" ") : undefined;
      pendingDesc = [];
      const parsed: ParsedOption = {
        num,
        label: optMatch.groups!.label!.trim(),
        pointed: optMatch.groups!.ptr === "❯ ",
        rowIndex: cursor,
      };
      if (description !== undefined) parsed.description = description;
      collected.push(parsed);
      cursor--;
      if (num === 1) break;
      continue;
    }
    const descMatch = DESC_ROW.exec(row);
    if (descMatch !== null) {
      pendingDesc.push(descMatch.groups!.desc!.trim());
      cursor--;
      continue;
    }
    if (pendingDesc.length > 0) return null;
    break;
  }
  if (collected.length < 2) return null;
  collected.reverse();
  for (let i = 0; i < collected.length; i++) {
    if (collected[i]!.num !== i + 1) return null;
  }
  const pointedIndices = collected.flatMap((o, i) => (o.pointed ? [i] : []));
  if (pointedIndices.length !== 1) return null;
  const pointed = pointedIndices[0]!;
  const firstOptionRow = collected[0]!.rowIndex;

  // Locate the opening `Plan review` divider above the plan body (a long terminal keeps blank
  // padding between the short plan body and the bottom-aligned decision rows).
  let divider = -1;
  for (let i = firstOptionRow - 1; i >= 0; i--) {
    if (DIVIDER.test(rows[i] ?? "")) {
      divider = i;
      break;
    }
  }
  if (divider < 0) return null;

  // Question is the first non-blank row below the divider; plan body sits between it and options.
  let questionRow = divider + 1;
  while (questionRow < firstOptionRow && (rows[questionRow] ?? "") === "") questionRow++;
  if (questionRow >= firstOptionRow) return null;
  const question = rows[questionRow]!.trim();
  if (question === "") return null;

  let bodyStart = questionRow + 1;
  while (bodyStart < firstOptionRow && (rows[bodyStart] ?? "") === "") bodyStart++;
  if (bodyStart >= firstOptionRow) return null;
  const subject = trimTrailingBlank(lines.slice(bodyStart, firstOptionRow));
  // dsh puts a gap above the choices and one more above the focused choice. If the
  // detail fills its scrolling viewport, the last visible line can be mid-plan.
  const choiceMargin = pointed === 0 ? 2 : 1;
  if (firstOptionRow - bodyStart - subject.length <= choiceMargin) return null;

  const regionRows = rows.slice(divider, footer + 1);
  if (regionRows.some(hasHiddenCharacter)) return null;
  const signature = regionRows.join("\n");
  if (signature.length > MAX_REGION_CHARS) return null;

  // Walk identity blanks the moving `❯ ` and strips blank spacers (including focus `marginTop: 1`).
  const coreLines: string[] = [];
  for (let i = divider; i <= footer; i++) {
    const row = rows[i] ?? "";
    if (row === "") continue;
    if (i === collected[pointed]!.rowIndex) {
      coreLines.push(row.replace(/^ {4}❯ /u, "      "));
    } else {
      coreLines.push(row);
    }
  }

  const promptOptions: PromptModel["options"] = [];
  for (let index = 0; index < collected.length; index++) {
    const opt = collected[index]!;
    const item: PromptModel["options"][number] = {
      label: opt.label,
      keys: pointerWalk(pointed, index),
      keyLabel: pointed === index ? "❯" : "",
    };
    if (opt.description !== undefined) item.description = opt.description;
    promptOptions.push(item);
  }
  promptOptions.push({ label: "Dismiss", keys: ["Escape"], keyLabel: "Esc" });

  const model: PromptModel = {
    subject,
    family: "plan",
    caption: "Plan review",
    question,
    options: promptOptions,
    signature,
    coreSignature: coreLines.join("\n"),
  };

  return {
    startLine: divider,
    model,
  };
}
