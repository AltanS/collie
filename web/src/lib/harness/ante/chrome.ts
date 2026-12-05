// Chrome stripping for Ante. Trims Ante's own TUI composer (top rule → statusline) off the TAIL of a
// parsed buffer so Collie's composer/statusline supersede it, and re-surfaces the two things the strip
// would otherwise destroy (the statusline and a stranded draft).
//
// Conservative: the whole shape has to match at the tail or the buffer is returned untouched (same
// reference), exactly as every other adapter's strip. Pure; no pane access, no network.

import { lineText, type StyledLine } from "../../blocks";
import {
  composerBox,
  lastNonBlankIndex,
  statusRowRange,
  type ComposerBox,
} from "./markers";

/** The rows Ante paints below the composer's bottom rule — the model and mode status rows. */
export function extractStatusLines(lines: StyledLine[]): StyledLine[] {
  const box = composerBox(lines);
  if (box === null) return [];
  const texts = lines.map(lineText);
  const tail = lastNonBlankIndex(texts);
  if (tail < 0) return [];
  return statusRowRange(box, tail)
    .filter((i) => lineText(lines[i]!).trim() !== "")
    .map((i) => lines[i]!);
}

/** A user draft stranded on the composer's prompt row, or null (empty box / suggestion). */
export function extractInputDraft(lines: StyledLine[]): string | null {
  return composerBox(lines)?.draft ?? null;
}

/**
 * Whether the composer is on screen — i.e. whether a reply typed now would reach it rather than a
 * modal. Ante REPLACES the composer with an approval prompt or an AskUser card and paints neither a
 * prompt row above a bottom rule, so {@link composerBox} answers null there: this returns false and
 * the reply pre-flight refuses to type into the dialog (the safe side).
 */
export function composerReady(lines: StyledLine[]): boolean {
  return composerBox(lines) !== null;
}

/**
 * Remove the composer chrome from the tail. When nothing matches, the input is returned as-is (same
 * reference), so callers can treat an unchanged result as "no chrome".
 */
export function stripChrome(lines: StyledLine[]): StyledLine[] {
  const box = composerBox(lines);
  if (box === null) return lines;
  let end = box.topRule;
  const texts = lines.map(lineText);
  while (end > 0 && texts[end - 1]!.trim() === "") end--;
  return end === lines.length ? lines : lines.slice(0, end);
}

export type { ComposerBox };
export { composerBox };
