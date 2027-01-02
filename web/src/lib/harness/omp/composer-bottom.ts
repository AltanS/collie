// The composer omp draws UNDER its Ask form (ask-form.ts) and its divided approval (approval.ts), read
// from the tail of the screen up. Neither dialog replaces the composer, so what stands under its border is
// whatever `composer.shape` draws. One reader for both, so a shape is learned once.
//
// `band`, omp's default, is not read here: its two rows carry evidence each dialog checks for itself (the
// status band, the working row beside it). The other seven shapes of omp 19.9.0
// (`ui/styles/composer/shapes.ts`), and an extension's own, with S the status row:
//
//   box         ╭── … ──╮  /  ╰─ … ─╯              no S: the top border holds it
//   claude      ── title ─  /  ❯ …  /  ────  /  S
//   pi          ────  /  ' ' …  /  ────  /  S      no prompt glyph
//   rule        ── title ─  /  ❯ …  /  blank  /  S
//   borderless  ❯ …  /  S
//   field       ▐ … ▌  /  blank  /  S
//   rail        ▎ …  /  blank  /  S
//   extension   ────  /  ❯ …  /  ────  /  one to MAX_FOOTER_ROWS rows, their parts split by ` │ `
//
// FAIL CLOSED. The status row must be omp's own, styled (`isStatusRow`), or every row under the bottom rule an
// extension's (`isExtensionRow`, never a shell prompt); a shape's rows must stand complete, with nothing
// else between them. Anything else is null, and the dialog over it is then not at the tail.

import type { StyledLine } from "../../blocks";
import { tailLinesFor } from "../../tail-lines";
import { isBlank, isStatusRow, lineText, rstrip } from "./markers";

/** How many rows an extension may add under the input box. Small on purpose: a box left behind by an
 *  exited omp, with a shell's rows under it, must not read as a live dialog. */
export const MAX_FOOTER_ROWS = 4;
/** The one shape of such a row that is known: a status line, its parts split by ` │ `, opening with no
 *  box-drawing character. */
const EXTENSION_ROW = /^\s*[^\s\u2500-\u257F].* │ /u;
/** A shell prompt's mark. A row holding one is the shell under a box omp left behind, not a status row. */
const SHELL_MARK = /[$❯➜](?:\s|$)|(?:^|\s)[%#](?:\s|$)/u;

/** A row an extension adds under omp's input box. */
export function isExtensionRow(text: string): boolean {
  return EXTENSION_ROW.test(text) && !SHELL_MARK.test(text);
}

/** The row over the rows an extension adds at the end of `texts`, their last at `last`: at most
 *  MAX_FOOTER_ROWS of them. `last` itself when there is none. */
export function overExtensionRows(texts: readonly string[], last: number): number {
  let row = last;
  while (row > 0 && last - row < MAX_FOOTER_ROWS && isExtensionRow(texts[row]!)) row--;
  return row;
}

/** The row over what may stand under the box of an editor that took the composer's place, the screen's last
 *  row at `last`: omp's own status row, which every shape but `band` keeps, with a blank row over it or none;
 *  or an extension's rows. */
export function overFooter(lines: StyledLine[], texts: readonly string[], last: number): number {
  if (last < 1 || !isStatusRow(lines[last]!)) return overExtensionRows(texts, last);
  return isBlank(texts[last - 1]!) ? last - 2 : last - 1;
}

/** The tail window a dialog declares when its box ends at row `end`, over the working row and the composer
 *  (lib/tail-lines.ts): a rule shape with an extension's rows under it is taller than the bridge's six. */
export function tailUnder(lines: StyledLine[], end: number): { bindTail?: number } {
  const tail = tailLinesFor(lines.slice(end + 1).filter((l) => !isBlank(lineText(l))).length);
  return tail === undefined || tail === null ? {} : { bindTail: tail };
}

const RULE = /^─{8,}$/;
/** A rule that may hold a title or status chip. */
const TITLED_RULE = /^─{8,}(?: .*)?$/;
const PROMPT = /^❯(?: |$)/;
const GUTTER = /^(?: {2}|$)/;
const MAX_DRAFT_ROWS = 100;

export interface ComposerBottom {
  /** The composer's first row: a dialog's rows end above it. */
  top: number;
  /** Nothing is typed in it. */
  empty: boolean;
}

/** The composer at the tail of `lines` in any shape but `band`, or null. */
export function readComposerBottom(lines: StyledLine[]): ComposerBottom | null {
  const texts = lines.map((l) => rstrip(lineText(l)));
  let last = texts.length - 1;
  while (last >= 0 && isBlank(texts[last]!)) last--;
  if (last < 1) return null;
  if (/^╰─(?: .*)? ─╯$/.test(texts[last]!)) {
    const top = above(texts, last - 1, (t) => /^│.*│$/.test(t));
    return /^╭─.*╮$/.test(texts[top] ?? "") ? { top, empty: top === last - 1 && /^╰─\s*─╯$/.test(texts[last]!) } : null;
  }

  if (isStatusRow(lines[last]!)) {
    const row = last - 1;
    if (RULE.test(texts[row]!)) return readRuled(texts, row, true);
    if (!isBlank(texts[row]!)) return readPrompt(texts, row, false);
    for (const bar of [/^▐.*▌$/, /^▎/]) {
      const first = above(texts, row - 1, (t) => bar.test(t)) + 1;
      if (first < row) return { top: first, empty: first === row - 1 && /^[▐▎]\s*▌?$/.test(texts[first]!) };
    }
    return readPrompt(texts, row - 1, true);
  }

  const bottom = overExtensionRows(texts, last);
  return bottom < last && RULE.test(texts[bottom]!) ? readRuled(texts, bottom, false) : null;
}

/** The row above the run of rows up from `from` that pass `test`, a draft's height at most. */
function above(texts: string[], from: number, test: (text: string) => boolean): number {
  let row = from;
  while (row >= 0 && from - row < MAX_DRAFT_ROWS && test(texts[row]!)) row--;
  return row;
}

/** `❯ …` and its continuation rows, the last of them at `from`, under a rule when the shape has one. */
function readPrompt(texts: string[], from: number, ruled: boolean): ComposerBottom | null {
  const prompt = above(texts, from, (t) => GUTTER.test(t));
  if (!PROMPT.test(texts[prompt] ?? "")) return null;
  const top = ruled ? prompt - 1 : prompt;
  if (ruled && !TITLED_RULE.test(texts[top] ?? "")) return null;
  return { top, empty: prompt === from && texts[prompt] === "❯" };
}

/** The rows over a bottom rule: `❯ …` under a rule, or `pi`'s, which have no glyph. */
function readRuled(texts: string[], rule: number, pi: boolean): ComposerBottom | null {
  const glyph = readPrompt(texts, rule - 1, true);
  if (glyph !== null || !pi) return glyph;
  const top = above(texts, rule - 1, (t) => /^(?: |$)/.test(t));
  if (top === rule - 1 || !TITLED_RULE.test(texts[top] ?? "")) return null;
  return { top, empty: top === rule - 2 && texts[rule - 1] === "" };
}
