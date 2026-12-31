// Devin's select-shaped modals, captured on Devin CLI 3000.18.13. All three share one tail shape:
//
//   ┃ 1 Cancel                  ← exactly one pointed row, literal even without ANSI
//     2 Force open              ← sibling labels align at the pointer label's column
//
//   ↑↓ select · ↵ confirm · esc cancel
//
// `┃` alone is not evidence: Devin also uses it on ordinary transcript rows. It counts only inside
// this footer-anchored tail cluster. The shape probe is shared, but it does NOT lift a dialog by
// itself: the three exported detectors claim only the captured families they can positively name,
// so an unknown Devin select modal stays raw and reaches the unread-dialog card with its Escape key.

import { lineText, type StyledLine } from "../../blocks";
import type { ReadOnlyDialogModel } from "../read-only-dialog-model";

const SELECT_FOOTER = /^\s{0,2}↑↓\s+select\b/u;
const POINTER = /^\s*┃\s+\S/u;
const MAX_OPTION_ROWS = 6;
const MAX_HEAD_DISTANCE = 5;

interface DevinSelectTail {
  /** The footer row, which is the last non-blank row. */
  readonly footer: number;
  /** First row of the contiguous aligned option run. */
  readonly optionsStart: number;
  /** Row indices of that run. */
  readonly optionRows: readonly number[];
  /** The run's labels, sliced at their shared text column. */
  readonly labels: readonly string[];
}

export interface DevinDialog {
  readonly startLine: number;
  readonly model: ReadOnlyDialogModel;
}

function text(line: StyledLine): string {
  return lineText(line).trimEnd();
}

function blank(line: StyledLine): boolean {
  return text(line).trim() === "";
}

function firstNonSpace(value: string): number {
  const match = /\S/u.exec(value);
  return match === null ? -1 : match.index;
}

/**
 * The shared tail shape: footer at the last non-blank row, one or more blank rows, then two to six
 * contiguous option rows with exactly one `┃` pointer and every sibling label at the pointer label's
 * column. Anything looser would start claiming transcript rows that merely contain the pointer glyph.
 */
function selectTail(lines: StyledLine[]): DevinSelectTail | null {
  let end = lines.length;
  while (end > 0 && blank(lines[end - 1]!)) end--;
  if (end === 0) return null;
  const footer = end - 1;
  const footerText = text(lines[footer]!);
  if (!SELECT_FOOTER.test(footerText) || !footerText.includes("↵ confirm") || !footerText.includes("esc cancel")) {
    return null;
  }

  let row = footer - 1;
  while (row >= 0 && blank(lines[row]!)) row--;
  if (row === footer - 1 || row < 0) return null;

  const optionRows: number[] = [];
  while (row >= 0 && !blank(lines[row]!)) {
    optionRows.unshift(row);
    row--;
  }
  if (optionRows.length < 2 || optionRows.length > MAX_OPTION_ROWS) return null;

  const rows = optionRows.map((index) => text(lines[index]!));
  const pointed = rows.filter((value) => value.includes("┃"));
  if (pointed.length !== 1) return null;
  const pointerIndex = rows.findIndex((value) => value.includes("┃"));
  const pointer = rows[pointerIndex]!;
  if (!POINTER.test(pointer)) return null;

  const bar = pointer.indexOf("┃");
  const labelColumn = firstNonSpace(pointer.slice(bar + 1)) + bar + 1;
  for (const [index, value] of rows.entries()) {
    if (index === pointerIndex) continue;
    if (value.includes("┃") || firstNonSpace(value) !== labelColumn) return null;
  }

  const labels = rows.map((value) => value.slice(labelColumn).trimEnd());
  if (labels.some((label) => label.trim() === "")) return null;
  return {
    footer,
    optionsStart: optionRows[0]!,
    optionRows,
    labels,
  };
}

function numbered(tail: DevinSelectTail): boolean {
  return tail.labels.every((label) => /^\d+\s/u.test(label));
}

function regionText(lines: StyledLine[], from: number): string {
  let end = lines.length;
  while (end > from && blank(lines[end - 1]!)) end--;
  return lines.slice(from, end).map(text).join("\n");
}

