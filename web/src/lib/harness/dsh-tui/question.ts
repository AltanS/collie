// The dsh-tui AskUserQuestionPanel grammar: single-select questionnaires (`prompt-select`) and
// multi-select questionnaires (`multi-select`, toggled with Space after an Up/Down pointer walk).
// Captures and verified keys: QUESTION_NOTES.md.

import { trimTrailingBlank, type StyledLine } from "../../blocks";
import { hasHiddenCharacter, MAX_REGION_CHARS } from "../bound-region";
import { pointerWalk } from "../menu-hints";
import type { MultiSelectEscape, MultiSelectModel } from "../multi-select-model";
import type { PromptModel } from "../prompt-model";
import { frameRows, isTrailingDshStatusOnly } from "./markers";

/** A recognised dsh-tui question dialog (either single-select or multi-select) and its start row. */
export type QuestionRegion =
  | { kind: "prompt-select"; model: PromptModel; startLine: number }
  | { kind: "multi-select"; model: MultiSelectModel; startLine: number };

const DIVIDER = /^ {4}─+▾  📋 Question (?<pos>\d+)\/(?<total>\d+)(?:  · (?<left>\d+) left)? +─+$/u;
const HEADER_ROW = /^ {4}◈ (?<header>.+)$/u;
const OPTION_ROW = /^ {4}(?<ptr>❯| )(?<glyph>[●○◉]) (?<label>.+)$/u;
const SCROLL_OPTION_ROW = /^ {4}[↑↓][●○◉] /u;
const DESC_ROW = /^ {7}(?<desc>\S.*)$/u;
const CUSTOM_ROW = /^ {4}(?<ptr>❯| )✎ Custom answer：(?<rest>.*)$/u;
const SUBMIT_ROW = /^ {4}✓ Submit selection \(Enter\)$/u;
const FOOTER_SINGLE = /^ {4}↑\/↓ select · .*Ctrl\+K to fold/u;
const FOOTER_WRAP_HEAD = /^ {4}↑\/↓ select · /u;
const FOOTER_WRAP_TAIL = /^ {4}· .*Ctrl\+K to fold/u;
const CUSTOM_DIRECT_PLACEHOLDER = " Type directly…";
const MAX_SCAN_UP = 48;
const TAIL_SCAN = 6;

interface ParsedOption {
  label: string;
  description?: string;
  pointed: boolean;
  glyph: "●" | "○" | "◉";
  rowIndex: number;
}

/** Find the 1-line or wrapped 2-line question footer near the tail, or null. */
function findFooter(rows: readonly string[]): { start: number; end: number; text: string } | null {
  let seen = 0;
  for (let i = rows.length - 1; i >= 0 && seen < TAIL_SCAN; i--) {
    const row = rows[i] ?? "";
    if (row === "") continue;
    seen++;
    if (FOOTER_SINGLE.test(row)) {
      return { start: i, end: i, text: row.trim() };
    }
    if (FOOTER_WRAP_TAIL.test(row) && i > 0 && FOOTER_WRAP_HEAD.test(rows[i - 1] ?? "")) {
      return {
        start: i - 1,
        end: i,
        text: `${rows[i - 1]!.trim()} ${row.trim()}`,
      };
    }
  }
  return null;
}

/**
 * Detect dsh-tui's `AskUserQuestionPanel` at the tail of `lines`.
 *
 * Declines (returns null -> unread-dialog Escape card) whenever:
 * - the inline `✎ Custom answer：` row has focus (`❯✎`) or already holds typed text;
 * - the option list is scrolled/windowed (scroll arrow `↑`/`↓` in the pointer column);
 * - any non-status transcript text sits below the footer.
 */
