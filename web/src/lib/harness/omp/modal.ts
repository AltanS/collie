// Positive evidence that one of omp's MODALS is on screen, and the shared reader of the key-hint list
// those modals print as their footer (.adr/0076).
//
// Why this exists. The unread-dialog card (.adr/0053) paints one button, the adapter's declared
// `cancelKey`, over a screen no grammar read, and it gates that on `composerReady` answering a
// definite `false`. omp could not use it for as long as `composerReady` was the only gate: omp's
// composer scanner has a total, permanent false-negative mode (one ZWJ emoji in a statusline template
// and `locateComposer` returns null on EVERY frame, omp/chrome.ts), so on such a pane `composerReady`
// is false forever and a card gated on it would sit over a live composer for good. This module is the
// fifth condition ADR 0053's addendum added for exactly that: the adapter also has to say it can SEE a
// modal, and it says so by reading the one thing every omp modal prints, the key that closes it.
//
// What counts. A footer row, near the buffer tail, that is a LIST of key hints with a way out
// before only the known trailing controls below, in one of these spellings:
//
//   ⎋ cancel   ⎋ close   ⎋ to close          omp 18.4 and later (glyph keycaps)
//   Esc cancel   Esc close   Esc to close    omp 17.x to 18.1 (text keycaps; the approval dialog's
//                                            spelling is lower case, `esc cancel`)
//   󱊷 cancel  󱊷 close                        omp's Nerd Font symbol preset, where the keycap is the
//                                            private-use glyph U+F12B7 (nf-md-keyboard_esc), seen in
//                                            the `ask` tool captures of omp 18.4.4 (PR 336)
//
// `Esc to cancel` is NOT on that list on purpose. omp never prints it, Claude prints it on most of its
// modals, and a grammar that accepted it would be one step from reading another harness's screen.
// The match is case-insensitive only because the approval dialog spells the same word `esc`.
//
// Known trailing controls: the model picker's `Alt+P task model` / `Alt+P session model`, or Ask
// `Alt+H hide` (omp 18.16 prints it as the glyph keycap `⌥H hide`), followed optionally by
// `Ctrl+O expand` / `Ctrl+O collapse` (OMP 18.10 captures).
// These exact suffixes do not replace Escape: an arbitrary hint list mentioning Esc mid-list
// still reads false.
//
// Tail-anchored like every other grammar. The footer must be one of the last four non-blank rows, and
// every non-blank row below it must be box frame (a blank `│ │` row, the `╰──╯` bottom border, a bare
// rule), with ONE exception: the very last row may be anything, because omp paints a one-line usage
// strip under a tool-approval box (`omp--approval-bash.txt`). Every captured composer fails that walk by
// itself: a row of real text that is not the last row (the powerline in the box's top border,
// `╭── π … ──╮`, or the `❯ <draft>` row over a rule composer's status row) stands between the tail and
// any hint-shaped line above it. So a footer that has scrolled up, a transcript line that quotes
// `Esc cancel`, and a capture with a live composer under it all read `false`. The one shape that would
// not block is a box composer with no text in either border and an empty draft; that is uncaptured,
// and it matters only when `composerReady` has also failed to find that composer.
//
// The `/login` and `/logout` provider lists print no hints at all, and a narrow `/resume` clips its own:
// those count by the box's title, at the tail (titledPickerOnScreen).
//
// omp 19's Ask form (issue 866) has no footer. It counts when ask-form.ts reads the
// whole form at the tail with its pointer on an option, over omp's working row, which opens with the
// escape keycap. A form with no pointer has given the keys back to the composer and does not count.
//
// Screens with no readable way out count by their whole frame, never by a title alone (the failure ADR 0053
// names): every row from the title to the box's bottom, at the tail. omp 19.9.0's `/tree`, `/hub` and
// `/extensions` (`titledPickerOnScreen`), and its `/branch` and `/copy`, which are framed by rules
// (`transcriptPickerOnScreen`). Editors a command opens are answer-editor.ts's (`commandEditorOnScreen`).
//
// What this does NOT cover, said plainly: omp 18's `/tree` (`omp--tree.txt`, `omp--v18-4-tree.txt`). It
// clips its help row where 19.9 wraps it, so nothing on it is whole evidence and it stays the raw mirror.
//
// Pure functions over `StyledLine[]`. No I/O.

