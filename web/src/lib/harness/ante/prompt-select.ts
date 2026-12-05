// The Ante single-choice grammars — an approval prompt, or a single-question AskUser card.
//
// Ante paints BOTH shapes the same way: a full-width rule, the numbered option rows, and a footer,
// with the pointer drawn as a `>` GLYPH on the highlighted row:
//
//   ──────────────────────────────────────────────
//     □ Color                                      (AskUser only: one □ chip per question)
//     Which do you prefer: red or blue?            (the question)
//   ❯ 1. Red                                       (the pointer is `❯`)
//        You prefer red.                           (a dim description row, optional)
//     2. Blue
//        You prefer blue.
//     3. Type something.                           (a free-text row — never answered by a digit)
//                                                   (a blank row before the escape row)
//     4. Chat about this                           (AskUser escape row — aborts the tool call)
//   ──────────────────────────────────────────────
//     Enter to select · ↑/↓ to navigate · Esc to skip    (footer)
//
// The APPROVAL prompt is the same list with a `Do you want to proceed?` question, five options
// ending in `5. No, and tell Ante what to do differently` (a free-text row), and the footer
// `Esc to cancel · Tab to view command`. Its subject (the command being approved) sits ABOVE the
// question, so the block keeps those rows as the raw mirror above the card.
//
// ── THE VERIFIED KEYSTROKE RECIPES (live-probed 2026-12-05 on Ante 0.4.2) ────────────────────────
//
//   approval     — a DIGIT alone answers and dismisses. Probed: `1` ran the command, `4` denied it.
//                  No Enter; a trailing Enter would land in the transcript.
//   AskUser      — a DIGIT alone selects AND submits. Probed: `1` answered "Red" and the tool call
//                  resolved. A single-question card is therefore the same recipe as approval.
//   multi-step   — a DIGIT alone answers the CURRENT question and ADVANCES; the last question's
//                  digit submits. Probed: `1` selected Red and moved to Size, then `1` submitted both.
//
// So every option is `[digit]`, family `permission` (digit-alone), regardless of shape. A trailing
// Enter would be a bug on every one of them.
//
// ── WHAT IS NEVER AN OPTION ─────────────────────────────────────────────────────────────────────
//
// The free-text row (`3. Type something.` on an AskUser; `5. No, and tell Ante…` on an approval) is
// answered by TYPING, not by a digit: a tap on it must focus the field, not send a key that the
// dialog routes into it as text. And `Chat about this` ABORTS the tool call rather than answering,
// so it is modelled as the escape row, never a normal option. Both are lifted into the model and
// neither is a tappable answer here.

import { lineText, type StyledLine } from "../../blocks";
import type { PromptFamily, PromptModel, PromptOption } from "../prompt-model";
import { isRule, lastNonBlankIndex, rstrip } from "./markers";

/** Ante's footers, matched EXACTLY (trimmed). This is the identity guard: every other harness that
 *  paints a numbered approval (`agy`, Gemini, …) prints a differently-worded, lower-case footer
 *  (`esc to cancel … Gemini …`, `↑/↓ Navigate · enter Select · esc Skip`), and the question text
 *  alone (`Do you want to proceed?`) is shared. Requiring Ante's own sentence is what keeps this
 *  grammar off a foreign screen — a mis-file here types a digit into another agent's dialog.
 *
 *  Approval: `Esc to cancel · Tab to view command`
 *  AskUser:  `Enter to select · ↑/↓ to navigate · Esc to skip`
 *  Multi-Q:  `Enter to select · ↑/↓ to navigate · ←/→ to switch questions · Esc to skip` (wizard.ts)
 */
const APPROVAL_FOOTER = /^Esc to cancel · Tab to view command$/;
const ASKUSER_FOOTER = /^Enter to select · ↑\/↓ to navigate · Esc to skip$/;
/** The multi-question footer adds `←/→ to switch questions`. The WIZARD grammar owns those screens
 *  (wizard.ts), so this one declines them outright: two grammars must never claim one dialog. */
const MULTI_HINT = /←\/→ to switch questions/;

/** A numbered option row: `> 1. Label` or `   2. Label`. The pointer glyph is `>` or `❯`. */
const OPTION_ROW = /^([>❯])?\s*(\d+)\.\s+(.+)$/;

/** Labels Ante paints for a row that is NOT a digit-answerable option. */
function optionKind(label: string): "free-text" | "escape" | "answer" {
  if (/^Chat about this$/i.test(label)) return "escape";
  if (/^Type something\b/i.test(label)) return "free-text";
  if (/^No, and tell Ante what to do differently$/i.test(label)) return "free-text";
  return "answer";
}

interface ParsedOption {
  index: number;
  n: number;
  label: string;
  pointer: boolean;
  description?: string;
}

/** The dialog's footer index — the last non-blank row when it is one of Ante's own footers, else
 *  null. Matching the EXACT sentence is the cross-harness guard (see the constants above). */
function footerIndex(texts: string[]): number | null {
  const tail = lastNonBlankIndex(texts);
  if (tail < 0) return null;
  const t = rstrip(texts[tail]!).trim();
  if (APPROVAL_FOOTER.test(t) || ASKUSER_FOOTER.test(t)) return tail;
  return null;
}