export function detectQuestionRegion(lines: StyledLine[]): QuestionRegion | null {
  const rows = frameRows(lines);
  const footer = findFooter(rows);
  if (footer === null) return null;
  if (!isTrailingDshStatusOnly(rows, footer.end)) return null;

  let cursor = footer.start - 1;
  while (cursor >= 0 && (rows[cursor] ?? "") === "") cursor--;

  // Optional multi-select submit banner above the footer (`✓ Submit selection (Enter)`).
  let submitRowIndex = -1;
  if (cursor >= 0 && SUBMIT_ROW.test(rows[cursor] ?? "")) {
    submitRowIndex = cursor;
    cursor--;
    while (cursor >= 0 && (rows[cursor] ?? "") === "") cursor--;
  }

  // Optional inline custom answer row. If focused or already containing user text, fail closed so
  // the user sees the raw mirror + Escape card instead of risking unintended attached custom text.
  if (cursor >= 0 && CUSTOM_ROW.test(rows[cursor] ?? "")) {
    const match = CUSTOM_ROW.exec(rows[cursor]!)!;
    if (match.groups!.ptr === "❯") return null;
    const rest = match.groups!.rest ?? "";
    if (rest !== "" && rest !== CUSTOM_DIRECT_PLACEHOLDER) return null;
    cursor--;
    while (cursor >= 0 && (rows[cursor] ?? "") === "") cursor--;
  }

  // Walk upward collecting option rows and their optional 7-space-indented descriptions.
  const collected: ParsedOption[] = [];
  let pendingDesc: string[] = [];
  while (cursor >= 0 && footer.start - cursor <= MAX_SCAN_UP) {
    const row = rows[cursor] ?? "";
    if (row === "") {
      if (pendingDesc.length > 0) return null;
      // Allow a single blank spacer inserted above a focused option (`marginTop: 1`).
      const prev = rows[cursor - 1] ?? "";
      if (OPTION_ROW.test(prev) || DESC_ROW.test(prev)) {
        cursor--;
        continue;
      }
      break;
    }
    if (SCROLL_OPTION_ROW.test(row)) return null;
    const descMatch = DESC_ROW.exec(row);
    if (descMatch !== null) {
      pendingDesc.push(descMatch.groups!.desc!.trim());
      cursor--;
      continue;
    }
    const optMatch = OPTION_ROW.exec(row);
    if (optMatch !== null) {
      const description = pendingDesc.length > 0 ? pendingDesc.toReversed().join(" ") : undefined;
      pendingDesc = [];
      const rawGlyph = optMatch.groups!.glyph;
      const glyph: "●" | "○" | "◉" = rawGlyph === "●" ? "●" : rawGlyph === "◉" ? "◉" : "○";
      const parsed: ParsedOption = {
        label: optMatch.groups!.label!.trim(),
        pointed: optMatch.groups!.ptr === "❯",
        glyph,
        rowIndex: cursor,
      };
      if (description !== undefined) parsed.description = description;
      collected.push(parsed);
      cursor--;
      continue;
    }
    if (pendingDesc.length > 0) return null;
    break;
  }
  if (collected.length < 2) return null;
  collected.reverse();

  const pointedIndices = collected.flatMap((o, i) => (o.pointed ? [i] : []));
  if (pointedIndices.length !== 1) return null;
  const pointed = pointedIndices[0]!;
  const firstOptionRow = collected[0]!.rowIndex;

  // Locate the opening Question divider above the question text.
  let divider = -1;
  let pos = 1;
  let total = 1;
  for (let i = firstOptionRow - 1; i >= 0 && firstOptionRow - i <= MAX_SCAN_UP; i--) {
    const match = DIVIDER.exec(rows[i] ?? "");
    if (match !== null) {
      divider = i;
      pos = Number(match.groups!.pos);
      total = Number(match.groups!.total);
      break;
    }
  }
  if (divider < 0) return null;

  // Reject hidden characters anywhere inside the bound region.
  const regionRows = rows.slice(divider, footer.end + 1);
  if (regionRows.some(hasHiddenCharacter)) return null;
  const regionText = regionRows.join("\n");
  if (regionText.length > MAX_REGION_CHARS) return null;

  // Parse optional header (`◈ Topic`) and question / detail rows between divider and options.
  let header: string | undefined;
  let bodyStart = divider + 1;
  while (bodyStart < firstOptionRow && (rows[bodyStart] ?? "") === "") bodyStart++;
  const headerMatch = HEADER_ROW.exec(rows[bodyStart] ?? "");
  if (headerMatch !== null) {
    header = headerMatch.groups!.header!.trim();
    bodyStart++;
    while (bodyStart < firstOptionRow && (rows[bodyStart] ?? "") === "") bodyStart++;
  }

  let bodyEnd = firstOptionRow;
  while (bodyEnd > bodyStart && (rows[bodyEnd - 1] ?? "") === "") bodyEnd--;
  if (bodyStart >= bodyEnd) return null;

  // First non-blank paragraph is the question; any subsequent lines are detail/subject.
  const questionRows: string[] = [];
  let detailStart = bodyStart;
  while (detailStart < bodyEnd && (rows[detailStart] ?? "") !== "") {
    questionRows.push(rows[detailStart]!.trim());
    detailStart++;
  }
  const questionText = questionRows.join(" ");
  if (questionText === "") return null;
  while (detailStart < bodyEnd && (rows[detailStart] ?? "") === "") detailStart++;
  const subject = detailStart < bodyEnd ? trimTrailingBlank(lines.slice(detailStart, bodyEnd)) : [];

  const hints = footer.text.split(" · ");
  if (!hints.includes("Enter submit") || hints.at(-1) !== "Ctrl+K to fold / click the header") return null;
  const isMulti = hints.includes("Space multi-select");
  const optionRowSet = new Set(collected.map((o) => o.rowIndex));

  if (isMulti) {
    // Multi-select options use `○` / `◉` (never single-select `●`).
    if (collected.some((o) => o.glyph === "●")) return null;
    // Enter submits every checked answer, including ones outside a clipped option list.
    const checkedCount = collected.filter((o) => o.glyph === "◉").length;
    const counters = hints.filter((hint) => hint.startsWith("Selected "));
    if (checkedCount === 0 ? counters.length !== 0 : counters.length !== 1 || counters[0] !== `Selected ${checkedCount}`) return null;

    // Dialog identity normalises out transient pointer (`❯`), checkbox marks (`◉` -> `○`),
    // blank focus spacers, optional submit banner, and ` · Selected N` footer counter.
    const identityLines: string[] = [];
    for (let i = divider; i <= footer.end; i++) {
      const row = rows[i] ?? "";
      if (row === "" || i === submitRowIndex) continue;
      if (optionRowSet.has(i)) {
        identityLines.push(row.replace(/^ {4}[❯ ][○◉]/u, "     ○"));
      } else if (i >= footer.start) {
        identityLines.push(row.replace(/ · Selected \d+/gu, ""));
      } else {
        identityLines.push(row);
      }
    }

    let escape: MultiSelectEscape | null = null;
    if (footer.text.includes("Esc cancel")) {
      escape = { n: 0, label: "Cancel", keys: ["Escape"] };
    } else if (footer.text.includes("Ctrl+C cancel batch")) {
      escape = { n: 0, label: "Cancel batch", keys: ["ctrl+c"] };
    }

    const multiOptions: Extract<MultiSelectModel, { phase: "checkbox" }>["options"] = collected.map((opt, idx) => {
      const item: Extract<MultiSelectModel, { phase: "checkbox" }>["options"][number] = {
        n: idx + 1,
        label: opt.label,
        checked: opt.glyph === "◉",
      };
      if (opt.description !== undefined) item.description = opt.description;
      return item;
    });

    return {
      kind: "multi-select",
      startLine: divider,
      model: {
        phase: "checkbox",
        question: questionText,
        options: multiOptions,
        escape,
        pointer: "option",
        pointerRow: pointed + 1,
        steps: null,
        advanceLabel: "Submit",
        advanceKeys: ["Enter"],
        toggle: "arrow-space",
        signature: identityLines.join("\n"),
        regionSignature: regionText,
      },
    };
  }

  // Single-select options use `●` on the focused row and `○` on unfocused rows (never `◉`).
  if (collected.some((o) => o.glyph === "◉")) return null;
  if (collected.some((option) => (option.glyph === "●") !== option.pointed)) return null;

  // Walk identity blanks both `❯` and the focused radio dot `●` -> `○`, plus blank spacers.
  const coreLines: string[] = [];
  for (let i = divider; i <= footer.end; i++) {
    const row = rows[i] ?? "";
    if (row === "") continue;
    if (optionRowSet.has(i)) {
      coreLines.push(row.replace(/^ {4}[❯ ][●○]/u, "     ○"));
    } else {
      coreLines.push(row);
    }
  }

  // Keep the caption stem `"Question"` before `:` or ` (` so all single-select questions (including
  // multi-question batches) share one stable walk group in conformance/walk-pairs.
  const caption =
    total > 1
      ? header !== undefined
        ? `Question (${pos}/${total} · ${header})`
        : `Question (${pos}/${total})`
      : header !== undefined
        ? `Question: ${header}`
        : "Question";

  const footerActions: PromptModel["options"] = [];
  if (footer.text.includes("Esc cancel")) {
    footerActions.push({ label: "Cancel", keys: ["Escape"], keyLabel: "Esc" });
  } else if (footer.text.includes("Esc previous question")) {
    footerActions.push({ label: "Previous question", keys: ["Escape"], keyLabel: "Esc" });
    if (footer.text.includes("Ctrl+C cancel batch")) {
      footerActions.push({ label: "Cancel batch", keys: ["ctrl+c"], keyLabel: "Ctrl+C" });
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
  promptOptions.push(...footerActions);

  const model: PromptModel = {
    family: "select",
    caption,
    question: questionText,
    options: promptOptions,
    signature: regionText,
    coreSignature: coreLines.join("\n"),
  };
  if (subject.length > 0) model.subject = subject;

  return {
    kind: "prompt-select",
    startLine: divider,
    model,
  };
}
