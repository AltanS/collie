// Codex 0.174 and 0.179 draw a pair of rules around the prompt. That layout uses the Surface
// profile's frame and modal cues. The older layout has a bare prompt and a status row below it.
// The older tail walk is described below. Pure; no pane access.
//
// THE COMPOSER IS FOUND BY ITS OWN MARKS, NOT BY COUNTING THE ROWS BETWEEN THEM (the rule ADR 0048
// set for Claude's box, applied here). The two marks are the status row as the last non-blank row
// (or straight above the one key-hint row Codex 0.157.0 draws under it, `isHintRow`), and the LOWEST
// column-0 `› ` row above it. A status row at the tail already proves a live composer, because
// every dialog replaces it. A submitted message echoes into the transcript with
// the same `› ` prefix, but an echo always sits ABOVE the live prompt, so the lowest one is the
// prompt. The walk used to refuse on the first blank or non-continuation row between the marks, and
// Astra's starfield (issue #245) paints exactly such rows: a refused composer refuses every send
// from the phone. Now a blank row, an indented row and a sparkle row all pass. One row refuses: a
// row with text at column 0 (or a second status row). Codex's own output (`• Ran …`, a rule) starts
// at column 0 and a draft or sparkle row never does, so this is what keeps the walk from reaching
// an echo if the live prompt row is ever missing. MAX_DRAFT_ROWS is a defence bound on how far the
// walk reaches, not the thing that decides whether the composer exists.

import { sliceStyledLine, trimTrailingBlank, type StyledLine } from "../../blocks";
import { readCuesFor } from "../../surface/cues";
import { coveredFrame, findInputFrame, frameEdge, otherScreenUnder, readIsUnstyled, type Frame, type FrameRow } from "../../surface/frame";
import { requireProfile } from "../../surface/profile";
import {
  isBlank,
  isHintRow,
  isStatusRow,
  lastNonBlankIndex,
  lineText,
  isSparkle,
  PLACEHOLDER,
  PROMPT_HEAD_LENGTH,
  promptText,
  rstrip,
  withoutSparkles,
} from "./markers";

export interface ComposerBox {
  /** First row of the composer band, including its top rule or starfield when present. */
  top: number;
  /** The `› ` prompt row. */
  promptRow: number;
  /** The status row under it: the last non-blank row of the frame, or the row above 0.157.0's
   *  key-hint row. On a status row that wrapped, its first row. */
  statusRow: number;
  /** The last row the status row wrapped onto on a narrow pane (#838, {@link wrappedStatus}). Absent
   *  on a status row of one row. */
  statusLast?: number;
  /** The shared frame for the layout that puts its status below the lower rule. */
  framed?: Frame;
}

/** The Codex profile's idle block: the frame module reads the same screen with it. */
const CODEX_IDLE = requireProfile("codex").idle;
const RULE_FRAME = CODEX_IDLE.frameAlternates?.find((frame) => frame.ruledHint !== undefined);
const RULE_HINT = RULE_FRAME?.ruledHint === undefined ? null : new RegExp(RULE_FRAME.ruledHint, "du");
const RULE_IDLE = RULE_FRAME === undefined ? null : { ...CODEX_IDLE, frame: RULE_FRAME, frameAlternates: undefined };

/** Read the ruled box even when a popup or history search owns the keys. */
export function ruledComposerFrame(rows: readonly FrameRow[]): Frame | null {
  return RULE_IDLE === null ? null : findInputFrame(rows, RULE_IDLE);
}

/**
 * The first row of the status row that ends at `last`, when it wrapped there on a narrow pane (#838), or
 * `last` itself. Codex wraps its status row onto two rows on a narrow pane, and both rows are status rows.
 * The walk below would take the upper one for a second status row and leave the frame. The frame module
 * decides the wrap from the profile's `idle.frame.bottomWraps`, so this reader and the Surface agree on it:
 * the rows it names under the box's edge (`Frame.bottomWrap`) must end at `last`.
 */
function wrappedStatus(lines: StyledLine[], last: number): number {
  const wrap = findInputFrame(lines, CODEX_IDLE)?.bottomWrap;
  return wrap !== undefined && wrap.last === last ? wrap.first - 1 : last;
}

// A draft wraps onto indented continuation rows between the prompt row and the status row.
// Captured drafts show one; the bound is slack for longer phone-typed messages. 8 stranded a
// wrap (locateComposer returned null and the app reported a dialog). Same 100 as omp/Grok/
// Claude. A defence bound (see the header): a prompt row further up than this is not searched for,
// and locateComposer fails closed.
const MAX_DRAFT_ROWS = 100;

