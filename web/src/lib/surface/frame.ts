// The input frame: where a harness's input box sits on a screen read, found from one profile's
// `idle` anchors (M56 spec 03, experiments/reader-stability/ARCHITECTURE.md). One module, three
// callers: the phone's chrome reader, the bridge's session-name read and the bridge's tap binding.
// Before it, each of them searched for the box in its own way.
//
// What it finds, and nothing more: the top edge, the interior rows (the prompt row and the wrapped
// draft under it), the bottom edge, whether the interior is a placeholder, and the volatile rows a
// fold must ignore. It does not judge whether a dialog is up. A frame on a screen says "an input box
// is drawn here", never "the keyboard is free"; the modal cues and the Surface fold (spec 04) decide
// that, and the phone's chrome reader keeps its own modal checks until then.
//
// Pure: no DOM, no Bun API, no harness name and no harness constant. Every glyph, pattern and bound
// comes from the profile. The same rows always give the same frame, and the screen width is read
// from nothing but the rows.

import { displayWidth, isFlushRight, widePieces } from "../text-width";
import { anyListRow, edgeRunListRow, insideList, listedBottoms, openListUnder } from "./command-list";
import { popupUnder, type PopupFooter, type PopupRead } from "./popup";
import { readAboveNotice } from "./notice";
import { wsFree } from "./send";
import type { FrameAnchor, Profile, SecretMask } from "./profile";

/** The profile block this module reads. */
export type IdleProfile = Profile["idle"];

/** One styled run of a row. The attribute flags are the SGR ones the placeholder test can name. */
export interface FrameRun {
  readonly text: string;
  /** The run's foreground colour; absent for the terminal's default ink (`idle.frame.underPainted`). */
  readonly fg?: string | undefined;
  /** The run's background colour; absent for the terminal's default (`commandList.pointerFill`). */
  readonly bg?: string | undefined;
  readonly bold?: boolean;
  readonly dim?: boolean;
  readonly italic?: boolean;
  readonly underline?: boolean;
  readonly strike?: boolean;
  /** Reverse video: a terminal cursor drawn as a cell, not text. */
  readonly inverse?: boolean;
}

/** One screen row as styled runs. A parsed `StyledLine` is one. */
export interface FrameRow {
  readonly segments: readonly FrameRun[];
}

/** Rows `first` to `last`, both included. */
export interface RowSpan {
  readonly first: number;
  readonly last: number;
}

/** Which profile anchor matched. `top`, `prompt` and `bottom` are on every frame. */
export type FrameAnchorHit = "top" | "label" | "prompt" | "draft" | "bottom" | "placeholder-text" | "placeholder-sgr" | "placeholder-fg";

export interface Frame {
  /** The row of the top edge. */
  readonly top: number;
  /** The row of the bottom edge. */
  readonly bottom: number;
  /** The words the top edge carries (the anchor's `label` group), or null on a bare edge. */
  readonly label: string | null;
  readonly interior: {
    /** The first row inside the edges (`top + 1`). */
    readonly first: number;
    /** The prompt row: where the draft hole starts. Rows between `first` and it are blank padding. */
    readonly prompt: number;
    /** The last row inside the edges (`bottom - 1`). */
    readonly last: number;
    /** The draft as one line: the hole on the prompt row, then each non-blank wrapped row, trimmed
     *  and joined with one space. Empty for an empty box. Holds the placeholder text when
     *  `placeholder` is true. */
    readonly text: string;
  };
  /** True when the interior shows the profile's placeholder: one of its texts, or nothing but runs
   *  in the placeholder's SGR attribute, or nothing but runs in one of its foreground colours.
   *  An empty interior is not a placeholder. */
  readonly placeholder: boolean;
  /** Rows a fold must ignore when it compares two reads. `above` is the band over the top edge;
   *  `status` and `footer` are the run under the bottom edge, when the rows there walk as one.
   *  `named` lists the rows of the profile's named footer run (`idle.volatile.below.footerRows`) on a
   *  walk that holds, and nothing on one that fails: no modal cue reads these rows. */
  readonly volatile: {
    readonly above: RowSpan | null;
    readonly status: RowSpan | null;
    readonly footer: RowSpan | null;
    readonly named: readonly NamedRow[];
  };
  readonly anchorsHit: readonly FrameAnchorHit[];
  /**
   * With the layout's `ownPrompt`: the box's own prompt glyph, the prompt row's text in front of the
   * draft hole, as that row and the column the hole starts in (the row's length when the prompt
   * anchor matched no hole). The cue read of a harness that draws its dialogs in the box's place
   * reads it as blank (cues.ts `readCuesFor`). Absent otherwise.
   */
  readonly ownPrompt?: { readonly row: number; readonly end: number };
  /**
   * The box may hide the head of its draft above its view (`idle.frame.scroll`), so `interior.text` is
   * only the tail and never the whole draft ({@link wholeDraft}). Set in one of two ways: a box whose
   * prompt row is in view shows at least `scroll.rows` non-blank draft rows, or a box whose prompt row
   * scrolled out carries the layout's `scroll.marker` as its top edge's label ({@link pastPrompt}: there
   * text is always hidden, so the box is never empty). Absent on a box that shows its whole draft, and
   * on every layout that does not scroll.
   */
  readonly scrolled?: true;
  /**
   * The box's own key hint inside it, the trailer row and its padding, when the layout's trailer says
   * so (`idle.frame.trailer.hint`). No modal cue reads these rows (cues.ts `readCuesFor`). Absent otherwise.
   */
  readonly hint?: RowSpan;
  /**
   * The rows the bottom edge wrapped onto (`idle.frame.bottomWraps`, #838): the rows right under `bottom`
   * that have the edge's shape too. They walk with the status rows, and the modal cues read them as rows
   * under the box all the same (cues.ts `belowRows`), so a dialog's key row there is never taken for the
   * rest of a status row. Absent on a box whose edge is one row.
   */
  readonly bottomWrap?: RowSpan;
  /** The typeahead popup between the box and the footer rows its layout names (`idle.frame.under` on an open box, `idle.frame.popupFooter`). Absent otherwise. */
  readonly popup?: PopupRead;
  /** The layout's `answers`: this box answers a question the agent asked (profile.ts {@link FrameLayout.answers}). */
  readonly answers?: true;
  /** The layout's own submit keys (`idle.frame.submit`), when it names them. */
  readonly submit?: readonly string[];
  /** The layout's `newlineSubmits`: a line break typed here submits the box. */
  readonly newlineSubmits?: true;
  /**
   * The layout's `secret`: this box is a sign-in field, and what is typed there is a secret
   * (profile.ts {@link FrameLayout.secret}). `mask` says how the field hides it, when it does.
   */
  readonly secret?: { readonly mask?: SecretMask; readonly tail?: true; readonly wrap?: true };
}

/** A row under the bottom edge that a named footer row of the profile matches. */
export interface NamedRow {
  readonly row: number;
  /** The profile's name for the row. */
  readonly name: string;
}

/** One anchor, compiled: its pattern, the cells it must span, its column, and whether it is a blank row. */
interface CompiledAnchor {
  readonly pattern: RegExp;
  readonly cells: number;
  readonly column: number;
  readonly maxColumn: number;
  readonly blank: boolean;
  /** `FrameAnchor.flush`, or null. */
  readonly flush: RegExp | null;
  /** The bottom anchor of an open box: the last non-blank row of the screen. */
  readonly open: boolean;
}

/** The interior walk's own patterns (`idle.frame.walk`), compiled. */
interface CompiledInterior {
  readonly rows: RegExp | null;
  readonly trailerRow: RegExp | null;
  readonly trailerPad: RegExp | null;
  readonly maxPad: number;
  readonly continuation: RegExp | null;
  readonly under: RegExp | null;
  readonly underPainted: boolean;
}

interface CompiledFooterRow {
  readonly name: string;
  readonly pattern: RegExp;
}

interface CompiledEdgeGap {
  readonly rows: number;
  readonly statusRow: RegExp;
}

interface Compiled {
  readonly top: CompiledAnchor;
  readonly prompt: CompiledAnchor;
  readonly bottom: CompiledAnchor;
  readonly footerRows: readonly CompiledFooterRow[];
  /** The edge gap (`idle.volatile.below.edgeGap`) with its status row compiled; null for a profile that names none. */
  readonly edgeGap: CompiledEdgeGap | null;
  readonly interior: CompiledInterior;
  /** The ghost text's colours (`idle.inlineHint`); null for a profile that names none. */
  readonly hint: ReadonlySet<string> | null;
  /** The placeholder's colours (`idle.placeholders.fg`); null for a profile that names none. */
  readonly placeholderFg: ReadonlySet<string> | null;
  /** The placeholder's shapes (`idle.placeholders.patterns` and the layout's own); empty when neither names one. */
  readonly placeholderPatterns: readonly RegExp[];
  readonly flushRight: readonly RegExp[];
  /** The sign-in field's label row (`idle.frame.secret.lead`), or null. */
  readonly secretLead: RegExp | null;
  /** The prompt-row scroll indicator (`idle.frame.scroll.promptMarker`), or null. */
  readonly promptScrollMarker: RegExp | null;
  /** The rows a popup may stand over (`idle.frame.popupFooter`), or null. */
  readonly popupFooter: PopupFooter | null;
}

const compiledByIdle = new WeakMap<IdleProfile, Compiled>();

function compileAnchor(anchor: FrameAnchor, flags: string): CompiledAnchor {
  return {
    pattern: new RegExp(anchor.pattern, flags),
    cells: anchor.minCells ?? 0,
    column: anchor.column,
    maxColumn: anchor.maxColumn ?? anchor.column,
    blank: anchor.blank === true,
    flush: anchor.flush === undefined ? null : new RegExp(anchor.flush, flags),
    open: anchor.open === true,
  };
}