import type { StyledLine } from "../../blocks";
import { commandEditorOnScreen } from "./answer-editor";
import { dividedApprovalOnScreen } from "./approval";
import { askFormHasKeys } from "./ask-form";
import { isBlank, lineText, rstrip } from "./markers";

/** How many non-blank rows from the tail the footer may sit: the approval box paints the footer, a
 *  blank box row, the bottom border and its usage strip, so the footer is the fourth. */
const FOOTER_WINDOW = 4;

/** The closing segment, before only the known suffixes below. */
const ESCAPE_SEGMENT = /^(?:⎋|esc|\u{F12B7})(?: (cancel|close)| to (close))$/iu;

/** The model picker's `close` segment, which alone may precede a clipped task-mode toggle. */
const CLOSE_SEGMENT = /^(?:⎋|esc|\u{F12B7}) close$/iu;

/** The model picker's trailing task-mode toggle. Case-sensitive: OMP prints it one way. */
const TASK_MODE_SEGMENT = /^[A-Za-z0-9+⌥]+ (?:task|session) model$/;

/** Trailing task-mode tails omp 19.x's `frameRow` clips with `…` on 111–128 column panes while keeping `⎋ close` intact. */
const CLIPPABLE_TASK_TAILS = [
  " · Alt+P task model",
  " · Alt+P session model",
  " · ⌥P task model",
  " · ⌥P session model",
] as const;

/** Bound hint lists so long transcript lines cannot be read as modal controls. */
const MAX_FOOTER_CHARS = 160;
const MAX_SEGMENT_CHARS = 40;
const MIN_SEGMENTS = 2;
const MAX_SEGMENTS = 8;

/** Segments are joined with ` · ` everywhere except the approval dialog, which separates them with a
 *  run of spaces. */
const SEGMENT_SPLIT = /\s+·\s+|\s{2,}/;

/** Rows made only of box-drawing glyphs and spaces: the frame under a footer. */
const FRAME_ROW = /^[\s│├┤┬┴┼╭╮╰╯─┌┐└┘]+$/;

export interface OmpFooter {
  /** Every segment of the hint list, in screen order, trimmed (`⏎ select`, `⎋ cancel`). */
  segments: string[];
  /** The closing hint's verb, lower case: `cancel` or `close`. */
  escapeVerb: string;
}

/**
 * If `text` ends with a prefix of omp's trailing ` · Alt+P task/session model` toggle clipped by `…`
 * right after a complete `close` hint (as omp 19.7.0 draws `/switch` on 111–128 column panes, including
 * 120 columns), return the intact hint list before that clipped tail; otherwise return `text` unchanged.
 */
function stripClippedTaskTail(text: string): string {
  if (!text.endsWith("…")) return text;
  const body = text.slice(0, -1);
  for (const tail of CLIPPABLE_TASK_TAILS) {
    for (let k = Math.min(tail.length - 1, body.length); k >= 0; k--) {
      if (!body.endsWith(tail.slice(0, k))) continue;
      const head = body.slice(0, body.length - k);
      if (/\s$/.test(head)) continue;
      const tailPart = head.split(SEGMENT_SPLIT).at(-1) ?? "";
      if (CLOSE_SEGMENT.test(tailPart)) return head;
    }
  }
  return text;
}

/**
 * Read two to eight short key hints ending in a way out plus only the known suffixes above.
 * `text` is the list ALONE, with any
 * box side or `[ ]` bracket already taken off by the caller; an omp footer wears a different frame on
 * every screen, so the frame is the caller's business and the list is this function's. Null for
 * anything else, including a single `Esc cancel` with nothing beside it.
 */
