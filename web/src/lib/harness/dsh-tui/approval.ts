// The dsh-tui ApprovalPanel grammar: permission prompts rendered in-flow at the tail when a tool
// requests approval (`Awaiting approval · <tool>`), lifted as a walked `prompt-select` card.
// Captures and verified keys: APPROVAL_NOTES.md.

import { trimTrailingBlank, type StyledLine } from "../../blocks";
import { hasHiddenCharacter, MAX_REGION_CHARS } from "../bound-region";
import { pointerWalk } from "../menu-hints";
import type { PromptModel } from "../prompt-model";
import { frameRows, isTrailingDshStatusOnly } from "./markers";

/** A recognised dsh-tui approval panel and its first row in the terminal buffer. */
export interface ApprovalRegion {
  model: PromptModel;
  startLine: number;
}

const DIVIDER = /^ {4}─+ Awaiting approval · (?<tool>.+?) ─+$/u;
const OPTION_ROW = /^ {4}(?<ptr>❯| )(?<num>\d+)\. (?<label>.+)$/u;
const FOOTER_ROW = /^ {4}↑\/↓(?:\/Tab)? select · Enter confirm · (?:.* · )?Esc reject$/u;
const MAX_SCAN_UP = 40;
const TAIL_SCAN = 6;

/** Trim leading and trailing blank lines from a subject slice. */
function trimSubject(lines: StyledLine[], rows: readonly string[], from: number, to: number): StyledLine[] {
  let start = from;
  while (start < to && (rows[start] ?? "") === "") start++;
  return trimTrailingBlank(lines.slice(start, to));
}

/**
 * Detect dsh-tui's in-flow `ApprovalPanel` at the tail of `lines`. Walks options with Up/Down +
 * Enter (verified live on 0.20.2) plus Escape to reject, so `defaultToNo` and `allow-always`
 * prompts where single-key digits are restricted stay safe.
 */
export function detectApprovalRegion(lines: StyledLine[]): ApprovalRegion | null {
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

  // Walk upward from the footer collecting contiguous numbered options (1..N). dsh-tui inserts one
  // blank spacer row above whichever option is focused (`marginTop: focused ? 1 : 0`).
  interface ParsedOption {
    num: number;
    label: string;
    pointed: boolean;
    rowIndex: number;
  }
  const collected: ParsedOption[] = [];
  let cursor = footer - 1;
  while (cursor >= 0 && (rows[cursor] ?? "") === "") cursor--;
  while (cursor >= 0 && footer - cursor <= MAX_SCAN_UP) {
    const row = rows[cursor] ?? "";
    if (row === "") {
      // Allow a single blank spacer between options (marginTop on the focused row).
      const prev = rows[cursor - 1] ?? "";
      if (OPTION_ROW.test(prev)) {
        cursor--;
        continue;
      }
      break;
    }
    const match = OPTION_ROW.exec(row);
    if (match === null) break;
    collected.push({
      num: Number(match.groups!.num),
      label: match.groups!.label!.trim(),
      pointed: match.groups!.ptr === "❯",
      rowIndex: cursor,
    });
    cursor--;
  }
  if (collected.length < 2) return null;
  collected.reverse();
  // Verify contiguous 1..N numbering and a single focus pointer.
  for (let i = 0; i < collected.length; i++) {
    if (collected[i]!.num !== i + 1) return null;
  }
  const pointedIndices = collected.flatMap((o, i) => (o.pointed ? [i] : []));
  if (pointedIndices.length !== 1) return null;
  const pointed = pointedIndices[0]!;
  const firstOptionRow = collected[0]!.rowIndex;

  // Locate the opening divider above the body.
  let divider = -1;
  let tool = "";
  for (let i = firstOptionRow - 1; i >= 0 && firstOptionRow - i <= MAX_SCAN_UP; i--) {
    const match = DIVIDER.exec(rows[i] ?? "");
    if (match !== null) {
      divider = i;
      tool = match.groups!.tool!.trim();
      break;
    }
  }
  if (divider < 0 || tool === "") return null;

  // Reject hidden characters anywhere inside the bound region.
  const regionRows = rows.slice(divider, footer + 1);
  if (regionRows.some(hasHiddenCharacter)) return null;
  // The issuer can fold a long command or reason. Two different requests can then draw the same preview.
  if (regionRows.some((row) => /^\s*… \d+ more lines? not shown$/u.test(row))) return null;
  const signature = regionRows.join("\n");
  if (signature.length > MAX_REGION_CHARS) return null;

  // Extract question (last non-blank line before options if it asks a question) and subject lines.
  let lastBodyRow = firstOptionRow - 1;
  while (lastBodyRow > divider && (rows[lastBodyRow] ?? "") === "") lastBodyRow--;
  let question = `Allow ${tool}?`;
  let subjectEnd = lastBodyRow + 1;
  if (lastBodyRow > divider) {
    const candidate = (rows[lastBodyRow] ?? "").trim();
    if (candidate.endsWith("?")) {
      question = candidate;
      subjectEnd = lastBodyRow;
    }
  }
  const subject = trimSubject(lines, rows, divider + 1, subjectEnd);
  if (subject.length === 0) return null;

  // Build walk identity: blank out the moving `❯` pointer AND drop blank spacer rows so moving the
  // focus spacer (`marginTop: focused ? 1 : 0`) keeps `coreSignature` byte-identical across walks.
  const coreLines: string[] = [];
  for (let i = divider; i <= footer; i++) {
    const row = rows[i] ?? "";
    if (row === "") continue;
    if (i === collected[pointed]!.rowIndex) {
      coreLines.push(row.replace(/^ {4}❯/u, "     "));
    } else {
      coreLines.push(row);
    }
  }

  const model: PromptModel = {
    subject,
    family: "permission",
    caption: `Awaiting approval: ${tool}`,
    question,
    options: [
      ...collected.map((opt, index) => ({
        label: opt.label,
        keys: pointerWalk(pointed, index),
        keyLabel: pointed === index ? "❯" : "",
      })),
      { label: "Reject", keys: ["Escape"], keyLabel: "Esc" },
    ],
    signature,
    coreSignature: coreLines.join("\n"),
  };

  return {
    startLine: divider,
    model,
  };
}
