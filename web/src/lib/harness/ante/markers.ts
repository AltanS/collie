// Shared lexing primitives for the Ante adapter (Ante 0.4.2 TUI grammar).
//
// Ante paints its chat inline (no alternate screen on the captured host) with a composer framed by
// two full-width grey rules:
//
//   ────────────────────────────            full-width rule (grey), composer TOP
//     ❯ <suggestion | draft>▎               the prompt row — `▎` is the caret
//   ────────────────────────────            full-width rule (grey), composer BOTTOM
//     <model> · <provider> · <cwd>(⑂ branch)  statusline row 1
//     ⏵⏵ auto mode on (shift+tab to cycle)    statusline row 2 (mode)
//
// The caret is the one structural signal that separates a REAL draft from the rotating suggestion
// Ante paints into an empty composer: Ante draws `▎` immediately before the text while the box is
// empty (before `Explain…`, `Add tests…`, …) and immediately AFTER the text once the operator has
// typed. Colour cannot be used (the palette answers OSC 10/11, so SGR values move between installs);
// position is the fact.
//
// Pure geometry + text predicates only — this module imports nothing from the adapter, so the
// detectors and chrome share it without an import cycle.

import { isBlank, lineText, type StyledLine } from "../../blocks";

/** Trailing pad off. Ante pads every PTY row to full width. */
export function rstrip(s: string): string {
  return s.replace(/\s+$/, "");
}

/** Index of the last non-blank row, or -1 when the buffer holds nothing. */
export function lastNonBlankIndex(texts: string[]): number {
  let i = texts.length - 1;
  while (i >= 0 && isBlank(texts[i]!)) i--;
  return i;
}

// A full-width rule of box-drawing horizontals. Ante's composer rules span the pane (over a hundred
// cells on the capture host); 8 is unreachable by a shorter run while staying far below any plausible
// pane width. The dialog rules use the same glyph, so this matches those too — callers that need the
// composer specifically anchor on position (the pair framing `❯`), never this alone.
const RULE = /^─{8,}$/;

/** True when the row is a full-width horizontal rule. Text is trimmed first: Ante indents its rules
 *  by two columns and pads them with trailing spaces. */
export function isRule(text: string): boolean {
  return RULE.test(text.trim());
}

/** A bare caret glyph — the empty-composer cursor. */
const CARET = "▎";

/** The prompt glyph Ante opens its composer row with. Ante echoes submitted prompts as `▎ ❯ …`, so
 *  the composer proper is the row whose `❯` is NOT preceded by a leading `▎`. */
const PROMPT = "❯";

/**
 * Where the composer's prompt row sits, and what it holds. `start`/`bottomRule` are buffer indices of
 * the two rules framing it; `prompt` is the row carrying `❯`; `draft` is the typed text (null when
 * the box is empty or shows only a suggestion).
 */
export interface ComposerBox {
  topRule: number;
  prompt: number;
  bottomRule: number;
  draft: string | null;
}

/** Split an Ante prompt row into (leading echo?, body-with-caret). */
function readPromptRow(text: string): { echo: boolean; body: string } | null {
  const t = rstrip(text);
  const at = t.indexOf(PROMPT);
  if (at === -1) return null;
  // `▎ ❯ …` is a submitted-prompt echo in the transcript; `  ❯ ▎ …` is the live composer.
  const echo = at > 0 && t.slice(0, at).includes(CARET);
  return { echo, body: t.slice(at + PROMPT.length) };
}

/**
 * Extract the typed draft from a composer prompt row.
 *
 * Two shapes share this row:
 *   `  ❯ ▎ Explain what this project does…`  — empty box, a rotating SUGGESTION after the caret.
 *   `  ❯ hello there▎`                        — the operator's draft, caret AFTER it.
 * The caret's side is the decision: before any text ⇒ suggestion (no draft), after ⇒ draft. The
 * suggestion is never handed back as a draft, or Collie would offer to "take over" placeholder text
 * the operator never typed.
 */
