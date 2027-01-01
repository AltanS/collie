// The Devin composer frame, captured on Devin CLI 3000.18.13 at 120 columns:
//
//   ─{120}                                                   top rule
//   ❭ Ask Devin to build features, fix bugs, or work on your code
//   ─{120}                                                   bottom rule
//   SWE-2.1 Max                         ctrl+v to paste image   status row
//
// While a turn runs the top rule can carry a centred label (`── Request to run … ─`) and the prompt's
// placeholder changes to `Guide Devin while it works`; spinner rows stay ABOVE the top rule and are
// transcript, not chrome. herdr-core strips every style, so shape carries the read and colour is only
// a corroborating check where it exists.

import { lineText, type StyledLine } from "../../blocks";

const RULE = /^─{8,}$/u;
const LABELLED_RULE = /^─{2,} .+ ─+$/u;
const PROMPT_ROW = /^❭(?: (.*))?$/u;
const PLACEHOLDERS = new Set([
  "Ask Devin to build features, fix bugs, or work on your code",
  "Guide Devin while it works",
]);
const PLACEHOLDER_GREY = "rgb(128,128,128)";
const MAX_STATUS_ROWS = 1;
const MAX_EDITOR_ROWS = 10;
/** Rows that can never be Devin status text: rules, select rows, box edges and footer arrows. */
const NOT_STATUS = /^[─━┃│║▌▐╭╮╰╯┌┐└┘↑↓←→]/u;

export interface DevinComposer {
  /** The composer's top rule. */
  readonly top: number;
  /** The composer's bottom rule. */
  readonly bottom: number;
  /** Exclusive end of the status rows; only blank padding follows. */
  readonly end: number;
}

function text(line: StyledLine): string {
  return lineText(line).trimEnd();
}

function isRule(value: string): boolean {
  return RULE.test(value) || LABELLED_RULE.test(value);
}

function ruleColor(line: StyledLine): string | undefined {
  return line.segments.find((segment) => segment.text.includes("─"))?.fg;
}

function statusLike(line: StyledLine): boolean {
  const value = text(line);
  return value !== "" && !NOT_STATUS.test(value) && !isRule(value);
}

/**
 * The composer frame at the tail, or null. The read is intentionally narrow: at most one status
 * row, the captured `SWE-` model row; a bottom rule; a same-width top rule within ten
 * rows; and every non-blank row inside the frame opening with `❭`. Unknown taller or redrawn editors
 * fail closed rather than being stripped out of the mirror.
 */
export function locateComposer(lines: StyledLine[]): DevinComposer | null {
  let end = lines.length;
  while (end > 0 && text(lines[end - 1]!) === "") end--;
  if (end === 0) return null;

  let statusStart = end;
  while (
    statusStart > 0 &&
    end - statusStart < MAX_STATUS_ROWS &&
    statusLike(lines[statusStart - 1]!)
  ) {
    statusStart--;
  }
  if (statusStart === end || statusStart === 0) return null;
  if (!text(lines[statusStart]!).startsWith("SWE-")) return null;

  const bottom = statusStart - 1;
  const bottomText = text(lines[bottom]!);
  if (!isRule(bottomText)) return null;
  const width = bottomText.length;

  let top = -1;
  for (let row = bottom - 1; row >= 0 && bottom - row <= MAX_EDITOR_ROWS; row--) {
    const value = text(lines[row]!);
    if (value.length === width && isRule(value)) {
      top = row;
      break;
    }
  }
  if (top < 0 || bottom - top < 2) return null;

  // Colour only corroborates shape: the ANSI capture paints both rules rgb(72,72,72), while a
  // herdr-core read carries no foreground at all.
  const [topColour, bottomColour] = [ruleColor(lines[top]!), ruleColor(lines[bottom]!)];
  if (topColour !== undefined && bottomColour !== undefined && topColour !== bottomColour) return null;

  const interior = lines.slice(top + 1, bottom);
  if (interior.some((row) => text(row) !== "" && !PROMPT_ROW.test(text(row)))) return null;
  return { top, bottom, end };
}

/** Whether any segment carries real terminal paint. `muted` is parser-derived even in plain reads, so it does not count. */
function painted(lines: readonly StyledLine[]): boolean {
  return lines.some((line) =>
    line.segments.some(
      (segment) =>
        segment.fg !== undefined ||
        segment.bg !== undefined ||
        segment.bold === true ||
        segment.dim === true ||
        segment.inverse === true ||
        Object.keys(segment.style).length > 0,
    ),
  );
}

/** Whether every character of the placeholder text carries the captured ghost grey, even split across segments. */
function placeholderGhost(rows: readonly StyledLine[]): boolean {
  return rows.some((row) => {
    const rowText = lineText(row);
    return [...PLACEHOLDERS].some((placeholder) => {
      const at = rowText.indexOf(placeholder);
      if (at < 0) return false;
      const covered = Array.from({ length: placeholder.length }, () => false);
      let offset = 0;
      for (const segment of row.segments) {
        const start = offset;
        const end = start + segment.text.length;
        if (segment.fg === PLACEHOLDER_GREY) {
          for (let index = Math.max(at, start); index < Math.min(at + placeholder.length, end); index++) covered[index - at] = true;
        }
        offset = end;
      }
      return covered.every(Boolean);
    });
  });
}

/**
 * The draft in the frame, or null when the box is empty or holds a placeholder. ANSI captures
 * distinguish the grey ghost from typed text; a plain herdr-core capture cannot, so there the exact
 * placeholder strings fall back to null even if someone types them verbatim.
 */
export function composerDraft(lines: StyledLine[]): string | null {
  const composer = locateComposer(lines);
  if (composer === null) return null;
  const rows = lines.slice(composer.top + 1, composer.bottom);
  const parts: string[] = [];
  for (const row of rows) {
    const match = PROMPT_ROW.exec(text(row));
    if (match !== null) parts.push((match[1] ?? "").trimEnd());
  }
  const draft = parts.join("\n").trimEnd();
  if (draft === "") return null;
  if (PLACEHOLDERS.has(draft)) {
    if (placeholderGhost(rows)) return null;
    return painted(lines) ? draft : null;
  }
  return draft;
}

/** The status row(s) under the bottom rule, verbatim and styled. */
export function composerStatusLines(lines: StyledLine[]): StyledLine[] {
  const composer = locateComposer(lines);
  return composer === null ? [] : lines.slice(composer.bottom + 1, composer.end);
}