function compile(idle: IdleProfile): Compiled {
  const known = compiledByIdle.get(idle);
  if (known !== undefined) return known;
  const { top, prompt, bottom, rows, trailer, continuation, under } = idle.frame;
  const compiled: Compiled = {
    top: compileAnchor(top, "u"),
    // `d` gives the draft hole's offset, so the placeholder test reads only the runs inside it.
    prompt: compileAnchor(prompt, "du"),
    bottom: compileAnchor(bottom, "u"),
    footerRows: (idle.volatile.below.footerRows ?? []).map((row) => ({ name: row.name, pattern: new RegExp(row.pattern, "u") })),
    edgeGap: idle.volatile.below.edgeGap === undefined ? null : { rows: idle.volatile.below.edgeGap.rows, statusRow: new RegExp(idle.volatile.below.edgeGap.statusRow, "u") },
    interior: {
      rows: rows === undefined ? null : new RegExp(rows, "u"),
      trailerRow: trailer === undefined ? null : new RegExp(trailer.row, "u"),
      trailerPad: trailer?.pad === undefined ? null : new RegExp(trailer.pad, "u"),
      maxPad: trailer?.maxPad ?? 0,
      // `d` gives the text group's offset, so the ghost text test reads the runs under it.
      continuation: continuation === undefined ? null : new RegExp(continuation, "du"),
      under: under === undefined ? null : new RegExp(under, "u"),
      underPainted: idle.frame.underPainted === true,
    },
    hint: idle.inlineHint === undefined ? null : new Set(idle.inlineHint.fg),
    placeholderFg: idle.placeholders.fg === undefined ? null : new Set(idle.placeholders.fg),
    // The profile's shapes hold for every layout; a layout's own (`idle.frame.placeholderPatterns`) for it alone.
    placeholderPatterns: [...(idle.placeholders.patterns ?? []), ...(idle.frame.placeholderPatterns ?? [])].map((source) => new RegExp(source, "u")),
    flushRight: (idle.placeholders.flushRight ?? []).map((source) => new RegExp(source, "u")),
    secretLead: idle.frame.secret?.lead === undefined ? null : new RegExp(idle.frame.secret.lead, "u"),
    promptScrollMarker: idle.frame.scroll?.promptMarker === undefined ? null : new RegExp(idle.frame.scroll.promptMarker, "u"),
    popupFooter: idle.frame.popupFooter === undefined ? null : { pattern: new RegExp(idle.frame.popupFooter.pattern, "u"), maxRows: idle.frame.popupFooter.maxRows, optional: true },
  };
  compiledByIdle.set(idle, compiled);
  return compiled;
}

/** Whether the profile draws its box with a blank top edge. Such a box gets the strict interior (see frameAt). */
function blankTop(idle: IdleProfile): boolean {
  return idle.frame.top.blank === true;
}

/** The plain text of a row. */
export function rowText(row: FrameRow): string {
  let text = "";
  for (const run of row.segments) text += run.text;
  return text;
}

function isBlank(text: string): boolean {
  return text.trim().length === 0;
}

/**
 * The one foreground that every visible character of `row` between offsets `start` and `end` wears, or
 * null when there is none: a character in the terminal's default ink, two colours, or nothing visible.
 */
export function spanInk(row: FrameRow, start: number, end: number): string | null {
  let ink: string | null = null;
  let from = 0;
  for (const run of row.segments) {
    const to = from + run.text.length;
    const part = run.text.slice(Math.max(0, start - from), Math.max(0, end - from));
    from = to;
    if (part.trim().length === 0) continue;
    if (run.fg === undefined || (ink !== null && run.fg !== ink)) return null;
    ink = run.fg;
  }
  return ink;
}

/** Box-drawing glyphs a layout puts at the sides of its rows; a row of them and blanks holds no draft. */
const SIDE_GLYPHS = /[│┃║▐▌]/gu;

/**
 * The colour of the box's text (issue 854): the one foreground covering every visible character of it,
 * when the text stands on the prompt row alone. Null for an empty box, a text over more rows, a text
 * in the default ink or in two colours. A suggestion is one row in one theme colour; the receipt says
 * which, and the Send Protocol keeps the colour of a suggestion its probe proved.
 */
export function boxInk(rows: readonly FrameRow[], frame: Frame): string | null {
  const { first, prompt, last, text } = frame.interior;
  if (text.length === 0 || rows[prompt] === undefined) return null;
  for (let j = first; j <= last; j++) {
    if (j !== prompt && rows[j] !== undefined && !isBlank(rowText(rows[j]!).replace(SIDE_GLYPHS, ""))) return null;
  }
  const line = rowText(rows[prompt]!);
  const at = line.lastIndexOf(text);
  return at < 0 ? null : spanInk(rows[prompt]!, at, at + text.length);
}

/** Unstyled rows for a caller that holds only text. */
export function plainRows(texts: readonly string[]): FrameRow[] {
  return texts.map((text) => ({ segments: [{ text }] }));
}

/** The column a row's text starts in: its count of leading spaces. A blank row has none. */
function textColumn(text: string): number {
  return text.length - text.trimStart().length;
}

/** Whether an anchor matches a row. A blank anchor matches a blank row, and a row its `flush` names. Any other anchor needs the
 *  row's text to start in the anchor's column, the pattern to match the row with its trailing space
 *  cut, and the row to span at least `minCells`. */
function anchored(text: string, anchor: CompiledAnchor): RegExpExecArray | null {
  if (isBlank(text)) return anchor.blank ? anchor.pattern.exec("") : null;
  if (anchor.flush !== null) return anchor.flush.exec(text.trimEnd());
  const column = textColumn(text);
  if (anchor.blank || column < anchor.column || column > anchor.maxColumn) return null;
  const trimmed = text.trimEnd();
  if (anchor.cells > 0 && displayWidth(trimmed) < anchor.cells) return null;
  return anchor.pattern.exec(trimmed);
}

/**
 * Whether a row may be the edge of the box whose bottom edge is `bottomText`: an edge spans the box, so
 * it is at least as wide as the bottom edge. A narrower row in the shape of an edge is a rule the draft
 * holds (`────`, a table border, a markdown rule), and the walk crosses it as a draft row. Lab, pi 1.4.0
 * over tmux and Herdr, 2026-11-01: the canary's 15-rule message was typed in full, but its last typed
 * rule (20 cells) was read as the top edge of the 120-cell box, so the box read `end` and the send ended
 * typed_not_submitted (mismatch). Only a bare edge is measured: a top edge with a label (the anchor's
 * `label` group) is drawn narrower than the box by Claude Code (`── refactor the auth module ──` over a
 * wider bottom rule). Null (no drawn bottom edge: an open box, or a blank top) measures nothing. A typed
 * rule as wide as the box still reads as an edge.
 */
function spansBox(text: string, bottomText: string | null, top: CompiledAnchor): boolean {
  if (bottomText === null || displayWidth(text.trimEnd()) >= displayWidth(bottomText.trimEnd())) return true;
  return (anchored(text, top)?.groups?.label?.trim() ?? "").length > 0;
}

/** The edge a row is, as the frame walk sees it: one of the three anchors. A row that matches the
 *  bottom anchor also matches the top one on a bare edge; the walk only needs to know it is an edge.
 *  A blank row is never an edge here, so a blank row inside a draft is crossed like any other. */
export function frameEdge(text: string, idle: IdleProfile): "prompt" | "bottom" | "top" | null {
  if (isBlank(text)) return null;
  const c = compile(idle);
  if (anchored(text, c.prompt) !== null) return "prompt";
  if (!c.bottom.open && anchored(text, c.bottom) !== null) return "bottom";
  if (anchored(text, c.top) !== null) return "top";
  return null;
}

/**
 * The draft a row holds when it has the shape of the profile's prompt row (the prompt anchor matches it,
 * in its column), trimmed; "" for a prompt row with nothing behind the glyph, null for any other row.
 */
export function promptDraft(text: string, idle: IdleProfile): string | null {
  if (isBlank(text)) return null;
  const match = anchored(text, compile(idle).prompt);
  return match === null ? null : (match.groups?.draft ?? "").trim();
}

/**
 * Whether a row may stand inside a box whose edges are blank rows: a blank row, or a row indented at
 * least `continuationIndent` columns (a wrapped or later line of the draft). Text further left is the
 * transcript or a dialog, so the walk must stop there.
 */
export function interiorRow(text: string, idle: IdleProfile): boolean {
  return isBlank(text) || textColumn(text) >= idle.frame.continuationIndent;
}

/** Whether a row's first visible run is painted: a foreground colour, or dim. A cell that shows no
 *  glyph (a reverse-video cursor) is not visible here, whatever its colours. */
function paintedRow(row: FrameRow): boolean {
  const run = row.segments.find((segment) => segment.text.trim() !== "");
  return run !== undefined && (run.fg !== undefined || run.dim === true);
}

/**
 * Whether the rows under the bottom edge are a status line an extension draws in the harness's place
 * (`idle.frame.underPainted`): a painted row straight under the edge, and from it to the screen's last
 * row one run with no blank row, at most `volatile.below.maxRows` tall. That is where a footer sits.
 * The harness paints its other rows too (a dialog's title, a picker's list, the transcript), so a
 * painted row alone is no footer: under a rule pair that is not the box (a picker taller than the
 * pane, a read cut inside the screen) those rows stand apart by a blank row or run on past the bound.
 */
function paintedFooter(rows: readonly FrameRow[], texts: readonly string[], bottom: number, idle: IdleProfile): boolean {
  const first = bottom + 1;
  let end = texts.length;
  while (end > first && isBlank(texts[end - 1]!)) end--;
  if (end <= first || end - first > idle.volatile.below.maxRows || !paintedRow(rows[first]!)) return false;
  for (let j = first; j < end; j++) if (isBlank(texts[j]!)) return false;
  return true;
}

/** The placeholder attribute as a run flag, or null when the profile names one this module cannot
 *  read (then only the texts can mark a placeholder). */