export function readOmpHintList(text: string): OmpFooter | null {
  const trimmed = text.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_FOOTER_CHARS) return null;
  const normalized = stripClippedTaskTail(trimmed);
  const segments = normalized.split(SEGMENT_SPLIT).map((s) => s.trim());
  if (segments.length < MIN_SEGMENTS || segments.length > MAX_SEGMENTS) return null;
  if (segments.some((s) => s.length === 0 || s.length > MAX_SEGMENT_CHARS)) return null;
  let escapeAt = segments.length - 1;
  if (/^Ctrl\+O (?:expand|collapse)$/.test(segments[escapeAt]!)) escapeAt--;
  const last = segments[escapeAt]!;
  if (TASK_MODE_SEGMENT.test(last) || /^(?:Alt\+|⌥)H hide$/.test(last)) escapeAt--;
  // The close/cancel key still needs another hint before it; hide/expand are not escape keys.
  if (escapeAt < MIN_SEGMENTS - 1) return null;
  const escape = ESCAPE_SEGMENT.exec(segments[escapeAt]!);
  if (escape === null) return null;
  return { segments, escapeVerb: (escape[1] ?? escape[2])!.toLowerCase() };
}

/**
 * One screen row read as a footer, or null. The row is either boxed (`│ <list> │`, every 18.x modal)
 * or a bare bracketed list (`  [<list>]`, the 17.x and 18.1 `/resume` picker). A bare row that is not
 * bracketed is prose, not a footer, so it is refused: the bracket is that screen's own evidence.
 */
function footerOfRow(text: string): OmpFooter | null {
  if (text.startsWith("│") && text.endsWith("│")) {
    const inner = text.slice(1, -1).trim();
    const bracketed = /^\[(.*)\]$/.exec(inner);
    return readOmpHintList(bracketed === null ? inner : bracketed[1]!);
  }
  const bare = /^\s*\[(.*)\]$/.exec(text);
  return bare === null ? null : readOmpHintList(bare[1]!);
}

/** The boxed pickers omp 19.9 may paint with no footer to read: the `/login` and `/logout` provider
 *  lists print no key hints at all, and a narrow `/resume` clips its hints mid-word. */
const PICKER_TITLE = /^╭─ (?:Resume Session \((?:current folder|all projects)\)|Select provider to (?:login|logout)) ─+╮$/;

/** omp 19.9's boxed screens with a divider: their key hints are clipped on a narrow pane, or name no way out. */
const SCREEN_TITLE = /^╭─ (Session Tree|Agent Hub(?: · [^│]+)?|Extension Control Center) [─┬]+╮$/;

/** The last words of `/tree`'s help, which 19.9 wraps to the box and 18.x cuts off. */
const TREE_HELP_END = "Type to search";

/** omp 19.9's `/branch` and `/copy`: the title between two rules, and the counter row over the last rule. */
const FULL_RULE = /^─{8,}$/;
const TRANSCRIPT_TITLE = /^ \S+ (?:Rewind · pick the point to continue from|Copy · pick what to put on the clipboard)$/;
const TRANSCRIPT_FOOTER = /^ (?:filter: .* )?\d+\/\d+ {2}↑\/↓ (?:step|block)(?: |$)/;

/** A session row of the 19.9 `/resume`: its size (and model) flush against the right of the frame. The
 *  18.x picker pads its two-row entries from the left, so none of its rows ends this way. */
const FLUSH_SESSION_ROW = /  \d+(?:\.\d+)?[KMG]?B(?:  [^\s█│]+)?[█│]? │$/;

