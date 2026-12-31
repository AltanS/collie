// The buddy stands right of the input box, on the box's own rows:
//
//     transcript, never cut           :
//     ────────────────────────────────:   .---.      top rule
//     ❯ draft                         :  ( o o )     prompt row
//     ────────────────────────────────:  /(   )\     bottom rule
//       status line                   :   ^^ ^^
//                                     ^ column
import { lineText, type StyledLine } from "../../blocks";
import { cropLine, cropText } from "../../column-range";
import { displayWidth } from "../../text-width";

/** The columns kept for the buddy, from the box's end to the pane's edge. */
const BUDDY_COLUMNS = 13;
const BOTTOM_RULE = /^(─{8,})[^─]*$/u;
const LABELLED_RULE = /^─.*─$/u;
const SCROLLED_RULE = /^─+ ↑ /u;

interface Box {
  readonly top: number;
  readonly bottom: number;
  /** The display column right of both rules. */
  readonly column: number;
}

function rightOf(text: string, column: number): string {
  return text.slice(cropText(text, column).length).trimEnd();
}

function isRuleTo(text: string, column: number): boolean {
  const left = cropText(text, column);
  return displayWidth(left) === column && LABELLED_RULE.test(left) && !rightOf(text, column).includes("─");
}

/** The lowest prompt box whose rules end in one column. A dialog indents its rows and is no prompt box. */
function promptBox(texts: readonly string[]): Box | null {
  const bottom = texts.findLastIndex((text) => BOTTOM_RULE.test(text));
  if (bottom < 0) return null;
  const column = BOTTOM_RULE.exec(texts[bottom]!)![1]!.length;
  const top = texts.slice(0, bottom).findLastIndex((text) => isRuleTo(text, column));
  if (top < 0 || top === bottom - 1) return null;
  const isPrompt = /^\S/u.test(texts[top + 1]!) || SCROLLED_RULE.test(texts[top]!);
  return isPrompt ? { top, bottom, column } : null;
}

/** Whether a buddy stands beside the box: art after a rule, and nothing wider than a buddy. */
function hasBuddy(texts: readonly string[], { top, bottom, column }: Box): boolean {
  const isAlone = [top, bottom].every((row) => rightOf(texts[row]!, column) === "");
  if (isAlone) return false;
  return texts.slice(top).every((text) => displayWidth(text.trimEnd()) <= column + BUDDY_COLUMNS);
}

/** The rows without the buddy. With no buddy, the very rows that came in. */
export function cutBuddy(lines: StyledLine[]): StyledLine[] {
  const texts = lines.map(lineText);
  const box = promptBox(texts);
  if (box === null || !hasBuddy(texts, box)) return lines;
  return lines.map((line, row) => (row < box.top ? line : cropLine(line, box.column)));
}