function sgrFlag(sgr: number): keyof Omit<FrameRun, "text"> | null {
  switch (sgr) {
    case 1:
      return "bold";
    case 2:
      return "dim";
    case 3:
      return "italic";
    case 4:
      return "underline";
    case 9:
      return "strike";
    default:
      return null;
  }
}

/**
 * Whether every visible character in the draft hole passes `test` on its run. The prompt row is read
 * from the hole's offset, so the marker in front of it never counts; the rows under it are read
 * whole. False when the hole holds nothing visible.
 *
 * One exception, the cursor on a ghost suggestion: a terminal cursor is a reverse-video cell, and on
 * a suggestion it sits on the suggestion's first glyph (`ESC[7m` + one letter, then the dim rest). That
 * one leading cell is not typed text, so it is skipped, but only when dim or ghost-coloured cells
 * follow it: a one-letter draft under the cursor has nothing after it and stays a draft, and typed
 * text is not reverse video, so a typed word before a dim completion stays a draft (issue 659). A
 * profile turns the skip off with `idle.placeholders.caretOnGhost: false`, for a box whose hint under
 * a caret must stay a draft (a shell prompt: a send into it would run as a command).
 */
function holeEvery(rows: readonly FrameRow[], prompt: number, holeStart: number, last: number, skipCaret: boolean, test: (run: FrameRun) => boolean): boolean {
  let sawContent = false;
  let sawCaretCell = false;
  for (let j = prompt; j <= last; j++) {
    let offset = 0;
    for (const run of rows[j]!.segments) {
      const from = j === prompt ? Math.max(0, holeStart - offset) : 0;
      offset += run.text.length;
      const visible = run.text.slice(from);
      if (visible.trim().length === 0) continue;
      if (skipCaret && !sawContent && !sawCaretCell && run.inverse === true && visible.length === 1) {
        sawCaretCell = true;
        continue;
      }
      if (!test(run)) return false;
      sawContent = true;
    }
  }
  return sawContent;
}

/** Whether every visible character in the draft hole is drawn in the placeholder attribute. */
function holeIsFaint(rows: readonly FrameRow[], prompt: number, holeStart: number, last: number, sgr: number, skipCaret: boolean): boolean {
  const flag = sgrFlag(sgr);
  return flag !== null && holeEvery(rows, prompt, holeStart, last, skipCaret, (run) => run[flag] === true);
}

/** Whether every visible character in the draft hole is drawn in one of the placeholder's colours. */
function holeIsGhostColoured(rows: readonly FrameRow[], prompt: number, holeStart: number, last: number, colours: ReadonlySet<string> | null, skipCaret: boolean): boolean {
  return colours !== null && holeEvery(rows, prompt, holeStart, last, skipCaret, (run) => run.fg !== undefined && colours.has(run.fg));
}

/**
 * Whether a draft text is one of the profile's placeholder texts, starts with one of its prefixes, or
 * matches one of its patterns whole (blanks at the ends cut). The patterns are what marks a rotating
 * hint on a plain-text read, where no faint attribute or colour survives.
 */
function isPlaceholderText(text: string, idle: IdleProfile, patterns: readonly RegExp[]): boolean {
  if (text.length === 0) return false;
  if (idle.placeholders.texts.includes(text)) return true;
  if ((idle.placeholders.prefixes ?? []).some((prefix) => text.startsWith(prefix))) return true;
  const trimmed = text.trim();
  return patterns.some((hint) => hint.test(trimmed));
}

/**
 * Whether the read carries no styling at all: no run has a foreground colour or an attribute flag.
 * That is what a plain-text multiplexer hands out (herdr-core). A typed draft is unstyled on a
 * coloured read too (default ink), so the hole alone cannot tell the two apart; the prompt marker,
 * the rules and the footer of a coloured read carry colour, and a plain read carries none anywhere.
 */
export function readIsUnstyled(rows: readonly FrameRow[]): boolean {
  return rows.every((row) => row.segments.every((run) => run.fg === undefined && RUN_FLAGS.every((flag) => run[flag] !== true)));
}

/**
 * Whether the hole shows the profile's placeholder, by its text, its attribute or its colours; each
 * way that holds adds its anchor to `anchorsHit`. The three tests are whole-hole: one visible run
 * that is neither faint nor ghost-coloured leaves the text a draft. The profile's text patterns are
 * a fallback for a read with no styling: on a styled read the attribute and colour tests decide, so
 * a person's typed text of the hint's shape stays a draft.
 */
function readPlaceholder(
  rows: readonly FrameRow[],
  prompt: number,
  holeStart: number,
  last: number,
  text: string,
  idle: IdleProfile,
  colours: ReadonlySet<string> | null,
  patterns: readonly RegExp[],
  flushRight: readonly RegExp[],
  anchorsHit: FrameAnchorHit[],
): boolean {
  const byText = isPlaceholderText(text, idle, patterns.length > 0 && readIsUnstyled(rows) ? patterns : []) || (prompt === last && flushRight.length > 0 && isFlushRight(rowText(rows[prompt]!).trimEnd(), rows.map(rowText), flushRight));
  const skipCaret = idle.placeholders.caretOnGhost !== false;
  const bySgr = holeIsFaint(rows, prompt, holeStart, last, idle.placeholders.sgr, skipCaret);
  const byFg = holeIsGhostColoured(rows, prompt, holeStart, last, colours, skipCaret);
  if (byText) anchorsHit.push("placeholder-text");
  if (bySgr) anchorsHit.push("placeholder-sgr");
  if (byFg) anchorsHit.push("placeholder-fg");
  return byText || bySgr || byFg;
}

/** One piece of the draft: its row, and its first and past-last offset in the row's text. */
interface DraftPiece {
  readonly row: number;
  readonly start: number;
  readonly end: number;
}

/**
 * Where the text of a row ends when the harness's pattern cut a right border off it and that cut was wrong:
 * the end of the pattern's `border` group, or null when the cut stands. A box's own right border is the last
 * cell of the row, so a row that still has white space after the glyph is the person's text that happens to
 * end in one (a pasted box drawing, `│ x │`), and the glyph belongs to the draft. A row with no white space
 * after it may be the border at the last cell, or a read with its trailing spaces cut: the cut stands.
 */
function keptBorder(text: string, match: RegExpExecArray): number | null {
  const span = match.indices?.groups?.border;
  if (span === undefined) return null;
  return text.length > text.trimEnd().length ? span[1] : null;
}

/** The piece of `text` from `from` to `to`, trimmed at both ends, or null when it holds nothing visible. */
function trimmedPiece(row: number, text: string, from: number, to: number): DraftPiece | null {
  const slice = text.slice(from, to);
  const trimmed = slice.trim();
  if (trimmed.length === 0) return null;
  const start = from + (slice.length - slice.trimStart().length);
  return { row, start, end: start + trimmed.length };
}

/** The run attributes that make a style, beside the foreground colour. */
const RUN_FLAGS = ["bold", "dim", "italic", "underline", "strike"] as const;

const LETTERS = /^\p{L}+$/u;

/**
 * Where the profile's ghost text starts in the draft's last piece (`idle.inlineHint`), or null when the
 * piece ends in none. The run under the piece's last character is the ghost only when all of these
 * hold: its foreground is one of the profile's colours, it carries no other attribute, its part inside
 * the piece is letters only and nothing visible follows in the run, and it opens straight after a
 * visible character of the piece in another style. A harness paints its word completion so, after the
 * cursor at the end of the draft; a run that fails any test is read as typed text.
 */
export function hintStart(row: FrameRow, piece: DraftPiece, colours: ReadonlySet<string>): number | null {
  let from = 0;
  let previous: FrameRun | null = null;
  for (const run of row.segments) {
    const to = from + run.text.length;
    if (to < piece.end) {
      if (run.text.length > 0) previous = run;
      from = to;
      continue;
    }
    const before = previous;
    if (from <= piece.start || before === null) return null;
    if (run.fg === undefined || !colours.has(run.fg) || RUN_FLAGS.some((flag) => run[flag] === true)) return null;
    if (!LETTERS.test(run.text.slice(0, piece.end - from)) || run.text.slice(piece.end - from).trim().length > 0) return null;
    if (!/\S$/u.test(before.text)) return null;
    const sameStyle = before.fg === run.fg && RUN_FLAGS.every((flag) => (before[flag] === true) === (run[flag] === true));
    return sameStyle ? null : from;
  }
  return null;
}

/** A bracketed run and nothing else: an argument hint's shape (`[<model-id>]`). */
const BRACKETED = /^\[[^\]]+\]$/u;

/**
 * Where a bracketed argument hint starts in the prompt row's hole (`commandList.argumentHint`), or
 * null when the hole ends in none: the hole's last visible run opens with a space, is bracketed and
 * nothing else, wears the bottom rule's foreground colour, and follows one of the inside list's
 * entries as the whole text before it. A bracketed run typed as an argument wears the draft's own
 * colour, so it stays draft text and a box that shows more than was sent still stops a send.
 */
function argumentHintStart(row: FrameRow, text: string, holeStart: number, holeEnd: number, rule: FrameRow | undefined, entries: readonly string[]): number | null {
  const ruleFg = rule?.segments.find((segment) => segment.text.trim() !== "")?.fg;
  if (ruleFg === undefined) return null;
  let from = 0;
  let last: { readonly run: FrameRun; readonly at: number } | null = null;
  for (const run of row.segments) {
    if (from >= holeStart && from < holeEnd && run.text.trim() !== "") last = { run, at: from };
    from += run.text.length;
  }
  if (last === null || last.at <= holeStart) return null;
  if (last.run.fg !== ruleFg || !last.run.text.startsWith(" ") || !BRACKETED.test(last.run.text.trim())) return null;
  return entries.includes(text.slice(holeStart, last.at).trim()) ? last.at : null;
}

/** The last and the first whitespace-separated token of a text; the text itself when it holds none. */
const lastToken = (text: string): string => text.slice(text.search(/\S+$/u));
const firstToken = (text: string): string => text.slice(0, text.search(/\s|$/u));