/**
 * The top edge of the option block: the nearest full-width rule above the first option, or the first
 * option's window start when the shape has no rule (the APPROVAL prompt has none — its subject rows
 * run straight into `Do you want to proceed?`). A rule is a stronger bound; its absence just widens
 * the window to a fixed lookback.
 */
function topEdgeAbove(texts: string[], firstOption: number): number {
  for (let i = firstOption - 1; i >= 0 && firstOption - i <= 40; i--) {
    if (isRule(texts[i]!)) return i;
  }
  return Math.max(0, firstOption - 40);
}

export interface PromptRegion {
  model: PromptModel;
  /** The first row of the block (the question, or the first option when a subject row intervenes). */
  startLine: number;
}

/**
 * Detect an Ante approval prompt or single-question AskUser card at the buffer tail, or null.
 *
 * Tail-anchored: the footer must be the last non-blank row (or one above it). A dialog scrolled up
 * with real output below it does not match, so its buttons never lift over a live composer.
 */
export function detectPromptSelectRegion(lines: StyledLine[]): PromptRegion | null {
  const texts = lines.map(lineText);
  const footer = footerIndex(texts);
  if (footer === null) return null;
  // A multi-question card is the wizard grammar's; decline it here so only one claims it.
  if (MULTI_HINT.test(rstrip(texts[footer]!))) return null;

  // Every numbered option row between the top rule and the footer. The scan window is bounded by the
  // nearest rule above the footer so a transcript of numbered lines cannot be read as a dialog.
  const rows: ParsedOption[] = [];
  for (let i = 0; i < footer; i++) {
    const m = OPTION_ROW.exec(rstrip(texts[i]!).trim());
    if (m === null) continue;
    rows.push({
      index: i,
      n: Number(m[2]),
      label: m[3]!.trim(),
      pointer: m[1] !== undefined,
    });
  }
  if (rows.length < 2) return null;

  // The options must be a contiguous 1..k run ending at the footer.
  const first = rows[0]!;
  if (first.n !== 1) return null;
  for (let k = 0; k < rows.length; k++) {
    if (rows[k]!.n !== k + 1) return null;
  }
  const last = rows[rows.length - 1]!;

  // The footer must sit close under the last option (one blank row at most, as on every capture).
  if (footer - last.index > 3) return null;

  const top = topEdgeAbove(texts, first.index);
  const family: PromptFamily = "permission"; // digit-alone commit, for both shapes
  const questionAt = questionRow(texts, top, first.index);
  if (questionAt === null) return null;
  const question = rstrip(texts[questionAt]!).trim();
  // The question must be a real question, not a stray line: it ends with `?` on every capture. This
  // is what a bare numbered list in a transcript (a plan, a numbered checklist) fails.
  if (!question.endsWith("?")) return null;

  const options: PromptOption[] = [];
  for (let r = 0; r < rows.length; r++) {
    const row = rows[r]!;
    const kind = optionKind(row.label);
    if (kind !== "answer") continue; // free-text and escape rows are never digit-answered
    const nextIdx = r + 1 < rows.length ? rows[r + 1]!.index : footer;
    const desc: string[] = [];
    for (let i = row.index + 1; i < nextIdx; i++) {
      const t = rstrip(texts[i]!).trim();
      if (t.length === 0 || isRule(t)) continue;
      desc.push(t);
    }
    options.push({
      label: row.label,
      description: desc.length ? desc.join(" ") : undefined,
      keys: [String(row.n)], // VERIFIED: a digit alone commits (see the header)
    });
  }
  if (options.length === 0) return null;

  // Identity: the region from the first option (or the question) through the footer, pointers
  // normalised. Ante's pointer is a glyph on the option itself, so `signature` carries it verbatim
  // and `coreSignature` blanks it — the two comparisons the contract asks for.
  const signature = texts
    .slice(Math.max(0, first.index - 40), footer + 1)
    .join("\n");
  const coreSignature = texts
    .slice(questionAt, footer + 1)
    .map((t) => t.replace(/^(\s*)[>❯]/u, "$1 "))
    .join("\n");

  // The block starts at the question's row, so the card's question is not painted twice. Approval
  // prompts keep their subject (the command) in the raw mirror above, so they start at the question.
  const startLine = questionAt;
  return { model: { question, options, family, signature, coreSignature }, startLine };
}

/**
 * The question row: the last non-blank row above the first option that is neither a chip header
 * (`□ Color   □ Size`), nor a rule. The chip header is AskUser-only and sits above the question.
 */
function questionRow(texts: string[], top: number, firstOption: number): number | null {
  for (let i = firstOption - 1; i > top; i--) {
    const t = rstrip(texts[i]!).trim();
    if (t.length === 0 || isRule(t)) continue;
    if (/^[□☐☑✓]/.test(t) && !t.endsWith("?")) continue; // the stepper chips row
    return i;
  }
  return null;
}

export function detectPromptSelect(lines: StyledLine[]): PromptModel | null {
  return detectPromptSelectRegion(lines)?.model ?? null;
}