function dialog(family: string, title: string, startLine: number, lines: StyledLine[]): DevinDialog {
  return {
    startLine,
    model: {
      family,
      title,
      signature: regionText(lines, startLine),
    },
  };
}

function headText(value: string, glyph: string): string {
  return value.trim().slice(glyph.length).trimStart();
}

/** A trailing subject such as `Exec(sleep)`, when the permission row prints one. */
function permissionSubject(labels: readonly string[]): string | null {
  for (const label of labels) {
    const match = /([A-Za-z][\w-]*\([^)]*\))\s*$/u.exec(label);
    if (match !== null) return match[1]!;
  }
  return null;
}

/**
 * The captured permission prompt: the generic select tail plus its scope/edit footer and the
 * permission scale (`◼`) on an option row. The dialog starts at the option run. `Running command`
 * and its command line are ordinary transcript rows above it; the first option row carries the
 * subject Devin prints (`Exec(sleep)` in the captures), while the full command stays visible in
 * the preceding raw block.
 */
export function detectPermission(lines: StyledLine[]): DevinDialog | null {
  const tail = selectTail(lines);
  if (tail === null) return null;
  const footer = text(lines[tail.footer]!);
  if (!/←→\s*1-4\s+scope/u.test(footer) || !/\be\s+edit\b/u.test(footer)) return null;
  const rows = tail.optionRows.map((index) => text(lines[index]!));
  if (!rows.some((value) => value.includes("◼"))) return null;
  const title = permissionSubject(tail.labels) ?? "Permission";
  return dialog("permission", title, tail.optionsStart, lines);
}

interface NumberedHeadSpec {
  readonly family: string;
  readonly glyph: string;
  readonly pattern: RegExp;
}

/**
 * Whether the rows between a numbered dialog's head and its options are its captured body: at least
 * one indented detail row, blanks allowed, and no transcript row at column zero. Both captured families
 * print that body (`devin (PID …)` or the trust warning/path). Requiring it keeps a stray headline
 * mention above someone else's numbered menu from claiming the family.
 */
function numberedBody(lines: StyledLine[], from: number, before: number): boolean {
  if (from >= before) return false;
  let detail = false;
  for (let row = from; row < before; row++) {
    const value = text(lines[row]!);
    if (value.trim() === "") continue;
    if (!/^\s/u.test(value)) return false;
    detail = true;
  }
  return detail;
}

/** A numbered select dialog whose identity rows sit immediately above its options. */
function detectNumberedHead(lines: StyledLine[], spec: NumberedHeadSpec): DevinDialog | null {
  const tail = selectTail(lines);
  if (tail === null || !numbered(tail)) return null;
  for (let row = tail.optionsStart - 1; row >= 0 && tail.optionsStart - row <= MAX_HEAD_DISTANCE; row--) {
    const value = text(lines[row]!);
    if (spec.pattern.test(value) && numberedBody(lines, row + 1, tail.optionsStart)) {
      return dialog(spec.family, headText(value, spec.glyph), row, lines);
    }
  }
  return null;
}

/**
 * The captured session-lock prompt: numbered options and a nearby `▲ … already in use` head row.
 * The head row is inside the signature so two locked sessions cannot collapse to one dialog identity.
 */
export function detectSessionLock(lines: StyledLine[]): DevinDialog | null {
  return detectNumberedHead(lines, { family: "session-lock", glyph: "▲", pattern: /^\s{0,2}▲.*already in use/u });
}

/**
 * The captured workspace-trust prompt: numbered options and a nearby `✱ … trust the authors` head
 * row. The path row stays inside the signature, so two trust targets cannot share one identity.
 */
export function detectWorkspaceTrust(lines: StyledLine[]): DevinDialog | null {
  return detectNumberedHead(lines, { family: "trust", glyph: "✱", pattern: /^\s{0,2}✱.*trust the authors/u });
}

/** Positive evidence of a Devin select modal, whether or not a named detector owns this family. */
export function devinModalOnScreen(lines: StyledLine[]): boolean {
  return selectTail(lines) !== null;
}