/** Whether a text ends, or starts, on a double-width cell (a CJK character, a wide emoji). */
const endsWide = (text: string): boolean => widePieces(text).at(-1)?.wide === true;
const startsWide = (text: string): boolean => widePieces(text)[0]?.wide === true;

/** No terminal is narrower than this; a read of narrower rows is a hand-cut one. */
const MIN_WRAP_WIDTH = 20;

/**
 * What the rows of a soft-wrapped draft say about the screen they were drawn on: the width every row was
 * padded to, and the cells in front of the draft on the narrowest row (the prompt glyph or the indent).
 * Null when the draft's rows are not padded to the screen's width, so a hand-cut or trimmed read joins as it always did.
 * Rows within two cells of the width count as full width, because a harness may measure a glyph one
 * cell differently from {@link displayWidth}.
 */
function paddedRows(texts: readonly string[], pieces: readonly DraftPiece[]): { readonly width: number; readonly indent: number } | null {
  if (pieces.length < 2) return null;
  const widths = pieces.map((piece) => displayWidth(texts[piece.row]!));
  // The screen's width is its widest row: a capture pads every row, the draft's too. Rows that are as
  // short as the draft is long (a screen with its trailing spaces cut) say nothing about a full row.
  const width = Math.max(...texts.map(displayWidth));
  if (width < MIN_WRAP_WIDTH || widths.some((w) => w < width - 2)) return null;
  return { width, indent: Math.min(...pieces.map((piece) => displayWidth(texts[piece.row]!.slice(0, piece.start)))) };
}

/**
 * Whether the soft wrap between two rows of a draft broke inside a token, so the draft has no space there.
 *
 * A harness wraps a draft at a break and drops the break: a row that ends at a word ends short of the
 * width, or exactly on it when the word fills it. It wraps inside a token in two cases, and each leaves a
 * mark on the screen:
 * - a token wider than a row (a URL, a long path) is cut where the row is full. The token's end on this
 *   row and its start on the next are together wider than the room a row has. A row that is full where a
 *   word ends has two short words at its edge, which are not;
 * - a run with double-width cells (CJK text has no spaces) is cut at the last cell that fits, so the row
 *   ends one cell short at most, and both sides of the cut are double-width cells. A newline typed
 *   after a CJK line that fills the row to within a cell, ahead of a narrow glyph, keeps its space.
 * The join adds a space unless one of these holds. A row's end counts as full against the width of the
 * padded rows ({@link paddedRows}); a row with a right border or a margin is never full, and joins as
 * before.
 */
function brokeToken(texts: readonly string[], rect: { readonly width: number; readonly indent: number }, before: DraftPiece, after: DraftPiece, left: string, right: string): boolean {
  if (after.row !== before.row + 1) return false;
  const slack = rect.width - displayWidth(texts[before.row]!.slice(0, before.end));
  const end = lastToken(left);
  const start = firstToken(right);
  if (slack === 0 && displayWidth(end) + displayWidth(start) > rect.width - rect.indent) return true;
  return slack <= 1 && endsWide(end) && startsWide(start);
}

/**
 * The draft as one line: each piece's text joined with one space, unless the wrap between two rows broke
 * inside a token ({@link brokeToken}), with the profile's ghost text cut off the end of the last piece
 * ({@link hintStart}). A draft typed with newlines has rows that end short, and keeps a space for each.
 */
function draftText(rows: readonly FrameRow[], texts: readonly string[], pieces: readonly DraftPiece[], hint: ReadonlySet<string> | null): string {
  const last = pieces[pieces.length - 1];
  const ghost = last === undefined || hint === null ? null : hintStart(rows[last.row]!, last, hint);
  const parts = pieces.map((piece) => ({ piece, text: texts[piece.row]!.slice(piece.start, piece === last && ghost !== null ? ghost : piece.end).trim() })).filter((part) => part.text.length > 0);
  const rect = paddedRows(texts, parts.map((part) => part.piece));
  let out = "";
  for (const [i, part] of parts.entries()) {
    const before = parts[i - 1];
    out += before === undefined ? part.text : `${rect !== null && brokeToken(texts, rect, before.piece, part.piece, before.text, part.text) ? "" : " "}${part.text}`;
  }
  return out.trim();
}

/** The statusline run and the footer under the bottom edge (`Frame.volatile`). */
interface BelowRun {
  readonly status: RowSpan | null;
  readonly footer: RowSpan | null;
}

/** The index of the first named footer row at or after `from` that matches the row, or -1. */
function footerRowIndex(text: string, rows: readonly CompiledFooterRow[], from: number): number {
  if (isBlank(text)) return -1;
  const trimmed = text.trimEnd();
  for (let k = from; k < rows.length; k++) if (rows[k]!.pattern.test(trimmed)) return k;
  return -1;
}

/** The statusline run, the footer, and the named rows under the bottom edge (`Frame.volatile`). */
interface NamedBelowRun extends BelowRun {
  readonly named: readonly NamedRow[];
}

/**
 * The run under the bottom edge with the profile's named footer rows (`idle.volatile.below.footerRows`).
 *
 * The named run sits at the bottom. It starts on a row the FIRST entry of the list matches, set
 * apart by a blank row over it, and every row after it matches a later entry in the list's order
 * (the first entry only once); blank rows may stand between. It is at most `footerMaxRows` tall.
 * Anything else is no named run, and the rows walk as before ({@link walkBelow}) with nothing named.
 *
 * Over an accepted run the rows walk as a statusline with NO footer of their own, so a popup or a
 * dialog between the statusline and the run fails the walk instead of passing as a second footer.
 * With the profile's edge gap (`idle.volatile.below.edgeGap`) that statusline may stand under a few
 * blank rows instead of on the bottom edge, when each of its rows is the profile's status row
 * ({@link gapStatus}). A failed walk names nothing: every row stays in the cues' sight. On a good
 * walk `named` holds the run's rows, and the last statusline row when an entry matches it (a hint on
 * the mode row).
 */
function walkBelowNamed(
  texts: readonly string[],
  bottom: number,
  end: number,
  idle: IdleProfile,
  rows: readonly CompiledFooterRow[],
  gap: CompiledEdgeGap | null,
): NamedBelowRun {
  const below = idle.volatile.below;
  const plain = (): NamedBelowRun => ({ ...walkBelow(texts, bottom, end, below), named: [] });
  if (rows.length === 0) return plain();

  // Up from the last row over blank rows and rows a later entry matches, to the first entry's row.
  let first = end - 1;
  while (first > bottom && (isBlank(texts[first]!) || footerRowIndex(texts[first]!, rows, 1) >= 0)) first--;
  if (first <= bottom + 1 || footerRowIndex(texts[first]!, rows, 0) !== 0 || !isBlank(texts[first - 1]!)) return plain();
  if (end - first > below.footerMaxRows) return plain();

  // Down the run: each row matches an entry at or after the last one, never the first entry again.
  const named: NamedRow[] = [{ row: first, name: rows[0]!.name }];
  let at = 1;
  for (let j = first + 1; j < end; j++) {
    if (isBlank(texts[j]!)) continue;
    const k = footerRowIndex(texts[j]!, rows, at);
    if (k < 0) return plain();
    named.push({ row: j, name: rows[k]!.name });
    at = k;
  }

  let rest = first;
  while (rest > bottom + 1 && isBlank(texts[rest - 1]!)) rest--;
  const walked = walkBelow(texts, bottom, rest, { ...below, footerMaxRows: 0 }).status;
  const status = walked === null && rest > bottom + 1 ? gapStatus(texts, bottom, rest, below.maxRows, gap) : walked;
  if (status === null && rest > bottom + 1) return { status: null, footer: null, named: [] };
  if (status !== null) {
    const k = footerRowIndex(texts[status.last]!, rows, 1);
    if (k >= 0) named.unshift({ row: status.last, name: rows[k]!.name });
  }
  return { status, footer: { first, last: end - 1 }, named };
}

/**
 * The statusline run over a named footer run that does not reach the bottom edge: at most `gap.rows`
 * blank rows straight under the edge, then one run of rows up to `rest` (exclusive), each matching
 * `gap.statusRow`, at most `maxRows` of them. Null with no gap in the profile, no blank row under
 * the edge, too many, a blank row inside the run, or a row the pattern does not match (a popup, a
 * dialog, a person's statusline text).
 *
 * Claude Code 2.1.333 (lab, 2026-12-01): a statusline command that prints an empty line, and one that
 * has not printed yet, both leave one blank row under the bottom edge, and the mode row stands under
 * it, over the agents panel. Issue 885.
 */
function gapStatus(texts: readonly string[], bottom: number, rest: number, maxRows: number, gap: CompiledEdgeGap | null): RowSpan | null {
  if (gap === null) return null;
  let first = bottom + 1;
  while (first < rest && isBlank(texts[first]!)) first++;
  const blank = first - bottom - 1;
  if (blank < 1 || blank > gap.rows || first >= rest || rest - first > maxRows) return null;
  for (let i = first; i < rest; i++) if (isBlank(texts[i]!) || !gap.statusRow.test(texts[i]!.trimEnd())) return null;
  return { first, last: rest - 1 };
}

/**
 * The run under the bottom edge, walked bottom-up from the last non-blank row: an optional footer of
 * at most `footerMaxRows` rows divided off by a blank run, then at most `maxRows` status rows that
 * must reach the bottom edge. Null spans when the rows there do not walk that way (a popup, a
 * dialog, something taller); both null as well when there are no rows at all.
 */
function walkBelow(
  texts: readonly string[],
  bottom: number,
  end: number,
  below: IdleProfile["volatile"]["below"],
): BelowRun {
  let i = end - 1;
  let footer: RowSpan | null = null;

  let j = i;
  let footerRows = 0;
  while (j > bottom && !isBlank(texts[j]!) && footerRows < below.footerMaxRows) {
    footerRows++;
    j--;
  }
  if (footerRows > 0 && j > bottom && isBlank(texts[j]!)) {
    footer = { first: j + 1, last: end - 1 };
    while (j > bottom && isBlank(texts[j]!)) j--;
    i = j;
  }

  const statusLast = i;
  let statusRows = 0;
  while (i > bottom && !isBlank(texts[i]!) && statusRows < below.maxRows) {
    statusRows++;
    i--;
  }
  if (i !== bottom) return { status: null, footer: null };
  return { status: statusRows > 0 ? { first: bottom + 1, last: statusLast } : null, footer };
}

