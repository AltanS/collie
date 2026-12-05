// Text-marked overlay pickers that dsh-tui paints above its chat composer box:
//   - `/permission` ("Permission preset") -> walked `prompt-select` with `bindTail`
//   - `/plan` ("Plan mode") -> walked `prompt-select` with `bindTail`
//   - `/effort` ("Reasoning effort") -> `menu` slider with step arrows and `bindTail`
//
// `/model` is deliberately declined here because its provider tabs and effort tier are marked by
// ANSI colour alone; it stays raw with the unread-dialog Escape card. Captures and verified keys:
// PICKER_NOTES.md.

import type { StyledLine } from "../../blocks";
import { findInputFrame } from "../../surface/frame";
import { tailLinesFor } from "../../tail-lines";
import { hasHiddenCharacter, MAX_REGION_CHARS } from "../bound-region";
import { pointerWalk } from "../menu-hints";
import type { MenuModel } from "../menu-model";
import type { PromptModel } from "../prompt-model";
import { DSH_TUI_IDLE, frameRows, isChatPromptRow, isDshStatusRow, nonBlankAfter } from "./markers";

/** A recognised text-marked dsh-tui picker overlay and its opening rule row. */
export type PickerRegion =
  | { kind: "prompt-select"; model: PromptModel; startLine: number }
  | { kind: "menu"; model: MenuModel; startLine: number };

const PANE_RULE = /^ {2}─{12,}$/u;
const SELECT_FOOTER = /^ {4}Enter to confirm · Esc to exit$/u;
const EFFORT_FOOTER = /^ {4}←\/→ to adjust · Enter\/Esc to done$/u;
const SELECT_TITLES = new Set(["Permission preset", "Plan mode"]);
const POINTED_ITEM = /^ {4}❯ (?<label>\S.*)$/u;
const PLAIN_ITEM = /^ {6}(?<text>\S.*)$/u;
const SCROLL_ITEM = /^ {4}[↑↓] /u;
const EFFORT_SCALE = /^ {4}(?<scale>.+ ── .+)$/u;
const POLICY_HINT = /^ {4}(?:Current filesystem policy is rooted at the working directory:|\/\S+)/u;
const RIGHT_TOAST = /^ {10,}\S/u;
const MAX_OVERLAY_HEIGHT = 24;

/** Verify that every non-blank row strictly between the overlay footer and the chat box is known
 *  overlay chrome (permission root policy note and/or right-aligned toast). */
function isKnownGap(rows: readonly string[], footer: number, boxTop: number, allowPolicy: boolean): boolean {
  let count = 0;
  for (let i = footer + 1; i < boxTop; i++) {
    const row = rows[i] ?? "";
    if (row === "") continue;
    count++;
    if (count > 3) return false;
    if (RIGHT_TOAST.test(row)) continue;
    if (allowPolicy && POLICY_HINT.test(row)) continue;
    return false;
  }
  return true;
}

/** Find the opening Pane rule above `footer` within MAX_OVERLAY_HEIGHT rows. */
function findPaneRule(rows: readonly string[], footer: number): number {
  const from = Math.max(0, footer - MAX_OVERLAY_HEIGHT);
  for (let i = footer - 1; i >= from; i--) {
    if (PANE_RULE.test(rows[i] ?? "")) return i;
  }
  return -1;
}

/**
 * Detect `/permission`, `/plan`, or `/effort` overlays painted above dsh-tui's chat composer.
 */