export function draftFromPromptRow(text: string): string | null {
  const read = readPromptRow(text);
  if (read === null || read.echo) return null;
  const body = read.body.replace(/^\s/, ""); // drop the single space Ante puts after ❯
  const caret = body.indexOf(CARET);
  if (caret === -1) {
    // No caret on this row: either the caret wrapped onto a continuation row (a long draft that
    // filled the row) or a torn frame. A non-empty body is the draft head; an empty one is nothing.
    const head = body.trim();
    return head.length > 0 ? head : null;
  }
  const before = body.slice(0, caret).trim();
  if (before.length === 0) return null; // caret leads the text ⇒ suggestion, not a draft
  // The draft is everything up to the caret. A wrapped continuation row carries the rest; the caller
  // joins it (see `composerBox`).
  return before;
}

/**
 * Locate the composer at the tail of `lines`, or null when the buffer does not end on Ante's
 * composer shape.
 *
 * The shape, bottom-up: the last non-blank row is the mode status (`⏵⏵ … mode on …`), above it the
 * model status, above that the bottom RULE, above that the `❯` prompt row (possibly wrapping onto
 * continuation rows), above that the top RULE. Anything else → null, which the browser treats as
 * "no composer" (raw mirror, no send).
 */
export function composerBox(lines: StyledLine[]): ComposerBox | null {
  const texts = lines.map(lineText);
  const tail = lastNonBlankIndex(texts);
  if (tail < 0) return null;

  // Status rows sit BELOW the bottom rule; scan up over them for the rule. Bound the walk so a long
  // transcript with no composer cannot turn this into a full-buffer scan.
  let bottomRule = -1;
  for (let i = tail; i >= 0 && tail - i <= 6; i--) {
    if (isRule(texts[i]!)) {
      bottomRule = i;
      break;
    }
  }
  if (bottomRule === -1) return null;

  // The rows below the bottom rule are the composer's OWN statusline: a model row and the mode row
  // (`⏵⏵ … mode on …`). Requiring the mode row is what keeps a DIALOG's bottom rule (whose rows below
  // are a footer, not a statusline) from being read as a composer — Ante prints `⏵⏵ <mode> mode on`
  // under every live composer and nowhere else.
  let modeRow = false;
  for (let i = bottomRule + 1; i <= tail; i++) {
    if (/⏵⏵/.test(texts[i]!)) modeRow = true;
  }
  if (!modeRow) return null;

  // The prompt row is the nearest `❯` row above the bottom rule; a long draft wraps the tail onto
  // continuation rows between it and the rule, so scan up a bounded window for the `❯` row itself.
  let prompt = -1;
  for (let i = bottomRule - 1; i >= 0 && bottomRule - i <= 40; i--) {
    if (isBlank(texts[i]!)) continue;
    if (readPromptRow(texts[i]!) !== null) {
      prompt = i;
      break;
    }
    // A blank or a plain row means we have left the composer's own rows; stop rather than claim a
    // transcript `❯` far above.
    if (isRule(texts[i]!)) break;
  }
  if (prompt < 0) return null;
  const read = readPromptRow(texts[prompt]!);
  if (read === null || read.echo) return null;

  // The top rule frames the composer. It must be the nearest rule above the prompt row; a draft that
  // wraps pushes the top rule further up, so scan a bounded window for it.
  let topRule = -1;
  for (let i = prompt - 1; i >= 0 && prompt - i <= 40; i--) {
    if (isRule(texts[i]!)) {
      topRule = i;
      break;
    }
  }
  if (topRule === -1) return null;

  // A draft wraps onto continuation rows between the prompt row and the bottom rule. Only append
  // them when the prompt row showed a leading caret-after-text draft; a suggestion has none.
  const head = draftFromPromptRow(texts[prompt]!);
  let draft: string | null = head;
  if (head !== null) {
    const parts = [head];
    for (let j = prompt + 1; j < bottomRule; j++) {
      const cont = rstrip(texts[j]!).replace(CARET, "").trim();
      if (cont.length > 0) parts.push(cont);
    }
    draft = parts.join(" ").trim() || null;
  }

  return { topRule, prompt, bottomRule, draft };
}

/** The rows between the composer's bottom rule and the buffer tail — the statusline (model, mode). */
export function statusRowRange(box: ComposerBox, tail: number): number[] {
  const rows: number[] = [];
  for (let i = box.bottomRule + 1; i <= tail; i++) rows.push(i);
  return rows;
}