/**
 * The frame whose bottom edge is row `bottom`, or null when that row is no bottom edge or the frame
 * does not close above it.
 *
 * The walk up: rows that are no edge (and rows that are indented, whatever they look like) are the
 * wrapped draft. The first edge row must be the prompt row, then blank padding, then the top edge.
 * Every row crossed, blank or not, counts against `maxDraftRows`, so a stray edge-shaped row far up
 * the transcript cannot close a frame.
 */
export function frameAt(rows: readonly FrameRow[], bottom: number, idle: IdleProfile): Frame | null {
  const c = compile(idle);
  const texts = rows.map(rowText);
  if (idle.frame.walk === "interior") return interiorFrameAt(rows, bottom, idle);
  const bottomText = texts[bottom];
  if (bottomText === undefined || anchored(bottomText, c.bottom) === null) return null;

  const strict = blankTop(idle);
  const budget = idle.frame.maxDraftRows;
  // The text says where the box is (cues.ts `typedIdle`), so its own blank rows and edge-shaped rows do not end it.
  const known = idle.frame.knownText !== undefined;
  // The width an edge row must reach ({@link spansBox}); a blank top edge measures nothing.
  const span = c.top.blank ? null : bottomText;
  /** The edge a row is, a prompt row or a row as wide as the box: a narrower rule is the draft's. */
  const edgeAt = (row: string): "prompt" | "bottom" | "top" | null => {
    const edge = frameEdge(row, idle);
    // Of a known text only the prompt row is an edge: a row of it may have the status row's shape.
    if (known) return edge === "prompt" ? edge : null;
    return edge === null || edge === "prompt" || spansBox(row, span, c.top) ? edge : null;
  };
  let crossed = 0;
  let i = bottom - 1;
  let blankRun = 0;
  while (i >= 0 && edgeAt(texts[i]!) === null && crossed < budget) {
    // A box with blank edges has no edge glyph to stop at: a row with text left of the indent ends
    // it, and so do two blank rows in a row (a blank edge is one row, so a second one is outside).
    if (strict && !interiorRow(texts[i]!, idle)) return null;
    blankRun = isBlank(texts[i]!) ? blankRun + 1 : 0;
    if (strict && !known && blankRun > 1) return null;
    crossed++;
    i--;
  }
  if (i < 0) return null;
  const promptMatch = anchored(texts[i]!, c.prompt);
  if (promptMatch === null) return known ? null : scrolledFrameAt(rows, texts, i, bottom, span, idle);
  const prompt = i;
  i--;
  let top: number;
  let topMatch: RegExpExecArray | null;
  if (c.top.blank) {
    // A blank top edge is the row straight over the prompt row: there is no padding to pass.
    if (i < 0) return null;
    topMatch = anchored(texts[i]!, c.top);
    top = i;
  } else {
    while (i >= 0 && isBlank(texts[i]!) && crossed < budget) {
      crossed++;
      i--;
    }
    if (i < 0) return null;
    topMatch = spansBox(texts[i]!, span, c.top) ? anchored(texts[i]!, c.top) : null;
    top = i;
  }
  if (topMatch === null) return null;

  const anchorsHit: FrameAnchorHit[] = ["top"];
  const label = topMatch.groups?.label?.trim() ?? "";
  if (label.length > 0) anchorsHit.push("label");
  anchorsHit.push("prompt");

  const hole = promptMatch.groups?.draft;
  const holeStart = promptMatch.indices?.groups?.draft?.[0] ?? texts[prompt]!.length;
  if (hole !== undefined) anchorsHit.push("draft");
  // A list drawn inside the box under the prompt row (`commandList` side `inside`) is no draft:
  // its rows stay out of the text, but only under a hole that opens with the entries' own first
  // character (the list opens for that input alone), so a wrapped prose draft whose rows happen
  // to be entry-shaped keeps them.
  const inside = insideList(texts, prompt, bottom, idle.volatile.below.commandList, rows);
  const listed = inside !== null && (hole ?? "").trim().startsWith(inside.entries[0]!.charAt(0)) ? inside : null;
  // A bracketed argument hint after a complete entry (`commandList.argumentHint`) is no draft
  // either: the hole ends where the hint starts, so the read is the command as typed.
  let holeEnd = holeStart + (hole ?? "").length;
  if (listed !== null && idle.volatile.below.commandList?.argumentHint === true) {
    const cut = argumentHintStart(rows[prompt]!, texts[prompt]!, holeStart, holeEnd, rows[bottom], listed.entries);
    if (cut !== null) holeEnd = cut;
  }
  const promptScrolled = c.promptScrollMarker !== null && prompt < bottom - 1 && c.promptScrollMarker.test((hole ?? "").trim());
  const pieces: DraftPiece[] = [];
  const holePiece = promptScrolled ? null : trimmedPiece(prompt, texts[prompt]!, holeStart, holeEnd);
  if (holePiece !== null) pieces.push(holePiece);
  for (let j = prompt + 1; j < bottom; j++) {
    if (listed !== null && j >= listed.first && j <= listed.last) continue;
    const piece = trimmedPiece(j, texts[j]!, 0, texts[j]!.length);
    if (piece !== null) pieces.push(piece);
  }
  const text = draftText(rows, texts, pieces, c.hint);
  if (idle.frame.knownText !== undefined && wsFree(text) !== idle.frame.knownText) return null;
  anchorsHit.push("bottom");

  const placeholder = promptScrolled ? false : readPlaceholder(rows, prompt, holeStart, bottom - 1, text, idle, c.placeholderFg, c.placeholderPatterns, c.flushRight, anchorsHit);

  let end = texts.length;
  while (end > bottom + 1 && isBlank(texts[end - 1]!)) end--;
  // A popup the text opened stands where the statusline does: nothing under the box is a statusline then.
  const popup = c.popupFooter === null ? null : popupUnder(texts, bottom, placeholder ? "" : text, idle.volatile.below.popups, c.popupFooter);
  const { status, footer, named } = popup === null ? walkBelowNamed(texts, bottom, end, idle, c.footerRows, c.edgeGap) : { status: null, footer: null, named: [] };
  const above = bandAbove(texts, top, idle);

  const read: Frame = {
    top,
    bottom,
    label: label.length > 0 ? label : null,
    interior: { first: top + 1, prompt, last: bottom - 1, text },
    placeholder,
    volatile: { above, status, footer, named },
    anchorsHit,
  };
  const frame: Frame = popup === null ? read : { ...read, popup };
  return promptScrolled ? { ...frame, scrolled: true } : frame;
}

/**
 * A box scrolled so far its prompt row is out of view: the top edge's label is the layout's `scroll.marker`.
 * Its rows in view are only the tail of the draft, blank or not; the head stands above them. It is found
 * only where the box with its prompt row would be (the same bottom edge, at most `maxTailRows` over the
 * screen's end, the same walk of the rows under it); the Surface drops it where a dialog cue stands on
 * the screen without it (fold.ts `surfaceOfScreen`), so a transcript echo over a dialog makes no box.
 */
function scrolledFrameAt(rows: readonly FrameRow[], texts: readonly string[], top: number, bottom: number, span: string | null, idle: IdleProfile): Frame | null {
  const marker = idle.frame.scroll?.marker;
  if (marker === undefined || top + 1 >= bottom) return null;
  const c = compile(idle);
  const topMatch = spansBox(texts[top]!, span, c.top) ? anchored(texts[top]!, c.top) : null;
  const label = topMatch?.groups?.label?.trim() ?? "";
  if (!new RegExp(marker, "u").test(label)) return null;
  const pieces: DraftPiece[] = [];
  for (let j = top + 1; j < bottom; j++) {
    const piece = trimmedPiece(j, texts[j]!, 0, texts[j]!.length);
    if (piece !== null) pieces.push(piece);
  }
  let end = texts.length;
  while (end > bottom + 1 && isBlank(texts[end - 1]!)) end--;
  const { status, footer, named } = walkBelowNamed(texts, bottom, end, idle, c.footerRows, c.edgeGap);
  return {
    top,
    bottom,
    label,
    interior: { first: top + 1, prompt: top + 1, last: bottom - 1, text: draftText(rows, texts, pieces, c.hint) },
    placeholder: false,
    volatile: { above: bandAbove(texts, top, idle), status, footer, named },
    anchorsHit: ["top", "label", "bottom"],
    scrolled: true,
  };
}

/**
 * Whether the frame is a box scrolled past its prompt row ({@link scrolledFrameAt}): its top edge carries
 * the layout's `scroll.marker`, and no prompt row is in view. Text always stands above such a view.
 */
export function pastPrompt(frame: Frame): boolean {
  return frame.scrolled === true && !frame.anchorsHit.includes("prompt");
}

/**
 * The whole draft a frame shows: its text, "" for an empty box or one that shows the placeholder. Null
 * when the frame cannot show the whole draft: a box at its scroll height ({@link Frame.scrolled}) shows
 * only a tail. Every reader that takes the box's text as the draft (to show it, restore it, take it
 * back, or compare it with a whole text) reads it here, so a tail is never taken for the draft.
 */
export function wholeDraft(frame: Frame): string | null {
  if (frame.scrolled === true) return null;
  return frame.placeholder ? "" : frame.interior.text;
}