export function detectPickerRegion(lines: StyledLine[]): PickerRegion | null {
  const frame = findInputFrame(lines, DSH_TUI_IDLE);
  if (frame === null) return null;
  const rows = frameRows(lines);
  if (!isChatPromptRow(rows[frame.interior.prompt] ?? "")) return null;
  // Require only known status rows below the chat composer box (fails closed on transcript tails).
  const belowBox = nonBlankAfter(rows, frame.bottom);
  if (belowBox.length > 3 || !belowBox.every(isDshStatusRow)) return null;

  // Locate the picker's footer just above the chat composer box (within at most 4 non-blank rows).
  let footer = -1;
  let kind: "select" | "effort" | null = null;
  let seen = 0;
  for (let i = frame.top - 1; i >= 0 && seen < 5; i--) {
    const row = rows[i] ?? "";
    if (row === "") continue;
    seen++;
    if (SELECT_FOOTER.test(row)) {
      footer = i;
      kind = "select";
      break;
    }
    if (EFFORT_FOOTER.test(row)) {
      footer = i;
      kind = "effort";
      break;
    }
  }
  if (footer < 0 || kind === null) return null;

  const rule = findPaneRule(rows, footer);
  if (rule < 0) return null;

  let titleRow = rule + 1;
  while (titleRow < footer && (rows[titleRow] ?? "") === "") titleRow++;
  if (titleRow >= footer) return null;
  const rawTitle = rows[titleRow] ?? "";
  if (!/^ {4}\S/u.test(rawTitle)) return null;
  const title = rawTitle.trim();

  const regionRows = rows.slice(rule, footer + 1);
  if (regionRows.some(hasHiddenCharacter)) return null;
  const signature = regionRows.join("\n");
  if (signature.length > MAX_REGION_CHARS) return null;

  const rowsBelow = nonBlankAfter(rows, footer).length;
  const bindTail = tailLinesFor(rowsBelow);
  if (bindTail === null) return null;

  if (kind === "effort") {
    if (title !== "Reasoning effort") return null;
    if (!isKnownGap(rows, footer, frame.top, false)) return null;

    // Locate the single `Off ── Low ── ... ── Max✓` scale row between title and footer.
    const bodyRows = rows.slice(titleRow + 1, footer).filter((r) => r !== "");
    if (bodyRows.length < 1 || bodyRows.length > 3) return null;
    const scaleMatch = EFFORT_SCALE.exec(bodyRows[0]!);
    if (scaleMatch === null) return null;
    const rawLevels = scaleMatch.groups!.scale!.split(" ── ").map((s) => s.trim());
    if (rawLevels.length < 2 || rawLevels.some((s) => s === "")) return null;

    // The check marks the applied value. The arrow origin is an independently styled focus,
    // so the screen cannot justify sending a sequence of arrows to an absolute level.
    const applied = rawLevels.filter((level) => level.endsWith("✓"));
    if (applied.length !== 1) return null;
    const currentLabel = applied[0]!.slice(0, -1).trim();
    if (currentLabel === "") return null;

    const model: MenuModel = {
      title,
      actions: [
        { label: "Done", keys: ["Enter"] },
        { label: "Close", keys: ["Escape"], cancel: true },
      ],
      nav: {
        upDown: false,
        leftRight: { verb: "adjust", label: currentLabel },
      },
      signature,
    };
    if (bindTail !== undefined) model.bindTail = bindTail;

    return {
      kind: "menu",
      startLine: rule,
      model,
    };
  }

  // Select picker (`/permission` or `/plan`).
  if (!SELECT_TITLES.has(title)) return null;
  if (!isKnownGap(rows, footer, frame.top, title === "Permission preset")) return null;

  let itemsStart = titleRow + 1;
  while (itemsStart < footer && (rows[itemsStart] ?? "") === "") itemsStart++;
  let itemsEnd = footer;
  while (itemsEnd > itemsStart && (rows[itemsEnd - 1] ?? "") === "") itemsEnd--;

  // PermissionsPicker and PlanPicker render every option through `Select` -> `ListItem` as a
  // contiguous pair of single-line rows (label + indented description, no blanks between items).
  const itemRowIndices: number[] = [];
  for (let i = itemsStart; i < itemsEnd; i++) {
    const row = rows[i] ?? "";
    if (row === "" || SCROLL_ITEM.test(row)) return null;
    itemRowIndices.push(i);
  }
  if (itemRowIndices.length < 4 || itemRowIndices.length % 2 !== 0) return null;

  interface SelectOption {
    label: string;
    description: string;
    pointed: boolean;
    rowIndex: number;
  }
  const options: SelectOption[] = [];
  for (let i = 0; i < itemRowIndices.length; i += 2) {
    const labelIdx = itemRowIndices[i]!;
    const descIdx = itemRowIndices[i + 1]!;
    const labelRow = rows[labelIdx]!;
    const descRow = rows[descIdx]!;

    const pointedMatch = POINTED_ITEM.exec(labelRow);
    const plainMatch = pointedMatch === null ? PLAIN_ITEM.exec(labelRow) : null;
    if (pointedMatch === null && plainMatch === null) return null;

    // Description row must NEVER carry the focus pointer.
    const descMatch = PLAIN_ITEM.exec(descRow);
    if (descMatch === null) return null;

    options.push({
      label: (pointedMatch ? pointedMatch.groups!.label : plainMatch!.groups!.text)!.trim(),
      description: descMatch.groups!.text!.trim(),
      pointed: pointedMatch !== null,
      rowIndex: labelIdx,
    });
  }

  const pointedIndices = options.flatMap((o, i) => (o.pointed ? [i] : []));
  if (pointedIndices.length !== 1) return null;
  const pointed = pointedIndices[0]!;

  // Walk identity blanks the moving `❯ ` pointer while preserving the active `✓` mark and every label.
  const coreLines: string[] = [];
  for (let i = rule; i <= footer; i++) {
    const row = rows[i] ?? "";
    if (row === "") continue;
    if (i === options[pointed]!.rowIndex) {
      coreLines.push(row.replace(/^ {4}❯ /u, "      "));
    } else {
      coreLines.push(row);
    }
  }

  const model: PromptModel = {
    family: "select",
    caption: title,
    question: title,
    options: [
      ...options.map((opt, index) => ({
        label: opt.label,
        description: opt.description,
        keys: pointerWalk(pointed, index),
        keyLabel: pointed === index ? "❯" : "",
      })),
      { label: "Cancel", keys: ["Escape"], keyLabel: "Esc" },
    ],
    signature,
    coreSignature: coreLines.join("\n"),
  };
  if (bindTail !== undefined) model.bindTail = bindTail;

  return {
    kind: "prompt-select",
    startLine: rule,
    model,
  };
}
