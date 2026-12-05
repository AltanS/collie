// The Ante WIZARD grammar — a MULTI-QUESTION AskUser card.
//
// When an AskUser call asks more than one question, Ante paints a stepper header and one question at
// a time, and a digit answers the CURRENT question and ADVANCES to the next. The last question's
// digit submits the whole set. Live-probed on Ante 0.4.2 (2026-12-05):
//
//   ──────────────────────────────────────────────
//     □ Color    □ Size               stepper chips: ☐/□/✓ + label, one filled = current
//     What is your favorite color?    (the current question)
//   ❯ 1. Red
//        You prefer red.
//     2. Blue
//        You prefer blue.
//     3. Type something.
//
//     4. Chat about this              (escape row)
//   ──────────────────────────────────────────────
//     Enter to select · ↑/↓ to navigate · ←/→ to switch questions · Esc to skip
//
// `1` selected Red and moved to Size (probed); `1` on Size submitted both answers (probed). So the
// per-question recipe is the digit ALONE, matching the wizard model's own contract ("a wizard digit
// instant-selects and advances"). There is NO review/submit step on Ante: the last answer IS the
// submit, so this grammar only ever emits the `question` phase.
//
// The `←/→ to switch questions` hint is what distinguishes a multi-question card from the single
// one; the single-question grammar (prompt-select.ts) refuses the shapes that carry it, so the two
// never both claim a screen.

import { lineText, type StyledLine } from "../../blocks";
import type { WizardModel, WizardOption, WizardStepChip } from "../wizard-model";
import { isRule, lastNonBlankIndex, rstrip } from "./markers";

const FOOTER = /^Enter to select · ↑\/↓ to navigate · ←\/→ to switch questions · Esc to skip$/;
const OPTION_ROW = /^([>❯])?\s*(\d+)\.\s+(.+)$/;

/** One stepper chip: `□ Color`, `✓ Color`, `☑ Size`. The filled marks are the answered ones. */
const CHIP_MARK = /[□☐☑✓✔]/g;

function chipsFromRow(text: string): WizardStepChip[] | null {
  const marks = text.match(CHIP_MARK);
  if (marks === null || marks.length < 2) return null;
  // Split the row on the chip marks; each chip is the mark plus the label after it.
  const chips: WizardStepChip[] = [];
  const re = /([□☐☑✓✔])\s*([^□☐☑✓✔]+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const mark = m[1]!;
    const label = m[2]!.trim();
    if (label.length === 0) continue;
    chips.push({
      label,
      answered: mark === "✓" || mark === "✔" || mark === "☑",
      current: false, // set below from the question, not from a glyph (Ante marks the chip by colour)
    });
  }
  return chips.length >= 2 ? chips : null;
}

/** The stepper row: a row between the top rule and the question that holds >= 2 chips. */
function findChips(texts: string[], top: number, question: number): { row: number; chips: WizardStepChip[] } | null {
  for (let i = question - 1; i > top; i--) {
    const t = rstrip(texts[i]!).trim();
    if (t.length === 0) continue;
    const chips = chipsFromRow(t);
    if (chips !== null) return { row: i, chips };
  }
  return null;
}

function optionKind(label: string): "free-text" | "escape" | "answer" {
  if (/^Chat about this$/i.test(label)) return "escape";
  if (/^Type something\b/i.test(label)) return "free-text";
  return "answer";
}

export interface WizardRegion {
  model: WizardModel;
  startLine: number;
}

/**
 * Detect a MULTI-question Ante AskUser card, or null. Refuses anything the single-question grammar
 * would take (its shapes have no `←/→ to switch questions` hint), so the two grammars are disjoint.
 */
export function detectWizardRegion(lines: StyledLine[]): WizardRegion | null {
  const texts = lines.map(lineText);
  const tail = lastNonBlankIndex(texts);
  if (tail < 0) return null;
  const footerText = rstrip(texts[tail]!).trim();
  if (!FOOTER.test(footerText)) return null;

  // Find the numbered option rows between the top rule and the footer.
  const rows: { index: number; n: number; label: string; pointer: boolean }[] = [];
  for (let i = 0; i < tail; i++) {
    const m = OPTION_ROW.exec(rstrip(texts[i]!).trim());
    if (m === null) continue;
    rows.push({ index: i, n: Number(m[2]), label: m[3]!.trim(), pointer: m[1] !== undefined });
  }
  if (rows.length < 2) return null;
  // Contiguous 1..k.
  for (let k = 0; k < rows.length; k++) if (rows[k]!.n !== k + 1) return null;
  if (rows[0]!.n !== 1) return null;

  const first = rows[0]!;
  // The top edge is the nearest rule above the first option; the multi-question card always paints
  // one (its chip header sits between the top rule and the question), so a missing rule declines.
  let top = -1;
  for (let i = first.index - 1; i >= 0 && first.index - i <= 40; i--) {
    if (isRule(texts[i]!)) {
      top = i;
      break;
    }
  }
  if (top === -1) return null;

  // The question is the last non-blank, non-rule, non-option row above the first option (skipping
  // the chips row, which `findChips` locates explicitly).
  let questionAt = -1;
  for (let i = first.index - 1; i > top; i--) {
    const t = rstrip(texts[i]!).trim();
    if (t.length === 0 || isRule(t)) continue;
    if (chipsFromRow(t) !== null) continue;
    questionAt = i;
    break;
  }
  if (questionAt === -1) return null;
  const question = rstrip(texts[questionAt]!).trim();
  const found = findChips(texts, top, questionAt);
  if (found === null) return null;

  // The chip matching the question text is the CURRENT step (Ante marks it by colour, so we match on
  // the label the question echoes). Remaining unanswered chips are already flagged by their glyph.
  const chips = found.chips.map((c) => ({
    ...c,
    current: question.toLowerCase().includes(c.label.toLowerCase()),
  }));

  const options: WizardOption[] = [];
  for (let r = 0; r < rows.length; r++) {
    const row = rows[r]!;
    if (optionKind(row.label) !== "answer") continue;
    const nextIdx = r + 1 < rows.length ? rows[r + 1]!.index : tail;
    const desc: string[] = [];
    for (let i = row.index + 1; i < nextIdx; i++) {
      const t = rstrip(texts[i]!).trim();
      if (t.length === 0 || isRule(t)) continue;
      desc.push(t);
    }
    options.push({
      label: row.label,
      description: desc.length ? desc.join(" ") : undefined,
      keys: [String(row.n)], // VERIFIED: digit alone answers + advances (see the header)
      chosen: false, // Ante draws no per-option revisit glyph in the captures
      escape: false,
    });
  }
  if (options.length === 0) return null;

  const signature = texts.slice(Math.max(0, found.row - 40), tail + 1).join("\n");
  return {
    model: { phase: "question", steps: chips, question, options, signature },
    startLine: found.row,
  };
}