/**
 * The harness's own prompt suggestion in an empty box (Claude Code's grey `cat hello.txt to verify`), or
 * null. Only a profile that says its empty box may show one (`idle.placeholders.anyText`) has any, and only
 * a frame read as a placeholder by the faint attribute or the placeholder colours can show it: on a read
 * with no styling (herdr-core) the placeholder is told only by the profile's fixed hints, so nothing
 * here can say. A fixed hint (`texts`, `prefixes`, `patterns`: `Try "fix lint errors"`, `Press up to
 * edit queued messages`) is the harness talking about itself, not a suggestion, and is never one, on a
 * styled read as well. A box at its scroll height shows a tail, never a suggestion. The words are the
 * harness's text, so a caller cleans them before a person sees them.
 */
export function ghostSuggestion(frame: Frame | null, idle: IdleProfile): string | null {
  if (frame === null || !frame.placeholder || frame.scrolled === true) return null;
  if (idle.placeholders.anyText !== true) return null;
  const text = frame.interior.text;
  if (text.trim().length === 0) return null;
  // The same fixed-hint test the placeholder read uses, with the patterns on for every read.
  if (isPlaceholderText(text, idle, compile(idle).placeholderPatterns)) return null;
  return text;
}

/**
 * The volatile band above a box whose top edge is `top`: up to `volatile.above.maxRows` rows, counted up
 * from the first row of a notice the profile names over the box (`idle.notices`) when one stands there,
 * so the notice's own rows never fill the band and a dialog drawn above it is still read.
 */
function bandAbove(texts: readonly string[], top: number, idle: IdleProfile): { first: number; last: number } | null {
  const notice = readAboveNotice(texts, top, idle.notices ?? [], idle.noticeGaps ?? [], idle.noticeGapItems ?? []);
  const from = notice === null ? top : notice.first;
  const aboveRows = Math.min(idle.volatile.above.maxRows, from);
  return aboveRows > 0 ? { first: from - aboveRows, last: top - 1 } : null;
}

/** The piece a row adds to the draft on the interior walk: the profile's `text` group, or the trimmed row. */
function interiorPiece(row: number, text: string, continuation: RegExp | null): DraftPiece | null {
  if (continuation === null) return trimmedPiece(row, text, 0, text.length);
  const hit = continuation.exec(text.trimEnd());
  const span = hit?.indices?.groups?.text;
  if (hit === null || span === undefined) return null;
  return trimmedPiece(row, text, span[0], keptBorder(text, hit) ?? span[1]);
}

/**
 * The frame of the interior walk (`idle.frame.walk`): `bottom` is the bottom edge, or the last row of
 * an open box. Up from there: the trailer rows the box always draws under the draft, then the draft,
 * to the top edge. The prompt row is the first row under the top edge that matches the prompt anchor;
 * a blank row may match, so a box with no prompt glyph has one. Null when any step fails.
 */
function interiorFrameAt(rows: readonly FrameRow[], bottom: number, idle: IdleProfile): Frame | null {
  const c = compile(idle);
  const texts = rows.map(rowText);
  const bottomText = texts[bottom];
  if (bottomText === undefined) return null;
  const open = c.bottom.open;
  if (!open && anchored(bottomText, c.bottom) === null) return null;
  // Set when the row under the box is not the harness's own: the box then stands only over the typed
  // command's own list (`idle.volatile.below.commandList`), checked once the box's text is read.
  let listed = false;
  // Set when a row under the open box is not one of the footer its layout names.
  let footer: PopupFooter | null = null;
  if (c.interior.under !== null && open) {
    // An open box that names its footer: rows stand under it, and each of them is one of the footer's, or
    // of the popup or command list the box's text opened over the footer, checked once that text is read.
    let end = texts.length;
    while (end > bottom + 1 && isBlank(texts[end - 1]!)) end--;
    const under = c.interior.under;
    if (end === bottom + 1) return null;
    if (!texts.slice(bottom + 1, end).every((t) => under.test(t.trimEnd()))) footer = { pattern: under, maxRows: idle.frame.maxTailRows };
  }
  if (c.interior.under !== null && !open) {
    // The row the harness always draws under its box: the first row there that is not blank. Where
    // the profile says so (`underPainted`), an extension's own status line passes too (paintedFooter).
    const at = texts.findIndex((text, i) => i > bottom && !isBlank(text));
    if (at >= 0 && !c.interior.under.test(texts[at]!.trimEnd()) && !(c.interior.underPainted && paintedFooter(rows, texts, bottom, idle))) {
      if (idle.volatile.below.commandList === undefined && c.popupFooter === null) return null;
      listed = true;
    }
  }
  const budget = idle.frame.maxDraftRows;

  // The last row of the box's interior: the bottom edge itself on an open box.
  let last = open ? bottom : bottom - 1;
  // The trailer's rows, when the layout says they are the box's own key hint (`trailer.hint`).
  let hint: RowSpan | null = null;
  if (c.interior.trailerRow !== null) {
    const padEnd = last;
    let pads = 0;
    while (last >= 0 && c.interior.trailerPad !== null && pads < c.interior.maxPad && c.interior.trailerPad.test(texts[last]!.trimEnd())) {
      pads++;
      last--;
    }
    if (last < 0 || !c.interior.trailerRow.test(texts[last]!.trimEnd())) return null;
    if (idle.frame.trailer?.hint === true) hint = { first: last, last: padEnd };
    last--;
  }

  let top = last;
  if (c.interior.rows !== null) {
    let stop = -1;
    const list = idle.volatile.below.commandList;
    while (top >= 0 && bottom - top <= budget && (c.interior.rows.test(texts[top]!.trimEnd()) || c.top.flush?.test(texts[top]!.trimEnd()) === true)) {
      // A command list drawn in the box's own edge run (`commandList.inEdgeRun`) stands over the top
      // edge: its lowest entry ends the box, and the row under it must be the top edge.
      if (top < last && edgeRunListRow(texts[top]!, list)) {
        stop = top + 1;
        break;
      }
      // Under an open box that names its footer, a blank top edge stands straight over the prompt row and a
      // blank row deeper in is the draft's own.
      // A row that is the top edge and cannot be a prompt row ends the box: a draft's indented rows
      // above it are the transcript's.
      if (anchored(texts[top]!, c.top) !== null && (isBlank(texts[top]!) ? !c.prompt.pattern.test("") && (!(open && c.interior.under !== null) || anchored(texts[top + 1] ?? "", c.prompt) !== null) : anchored(texts[top]!, c.prompt) === null)) {
        stop = top;
        break;
      }
      top--;
    }
    if (stop >= 0) top = stop;
    else top++;
    if (top > last || bottom - top > budget) return null;
  } else {
    // A rule the draft holds is crossed: only a row as wide as the box is its top edge ({@link spansBox}).
    const span = open || c.top.blank ? null : bottomText;
    while (top >= 0 && bottom - top <= budget && !(anchored(texts[top]!, c.top) !== null && spansBox(texts[top]!, span, c.top))) top--;
    if (top < 0 || bottom - top > budget) return null;
  }
  const topMatch = anchored(texts[top]!, c.top);
  if (topMatch === null) return null;

  let prompt = -1;
  let promptMatch: RegExpExecArray | null = null;
  for (let j = top + 1; j <= last; j++) {
    const row = texts[j]!;
    promptMatch = isBlank(row) ? c.prompt.pattern.exec("") : anchored(row, c.prompt);
    if (promptMatch !== null) {
      prompt = j;
      break;
    }
  }
  if (prompt < 0 || promptMatch === null) return null;
  // A sign-in field (`secret`): its label, when it stands over the field, is the row right over the
  // prompt row, and only the prompt row and the rows under it hold what was typed. The rows above
  // are the agent's own words (a login address, the steps), never the draft.
  const secret = idle.frame.secret;
  if (secret?.lead !== undefined && (prompt - 1 <= top || c.secretLead === null || !c.secretLead.test(texts[prompt - 1]!.trimEnd()))) return null;

  const hole = promptMatch.groups?.draft;
  const holeStart = promptMatch.indices?.groups?.draft?.[0] ?? texts[prompt]!.length;
  const promptScrolled = c.promptScrollMarker !== null && prompt < last && c.promptScrollMarker.test((hole ?? "").trim());
  const pieces: DraftPiece[] = [];
  for (let j = secret === undefined ? top + 1 : prompt; j <= last; j++) {
    if (j === prompt && promptScrolled) continue;
    const piece = j === prompt ? trimmedPiece(j, texts[j]!, holeStart, keptBorder(texts[j]!, promptMatch) ?? holeStart + (hole ?? "").length) : interiorPiece(j, texts[j]!, c.interior.continuation);
    // A sign-in field that wraps (`secret.wrap`) holds only its own rows under the prompt row: any
    // other row there is not this screen, and no box is the safe read.
    if (piece === null && j > prompt && secret?.wrap === true && !isBlank(texts[j]!)) return null;
    if (piece !== null) pieces.push(piece);
  }
  const text = draftText(rows, texts, pieces, c.hint);
  const label = topMatch.groups?.label?.trim() ?? "";
  const anchorsHit: FrameAnchorHit[] = ["top"];
  if (label.length > 0) anchorsHit.push("label");
  anchorsHit.push("prompt");
  if (hole !== undefined) anchorsHit.push("draft");
  anchorsHit.push("bottom");
  const placeholder = promptScrolled ? false : readPlaceholder(rows, prompt, holeStart, last, text, idle, c.placeholderFg, c.placeholderPatterns, c.flushRight, anchorsHit);

  const popupFooter = footer ?? c.popupFooter;
  const popup = popupFooter === null ? null : popupUnder(texts, bottom, placeholder ? "" : text, idle.volatile.below.popups, popupFooter);
  // A popup or a list pushed the harness's own row down, or the layout is the box under one only: what stands
  // there must be the popup or the command list the box's text opened.
  if ((listed || idle.frame.popupFooter?.only === true) && popup === null && openListUnder(texts, bottom, text, idle.volatile.below.commandList) === null) return null;
  let end = texts.length;
  while (end > bottom + 1 && isBlank(texts[end - 1]!)) end--;
  if (footer !== null && popup === null) {
    // No popup: only the typed command's own list may stand there, and under it the footer rows and nothing else.
    const list = openListUnder(texts, bottom, text, idle.volatile.below.commandList);
    if (list === null) return null;
    const rest = texts.slice(list.last + 1, end);
    if (rest.length === 0 || rest.length > footer.maxRows || !rest.every((t) => footer.pattern.test(t.trimEnd()))) return null;
  }
  // An open box has no edge to walk a statusline from: rows under it (a widget) stay in the cues' sight.
  const { status, footer: walked, named } = open || popup !== null ? { status: null, footer: null, named: [] } : walkBelowNamed(texts, bottom, end, idle, c.footerRows, c.edgeGap);
  const above = bandAbove(texts, top, idle);

  const baseFrame: Frame = {
    top,
    bottom,
    label: label.length > 0 ? label : null,
    interior: { first: top + 1, prompt, last: open ? bottom : bottom - 1, text },
    placeholder,
    volatile: { above, status, footer: walked, named },
    anchorsHit,
  };
  const read: Frame = popup === null ? baseFrame : { ...baseFrame, popup };
  const frame: Frame = promptScrolled ? { ...read, scrolled: true } : read;
  const hinted = hint === null ? frame : { ...frame, hint };
  // The layout's own prompt glyph (`ownPrompt`): only on a box whose every row the profile's `rows` named.
  return idle.frame.ownPrompt === true && c.interior.rows !== null ? { ...hinted, ownPrompt: { row: prompt, end: holeStart } } : hinted;
}