// A continuation row is the composer's TWO-SPACE GUTTER followed by the draft's own text — and
// that text may ITSELF begin with spaces. Type two spaces mid-sentence, or let a soft wrap land
// inside a run of them, and Codex paints a four-space-indented row that is a perfectly healthy
// continuation. The old `/^ {2}\S/` demanded a non-space at column 2, read that row as foreign,
// and made `locateComposer` return null — which refused EVERY send in the pane with "the input
// box isn't on screen — a menu or dialog is probably up" for as long as the draft sat there. That
// is a DEADLOCK, not a transient: the refusal is itself what keeps the draft from being sent, so
// the pane never recovers on its own. Only the gutter is asserted here, because only the gutter is
// the renderer's; what the walk actually bounds the run with is the blank row above it (`isBlank`,
// checked first in the same test), and Codex separates every section of a screen with one. A `› `
// or `• ` row still starts at column 0, so neither can pass as a continuation.
const CONTINUATION = /^ {2}\s*\S/;

/** The exact placeholder text is still a valid thing an operator might deliberately type. Codex
 * distinguishes its empty hint by painting the whole body dim, so extraction should use that
 * renderer evidence too instead of discarding an ordinary non-dim draft with those words. On a read
 * with no styling anywhere (`plain`, herdr-core) there is no dim to read, and the words alone are the
 * empty box, the same trade the Codex profile makes (profiles/codex.json, idle.placeholders). */
function isEmptyPlaceholder(line: StyledLine, plain: boolean): boolean {
  const text = rstrip(lineText(line));
  if (promptText(text) !== PLACEHOLDER) return false;
  if (plain) return true;

  const bodyStart = PROMPT_HEAD_LENGTH;
  const bodyEnd = bodyStart + PLACEHOLDER.length;
  let offset = 0;
  let sawBody = false;
  for (const segment of line.segments) {
    const next = offset + segment.text.length;
    if (Math.max(offset, bodyStart) < Math.min(next, bodyEnd)) {
      sawBody = true;
      if (segment.dim !== true) return false;
    }
    offset = next;
    if (offset >= bodyEnd) break;
  }
  return sawBody;
}

// A dialog's pointed option row (`› 1. Trust and continue`, `› 1. Yes, proceed (y)`) has the prompt's
// own glyph at column 0. On a styled read the dialog's bold footer keeps it from ever reaching the walk
// below; on a read with no styling the footer is plain text too, so the row itself is refused, as the
// Codex profile's prompt pattern refuses it on every read (profiles/codex.json, idle.frame.prompt).
const POINTED_OPTION = /^\d{1,2}\. /u;

/** The composer at the buffer tail, or null (a dialog owns the screen, or the frame is torn). */
export function locateComposer(lines: StyledLine[]): ComposerBox | null {
  if (RULE_IDLE !== null) {
    const framed = ruledComposerFrame(lines);
    if (framed !== null) {
      if (coveredFrame(lines, framed, RULE_IDLE) || otherScreenUnder(lines, framed, RULE_IDLE)) return null;
      if (readCuesFor(lines, framed, RULE_IDLE).strength !== "none") return null;
      const footer = framed.volatile.footer;
      return { top: framed.top, promptRow: framed.interior.prompt, framed, statusRow: framed.bottom + 1, statusLast: footer?.last ?? framed.bottom };
    }
  }

  const clean = lines.map(withoutSparkles);
  const texts = clean.map((l) => rstrip(lineText(l)));
  // A read with no styling anywhere (herdr-core): the status and hint rows are read by their text.
  const plain = readIsUnstyled(lines);
  const statusLast = locateStatusRow(texts, clean, plain);
  if (statusLast < 0) return null;
  // A status row that wrapped: every row of it is a status row by this reader's own test too. The frame
  // module is asked only when the row over the last one is a status row as well.
  const above = statusLast - 1;
  const statusRow = above >= 0 && isStatusRow(texts[above]!, clean[above], plain) ? wrappedStatus(lines, statusLast) : statusLast;
  for (let i = statusRow; i < statusLast; i++) if (!isStatusRow(texts[i]!, clean[i], plain)) return null;

  for (let i = statusRow - 1; i >= 0 && statusRow - 1 - i <= MAX_DRAFT_ROWS; i--) {
    const t = texts[i]!;
    const body = promptText(t);
    if (body !== null) {
      if (plain && POINTED_OPTION.test(body)) return null;
      // A bare transcript rule may touch a legacy prompt. When it does, the old gap above the
      // status and the unpainted rule distinguish it from a torn box on a styled read.
      if (RULE_IDLE !== null && i > 0 && frameEdge(texts[i - 1]!, RULE_IDLE) === "bottom" &&
          (plain || !readIsUnstyled([lines[i - 1]!]) || !isBlank(texts[statusRow - 1]!))) return null;
      const box = { top: bandTop(lines, texts, i), promptRow: i, statusRow };
      return statusRow === statusLast ? box : { ...box, statusLast };
    }
    // Transcript at column 0, or a second status row: the walk has left this frame.
    if (/^\S/.test(t) || isStatusRow(t, clean[i], plain)) return null;
  }
  return null;
}