/** A status row an extension adds under a picker box: split by ` │ `, no box/block-drawing lead. */
const PICKER_FOOTER_ROW = /^\s*[^\s\u2500-\u259F❯].* │ /u;
/** A shell prompt's mark: a row holding one is a shell under a stale box, not an extension status row. */
const PICKER_SHELL_MARK = /[$❯➜](?:\s|$)|(?:^|\s)[%#](?:\s|$)/u;

/** One of those boxes at the tail, every row framed up to its own title. An extension's footer rows may
 *  sit directly under it (two are allowed for), with no blank row between, and nothing else may: plain
 *  output, a shell prompt or a composer row means the box is only scrollback. */
function titledPickerOnScreen(lines: StyledLine[]): boolean {
  const rows = lines.map((l) => rstrip(lineText(l)));
  const bottom = rows.findLastIndex((t) => /^╰─+╯$/.test(t));
  if (bottom < 0) return false;
  let end = rows.length;
  while (end > bottom + 1 && isBlank(rows[end - 1]!)) end--;
  const under = rows.slice(bottom + 1, end);
  if (under.length > 2 || under.some((t) => isBlank(t) || !PICKER_FOOTER_ROW.test(t) || PICKER_SHELL_MARK.test(t))) return false;
  let flush = false;
  let divided = false;
  for (let i = bottom - 1; i >= 0; i--) {
    // Rows under a `/resume` box are believed only over the 19.9 list: an 18.x picker's footer names
    // the way out itself, so with rows under it that box is scrollback.
    if (PICKER_TITLE.test(rows[i]!)) return !divided && (under.length === 0 || flush || !rows[i]!.includes("Resume Session"));
    const screen = SCREEN_TITLE.exec(rows[i]!)?.[1];
    if (screen !== undefined) return divided && (screen !== "Session Tree" || treeHelpIsWhole(rows.slice(i + 1, bottom)));
    if (/^├.*┤$/.test(rows[i]!)) divided = true;
    else if (!/^│.*│$/.test(rows[i]!)) return false;
    flush ||= FLUSH_SESSION_ROW.test(rows[i]!);
  }
  return false;
}

/** Whether the rows between `/tree`'s title and its search field hold the help to its end, over more rows than 18.x's one. */
function treeHelpIsWhole(body: string[]): boolean {
  const search = body.findIndex((t) => t.startsWith("│ Search:"));
  const help = body.slice(0, Math.max(0, search)).map((t) => t.slice(1, -1).trim());
  return help.filter((t) => t !== "").length > 1 && help.join(" ").endsWith(TREE_HELP_END);
}

/** `/branch` or `/copy` over the whole pane: the last rule at the tail, the counter row, and the title above. */
function transcriptPickerOnScreen(lines: StyledLine[]): boolean {
  const rows = lines.map((l) => rstrip(lineText(l)));
  const end = rows.findLastIndex((t) => !isBlank(t));
  if (end < 4 || !FULL_RULE.test(rows[end]!) || !TRANSCRIPT_FOOTER.test(rows[end - 1]!)) return false;
  return rows.some(
    (t, i) => i > 0 && i < end - 2 && TRANSCRIPT_TITLE.test(t) && rows[i - 1] === rows[end] && rows[i + 1] === rows[end],
  );
}

/**
 * Whether one of omp's modals is on screen: a footer that names its own way out, at the tail. See the
 * header for what that means, why those spellings are the whole list, and which screens count by their frame.
 */
export function ompModalOnScreen(lines: StyledLine[]): boolean {
  // omp 19's Ask form prints no footer at all. The whole box, holding the keys, at the tail over omp's
  // working row and its escape keycap, is the evidence instead (ask-form.ts), its questions read or not.
  if (askFormHasKeys(lines)) return true;
  if (titledPickerOnScreen(lines) || transcriptPickerOnScreen(lines)) return true;
  if (commandEditorOnScreen(lines)) return true;
  // The divided approval's footer ends on no way out, and the composer is drawn under its box.
  if (dividedApprovalOnScreen(lines)) return true;
  let seen = 0;
  for (let i = lines.length - 1; i >= 0 && seen < FOOTER_WINDOW; i--) {
    const text = rstrip(lineText(lines[i]!));
    if (isBlank(text)) continue;
    seen++;
    if (footerOfRow(text) !== null) return true;
    if (FRAME_ROW.test(text)) continue;
    // The usage strip under an approval box: one row of anything, and only as the LAST row.
    if (seen === 1) continue;
    return false;
  }
  return false;
}