const compiledDialogRows = new WeakMap<IdleProfile, readonly RegExp[]>();

/**
 * Whether a row of the screen matches one of the profile's `idle.dialogRows`: a dialog Collie does not
 * read holds the keys. The caller asks only of a screen with no box. False for a profile with none.
 */
export function dialogRowShown(rows: readonly FrameRow[], idle: IdleProfile): boolean {
  const sources = idle.dialogRows;
  if (sources === undefined || sources.length === 0) return false;
  let patterns = compiledDialogRows.get(idle);
  if (patterns === undefined) {
    patterns = sources.map((source) => new RegExp(source, "u"));
    compiledDialogRows.set(idle, patterns);
  }
  return rows.some((row) => {
    const text = rowText(row).trim();
    return text.length > 0 && patterns.some((pattern) => pattern.test(text));
  });
}

const compiledOtherScreens = new WeakMap<IdleProfile, readonly RegExp[]>();

/**
 * Whether a row under the box matches one of the profile's `idle.volatile.below.otherScreens`: the box
 * belongs to another screen of the harness, or the keys act on something else (Claude Code's agent view
 * and its agents panel with an agent picked, issue 879). False for a profile with none.
 */
export function otherScreenUnder(rows: readonly FrameRow[], frame: Frame, idle: IdleProfile): boolean {
  const screens = idle.volatile.below.otherScreens;
  if (screens === undefined || screens.length === 0) return false;
  let patterns = compiledOtherScreens.get(idle);
  if (patterns === undefined) {
    patterns = screens.map((screen) => new RegExp(screen.pattern, "u"));
    compiledOtherScreens.set(idle, patterns);
  }
  for (let i = frame.bottom + 1; i < rows.length; i++) {
    const text = rowText(rows[i]!).trimEnd();
    if (text.length > 0 && patterns.some((pattern) => pattern.test(text))) return true;
  }
  return false;
}

type UnfocusedForm = Record<keyof NonNullable<IdleProfile["unfocusedForm"]>, RegExp>;

const compiledForms = new WeakMap<IdleProfile, UnfocusedForm>();

function formPatterns(idle: IdleProfile): UnfocusedForm | undefined {
  const form = idle.unfocusedForm;
  if (form === undefined) return undefined;
  let patterns = compiledForms.get(idle);
  if (patterns === undefined) {
    patterns = { title: new RegExp(form.title, "u"), pointer: new RegExp(form.pointer, "u"), submit: new RegExp(form.submit, "u"), end: new RegExp(form.end, "u") };
    compiledForms.set(idle, patterns);
  }
  return patterns;
}

/**
 * Whether the form whose title row is at `at` (`idle.unfocusedForm`) stands on screen without the keys:
 * no row of it carries the pointer, its submit row is drawn and its bottom edge stands above the box. A
 * form that is cut or unknown keeps the box covered, and so does one with no submit row, which may hold
 * the keys and draw no pointer.
 */
function unfocusedForm(rows: readonly FrameRow[], at: number, top: number, form: UnfocusedForm): boolean {
  let submittable = false;
  for (let i = at + 1; i < top && i < rows.length; i++) {
    const text = rowText(rows[i]!).trimEnd();
    if (form.pointer.test(text)) return false;
    if (form.submit.test(text)) submittable = true;
    if (form.end.test(text)) return submittable;
  }
  return false;
}

const compiledOverlays = new WeakMap<IdleProfile, readonly RegExp[]>();

function overlayPatterns(idle: IdleProfile): readonly RegExp[] {
  const sources = idle.overlayRows;
  if (sources === undefined || sources.length === 0) return [];
  let patterns = compiledOverlays.get(idle);
  if (patterns === undefined) {
    patterns = sources.map((source) => new RegExp(source, "u"));
    compiledOverlays.set(idle, patterns);
  }
  return patterns;
}

/**
 * Whether a dialog is drawn over the screen above the frame: a row above the top edge matches one of
 * the profile's `overlayRows`, or is the title of its `unfocusedForm` and that form may hold the keys. The
 * box stays on screen under such a dialog, so the frame alone would read free. False for a profile with
 * neither.
 */
export function coveredFrame(rows: readonly FrameRow[], frame: Pick<Frame, "top">, idle: IdleProfile): boolean {
  const patterns = overlayPatterns(idle);
  const form = formPatterns(idle);
  if (patterns.length === 0 && form === undefined) return false;
  for (let i = 0; i < frame.top && i < rows.length; i++) {
    const text = rowText(rows[i]!).trimEnd();
    if (text.length === 0) continue;
    if (form?.title.test(text) === true) {
      if (!unfocusedForm(rows, i, frame.top, form)) return true;
    } else if (patterns.some((pattern) => pattern.test(text))) return true;
  }
  return false;
}

/**
 * Whether one of `indices` (a screen with no frame: the tail cluster the modal cues read) matches a
 * profile's `overlayRows`. A full-screen picker has no box at all, and its footer is the profile's
 * strong word that a dialog holds the screen. False for a profile with no such rows.
 */
export function overlayInRows(rows: readonly FrameRow[], indices: readonly number[], idle: IdleProfile): boolean {
  const patterns = overlayPatterns(idle);
  if (patterns.length === 0) return false;
  return indices.some((i) => {
    const text = rowText(rows[i]!).trimEnd();
    return text.length > 0 && patterns.some((pattern) => pattern.test(text));
  });
}

/**
 * The input frame on a screen read, or null.
 *
 * The bottom edge is the lowest row that matches the bottom anchor at its column, at most
 * `maxTailRows` rows above the last non-blank row. Only that row is tried: when its frame does not
 * close, there is no frame. A box higher up is an echo in the transcript, not the live one. A box
 * with blank edges (no edge glyphs) is read strictly: every interior row is blank or indented, the
 * blank top edge sits straight over the prompt row, and two blank rows in a row end the box.
 */
export function findInputFrame(rows: readonly FrameRow[], idle: IdleProfile): Frame | null {
  const alternates = idle.frameAlternates === undefined ? [] : alternatesOf(idle);
  // A layout that `precedes` the main one is the narrower shape of a screen the main one also reads.
  for (const alternate of alternates) {
    if (alternate.frame.precedes !== true) continue;
    const hit = findLayout(rows, alternate);
    if (hit !== null) return answerBox(atScroll(rows, hit, alternate), alternate);
  }
  const found = findLayout(rows, idle);
  if (found !== null) return answerBox(atScroll(rows, found, idle), idle);
  for (const alternate of alternates) {
    if (alternate.frame.precedes === true) continue;
    const hit = findLayout(rows, alternate);
    if (hit !== null) return answerBox(atScroll(rows, hit, alternate), alternate);
  }
  return null;
}

/** A {@link Frame} while {@link answerBox} adds its layout's answer fields. */
type FrameDraft = { -readonly [K in keyof Frame]: Frame[K] };

/** The frame with what its layout says a box that answers a question takes (`answers`, `submit`, `newlineSubmits`, `secret`). */
function answerBox(frame: Frame, idle: IdleProfile): Frame {
  const { answers, submit, newlineSubmits, secret } = idle.frame;
  if (answers === undefined && submit === undefined && newlineSubmits === undefined && secret === undefined) return frame;
  const boxed: FrameDraft = { ...frame };
  if (answers === true) boxed.answers = answers;
  if (submit !== undefined) boxed.submit = submit;
  if (newlineSubmits === true) boxed.newlineSubmits = newlineSubmits;
  if (secret !== undefined) {
    const { lead: _lead, ...drawn } = secret;
    boxed.secret = drawn;
  }
  return boxed;
}

/**
 * The frame marked {@link Frame.scrolled} when its layout scrolls and it shows at least the layout's
 * scroll height in draft rows (`scroll.rows`): the non-blank rows from the prompt row down to the
 * interior's last row. A frame {@link scrolledFrameAt} found is marked already; `scroll.marker` alone
 * decides it, never this count.
 */
function atScroll(rows: readonly FrameRow[], frame: Frame, idle: IdleProfile): Frame {
  const scroll = idle.frame.scroll;
  if (scroll === undefined || frame.placeholder) return frame;
  let drawn = 0;
  for (let j = frame.interior.prompt; j <= frame.interior.last && j < rows.length; j++) if (!isBlank(rowText(rows[j]!))) drawn++;
  return drawn >= scroll.rows ? { ...frame, scrolled: true } : frame;
}

const compiledAlternates = new WeakMap<IdleProfile, readonly IdleProfile[]>();