/** The status row: the last non-blank row, or the row straight above it when that last row is the
 *  0.157.0 key-hint row (`isHintRow`). No blank row may sit between the two. -1 when neither. */
function locateStatusRow(texts: string[], clean: StyledLine[], plain: boolean): number {
  const last = lastNonBlankIndex(texts);
  if (last < 0) return -1;
  if (isStatusRow(texts[last]!, clean[last], plain)) return last;
  const above = last - 1;
  if (above < 0 || !isHintRow(texts[last]!, clean[last], plain)) return -1;
  return isStatusRow(texts[above]!, clean[above], plain) ? above : -1;
}

/** The starfield rows directly above the prompt belong to the composer band, and leave the mirror
 *  with it. Only a row that holds sparkles and nothing else: such a row is never transcript. */
function bandTop(lines: StyledLine[], texts: string[], promptRow: number): number {
  let top = promptRow;
  while (
    top > 0 &&
    promptRow - top < MAX_DRAFT_ROWS &&
    isBlank(texts[top - 1]!) &&
    lines[top - 1]!.segments.some(isSparkle)
  ) {
    top--;
  }
  return top;
}

/**
 * Return `lines` with the composer (its band through the status row) removed from the tail.
 * Unchanged input is the SAME REFERENCE, so callers can treat `result === lines` as "no chrome".
 */
export function stripChrome(lines: StyledLine[]): StyledLine[] {
  const box = locateComposer(lines);
  if (box === null) return lines;
  // Shared mirror padding owns the gap above the status strip, as in Claude.
  return trimTrailingBlank(lines.slice(0, box.top));
}

/** The status row, styled, for the strip above the phone composer: each of its rows when it wrapped. Empty when no composer. */
export function extractStatusLines(lines: StyledLine[]): StyledLine[] {
  const box = locateComposer(lines);
  if (box === null) return [];
  const status: StyledLine[] = [];
  for (const line of lines.slice(box.statusRow, (box.statusLast ?? box.statusRow) + 1)) {
    const hint = box.framed === undefined || RULE_HINT === null ? null : RULE_HINT.exec(rstrip(lineText(line)));
    if (hint === null) {
      status.push(withoutSparkles(line));
      continue;
    }
    const right = hint.indices?.groups?.status;
    if (right !== undefined) status.push(withoutSparkles(sliceStyledLine(line, ...right)));
  }
  return status;
}

/**
 * The user's draft stranded in the composer: the `› ` row's text plus wrapped continuation
 * rows, joined with single spaces (Codex word-wraps — verified against the typed original on
 * the draft-wrapped capture). The placeholder is not a draft. Null = no composer / empty.
 * Sparkles are painted over first, and a blank row between the prompt and the status row is skipped.
 *
 * Load-bearing: registering this adapter switches Codex panes from one-shot send to
 * type-then-verify, and THIS is the verify half.
 */
export function extractInputDraft(lines: StyledLine[]): string | null {
  const box = locateComposer(lines);
  if (box === null || box.framed?.emptyOnly === true) return null;
  const clean = lines.map(withoutSparkles);
  const texts = clean.map((l) => rstrip(lineText(l)));
  const first = promptText(texts[box.promptRow]!) ?? "";
  const parts = [first.trim()];
  for (let i = box.promptRow + 1; i < box.statusRow; i++) {
    if (CONTINUATION.test(texts[i]!)) parts.push(texts[i]!.trim());
  }
  const draft = parts.filter((p) => p !== "").join(" ");
  if (draft === "" || (draft === PLACEHOLDER && isEmptyPlaceholder(clean[box.promptRow]!, readIsUnstyled(lines)))) {
    return null;
  }
  return draft;
}

/** Typing needs a complete composer whose keyboard is free of dialogs. */
export function composerReady(lines: StyledLine[]): boolean {
  return locateComposer(lines) !== null;
}

/** The literal on-screen prompt/draft run a destructive write is bound to. Ending at the last draft
 * continuation keeps a wrapped message inside the bridge's bounded tail window; naming only the
 * first `›` row would permanently 409 once six or more non-blank wrap rows sat beneath it.
 * Null while the starfield is on those rows: the bridge compares the rows literally, and a
 * starfield repaints between the phone's read and the bridge's, so a bound sweep could never pass.
 * Null leaves the sweep unbound, which is the documented fallback (HarnessAdapter.composerPrompt). */
export function composerPrompt(lines: StyledLine[]): string | null {
  const box = locateComposer(lines);
  if (box === null) return null;
  let end = box.framed?.bottom ?? box.statusRow;
  for (let i = box.promptRow; i < end; i++) {
    if (lines[i]!.segments.some(isSparkle)) return null;
  }
  while (end > box.promptRow + 1 && isBlank(lineText(lines[end - 1]!))) end--;
  return lines
    .slice(box.promptRow, end)
    .map((line) => rstrip(lineText(line)))
    .join("\n");
}
