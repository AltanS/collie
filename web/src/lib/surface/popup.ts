// The harness's typeahead popups (`idle.volatile.below.popups`), read at a box: the run of rows straight
// under the bottom edge that a rule of the profile names, when the box's text opens that rule's popup (OMP's
// `@` file popup, the `#` issue and pull request popup, the `:` emoji popup). Such a popup belongs to the
// text's last word. It is no dialog, so the modal cues leave its rows out and the Send Protocol leaves them
// out of its row count. It does not take the submit key: the profile's `submitIgnores` says so, and a send
// committed with any other key keeps its refusal (protocol.ts).
//
// A rule with `staleWhenEmpty` also reads the rows left under an EMPTY box, which go with the next key.
//
// Pure: no DOM, no Bun API, no harness name. Every pattern comes from the profile.

import type { PopupRows, PopupRule } from "./profile";

/** A popup read under a box. */
export interface PopupRead {
  /** The name of the rule that read it. */
  readonly name: string;
  /** The first and last row of the popup. */
  readonly first: number;
  readonly last: number;
  /** The row the pointer is on. */
  readonly pointed: number;
  /** The box was empty: the rows are left from a text that is gone. */
  readonly stale: boolean;
  /**
   * The command key submits the text as typed although the popup is open: the pointed entry already is the last
   * name of a text that starts with `/` (a rule with `closedWhenTyped`). Absent otherwise.
   */
  readonly submitsAsTyped?: true;
  /** The pointed entry is the text's last name (a rule with `closedWhenTyped`). Absent otherwise. */
  readonly named?: true;
  /**
   * Over a layout's footer rows ({@link PopupFooter}): how many of the popup's last rows may be footer rows
   * instead, since they have both shapes. Absent when none does.
   */
  readonly loose?: number;
}

/**
 * The rows that stand under a popup, at most `maxRows` of them: an open box's own (`idle.frame.under`), which
 * are always there, or an extension's (`idle.frame.popupFooter`), which are there only with that extension.
 */
export interface PopupFooter {
  readonly pattern: RegExp;
  readonly maxRows: number;
  /** The popup may also stand with none of these rows under it. */
  readonly optional?: true;
}

interface CompiledRule {
  readonly rule: PopupRule;
  readonly text: RegExp;
  readonly rows: RegExp;
}

const compiledRules = new WeakMap<PopupRows, readonly CompiledRule[]>();

function compiled(popups: PopupRows): readonly CompiledRule[] {
  const known = compiledRules.get(popups);
  if (known !== undefined) return known;
  const made = popups.rules.map((rule) => ({ rule, text: new RegExp(rule.text, "u"), rows: new RegExp(rule.rows, "u") }));
  compiledRules.set(popups, made);
  return made;
}

/** Whether the text's last words, joined as one name the box wrapped, open the popup; the words before them keep their space. */
function opensUnwrapped(text: string, opens: RegExp): boolean {
  let name = "";
  const words = text.split(/\s+/u);
  for (let i = words.length - 1; i >= 0; i--) {
    name = words[i]! + name;
    if (opens.test(name)) return true;
  }
  return false;
}

/**
 * The popup under the box whose bottom edge (or open box's last row) is row `bottom`, when `text`, the box's
 * text, opens one of the profile's rules: every row from the bottom edge down to the screen's last non-blank
 * row matches that rule's rows, there are at most `maxRows` of them, and the pointer is on exactly one. Null
 * when a row is anything else, so a dialog drawn under the box is never mistaken for a popup. An empty text
 * opens only the rules that name `staleWhenEmpty`. Null on a profile with no popups.
 *
 * With `footer`, the last rows may be that footer's: the popup ends over the rows that only the footer
 * matches, and `loose` counts the rows over them that have both shapes.
 */
export function popupUnder(texts: readonly string[], bottom: number, text: string, popups: PopupRows | undefined, footer?: PopupFooter): PopupRead | null {
  if (popups === undefined) return null;
  let end = texts.length - 1;
  while (end > bottom && texts[end]!.trim().length === 0) end--;
  const first = bottom + 1;
  // The first row that may be the footer's.
  let tail = end + 1;
  const footerRows = footer?.maxRows ?? 0;
  while (tail > first && end + 1 - tail < footerRows && footer?.pattern.test(texts[tail - 1]!.trimEnd()) === true) tail--;
  // When a layout names its own footer rows under the popup, at least one footer row must be present.
  if (footer !== undefined && footer.optional !== true && tail > end) return null;
  if (end < first || tail - first > popups.maxRows) return null;
  const empty = text.trim().length === 0;
  const trimmed = text.trimEnd();
  const compact = text.replace(/\s+/gu, "");
  for (const { rule, text: opens, rows } of compiled(popups)) {
    if (empty && rule.staleWhenEmpty !== true) continue;
    let pointed = -1;
    let entry: string | undefined;
    let all = true;
    let last = end;
    for (let i = first; i <= end && all; i++) {
      const row = rows.exec(texts[i]!.trimEnd());
      if (row === null) {
        // A row only the footer matches ends the popup; the rows under it are the footer's as well.
        if (i < tail) all = false;
        last = i - 1;
        break;
      } else if (row.groups?.pointer !== undefined) {
        if (pointed >= 0) all = false;
        pointed = i;
        entry = row.groups.entry;
      }
    }
    if (!all || pointed < 0) continue;
    // The pointed entry is the text's last name. White space is ignored only inside a single-column entry
    // (a box wraps a long path mid-name and puts a space in it); a two-column menu row (`foo   bar`) is never
    // a single entry, and `opens` must still match the raw text or its unwrapped end so a slash command never bypasses it.
    const named =
      rule.closedWhenTyped === true &&
      entry !== undefined &&
      !/\s{2,}/u.test(entry) &&
      compact.endsWith(`/${entry.replace(/\s+/gu, "")}`);
    const opened = opens.test(trimmed) || (named && opensUnwrapped(trimmed, opens));
    if (!empty && !opened) continue;
    const loose = last + 1 - Math.max(tail, pointed + 1);
    // A popup that completes the last word lets the command key through once that word already is the pointed
    // entry, in a leading-slash text only; anywhere else the key applies the row and submits nothing.
    const typed = named && text.trimStart().startsWith("/") && !text.includes("\n");
    return {
      name: rule.name,
      first,
      last,
      pointed,
      stale: empty,
      named: named ? true : undefined,
      submitsAsTyped: typed ? true : undefined,
      loose: loose > 0 ? loose : undefined,
    };
  }
  return null;
}