/** The profile's other frame shapes, each as an idle block of its own with the main shape swapped for it. */
function alternatesOf(idle: IdleProfile): readonly IdleProfile[] {
  const known = compiledAlternates.get(idle);
  if (known !== undefined) return known;
  const list = (idle.frameAlternates ?? []).map((frame): IdleProfile => Object.assign({}, idle, { frame, frameAlternates: undefined }));
  compiledAlternates.set(idle, list);
  return list;
}

/**
 * The frame of an open box over the last non-blank row `end - 1`. Each row passed over on the way up
 * is blank or a row the profile's `rows` pattern does not accept: a row the box draws (an edge, a draft
 * row) is never passed, so a read cut inside the box still finds no frame.
 *
 * Under the box there are at most `maxTailRows` rows of anything. A profile that names `maxWidgetRows`
 * (an extension may draw a widget of that many rows under the box) also finds the box past that reach,
 * but only over a run of painted rows, no blank row among them, none of them a row of the command list
 * ({@link widgetRun}). A welcome card higher up the screen is set apart by blank rows, and a list is read
 * by {@link listedLayout}, which asks whose list it is.
 */
function openFrame(rows: readonly FrameRow[], end: number, idle: IdleProfile): Frame | null {
  const under = compile(idle).interior.rows;
  const reach = Math.max(idle.frame.maxTailRows, idle.frame.maxWidgetRows ?? 0, popupReach(idle));
  for (let b = end - 1; b >= 0 && end - 1 - b <= reach; b--) {
    const frame = interiorFrameAt(rows, b, idle);
    if (frame !== null) return end - 1 - b <= idle.frame.maxTailRows || (idle.frame.maxWidgetRows !== undefined && widgetRun(rows, b, end, idle)) || popupRun(rows, frame, idle) ? frame : null;
    const text = rowText(rows[b]!);
    if (under === null || (!isBlank(text) && under.test(text.trimEnd()))) return null;
  }
  return null;
}

const BLANK_BUT_SCROLLBAR = /^\s+[│┃]$/u;

/**
 * Whether the rows under an open box's last row `bottom` to the screen's last row `end - 1` are an
 * extension's widget: painted rows all the way (no blank one, nor one blank but for the scrollbar cell of a
 * full-screen transcript: a finished card up there is no box), none of them an entry of the profile's
 * command list. The caller has bounded their number by `maxWidgetRows`.
 */
function widgetRun(rows: readonly FrameRow[], bottom: number, end: number, idle: IdleProfile): boolean {
  const texts = rows.map(rowText);
  if (texts.slice(bottom, end).some((text) => BLANK_BUT_SCROLLBAR.test(text))) return false;
  for (let i = bottom + 1; i < end; i++) if (isBlank(texts[i]!)) return false;
  return !anyListRow(texts, bottom + 1, end - 1, idle.volatile.below.commandList);
}

/**
 * Whether the rows under the open box's last row are the typeahead popup that the box's text opened
 * ({@link popupUnder}). A popup may be as tall as a widget and its rows may read as entries of the command
 * list (a label and a description column), which {@link widgetRun} refuses; the text that opened it is what
 * tells them apart.
 */
function popupRun(rows: readonly FrameRow[], frame: Frame, idle: IdleProfile): boolean {
  return frame.popup !== undefined || popupUnder(rows.map(rowText), frame.bottom, frame.interior.text, idle.volatile.below.popups) !== null;
}

/** How many rows may stand under a box whose layout names `popupFooter`: the tallest popup and those rows. 0 on any other. */
function popupReach(idle: IdleProfile): number {
  const footer = idle.frame.popupFooter;
  return footer === undefined ? 0 : (idle.volatile.below.popups?.maxRows ?? 0) + footer.maxRows;
}

/**
 * The open box of a layout that stands over a popup or command list only (`popupFooter.only`). No row the
 * harness draws ends such a box and a popup's rows are indented as a draft's are, so every row in reach is
 * tried as its last one, and the box is found when exactly one of them reads. Of two readings, the one whose
 * popup points at the text's own last name ({@link PopupRead.named}) is the box: a path that wrapped mid-name
 * also reads as cut at the wrap, with its last row in the popup. Two readings are no box otherwise.
 */
function overPopupFrame(rows: readonly FrameRow[], end: number, idle: IdleProfile): Frame | null {
  const bottoms = new Set(listedBottoms(rows.map(rowText), end, LISTED_REACH, idle.volatile.below.commandList));
  for (let b = end - 2; b >= 0 && end - 1 - b <= popupReach(idle); b--) bottoms.add(b);
  const found = [...bottoms].flatMap((b) => interiorFrameAt(rows, b, idle) ?? []);
  const box = found.length === 1 ? found : found.filter((frame) => frame.popup?.named === true);
  return box.length === 1 ? box[0]! : null;
}

function findLayout(rows: readonly FrameRow[], idle: IdleProfile): Frame | null {
  const c = compile(idle);
  let end = rows.length;
  while (end > 0 && isBlank(rowText(rows[end - 1]!))) end--;
  // An open box has no bottom edge: its last row is the last row of the screen, or a row at most
  // `maxTailRows` above it when rows the box never draws stand under it (an extension's widget, #468),
  // or up to `maxWidgetRows` above it when those rows are one unbroken run of a widget ({@link openFrame}).
  if (idle.frame.popupFooter?.only === true) return overPopupFrame(rows, end, idle);
  if (c.bottom.open) return openFrame(rows, end, idle) ?? listedLayout(rows, end, idle);
  for (let b = end - 1; b >= 0 && end - 1 - b <= idle.frame.maxTailRows; b--) {
    if (anchored(rowText(rows[b]!), c.bottom) !== null) return frameAt(rows, b, idle) ?? wrappedEdgeFrame(rows, b, idle);
  }
  // Past that reach only under a popup the text opened (`popupFooter`): the lowest edge there, or none.
  for (let b = end - 2 - idle.frame.maxTailRows; b >= 0 && end - 1 - b <= popupReach(idle); b--) {
    if (anchored(rowText(rows[b]!), c.bottom) === null) continue;
    const frame = frameAt(rows, b, idle);
    if (frame?.popup !== undefined) return frame;
    break;
  }
  return listedLayout(rows, end, idle);
}

/**
 * The frame over a bottom edge that wrapped (`idle.frame.bottomWraps`, #838), when the frame at the lowest
 * edge-shaped row `lowest` did not close. On a narrow pane Codex wraps its status row, and the row it wraps
 * onto has the edge's shape too, so the walk up from it meets the real edge where the prompt row should be.
 * One row up at a time, at most `bottomWraps` rows: the row there must have the edge's shape and be full
 * where the row under it goes on ({@link wrapsOnto}), and the frame must close at it with every check of
 * {@link frameAt}. The rows under that edge then walk as status rows, and the wrapped ones are named in
 * {@link Frame.bottomWrap}, where the modal cues still read them. Any other reason the lowest frame
 * failed finds no box, as before, and so does a run of edge-shaped rows taller than the bound.
 */
function wrappedEdgeFrame(rows: readonly FrameRow[], lowest: number, idle: IdleProfile): Frame | null {
  const wraps = idle.frame.bottomWraps ?? 0;
  if (wraps === 0 || idle.frame.walk === "interior") return null;
  const c = compile(idle);
  const texts = rows.map(rowText);
  const width = Math.max(...texts.map(displayWidth));
  for (let k = 1; k <= wraps; k++) {
    const edge = lowest - k;
    if (edge < 0 || anchored(texts[edge]!, c.bottom) === null || !wrapsOnto(texts[edge]!, texts[edge + 1]!, width)) return null;
    const frame = frameAt(rows, edge, idle);
    if (frame !== null) return { ...frame, bottomWrap: { first: edge + 1, last: lowest } };
  }
  return null;
}

/**
 * Whether row `lower` can be the soft wrap of row `upper` on a screen `width` cells wide (its widest row,
 * the most a read tells): the first word of `lower` would not have fit after `upper`'s last cell, with
 * its space, or straight on after a hyphen the wrap broke at. A harness wraps greedily, so a row that
 * had room for that word was not wrapped onto the next one. One cell of slack, for a glyph the harness
 * measures one cell differently from {@link displayWidth}. An unpadded read whose widest row is `upper`
 * passes whatever follows: there the edge's shape, the frame's own checks and the modal cues on the
 * wrapped rows ({@link Frame.bottomWrap}) are what hold.
 */
function wrapsOnto(upper: string, lower: string, width: number): boolean {
  const head = upper.trimEnd();
  const need = (head.endsWith("-") ? 0 : 1) + displayWidth(firstToken(lower.trim()));
  return width - displayWidth(head) <= need;
}

/** How far up from the screen's end a box past its own command list is looked for: a list and its footer are never taller. */
const LISTED_REACH = 64;

/**
 * The box over the typed command's own list (`idle.volatile.below.commandList`), when the search at the
 * screen's end found none: a list taller than `maxTailRows` pushes the box's bottom edge, or an open
 * box's last row, out of that search's reach. The row right over the list is tried as that edge, and
 * the box found there is kept only when the list is the box's own ({@link openListUnder}): its pointer
 * rests on exactly the box's text, or the profile's `leadOpens` says the text opened it, whatever the
 * pointer rests on. A list that points at another command on a profile with no `leadOpens`, or at none,
 * finds no box here.
 */
function listedLayout(rows: readonly FrameRow[], end: number, idle: IdleProfile): Frame | null {
  const list = idle.volatile.below.commandList;
  if (list === undefined) return null;
  const texts = rows.map(rowText);
  const c = compile(idle);
  for (const bottom of listedBottoms(texts, end, LISTED_REACH, list)) {
    const frame = c.bottom.open ? interiorFrameAt(rows, bottom, idle) : anchored(texts[bottom]!, c.bottom) === null ? null : frameAt(rows, bottom, idle);
    if (frame !== null && !frame.placeholder && openListUnder(texts, bottom, frame.interior.text, list) !== null) return frame;
  }
  return null;
}
