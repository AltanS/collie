// The Profile: everything Collie knows about ONE harness's input box, as data (M56 spec 02,
// experiments/reader-stability/ARCHITECTURE.md section 4). One JSON file per harness in `profiles/`,
// keyed by version range, with a status. This module is pure and imports no DOM and no Bun API, so
// the bridge imports it the way `bridge/crew-level-contract.test.ts` imports `lib/crew-level.ts`.
//
// It never names a harness: the ids come from the files (`profiles/index.ts`), and a CI test
// (`no-harness-names.test.ts`) keeps it that way. The version comes from the binary, never from the
// screen; `versionFromOutput` is the one reading rule, shared with whoever runs the version command.
//
// The frame module (`frame.ts`, spec 03) reads the `idle` anchors; the Surface fold (spec 04) will
// read the rest.

import { asJsonNumber, asJsonObject, asJsonString, type JsonObject, type JsonValue } from "../json";
import { compareSemver } from "../semver";
import { EDGE_KINDS, type EdgeProfile } from "./edges";
import { HOLD_DECISIONS, HOLD_GRACE_MS, type HoldProfile } from "./hold";
import { PROFILE_FILES } from "./profiles/index";

export type ProfileStatus = "verified" | "provisional" | "revoked";
export type HookKind = "edge" | "ask";
/**
 * What Enter does while a turn runs: `queues` (the text waits for the turn's end), `steers` (the text
 * goes into the running turn), `submits` or `ignored`. The Send Protocol presses Enter into a turn
 * only on `queues`; on any other mode it presses `keys.queueKey` when the profile names one. A
 * harness whose Enter steers may name a submit key that is not Enter at all (Codex: Tab sends on an
 * idle box and queues in a turn), so no send of text ever presses Enter there.
 */
export type EnterWhileRunning = "queues" | "steers" | "submits" | "ignored";
/**
 * What the commit key does to a command (a text with a reserved lead) entered while a turn runs, as
 * the lab measured it (M56 spec 15): `queues` (the harness draws it as a queued row and runs it after
 * the turn), `runs` (at once), `drops` or `steers`. Only `queues` lets a command take the native
 * queued path; on any other mode, or with the field absent, Collie holds the command until the pane
 * reads free.
 */
export type CommandWhileRunning = "queues" | "runs" | "drops" | "steers";

/** A queued message as the harness draws it (see `keys.queuedRow`). */
export interface QueuedRow {
  /** A regular expression source for the row that starts the text, with the named group `text`. */
  readonly pattern: string;
  /** A regular expression source for the hint row by the queued texts. */
  readonly hint: string;
  /** How many blank rows may stand between the queued texts and the hint. */
  readonly hintGap: number;
  /**
   * The hint row stands over the queued texts, not under them: the witness reads downward from it.
   * Muse draws its queue that way (lab, Muse Code 1.4.10, 2026-10-18). Absent: under, as Claude
   * Code and Codex draw it.
   */
  readonly hintAbove?: boolean;
  /**
   * A regular expression source for the rows of another kind of entry the harness draws in the same
   * block, between the texts and the hint: they are passed over, with the indented rows they wrapped
   * onto. pi 1.3.0 draws its `Follow-up: <line>` rows between its `Steering: <line>` rows and the
   * `↳ Alt+Up` hint (live rerun 2026-10-23). Optional: without it the texts stand right by the hint.
   * With a `header`, it names the header of another block stacked over the same hint: the texts under
   * it are that block's. OMP 18.6.1 draws `Steering · 1` / `1. say banana` / `After yield · 1` /
   * `1. ok` / `└ Alt+↑ to edit`, one hint under both blocks (live rerun 2026-10-23, second pass).
   */
  readonly between?: string;
  /**
   * A regular expression source for the header row over the first text, when the hint stands under
   * the texts: the block counts only under such a row. OMP 18.6.1 draws one block shape for two
   * things, `After yield · N` over its queued texts and `Steering · N` over a steer that waits for
   * the turn's next step (live rerun 2026-10-23), the same `N. <line>` rows and `└ Alt+↑ to edit`
   * hint under both. Optional; never with `hintAbove`, where the hint is the header.
   */
  readonly header?: string;
}

/**
 * One way the harness shows that a steer reached the running turn (see `keys.steerWitness`, M69). Each
 * read after the steer key asks every witness; one that holds says `steered`. Three shapes, by field:
 *
 * - `hint` set: a block drawn like a queued row (see {@link QueuedRow}): a hint row and, by it, the rows
 *   that hold the texts, each starting on a row `pattern` matches (with the named group `text`).
 * - `transcript: true`: the text itself as a row above the box, a row `pattern` matches whose group
 *   `text` (with the rows it wrapped onto) is the whole text. It counts only when there are more such
 *   rows than on the read the steer key was bound to, no queued row of the profile holds the text, and
 *   the box let the text go (it reads empty or holds other text).
 * - neither: a marker row `pattern` matches (no group `text`) above the box, more of them than on the
 *   read the steer key was bound to, and the box let the text go.
 */
export interface SteerWitness {
  /** A regular expression source for the row. */
  readonly pattern: string;
  /** With a hint: the hint row of the block, as in {@link QueuedRow.hint}. */
  readonly hint?: string;
  /** With a hint: how many blank rows may stand between the texts and the hint. */
  readonly hintGap?: number;
  /** With a hint: the hint stands over the texts, as in {@link QueuedRow.hintAbove}. */
  readonly hintAbove?: boolean;
  /** With a hint: the rows of another entry that may stand in the block, as in {@link QueuedRow.between}. */
  readonly between?: string;
  /** With a hint under the texts: the header row over them, as in {@link QueuedRow.header}. */
  readonly header?: string;
  /** The text itself as a transcript row above the box (see above). */
  readonly transcript?: true;
}

export interface VersionRange {
  /** `X.Y.Z - X.Y.Z`, both ends included. The upper end may be `*`. */
  readonly range: string;
  /** The lower end of `range`, parsed. */
  readonly low: string;
  /** The upper end of `range`, parsed. Null for `*`, no upper end. */
  readonly high: string | null;
  readonly status: ProfileStatus;
  /** The newest version a person or the lab proved this range against, or null. */
  readonly verifiedThrough: string | null;
  /** The day of that proof (`YYYY-MM-DD`), or null. */
  readonly verifiedOn: string | null;
}

/**
 * A frame anchor: a row pattern, the display cells it must span, and the column it starts in. A
 * `blank` anchor is a row with no text at all (a box drawn with a fill colour and no edge glyphs);
 * its pattern must match the empty string.
 */
export interface FrameAnchor {
  /** A regular expression source, matched against the row text with its trailing space cut and its
   *  leading `column` spaces kept. The top anchor may hold a named group `label` (the words on the
   *  edge); the prompt anchor must hold `draft` (the hole). */
  readonly pattern: string;
  readonly minCells?: number;
  /** The row's text starts in exactly this column: that many spaces, then a character that is no space.
   *  With `maxColumn`, in any column from this one to that one. */
  readonly column: number;
  /** The last column the row's text may start in. For a box that moves sideways (a splash screen
   *  centres it). Optional. */
  readonly maxColumn?: number;
  /** The edge is a blank row. Only the top and bottom anchors may be blank. */
  readonly blank?: true;
  /**
   * The blank top anchor only: a row of the transcript that may stand straight over the box, with no blank
   * row between them (omp 19.9.0 full screen: its `※ recap:` line, or a row the scrollbar ends). It must match
   * no row of an open card.
   */
  readonly flush?: string;
  /**
   * The bottom anchor only, on the interior walk: the box has no bottom edge and ends on the last
   * non-blank row of the screen. The anchor's pattern is not read.
   */
  readonly open?: true;
}

/** A notice the harness draws above its live box (`idle.notices`), read by surface/notice.ts. */
export interface NoticeHead {
  /** A regular expression source, matched on the notice's first row with its trailing spaces cut: it must not need a trailing space. */
  readonly head: string;
  /**
   * True for a head that may stand over a body: after its continuation rows and a blank row, rows
   * indented by two spaces or more, down to the key block. Optional.
   */
  readonly body?: true;
  /**
   * True for a head whose key block prints single letters (`y: Yes   n: No`) instead of digits: the
   * reader takes lettered keys under this head and no other, and digits under it no more. Optional.
   */
  readonly letters?: true;
}

/**
 * One item of a gap row (`idle.noticeGapItems`) as the harness prints it: a stem, then the rest. A
 * narrow pane may cut the item short with "…" anywhere after its stem, so the stem is the least of it
 * that must show. `{n}` in the rest stands for a token count as Claude Code prints it (`12`, `48.3k`).
 */
export interface NoticeGapItem {
  readonly stem: string;
  readonly rest: string;
}

/** A named row under the box (`idle.volatile.below.footerRows`). */
export interface FooterRow {
  /** What the row is, for a trace or a log line. */
  readonly name: string;
  /** A regular expression source, matched on the row with its trailing space cut. */
  readonly pattern: string;
  /**
   * True for a row the harness adds, drops or redraws on its own while the box keeps the keys
   * (Claude Code's agents panel gains a row when a background agent starts or resumes, and loses it
   * when one ends). The Send Protocol leaves such a row out of its count of the rows under the box,
   * but only on a read whose frame walk accepted it inside the named footer run
   * (`Frame.volatile.named`): a row that only looks like one, outside an accepted run, still counts.
   * Optional.
   */
  readonly chrome?: true;
}

/**
 * Blank rows the harness may leave between its box's bottom edge and its own status rows, over a named
 * footer run (`idle.volatile.below.edgeGap`). Claude Code keeps a row for a statusline that prints an
 * empty line, or that has not printed yet, and draws its mode row under that row.
 */
export interface EdgeGap {
  /** At most this many blank rows straight under the bottom edge: 1 or 2. */
  readonly rows: number;
  /**
   * A regular expression source, matched on each row between the gap and the named footer run with its
   * trailing space cut (Claude Code's mode row). A row it does not match fails the walk.
   */
  readonly statusRow: string;
}

/**
 * A row under a box that says the box belongs to another screen of the harness, not to the
 * conversation (`idle.volatile.below.otherScreens`).
 */
export interface OtherScreenRow {
  /** The screen in plain words, for the receipt's detail: "agents screen". */
  readonly name: string;
  /** A regular expression source, matched on the row with its trailing space cut. */
  readonly pattern: string;
}

/**
 * The harness's own completion list for a slash command (`idle.volatile.below.commandList`), drawn
 * in the rows at the box while the box holds the command: one entry per row, the command in the
 * left column and its description in a second column, a long description wrapped onto rows indented
 * to that column. A pointer marks the entry Enter picks. Each source is matched on a row with its
 * trailing space cut; `pointer` and `entry` hold the command in the named group `command`.
 */
export interface CommandListRows {
  /**
   * The highlighted entry: the pointer glyph, the command, and maybe its description. It may hold the
   * named group `alias`: another name the harness lists beside the command and runs as that same
   * command (`/clear (new)`, listed for a typed `/new`), written without the command's leading marks,
   * which it takes from the command. Name the group only where the harness draws its aliases in that
   * place and no other text can stand there.
   */
  readonly pointer: string;
  /** Any other entry: the command, and maybe its description; it may hold the group `alias` too. */
  readonly entry: string;
  /** A row of the list that is no entry, under an entry: a wrapped description, or a count row ("(1/24)"). */
  readonly wrapped: string;
  /**
   * The lead the list leaves off its commands: a list that shows `model` for `/model` names `/` here,
   * and the pointed command reads as the lead and the name. Optional: with none, the group `command`
   * is the command as typed.
   */
  readonly lead?: string;
  /**
   * Where the harness draws the list at the box: under its bottom edge, over its top edge, or
   * inside it, between the prompt row and the bottom edge. Optional: under and above, under first.
   */
  readonly sides?: readonly CommandListSide[];
  /**
   * The harness's own rows that may stand between the box's bottom edge and a list drawn under the box
   * (a wrapped `⚠ …` warning banner): the first row matches `pattern`, no row in the header is blank,
   * and the header is at most `maxRows` tall. The rows are left in place for modal cues, so a dialog
   * cue there still stops a send. Optional: with none, the list opens on the row straight under the edge.
   */
  readonly header?: CommandListHeader;
  /**
   * The harness's own rows that stay on screen under a list drawn under the box (a folder row and a
   * stats row): the first row after the list matches `pattern`, and from it to the screen's last row
   * the rows are one run with no blank row, at most `maxRows` tall. Optional: with none, the list runs
   * to the screen's last row.
   */
  readonly footer?: CommandListFooter;
  /**
   * Prefixes the harness lists some commands under, with the bare name after them: OMP lists a skill
   * as `skill:<name>`. A pointer on `<namespace><name>` also stands for the typed `<lead><name>`, but
   * only when no entry of the list is `<lead><name>` itself. A profile names a namespace only when the
   * harness runs the pointed entry on Enter and lists `<namespace><name>` for a typed `<lead><name>`
   * only when no command of that name exists, so both spellings run the same entry. Optional.
   */
  readonly namespaces?: readonly string[];
  /**
   * The highlighted entry carries no pointer glyph: it is the entry-shaped row whose command run
   * is painted bold, and `pointer` then names the same shape as `entry`. A read with no styled
   * rows at hand finds no pointer on such a list, never a guessed one. Optional.
   */
  readonly pointerBold?: boolean;
  /**
   * The highlighted entry carries no pointer glyph: it is the one entry-shaped row whose command
   * stands on a background other than the box's own fill (what the box's top edge row paints in the
   * column where the command starts), and `pointer` then names the same shape as `entry`. Every other
   * entry sits on that fill. A read with no styled rows at hand finds no pointer, and one with more
   * than one entry off the fill finds no list. Never with `pointerBold`. Optional.
   */
  readonly pointerFill?: boolean;
  /**
   * The list is drawn in the box's own edge run, right over its top edge: its rows carry the box's
   * edge glyph, so the interior walk (`idle.frame.walk`) ends at the list's lowest entry and the top
   * edge is the row under it. A command is then pressed over such a list only when the list's pointer
   * is read and rests on the typed command. Needs the side `above`. Optional.
   */
  readonly inEdgeRun?: boolean;
  /**
   * The harness paints a bracketed argument hint (` [<model-id>]`) after a complete command in
   * the box, in the bottom rule's colour, and takes it away the moment an argument is typed: it
   * is no draft text, so the frame leaves it out of the draft it reads. Only a trailing bracketed
   * run in that colour after one of the inside list's own entries is left out; a bracketed run
   * typed in the draft's own colour stays. Optional.
   */
  readonly argumentHint?: boolean;
  /**
   * Once a space follows the command word the list under the box is that command's list of
   * arguments (OMP's `/goal` lists `pause`, `resume`, ...). A pointer on exactly the argument
   * already typed is then the typed command's own typeahead, as a pointer on the typed command
   * is for a bare command: Enter runs what is typed. A list that holds the command word itself
   * is the list of commands and never reads this way. A profile names it only where a lab run
   * showed Enter run the typed text with that list open. Optional.
   */
  readonly argumentList?: boolean;
  /**
   * The harness draws a fuzzy list under the box for any text that starts with the lead (OMP's
   * `/help` lists ten commands that match it in part, the pointer on the first), so the list is the
   * text's own popup whatever it points at. The Surface leaves its rows out of the cue read, and a
   * box under a list as tall as the harness draws it is still found. Whether Enter would run what is
   * typed stays the pointer's question ({@link pointsAt}). Needs `lead`. A profile names it only
   * where a lab run showed that list under every text that starts with the lead. Optional.
   */
  readonly leadOpens?: boolean;
  /**
   * A list left on screen under an EMPTY box is stale: the harness did not redraw the rows after the
   * text that opened the list was cleared (OMP 18.12.6 keeps `❯ ↻ loop` under the box after a cancelled
   * `//comment`), and the rows go with the next key typed. The rows under the box count none of its
   * rows, so the probe character that closes the list does not read as a screen that moved. A profile
   * names it only where a lab run showed the row go at the next key. Optional.
   */
  readonly staleWhenEmpty?: boolean;
  /**
   * A regular expression source for a box text that opens no command list. The harness draws a popup of
   * another kind under such a text, and its rows can look like a list's entries: OMP completes a file
   * path at the start of the box (`/home/me/pic.png`, `~/pic.png`, `./pic.png`, `@/tmp/pic.png`) with a
   * popup of file names, one `❯ pic.png` row for the path of one file, and a file name has the shape of a
   * command. A box whose text matches reads no command list, so the row under it is no list pointing at
   * another command and Enter there is not refused for it. Matched on the box's text, the rows of a
   * wrapped draft joined. A profile names it only where a lab run showed that popup under the text. Optional.
   */
  readonly notForText?: string;
}

/**
 * One typeahead popup the harness draws under the box for the text's last word (OMP's `@` file popup, the
 * `#` issue and pull request popup, the `:` emoji popup). It is the text's own popup, not a dialog.
 */
export interface PopupRule {
  /** A word for the rule, unique in the profile. */
  readonly name: string;
  /** A regular expression source for the box text that opens the popup. It cannot match an empty text. */
  readonly text: string;
  /**
   * A regular expression source for each row of the popup, with the named group `pointer` set on the
   * pointed row (and only there). It cannot match a blank row.
   */
  readonly rows: string;
  /**
   * The rows stay on screen under an EMPTY box after the text that opened them is gone (OMP 18.6.1 keeps
   * `PR #1` and `Issue #1` under a box cleared with Ctrl+C), and go with the next key. Optional.
   */
  readonly staleWhenEmpty?: true;
  /**
   * The popup completes the last word of the text, and its command key submits the text as typed once that word is
   * already the pointed entry: a text that starts with `/` and ends with the pointed row's `entry` group after a `/`
   * (OMP, which keeps its path popup open under such a text). Needs the group `entry` in `rows`. Optional.
   */
  readonly closedWhenTyped?: true;
}

/** `idle.volatile.below.popups`: the popups a box's last word opens ({@link PopupRule}). */
export interface PopupRows {
  /**
   * True: the harness's `keys.submit` ignores an open popup (OMP's Ctrl+Q runs before the autocomplete
   * handler), so a send committed with that key goes out with the popup open. A send committed with
   * `keys.commandSubmit` does not: Enter acts on the popup, and that send keeps its refusal.
   */
  readonly submitIgnores: true;
  /** The popup's most rows. */
  readonly maxRows: number;
  /**
   * The one row under the box that the harness leaves out while a popup is open (OMP 19.9.0 draws its
   * own status row under some composer shapes, and the popup stands in that row's place). A regular
   * expression source that cannot match a blank row. Optional.
   */
  readonly hides?: string;
  readonly rules: readonly PopupRule[];
}

/** A side of the box a command list stands on. */
export type CommandListSide = "under" | "above" | "inside";

/** The rows that may stand over a command list drawn under the box ({@link CommandListRows.header}). */
export interface CommandListHeader {
  /** A regular expression source for the header's first row, matched with its trailing space cut. */
  readonly pattern: string;
  /** The header's most rows, wrapped lines included. */
  readonly maxRows: number;
}

/** The rows that stay under a command list drawn under the box ({@link CommandListRows.footer}). */
export interface CommandListFooter {
  /** A regular expression source for the footer's first row, matched with its trailing space cut. */
  readonly pattern: string;
  /** The footer's most rows. */
  readonly maxRows: number;
}

/**
 * The rows a box always draws under the draft that hold no draft text (a model row inside the box,
 * and the padding between it and the bottom edge). The interior walk (`idle.frame.walk`) takes them
 * off the draft.
 */
export interface FrameTrailer {
  /** A regular expression source for the one row that must stand last inside the box. */
  readonly row: string;
  /** A regular expression source for the padding rows allowed between that row and the bottom edge. */
  readonly pad?: string;
  /** How many padding rows at most. */
  readonly maxPad: number;
  /**
   * True when the trailer row is the box's own key hint: the keys that submit and cancel this box,
   * drawn inside it (OMP's answer editor prints `⏎ or Ctrl+Q submit  ⎋ cancel` there). No modal cue
   * reads that row or its padding ({@link Frame.hint}), so the box's own hint never reads as a dialog's
   * footer. The row pattern is what makes it safe: name it only for a pattern that matches the hint
   * the harness draws for this box and no other row. Optional.
   */
  readonly hint?: true;
}

/** The rows that may stand under a popup the box's text opened ({@link FrameLayout.popupFooter}). */
export interface PopupFooterRows {
  /** A regular expression source every such row matches. */
  readonly pattern: string;
  readonly maxRows: number;
  /** The layout is the box over an open popup or command list only. */
  readonly only?: true;
}

/** One shape of the input box: its anchors, bounds and the fields of its walk (`idle.frame`). */
export interface FrameLayout {
  readonly top: FrameAnchor;
  /** Must hold the named group `draft`: the hole where the person's text sits. */
  readonly prompt: FrameAnchor;
  /** With `open` set (interior walk only), the box has no bottom edge: it ends on the last row of the screen. */
  readonly bottom: FrameAnchor;
  /** Spaces in front of a wrapped draft row inside the box. */
  readonly continuationIndent: number;
  /**
   * For a profile that draws its dialogs in the box's place (`dialogsInBox`): the columns in front of the
   * rows under the prompt row that hold the draft (OMP's `╰─ ` is three wide, so its draft continues at
   * three spaces). A row inside the box that starts with that many spaces is the draft's, and a dialog
   * the person quoted in it is no dialog: the modal cues leave those rows out. A dialog drawn in the box's
   * place starts at the box's own column. Optional, 1 or more.
   */
  readonly draftIndent?: number;
  /**
   * For a profile that draws its dialogs in the box's place (`dialogsInBox`): true when no dialog the
   * harness draws there points with the prompt glyph, so the glyph on the prompt row is always the box's
   * own and the only list under it is the profile's command list (`volatile.below.commandList`). A draft
   * typed with newlines then reads as the box's own lines, not as a pointed list between two rules, when
   * no row of it is an option row or a key hint and no named command list stands in
   * the box (cues.ts `draftWrap`). Muse points with `›` and `⟩` in its dialogs and keeps `❯` for its
   * prompt (#552). pi draws its menus with the same `❯` as its prompt, so it must not name this; it names
   * `draftCaret`. Optional.
   */
  readonly draftLines?: boolean;
  /**
   * The narrower form of `draftLines`, for a profile whose dialogs may point with the prompt glyph: true
   * when the box's editor draws its own cursor as one reverse-video cell in the draft. A draft typed with
   * newlines then reads as the box's own lines only while its rows hold exactly one such cell, one cell
   * wide, and no option row, key hint or named command list (cues.ts `draftWrap`). A list a dialog draws
   * holds no text cursor among its rows, and a highlighted row is wider than one cell. A read with no
   * styling has no cell, so it stays a list: the safe side. pi's editor draws the cell (pi-tui
   * `renderFakeCursor`) and an extension may put `❯` in front of it (#722). Optional.
   */
  readonly draftCaret?: boolean;
  /**
   * The form of `draftLines` for a harness whose editor draws no cursor cell and whose menus point with the
   * prompt glyph: true when a menu paints the entry its pointer is on in another colour than the rest. A
   * draft typed with newlines then reads as the box's own lines only while all its text is in one colour, on
   * every row, and no row is an option row, key hint or named command list (cues.ts `draftWrap`). A read
   * with no colour stays a list: the safe side. Named on the profile's main shape, it holds for every shape
   * whose prompt row opens on a pointer glyph. Optional.
   */
  readonly draftInk?: boolean;
  /**
   * The rows that may stand under the typeahead popup or command list the box's text opened, for a box whose
   * place on the screen such a popup changes. The box is then also found over a popup taller than
   * `maxTailRows`, and only when every row under it is that popup's or, at most `maxRows` of them under the
   * popup, matches `pattern` (an extension's own footer). `only`: this layout is the box while a popup or
   * list is open and at no other time (OMP's rule and borderless shapes drop their status row then), so it is
   * an open box with nothing under it but the popup, and two rows it could end on are no box. Optional.
   */
  readonly popupFooter?: PopupFooterRows;
  /**
   * More placeholder shapes (`idle.placeholders.patterns`, the same plain-read-only fallback) that hold
   * for THIS layout alone. A profile with several layouts (`idle.frameAlternates`) whose hints differ
   * names them here, so a hint of one box never reads a draft typed in another as empty. Optional.
   */
  readonly placeholderPatterns?: readonly string[];
  readonly maxDraftRows: number;
  /** How many rows above the last non-blank row the bottom edge may sit (the frame module's
   *  search bound, M56 spec 03): the tallest thing the harness draws under a live box. */
  readonly maxTailRows: number;
  /**
   * An open box only: how many rows an extension's widget may take in one unbroken run right under
   * the box. Past `maxTailRows`, a box is still found while every row under it up to the screen's last
   * row is painted (no blank row) and none of them is a row of the profile's command list, and the run
   * is at most this tall. The list rows keep the tail bound, because a list under the box is read as
   * the typed command's own or not at all ({@link CommandListRows}). Optional: with none, the tail
   * bound is the only bound.
   */
  readonly maxWidgetRows?: number;
  /**
   * The edges walk only: how many more rows the status row that is the bottom edge may wrap onto (#838).
   * On a narrow pane a harness may wrap that row, and its next row has the bottom edge's shape too. Then
   * the lowest row of that shape is no edge: when the row over it has the shape as well, and the upper
   * row is full to the screen's width where the lower one goes on, the walk tries the box one row up, at
   * most this many times, and the rows under the edge walk as status rows. A third row of the shape past
   * the bound, or an upper row with room for the lower row's first word, finds no box. Optional: with
   * none, only the lowest row is tried. At most {@link MAX_BOTTOM_WRAPS}.
   */
  readonly bottomWraps?: number;
  /**
   * The edges walk only: the prompt row of a box whose text the reader knows, because Collie typed it.
   * `prompt` may refuse a row a dialog draws too (Codex: `\u203a 1. ` is a pointed option as well as a draft
   * that starts with a number). This pattern takes that row, and the box then stands only when it holds
   * exactly the known text ({@link knownText}, cues.ts `typedIdle`). Optional: with none, no such read.
   */
  readonly typedPrompt?: string;
  /** Never in a profile file: the text, white space out, of the one box a `typedIdle` read may find. */
  readonly knownText?: string;
  /**
   * How the walk finds the box. `edges` (the default) walks up from the bottom edge: rows that are
   * no edge are the wrapped draft, the first edge row is the prompt row, the top edge is over it.
   * `interior` walks up from the bottom edge (or from the last row, with no bottom anchor) to the
   * nearest top edge. The prompt row is then the first row under it that matches the prompt anchor,
   * and a blank row may match, so a box with no prompt glyph can be framed.
   */
  readonly walk?: FrameWalk;
  /**
   * The interior walk only. A regular expression source: the rows of the box are one unbroken run
   * of rows that match it, and the top edge is the nearest row of the run that matches the top anchor
   * and not the prompt anchor, or else the first row of the run. Without `rows` the top edge is the
   * nearest row that matches the top anchor.
   */
  readonly rows?: string;
  /** The interior walk only. Rows under the draft that are no draft text. Optional. */
  readonly trailer?: FrameTrailer;
  /**
   * The interior walk only. A regular expression source with the named group `text`, applied to
   * every interior row that is not the prompt row to take the draft text out of it. Without it a
   * row counts as its trimmed text.
   */
  readonly continuation?: string;
  /**
   * The interior walk only. A regular expression source the first non-blank row under the bottom
   * edge must match, when there is one. A box with a blank prompt row has the same shape as the
   * gap between a notice and the real box, so the row the harness always draws under the box
   * (its status line) tells them apart. On an open box there must be rows under its last row and
   * every one must match: an extension's footer under a blank-topped prompt row. Optional.
   */
  readonly under?: string;
  /**
   * The interior walk only, with `under`. True when a PAINTED footer passes the `under` test too,
   * whatever its words: a row straight under the bottom edge whose first visible run has a foreground
   * colour or is dim, opening one run with no blank row that ends the screen and is at most
   * `volatile.below.maxRows` tall. An extension may replace the harness's status line with its own
   * (pi's `ctx.ui.setFooter`, issue 485), and it paints it as the harness does, while a draft row cut
   * from its box is plain. The run's shape is the rest of the test: the harness paints a picker's
   * list and a dialog's title too, and those stand apart by a blank row or run past the bound. Optional.
   */
  readonly underPainted?: boolean;
  /**
   * The interior walk only, with `rows`. True when the text in front of the draft hole on the prompt
   * row is the box's own prompt glyph, never a dialog's pointer. On a harness that draws its dialogs in
   * the box's place (`idle.dialogsInBox`) the modal cues read the rows from the top edge down, and there
   * this glyph reads as blank. Without it a draft that wraps reads as a pointer on a listed row (the
   * glyph's row, and a wrapped row in the hole's column) between two rules, which is an overlay. `rows`
   * must name every row the box may hold, so a box with any other row inside is no box. Optional.
   */
  readonly ownPrompt?: boolean;
  /**
   * How the harness's editor shows a draft taller than the box (omp gang, 2026-10-25). Optional: a
   * layout without it grows with its draft, so the box always shows the whole text.
   */
  readonly scroll?: FrameScroll;
  /**
   * This shape of the box answers a question the agent asked: it opens in the composer's place while a
   * question waits (OMP's answer editor for `Other (type your own)` and `n note`), and what is sent there
   * is the answer. A person's send from the phone may type into it, with the usual probe, check and
   * submit; a held send, a walky talky message and every other caller wait for the question to close
   * (the Send Protocol's `ANSWER_BOX`), and so does a command, which the box would take as the answer.
   * The frame carries it ({@link Frame.answers}). Optional.
   */
  readonly answers?: true;
  /**
   * The keys that send a text from this shape of the box, when they are not `keys.submit`: the key its
   * own hint names. Pressed on every path a send into this box takes, since a box that answers a
   * question has no turn to queue behind. Never Escape. Optional: without it the box takes the
   * profile's keys.
   */
  readonly submit?: readonly string[];
  /**
   * A line break typed into this shape of the box submits it (OMP's answer editor takes a raw line feed
   * as Enter): a text of more than one line is refused `multiline` before any key, never split into
   * an answer and a stray message. Optional.
   */
  readonly newlineSubmits?: true;
  /**
   * This shape of the box is a sign-in field: the agent asks for the code or the redirect address a
   * login page shows, or for a key (Claude Code's `Paste code here if prompted >`, pi's `paste the
   * authorization code / redirect URL here:`). What is typed there is a secret. The frame carries it
   * ({@link Frame.secret}), the Surface names it (`field: "secret"`), the phone keeps no draft of it,
   * and the bridge keeps no line of it. Only the prompt row and the rows under it are the draft: the
   * rows above it are the agent's own words. Needs `answers` and `newlineSubmits`. Optional.
   */
  readonly secret?: SecretField;
  /**
   * In `idle.frameAlternates` only: this layout is tried before the main one. For a screen the main
   * layout also reads as a box (pi draws its login panel between the rules of its editor), where the
   * narrower shape must win. Optional.
   */
  readonly precedes?: true;
}

/** How a sign-in field is drawn ({@link FrameLayout.secret}). */
export interface SecretField {
  /**
   * A regular expression source the row right over the prompt row must match: the field's own label,
   * when the label stands above the field and not on its row. Optional.
   */
  readonly lead?: string;
  /** How the field draws what is typed, when it hides it. Optional: without it the field shows the text. */
  readonly mask?: SecretMask;
  /**
   * The field is one row that scrolls: a text longer than the row shows only its end (pi 1.3.0). The
   * Send Protocol then takes the end of the text it typed, at least 16 characters of it, as the text.
   * Optional.
   */
  readonly tail?: true;
  /**
   * The field wraps a text longer than the row under its label and never cuts it (Claude Code 2.1.325's
   * first-run field). Its rows join with no space, and only the last row shows clear characters: at
   * most `mask.clear`, fewer when the last row holds fewer. The Send Protocol then checks the joined
   * rows by their length and that clear tail. Optional.
   */
  readonly wrap?: true;
}

/**
 * A field that hides what is typed: each character as `glyph`, the last `clear` characters as typed
 * (Claude Code 2.1.325: `***************ESTATE`). With `cut`, a text too long for the row ends in that
 * glyph and shows no clear characters at all. The Send Protocol checks the shape against the text it
 * typed: the length and the clear tail, or, on a cut row, that the row is full of the mask glyph.
 */
export interface SecretMask {
  readonly glyph: string;
  readonly clear: number;
  readonly cut?: string;
}

/**
 * A box that stops growing at a height and scrolls its draft inside ({@link FrameLayout.scroll}).
 * OMP 18.6.1 and 18.12.6 cap their editor at 17 draft rows on a pane of 30 rows or more, 19.9.0 at 16,
 * and keep the cursor's rows in view: after typing, the LAST rows. A box read at that height may hold more text
 * above its first row, so the Send Protocol compares only the visible rows, against the end of the text
 * it typed, and empties such a box only when it knows how long the draft is.
 *
 * Two ways mark a box scrolled, each on its own: `rows` on a box whose prompt row is in view, and
 * `marker` on one whose prompt row scrolled out. Claude Code 2.1.331 caps its box at a share of the
 * pane's height, so no row count tells; its `rows` is `maxDraftRows` (a box the walk never reads that
 * tall), and only its `marker` decides.
 */
export interface FrameScroll {
  /** Which rows stay in view: `tail`, the last ones (the cursor's, at the end of a typed text). */
  readonly keeps: "tail";
  /**
   * The row count that marks a box with its prompt row in view as scrolled: a box that shows this many
   * non-blank draft rows or more may hide text above them; one that shows fewer shows the whole draft.
   * It decides nothing about a box whose prompt row is out of view (`marker`). A layout whose height
   * no count tells sets it to `maxDraftRows`, so the count never decides there.
   */
  readonly rows: number;
  /**
   * The top-edge label that marks a box as scrolled past its prompt row (Claude Code's `↑ 2 more`):
   * where the walk up from the bottom edge meets an edge with this label and no prompt row, the rows
   * between the edges are the visible tail of a longer draft. Such a box always hides text above its
   * view, whatever the rows in view hold. Absent: a box with no prompt row is no box.
   */
  readonly marker?: string;
  /**
   * The prompt-row text that marks a box as scrolled while its prompt row stays in view (agy 1.5.30's
   * `> ↑ N more lines`): when the prompt row's draft hole matches this pattern and at least one draft
   * row stands below it, the prompt row holds the scroll indicator rather than draft text, the rows
   * under it are the visible tail of a longer draft, and the frame reads `scrolled: true`. The marker
   * row is left out of `interior.text` so a tail compare checks only the visible draft rows. Absent:
   * a prompt row always holds draft text.
   */
  readonly promptMarker?: string;
}

/** The ghost text after the cursor ({@link Profile.idle.inlineHint}). */
export interface InlineHint {
  /** The foreground colours the ghost text is painted in, each as `rgb(r,g,b)` or `var(--ansi-N)` (0–15). */
  readonly fg: readonly string[];
}

/** How the frame module walks to a box. `edges` is the walk up from a bottom edge to a prompt row and a top edge. */
export type FrameWalk = "edges" | "interior";

/** `identity.viewerInFront`: the flag a harness's session host names its viewer's pid after (bridge/surface/relay.ts). */
export interface ViewerInFront {
  readonly hostFlag: string;
}

export interface Profile {
  readonly id: string;
  readonly identity: {
    readonly binary: string;
    readonly versionCommand: readonly string[];
    /** A regular expression source. The first match in the command output is the version. */
    readonly versionRegex: string;
    /**
     * The harness can move a session into a host process of its own and leave a viewer in the pane
     * (bridge/surface/relay.ts): the session host runs `binary` and names the viewer's pid as the argument
     * after `hostFlag` (a long flag, `--` and lower-case letters, digits and dashes). Only a profile that
     * declares it gets the parent walk, and only a host that names a viewer in the pane's foreground places
     * an edge. Absent: an edge from outside the foreground is dropped, as for every other harness.
     */
    readonly viewerInFront?: ViewerInFront;
    /**
     * Other names a multiplexer reports for this harness (Herdr reports Antigravity as `agy` and as
     * `antigravity`). The bridge files each of them under this profile. Optional; never the id of a profile.
     */
    readonly agentNames?: readonly string[];
  };
  readonly versions: readonly [VersionRange, ...VersionRange[]];
  readonly idle: {
    readonly frame: FrameLayout;
    readonly placeholders: {
      readonly texts: readonly string[];
      /**
       * Text that starts with one of these is a placeholder too, for a harness whose placeholder holds
       * a suggestion that changes. Optional. A draft that starts the same way reads as a placeholder,
       * which stalls a send and never sends one into a dialog.
       */
      readonly prefixes?: readonly string[];
      /**
       * Regular expressions (sources); a draft text that one matches whole, blanks at its ends cut,
       * is a placeholder too. For a harness whose placeholder rotates through hints of one shape and
       * whose screen may come as plain text, with no faint attribute or colour to mark it (Claude
       * Code's `Try "…"` hints on herdr-core, 2026-10-30). Optional. A fallback: it counts only on a
       * read with no styling anywhere (no colour, no attribute), so on a coloured multiplexer the
       * faint and colour tests decide and a typed draft of that shape stays a draft. On a plain read
       * a typed draft of that exact shape still reads as a placeholder.
       */
      readonly patterns?: readonly string[];
      /**
       * Regular expressions (sources) for a hint only its place tells from typed text (omp's ask skip
       * hint, drawn in the text's own colour): matched against the whole prompt row, which is a
       * placeholder when one matches, the box is that one row and the row reaches as far right as the
       * widest row on screen. Optional.
       */
      readonly flushRight?: readonly string[];
      /** The SGR attribute the placeholder renders with (2 is faint). */
      readonly sgr: number;
      /**
       * The foreground colours the placeholder renders in, each as `rgb(r,g,b)` or `var(--ansi-N)`
       * (0–15), for a harness that paints the text of an empty box (a tip, a prompt suggestion) in a
       * grey of its own and no faint attribute. A hole whose every visible run wears one of these
       * colours is a placeholder too; one run in any other colour is typed text. Optional.
       */
      readonly fg?: readonly string[];
      /**
       * The empty box may show any text as its placeholder: a suggestion the harness writes itself
       * (Claude Code's prompt suggestion, `cat hello.txt to verify`), which no text, prefix or pattern
       * can name, marked only by the SGR attribute or the colours above. On a read with no styling
       * (herdr-core) such a box reads as a draft, so the Send Protocol proves it by where its probe
       * character lands: after the text, a typed draft; at the start of the box, the placeholder, and
       * the box is empty. Optional; a styled read never takes that path.
       */
      readonly anyText?: true;
      /**
       * The empty box may show a suggestion in free words drawn in any style: the harness paints it in
       * its theme's colour, which a profile cannot list (omp's prompt suggestion takes the `dim` colour
       * of whichever of about a hundred themes is active, issue 854). So even a styled read cannot tell
       * it from a typed draft, and the Send Protocol and Clear prove such a box by behaviour on every
       * read: one probe character makes the whole text go (the box shows the probe alone), and one
       * Backspace brings the same text back. A typed draft keeps its text when a character is typed,
       * so it never passes. Optional.
       */
      readonly anyStyle?: true;
      /**
       * False when a reverse-video cell on the first glyph of the hole is typed text, not a caret on a
       * ghost suggestion. Absent means the caret is skipped (a hole is still a placeholder when one
       * leading reverse-video cell is followed by faint or ghost-coloured cells). For a box whose hint
       * under a caret must read as a draft, such as a shell prompt a send would run as a command.
       */
      readonly caretOnGhost?: false;
    };
    readonly volatile: {
      readonly above: {
        readonly maxRows: number;
        /**
         * The rows above the box may lose text once the box holds a character (a welcome picture
         * that hides). The Send Protocol then accepts rows above that only lost text. Optional.
         */
        readonly losesText?: true;
        /**
         * Rows above the box may repaint by themselves in place: a counter, a clock or a spinner that
         * an extension's widget draws over the editor. The Send Protocol then reads every digit run
         * and braille glyph above the box as a fixed mark; a row that changes any other character,
         * or a new row, still moves the screen. Optional.
         */
        readonly ticks?: true;
        /**
         * A full-screen transcript carries a scrollbar in its last column (`│` track, `┃` thumb), and the thumb
         * moves when a list under the box takes rows from the transcript: read without that column.
         */
        readonly scrollbar?: true;
        /**
         * Snow may fall over the rows above the box (Claude Code over a fresh chat): lone one-dot
         * braille, `*` and `✻` marks, and the hint that turns it off. The Send Protocol then reads
         * those marks above the box as blank; a row that changes any other character, or a new row
         * of text, still moves the screen. Optional.
         */
        readonly snow?: true;
      };
      readonly below: {
        readonly maxRows: number;
        readonly footerMaxRows: number;
        /**
         * Hint rows under the box that the harness hides or swaps while the box holds text, as
         * regular expression sources. The Send Protocol leaves them out when it compares the rows
         * under the box. Optional.
         */
        readonly hints?: readonly string[];
        /**
         * A hint row under the box may lose text once the box holds a character: the harness hides
         * one part of the row and leaves the rest standing (Codex drops `? for shortcuts` and keeps
         * the segment after it). The Send Protocol then counts a later row under the box as that hint
         * row when its words are the hint row's words with some left out, in order, at least one
         * kept. A row with a word added or changed, or a row no hint row gives, still counts. Optional.
         */
        readonly losesText?: true;
        /**
         * The last rows under the box may go to the box when a draft needs their room: Claude Code in a
         * short pane drops its mode row and then its statusline. The Send Protocol then counts those
         * rows as kept when the rows left are the first ones, unchanged and in order, and the box grew
         * by at least as many rows. A row with new or changed text still counts. Optional.
         */
        readonly losesRows?: true;
        /**
         * Rows the harness draws under its box that are neither a statusline nor a dialog, each with a
         * name and a regular expression source (Claude Code's agents panel and its hints). The frame
         * walk steps over them: a run of them at the bottom, set apart by a blank row, is a footer of
         * its own. No modal cue reads a row one of them matches. Optional.
         */
        readonly footerRows?: readonly FooterRow[];
        /**
         * Blank rows that may stand between the bottom edge and the status rows over a named footer
         * run ({@link EdgeGap}): the frame walk accepts the gap only when a named run stands at the
         * bottom and every row between the gap and that run matches `statusRow`. A popup, a dialog or
         * a person's statusline text there still fails the walk. Needs `footerRows`. Optional.
         */
        readonly edgeGap?: EdgeGap;
        /**
         * Rows that another screen of the harness draws under a box of its own, each with the
         * screen's name in plain words and a regular expression source (Claude Code's agents screen
         * and its key-hint row, "enter to return · ..."). A box with such a row under it is not the
         * conversation's box: once text is typed, a message never gets Enter there, whatever the
         * row count under the box. The Surface reads such a box as `unreadable`, and a send is refused
         * at S0. Claude also names its agents panel's mode row with an agent picked, where the keys act
         * on the panel. Optional.
         */
        readonly otherScreens?: readonly OtherScreenRow[];
        /**
         * The harness's completion list for a slash command ({@link CommandListRows}). At a box that
         * holds a command, a list whose pointer rests on that same command is the command's own
         * typeahead, not a dialog: Enter there picks the typed command. A list that points at another
         * command, or at none, reads as before. Where the list hides the rows the frame walk checks
         * under the box (a footer row, an open box's tail), a box is still found past the list, but
         * only when the list is its own. Never Escape. Optional.
         */
        readonly commandList?: CommandListRows;
        /**
         * The typeahead popups under the box that the text's last word opens ({@link PopupRows}). The
         * Surface leaves their rows out of every cue read and the Send Protocol out of its row count, so
         * a draft with a popup open reads as a draft. Optional.
         */
        readonly popups?: PopupRows;
      };
    };
    /**
     * Rows that mean a turn runs, as regular expression sources, read on the volatile band above the
     * box, the frame's bottom edge and the rows under it (cues.ts `runningSign`). Optional: the generic running signs above the box
     * always count. For a harness that marks a turn on its own status rows. The prompt row is read
     * too, for a harness that swaps its prompt glyph while a turn runs: a draft that happens to match
     * only reads as a turn, which sends nothing.
     */
    readonly runningRows?: readonly string[];
    /**
     * Rows that mean a turn ended without the harness's stop hook, as regular expression sources, read
     * on the volatile band above the box. Claude Code fires no Stop hook when a person interrupts a
     * turn (Escape) or refuses a permission; it draws `⎿  Interrupted · What should Claude do instead?`
     * over an idle box (lab 2.1.309, 2026-10-23). A read that shows one, whose screen reads the turn
     * idle with no dialog, ends the hook's running and dialog blocks (fold.ts) once they are older than
     * the settle time, as a stop edge would. Never a running sign. Optional: without it such a block
     * ends only on a closing edge or the lost-Stop reads.
     */
    readonly stoppedRows?: readonly string[];
    /**
     * The prompt row of a box that answers a question the agent asked, as a regular expression source
     * read on the frame's prompt row. A send typed there answers that question, so a person may send
     * into it, but a held send never goes there: it waits for an ordinary box. Optional.
     */
    readonly answerPrompt?: string;
    /**
     * Rows that mean a dialog is drawn over the screen above a live box, as regular expression
     * sources, read on every row above the box. A harness that draws its pickers and notices over
     * the transcript and leaves the box on screen needs them: the box looks free under a dialog.
     * A match makes the modal `unreadable`. On a screen with no frame at all (a full-screen picker),
     * a match in the rows the modal cues read does the same when those rows hold any cue. Optional.
     */
    readonly overlayRows?: readonly string[];
    /**
     * A form that stays on screen after it gave the keys back to the box (omp's Ask after Escape). Its
     * `title` row covers the box as one of the `overlayRows` does, unless the rows from there to its
     * bottom edge (`end`) hold its `submit` row and no `pointer`, which a row of it carries while it has
     * the keys. `submit` also matches the row a text in the box puts in its place (omp's "Sending your
     * message skips these questions"), only with the key that goes back to the form: without the key
     * named, the form may have the keys. A pane narrower than the form wraps its rows, so `title`, `submit` and `end` match the
     * first piece of a wrapped row too. Optional.
     */
    readonly unfocusedForm?: { readonly title: string; readonly pointer: string; readonly submit: string; readonly end: string };
    /**
     * Rows that say a sign-in field is on screen, as regular expression sources read on the trimmed
     * text of each of the screen's last rows (secret-field.ts `signInShown`). The field's own layout
     * (`idle.frame.secret`) reads the field and draws the card; these rows are the wider net for a
     * shape no layout reads yet. Where one matches and no other box was found, the Surface still
     * names the field (`field: "secret"`): the phone keeps no draft and the bridge no line. Optional.
     */
    readonly signInRows?: readonly string[];
    /**
     * Rows that say the agent did not take a sign-in code, as regular expression sources read on the
     * trimmed text of each row of the screen (secret-field.ts `signInRejections`). After a code is sent
     * into a sign-in field, a read that shows more of them than the read before the submit key ends
     * the send as a refusal of the code (`code_rejected`): the field is gone, and so is the code. Optional; with none, a field that closes is the only evidence, as before.
     */
    readonly signInErrors?: readonly string[];
    /**
     * Rows that say the agent is still checking a sign-in code, as regular expression sources read on the
     * trimmed text of each of the screen's last rows (secret-field.ts `signInPending`). The field is gone
     * then, and nothing is said yet about the code, so a code send waits on such a read. Optional.
     */
    readonly signInPending?: readonly string[];
    /**
     * How long, in ms, a code sent into a sign-in field may take to settle after the submit key: the
     * agent checks the code with its server before it draws the next screen. The send stays open past
     * S2 for this long, until a read with no field stands still or an error row shows. Optional; 0 or
     * none waits S2 only.
     */
    readonly signInSettleMs?: number;
    /**
     * Rows that say a dialog Collie does not read holds the keys, as regular expression sources read on
     * the trimmed text of every row of a screen with no box. For a screen that names no key and has no
     * footer, so no cue reads it as a dialog (Claude Code's first-run theme step, when its grammar does not
     * read the list). An ask a grammar read wins over it. Otherwise the modal reads `unreadable`:
     * nothing is offered, and the screen is shown as a dialog Collie cannot read. Optional.
     */
    readonly dialogRows?: readonly string[];
    /**
     * True for a harness that draws its dialogs where the box stands, between the same two rules. The
     * frame walk then finds a box on a dialog screen, so the modal cues read the whole screen, the
     * box rows included, as they do on a screen with no frame. A draft that looks like a list reads
     * as a modal then, and a modal is never free. Optional.
     */
    readonly dialogsInBox?: boolean;
    /**
     * True for a harness whose transcript echoes each sent prompt in its prompt row's shape: the prompt
     * glyph and the text, then the wrapped or later lines at `frame.continuationIndent`, a blank row
     * after it (Claude Code's `❯ ` echo, 2.1.309 and 2.1.310, 2026-10-25). The bridge's whole-screen cue
     * read over a found box then reads such a run above the box as blank: a long prompt wraps into rows
     * that line up like a pointed list, and a numbered list in the answer under it made the read strong,
     * so a send into a running turn was held instead of queued. The framed cue read (cues.ts
     * `readCuesFor`, the Surface's modal claim) reads such a run as blank too: Claude Code draws a queued
     * message over the box in the same shape, `❯ ` and its text, its wrapped or later lines and the
     * `ctrl+enter to send now` hint indented under it. A queued message of two rows or more (every walky
     * talky message) read as a pointed list of three rows, so the Surface claimed a modal at S2 and the
     * send ended `unknown(dialog_after_enter)` (browser leg case 16, 2.1.310, 2026-10-26). A run whose
     * first row is an option row (a number or a checkbox behind the glyph) stays in the read; the option
     * rows of a text's own list under its first row do not count (2.1.310, 2026-10-26). Optional.
     */
    readonly promptEchoes?: boolean;
    /**
     * Notices the harness draws above its live box while the box keeps the keys, each named by its
     * head row. A notice is that head, up to three continuation rows indented by two spaces, and one
     * row of `<digit>: <label>` keys, with only blank rows under it down to the box. Its keys act only
     * on a box that holds one digit, so no modal cue reads its rows, and a send whose whole text is one
     * of its keys takes the manual Send. Optional.
     */
    readonly notices?: readonly NoticeHead[];
    /**
     * Rows the harness may draw between a notice's key row and the box's top edge (`idle.notices`),
     * as regular expression sources, matched with trailing spaces cut. None may match a blank row.
     * The notice reader skips them as it skips blank rows, and every cue read leaves them out with
     * the notice. Any other row there is no notice. Read only beside `idle.notices`. Optional.
     */
    readonly noticeGaps?: readonly string[];
    /**
     * Items a gap row between a notice's key row and the box's top edge is made of, for a row a
     * narrow pane cut short: one to three items joined by ` · `, each printed whole or cut with "…"
     * after its stem. The reader skips such a row as it skips a `noticeGaps` row. Read only beside
     * `idle.notices`. Optional.
     */
    readonly noticeGapItems?: readonly NoticeGapItem[];
    /**
     * Other shapes of the same box, tried in order when `frame` finds none. A harness whose border
     * style the person can change (OMP) draws more than one. Each is a full frame as `frame` is.
     * The first shape that finds a box wins, so a shape that is easy to match goes last. Optional.
     */
    readonly frameAlternates?: readonly FrameLayout[];
    /**
     * The ghost text the harness paints after the cursor at the end of the draft (OMP's word
     * completion: `push` typed, `ed` painted after it), named by the exact foreground colours it is
     * painted in, each as `rgb(r,g,b)` or `var(--ansi-N)` (0–15). Every frame shape reads such a run
     * as blank, but only when the run is letters only, has no other attribute, stands last in the
     * draft on the draft's last row, and follows a visible draft character in another style. Any
     * other run stays draft text, so a box that shows more than was typed stops a send. Optional.
     */
    readonly inlineHint?: InlineHint;
  };
  readonly keys: {
    /**
     * The keys that send a text. Codex names Tab here: its Enter steers a running turn
     * (`enterWhileRunning`). In the file this is a list, or an object `{ "default": [...], "win32": [...] }`
     * for a harness whose key differs by platform; this field holds the default list.
     */
    readonly submit: readonly string[];
    /** The lists for the platforms that differ from `submit`, by `process.platform`. {@link forPlatform} applies them. Optional. */
    readonly submitByPlatform?: Readonly<Record<string, readonly string[]>>;
    /**
     * The keys that send a command or a text that starts with a reserved lead, when they are not
     * `submit`. Optional: without it a command takes `submit`. Codex names Enter: Tab completes in its
     * slash popup. Never Escape.
     */
    readonly commandSubmit?: readonly string[];
    readonly newline: readonly string[];
    readonly interrupt: readonly string[];
    /**
     * True when the interrupt key clears a draft in the box before it stops the turn (Ctrl+C in Grok,
     * Muse, Hermes and Cursor). A Stop on such a pane with a draft in the box is refused `draft_present`.
     * Optional: absent means the key leaves a draft alone.
     */
    readonly interruptClearsDraft?: boolean;
    /** One `key` press per typed character, plus `slack` more. Never Escape. */
    readonly clear: { readonly key: string; readonly slack: number };
    /**
     * The one key that empties the box at a stroke where `clear` cannot (OMP 18.6.1 and 18.12.6: a
     * draft that starts with `->` or `=>` grows its queue label back after every Backspace; only
     * Ctrl+C empties it). Optional: without it a box `clear` leaves unchanged stays, as before.
     * SAFETY: such a key may quit the program when the box is already empty (OMP quits on a second
     * Ctrl+C within 500 ms of the first), so Collie presses it at most once per request, only after a
     * fresh read showed a draft in the box and the `clear` batches left it unchanged, and reads again
     * at once. Never on an empty box. Never Escape.
     */
    readonly clearAll?: { readonly key: string };
    /**
     * The keys that take the cursor to the end of its line and from there over the line break, and do
     * nothing at the end of the draft. Add to it and Replace press them once per row of the box when
     * their probe landed inside the draft, to bring the cursor to its end. Optional: without them such a
     * draft is refused. Never Escape.
     */
    readonly draftEnd?: readonly string[];
    readonly navigation: {
      readonly up: string;
      readonly down: string;
      readonly confirm: string;
      readonly cancel: string;
    };
    /** What Enter does in a running turn. Absent when no lab run measured it: a send into a turn is then refused. */
    readonly enterWhileRunning?: EnterWhileRunning;
    /**
     * The key that queues a message for after the running turn, on a harness whose Enter does not
     * queue (`enterWhileRunning` is not `queues`). Optional: without it, a send into a turn is refused.
     * Never Escape and never Enter (what Enter does in a turn is `enterWhileRunning`). It may be the
     * submit key itself, on a harness whose submit key sends on an idle box and queues in a turn.
     */
    readonly queueKey?: string;
    /** The queue keys for the platforms that differ from `queueKey`, by `process.platform`. Optional. */
    readonly queueKeyByPlatform?: Readonly<Record<string, string>>;
    /**
     * How the harness draws a message it queued during a turn, when that is known: a row whose
     * `pattern` holds the text in the named group `text` (later rows of a wrapped text are indented),
     * and a `hint` row at most `hintGap` blank rows from the texts — under the last of them, or over
     * the first when `hintAbove` is set. Optional.
     */
    readonly queuedRow?: QueuedRow;
    /**
     * What the commit key does to a command entered while a turn runs ({@link CommandWhileRunning}).
     * Optional: without it a command in a turn is held by Collie and sent once the pane reads free.
     */
    readonly commandWhileRunning?: CommandWhileRunning;
    /** Where `commandWhileRunning` was measured: the versions and commands the lab ran. Optional, prose only. */
    readonly commandWhileRunningNote?: string;
    /**
     * The commands Collie never queues or holds from the phone while a turn runs (M56 spec 15 review):
     * each acts on the session as it stands (it ends, clears or swaps it), so a later turn is the wrong
     * one. Such a command in a turn is refused `turn_running`. A one-character entry (`!`) names every
     * line that starts with it; a longer one names the command word. Optional.
     */
    readonly neverHeld?: readonly string[];
    /**
     * The command words the harness runs at once while a turn runs, as the lab measured them: the
     * harness takes the command before its turn and acts on it, never as text that steers the turn
     * or waits for its end (OMP's `/goal`). Such a command in a turn goes in with the command keys
     * (`commandSubmit`, else `submit`) instead of being held, and is probed like every send into a
     * turn. Each entry is one command word that starts with a reserved lead (`/goal`), matched alone
     * or followed by a space (`/goal pause`, never `/goals`). Never a word in `neverHeld`. Optional:
     * without it every command in a turn takes `commandWhileRunning` or Collie's hold.
     */
    readonly commandsRunInTurn?: readonly string[];
    /** Where `commandsRunInTurn` was measured: the versions and commands the lab ran. Optional, prose only. */
    readonly commandsRunInTurnNote?: string;
    /**
     * The keys that steer a running turn: the text goes into the turn the agent runs now, read after
     * its current tool call (M69, lab 2026-10-23). Only on a harness whose Enter steers
     * (`enterWhileRunning: "steers"`), never Escape, never the queue key, and never without
     * `steerWitness`. Collie presses them only on a send the person marked as a steer
     * (`when: "steer"`); a plain send keeps the queue key. Optional: without it no send steers.
     */
    readonly steer?: readonly string[];
    /**
     * How the harness shows that a steer reached the turn, one or more ways ({@link SteerWitness}).
     * Required with `steer`, allowed only with it.
     */
    readonly steerWitness?: readonly SteerWitness[];
    /**
     * The pause between the text and the steer key, in ms (0 to 3000). Codex 0.164.0 reads a text
     * followed at once by Enter as a paste burst and takes the Enter as a line break (lab, 2026-10-23).
     * Allowed only with `steer`. Optional: no pause.
     */
    readonly steerDelayMs?: number;
  };
  readonly collapse: {
    /** The long-paste form as a regular expression source. Group `lines` is optional. */
    readonly pattern: string;
    /**
     * True when the harness keeps a pasted body registered under its chip after the chip is deleted,
     * and expands a later typed chip token into that body (OMP 18.6.1 and 18.12.6: a cleared `📄 #1`
     * leaks into `see 📄 #1 here`). A plain send, command, Add or Replace whose text holds a token
     * that matches `pattern` is then refused `reserved_lead` before any key. Optional: absent allows
     * the token as plain text. Collie's own pastes never carry the token in their text, so they pass.
     */
    readonly refuseLiteral?: boolean;
  };
  /**
   * The leads the harness reads as something other than text: a command (`/`), a shell line (`!`), or
   * a rewrite of the box (OMP re-inserts a newline after a bare `->` or `=>`, its yield-queue prefix,
   * so such a box can never be sent as typed or emptied by Backspace). A plain send of a text that
   * starts with one is refused `reserved_lead` before any key.
   */
  readonly reservedLeads: readonly string[];
  /**
   * For a lead in `reservedLeads` that has no command route either (a text that starts with it cannot
   * be typed at all): the sentence the refusal carries, which is true for this harness. Optional. A
   * lead with a note is refused in every writing mode, a Replace and a command included; a lead
   * without one keeps the generic line and its command route. Every key must be in `reservedLeads`.
   */
  readonly reservedLeadNotes?: Readonly<Record<string, string>>;
  readonly probe: {
    readonly char: string;
    readonly status: "verified" | "provisional";
    readonly note: string;
  };
  /** How a send writes its text (M56 spec 05). Optional: a profile without it is written as typed keys. */
  readonly paste?: {
    /** The harness takes a bracketed paste as text, so a send may paste where the multiplexer can. */
    readonly bracketed: boolean;
    /**
     * A harness that swallows a submit key sent too soon after the text (Muse, #507) names the pause,
     * in ms, a send waits after the write before the reads that can send it. Optional.
     */
    readonly settleMs?: number;
    /**
     * The harness takes ONE bracketed paste of a whole multi-line text and folds a long one into its
     * collapse form, whose `lines` group counts the paste's lines as {@link foldLines} says. Measured
     * per harness in the lab: where it is true and the multiplexer frames a paste itself (`pasteBlock`),
     * a send is one paste instead of a write per line, so a long dictation never grows the box past the
     * screen.
     */
    readonly block?: boolean;
    /**
     * What the collapse form's `lines` group counts on a whole paste (`block`): the line breaks
     * (`breaks`, Claude Code 2.1.304: 30 lines fold to `+29 lines`) or the lines (`lines`, opencode
     * 1.19.5 and 2.2.6: 30 lines fold to `[Pasted ~30 lines]`, one long line to `~1`). Optional, and
     * only with `block`: absent reads `breaks`.
     */
    readonly foldLines?: "breaks" | "lines";
    /**
     * True when the harness draws a long text into its box bit by bit, so that a read finds an empty box
     * or a part of the text for longer than S1's bound on a loaded machine (OMP 19.9.0: 4,200 characters
     * took 1.3 to 2.0 s, and longer at load 36). S1 then reads on once while the box holds a part of the
     * typed text and nothing else, or when none of its reads came back. Optional.
     */
    readonly drawsLate?: true;
    /**
     * Characters whose presence on a short single-line send forces one bracketed paste (`pasteBlock`)
     * instead of typed keys, because the harness treats them as shortcuts when typed (#954). Optional,
     * and only with `block`.
     */
    readonly blockChars?: string;
    /**
     * The token the harness draws for an image file it takes off a whole-text paste, as a regular
     * expression source (Claude Code: `[Image #N]`). Optional, and only with `block`: without it, a
     * send that names an image file is not modelled, so such a box stays unproven. With `block`, this
     * token and the collapse pattern are read on the box with its white space taken out, so each
     * writes a space as a literal space, never `\s` or `[ ]`.
     */
    readonly image?: string;
  };
  /** How the bridge keeps an ask (M56 spec 08). Optional: a profile without it uses the default lifetime. */
  readonly ask?: {
    /** An ask older than this, in ms, is voided once the screen no longer shows it. */
    readonly lifetimeMs: number;
    /**
     * A regular expression source for the harness's own overflow row: the row a dialog taller than the
     * screen prints under its last option to say how many rows it hides. The reader never takes such a
     * row as part of an option's label. Optional: without it every row under an option is read as before.
     */
    readonly overflowRow?: string;
  };
  /**
   * Hook event name to what it is for the Surface: an `edge` forces a re-read, an `ask` carries one.
   * Empty for a harness with no hook Collie can install.
   */
  readonly hooks: Readonly<Record<string, HookKind>>;
  /**
   * What each edge is for the fold, and its timing (M56 spec 11). Optional: a profile without it maps
   * no event, so every edge only asks for a fresh read, with the default timing.
   */
  readonly edges?: EdgeProfile;
  /**
   * How the harness's permission hook holds a request for the phone (M56 spec 12). Optional: a
   * profile without it holds nothing, and every permission stays a screen ask.
   */
  readonly hold?: HoldProfile;
  /**
   * The events Collie writes into the harness's own hook file when a person asks for it
   * (`collie hooks install codex --native`, ADR 0197), each with the seconds that file gives Collie's
   * command. Each event is an `edge` in `hooks` and a `start`, `prompt`, `stop` or `end` in
   * `edges.events`; that edge kind also says the status the hook's beacon writes
   * ({@link nativeHookStatus}). Optional: a profile without it has no such install.
   */
  readonly nativeHooks?: Readonly<Record<string, number>>;
  /**
   * How the harness reads a file reference typed in its box (ADR 0203). Optional: a profile without it
   * has no proven form, and no client offers files for its panes.
   */
  readonly mention?: MentionProfile;
}

/** The edge kinds a native hook may have: the four that say where a session's turn stands. */
export const NATIVE_HOOK_KINDS = ["start", "prompt", "stop", "end"] as const;
export type NativeHookKind = (typeof NATIVE_HOOK_KINDS)[number];

/** What a native hook's beacon says the agent is doing, by the event's edge kind: only a prompt is a turn. */
export function nativeHookStatus(kind: NativeHookKind): "idle" | "working" {
  return kind === "prompt" ? "working" : "idle";
}

/** One native hook event as a hook writer needs it: the event, its edge kind, its beacon status, its seconds. */
export interface NativeHookEvent {
  readonly event: string;
  readonly kind: NativeHookKind;
  readonly status: "idle" | "working";
  readonly timeout: number;
}

/** The profile's native hook events, in the file's order. Empty for a profile without `nativeHooks`. */
export function nativeHookEvents(profile: Profile): readonly NativeHookEvent[] {
  return Object.entries(profile.nativeHooks ?? {}).flatMap(([event, timeout]) => {
    const kind = profile.edges?.events[event];
    const native = NATIVE_HOOK_KINDS.find((k) => k === kind);
    return native === undefined ? [] : [{ event, kind: native, status: nativeHookStatus(native), timeout }];
  });
}

/**
 * The `mention` block (ADR 0203, ADR 0208): the text a harness's own file list writes into its box when a
 * person picks a file, and what Collie does when a send ENDS on one. On most harnesses the list stays open
 * for the last word of the box, and Enter then takes that list's highlight instead of sending. A profile
 * names the block only where the form, the end and the start are proven by recordings, named in `note`
 * (web/src/lib/surface/profiles/README.md, "File mentions", has the contract).
 */
export interface MentionProfile {
  /**
   * What the harness's own pick writes before the path (`@`), or `""` where it writes a plain path. 0 to 8
   * code points, never white space, a quote, a control character or a line or paragraph separator.
   */
  readonly lead: string;
  /**
   * The sign that opens the harness's own file list for the word at the cursor (`@`). 1 to 8 code points, the
   * same characters as `lead`. It equals `lead` where the pick writes the sign; Codex writes a plain path
   * (`lead: ""`) and still opens its list on `@`.
   */
  readonly opens: string;
  /**
   * How a path with white space is written: `double` wraps it as `lead"path"`; null means such a name
   * is not offered. A name with a `"` is never offered where quoting is on.
   */
  readonly quote: "double" | null;
  /**
   * What makes a send whose last word starts with `opens` safe. `submit`: the submit key ignores the
   * harness's list (it needs `idle.volatile.below.popups`, whose `submitIgnores` says so), so nothing
   * changes. `space`: the Send Protocol types one space after the text before the submit key, which closes
   * the list.
   */
  readonly end: "submit" | "space";
  /** Where the form and the end are proven: the recordings, a document, a test. */
  readonly note: string;
}

/** A profile that failed its check. `path` names the field, for example `keys.clear.slack`. */
export class ProfileError extends Error {
  readonly path: string;
  constructor(path: string, problem: string) {
    super(`profile field ${path}: ${problem}`);
    this.name = "ProfileError";
    this.path = path;
  }
}

const STATUSES = ["verified", "provisional", "revoked"] as const;
const PROBE_STATUSES = ["verified", "provisional"] as const;
const HOOK_KINDS = ["edge", "ask"] as const;
const FRAME_WALKS = ["edges", "interior"] as const;
const SCROLL_KEEPS = ["tail"] as const satisfies readonly FrameScroll["keeps"][];
const ENTER_MODES = ["queues", "steers", "submits", "ignored"] as const;
const COMMAND_MODES = ["queues", "runs", "drops", "steers"] as const;
const MENTION_ENDS = ["submit", "space"] as const;
const SEMVER = /^\d+\.\d+\.\d+$/;
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
const RANGE = /^(\d+\.\d+\.\d+) - (\d+\.\d+\.\d+|\*)$/;

function fail(path: string, problem: string): never {
  throw new ProfileError(path, problem);
}

function joined(parent: string, key: string): string {
  return parent === "" ? key : `${parent}.${key}`;
}

function object(value: JsonValue | undefined, path: string): JsonObject {
  const node = asJsonObject(value);
  return node ?? fail(path, "must be an object");
}

function field(parent: JsonObject, key: string, path: string): JsonValue {
  const value = parent[key];
  return value === undefined ? fail(joined(path, key), "is missing") : value;
}

function text(value: JsonValue | undefined, path: string): string {
  const word = asJsonString(value);
  return word === undefined || word.length === 0 ? fail(path, "must be a non-empty string") : word;
}

function whole(value: JsonValue | undefined, path: string, min: number): number {
  const count = asJsonNumber(value);
  return count !== undefined && Number.isInteger(count) && count >= min
    ? count
    : fail(path, `must be a whole number of at least ${String(min)}`);
}

function list(value: JsonValue | undefined, path: string): JsonValue[] {
  return Array.isArray(value) ? value : fail(path, "must be an array");
}

function textList(value: JsonValue | undefined, path: string, minLength: number): string[] {
  const items = list(value, path);
  if (items.length < minLength) fail(path, `must hold at least ${String(minLength)} entries`);
  return items.map((item, i) => text(item, `${path}[${String(i)}]`));
}

// `wsl` is Linux under Windows Subsystem for Linux, where an agent program may take the Windows keys.
const PLATFORMS = ["win32", "darwin", "linux", "wsl"] as const;

/** A key list as the file wrote it: the default, and the lists of the platforms that differ. */
interface PlatformLists {
  readonly default: string[];
  readonly byPlatform: Record<string, string[]>;
}

/**
 * A key list that may differ by platform: an array, or an object `{ "default": [...], "win32": [...] }`.
 * With `single`, each list holds exactly one key (the queue key). Returns the default and the lists for
 * the platforms named.
 */
function platformLists(value: JsonValue | undefined, path: string, single = false): PlatformLists {
  const minimum = 1;
  const check = (items: string[], at: string): string[] => (single && items.length !== 1 ? fail(at, "must name one key") : items);
  const node = asJsonObject(value);
  if (node === undefined) return { default: check(textList(value, path, minimum), path), byPlatform: {} };
  const byPlatform: Record<string, string[]> = {};
  for (const key of Object.keys(node)) {
    if (key === "default") continue;
    if (!PLATFORMS.some((platform) => platform === key)) fail(`${path}.${key}`, `must be default or one of ${PLATFORMS.join(", ")}`);
    byPlatform[key] = check(textList(node[key], `${path}.${key}`, minimum), `${path}.${key}`);
  }
  return { default: check(textList(field(node, "default", path), `${path}.default`, minimum), `${path}.default`), byPlatform };
}

function oneOf<const T extends string>(value: JsonValue | undefined, path: string, allowed: readonly T[]): T {
  const word = text(value, path);
  return allowed.find((candidate) => candidate === word) ?? fail(path, `must be one of ${allowed.join(", ")}`);
}

function nullableMatch(value: JsonValue | undefined, path: string, form: RegExp, what: string): string | null {
  if (value === null) return null;
  const word = text(value, path);
  return form.test(word) ? word : fail(path, `must be ${what} or null`);
}

/** The largest pause a profile may name between the text and the steer key. */
const STEER_DELAY_MAX_MS = 3000;

/** Whether two key names are the same key, case aside. */
function sameKey(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

/**
 * `keys.steer`, `keys.steerWitness` and `keys.steerDelayMs` (M69): read after `enterWhileRunning` and
 * `queueKey`, which they are checked against. A steer key exists only where Enter steers; no key of it
 * holds Escape (alone or in a chord), is the queue key (on any platform) or an interrupt key, and it
 * never comes without a witness.
 */
function parseSteer(keysNode: JsonObject, keys: Profile["keys"]): Profile["keys"] {
  if (keysNode.steer === undefined) {
    if (keysNode.steerWitness !== undefined) fail("keys.steerWitness", "is only allowed with keys.steer");
    if (keysNode.steerDelayMs !== undefined) fail("keys.steerDelayMs", "is only allowed with keys.steer");
    return keys;
  }
  const steer = textList(keysNode.steer, "keys.steer", 1);
  // A chord counts too: `alt+Escape` holds Escape.
  if (steer.some((key) => key.toLowerCase().split("+").some((token) => token === "escape" || token === "esc"))) fail("keys.steer", "must not hold Escape");
  if (keys.enterWhileRunning !== "steers") fail("keys.steer", "is for a harness whose Enter steers a turn (keys.enterWhileRunning: steers)");
  const queueKeys = [keys.queueKey, ...Object.values(keys.queueKeyByPlatform ?? {})].filter((key): key is string => key !== undefined);
  if (steer.some((key) => queueKeys.some((queue) => sameKey(key, queue)))) fail("keys.steer", "must not hold the queue key");
  if (steer.some((key) => keys.interrupt.some((interrupt) => sameKey(key, interrupt)))) fail("keys.steer", "must not hold an interrupt key");
  if (keysNode.steerWitness === undefined) fail("keys.steerWitness", "is required with keys.steer");
  const witnessNode = keysNode.steerWitness;
  const entries = Array.isArray(witnessNode) ? witnessNode : [witnessNode];
  if (entries.length === 0) fail("keys.steerWitness", "must name at least one witness");
  const steerWitness = entries.map((entry, i) => parseSteerWitness(entry, Array.isArray(witnessNode) ? `keys.steerWitness[${String(i)}]` : "keys.steerWitness"));
  let out: Profile["keys"] = { ...keys, steer, steerWitness };
  if (keysNode.steerDelayMs !== undefined) {
    const delay = asJsonNumber(keysNode.steerDelayMs);
    if (delay === undefined || !Number.isInteger(delay) || delay < 0 || delay > STEER_DELAY_MAX_MS) fail("keys.steerDelayMs", `must be a whole number of ms from 0 to ${String(STEER_DELAY_MAX_MS)}`);
    out = { ...out, steerDelayMs: delay };
  }
  return out;
}

/** One {@link SteerWitness}: a block with a hint, a transcript row, or a marker row. */
function parseSteerWitness(value: JsonValue, path: string): SteerWitness {
  const node = object(value, path);
  const rowPattern = pattern(field(node, "pattern", path), `${path}.pattern`);
  const holdsText = rowPattern.source.includes("(?<text>");
  if (node.transcript !== undefined && node.transcript !== true) fail(`${path}.transcript`, "must be true when set");
  if (node.hintAbove !== undefined && node.hintAbove !== true && node.hintAbove !== false) fail(`${path}.hintAbove`, "must be true or false");
  if (node.hint !== undefined) {
    if (node.transcript !== undefined) fail(`${path}.transcript`, "is not allowed with a hint");
    if (!holdsText) fail(`${path}.pattern`, "must hold the named group text");
    const base: SteerWitness = {
      pattern: rowPattern.source,
      hint: pattern(node.hint, `${path}.hint`).source,
      hintGap: whole(field(node, "hintGap", path), `${path}.hintGap`, 0),
    };
    const between = betweenRows(node, path);
    const header = headerRow(node, path);
    const withBetween: SteerWitness = between === undefined ? base : { ...base, between };
    const withHeader: SteerWitness = header === undefined ? withBetween : { ...withBetween, header };
    return node.hintAbove === true ? { ...withHeader, hintAbove: true } : withHeader;
  }
  if (node.hintGap !== undefined) fail(`${path}.hintGap`, "is only allowed with a hint");
  if (node.hintAbove !== undefined) fail(`${path}.hintAbove`, "is only allowed with a hint");
  if (node.between !== undefined) fail(`${path}.between`, "is only allowed with a hint");
  if (node.header !== undefined) fail(`${path}.header`, "is only allowed with a hint");
  if (node.transcript === true) {
    if (!holdsText) fail(`${path}.pattern`, "must hold the named group text");
    return { pattern: rowPattern.source, transcript: true };
  }
  if (holdsText) fail(`${path}.pattern`, "a marker row holds no group text; set transcript or a hint");
  if (rowPattern.test("")) fail(`${path}.pattern`, "must not match a blank row");
  return { pattern: rowPattern.source };
}

/**
 * The `between` rows of a block ({@link QueuedRow.between}), or undefined. A pattern that matches a
 * blank row is refused: it would pass over the gap the block is bounded by.
 */
function betweenRows(node: JsonObject, path: string): string | undefined {
  if (node.between === undefined) return undefined;
  const rows = pattern(node.between, `${path}.between`);
  if (rows.test("")) fail(`${path}.between`, "must not match a blank row");
  return rows.source;
}

/**
 * The `header` row of a block ({@link QueuedRow.header}), or undefined. Refused with `hintAbove` (the
 * hint is the header there) and when it matches a blank row.
 */
function headerRow(node: JsonObject, path: string): string | undefined {
  if (node.header === undefined) return undefined;
  if (node.hintAbove === true) fail(`${path}.header`, "is not allowed with hintAbove: the hint is the header");
  const row = pattern(node.header, `${path}.header`);
  if (row.test("")) fail(`${path}.header`, "must not match a blank row");
  return row.source;
}

/** A regular expression source, compiled once to prove it is one. Returns the compiled form. */
function pattern(value: JsonValue | undefined, path: string): RegExp {
  const source = text(value, path);
  try {
    return new RegExp(source, "u");
  } catch {
    return fail(path, "is not a valid regular expression");
  }
}

function anchor(value: JsonValue | undefined, path: string, needsGroup: string | null, mayBeBlank: boolean): FrameAnchor {
  const node = object(value, path);
  const compiled = pattern(field(node, "pattern", path), `${path}.pattern`);
  if (needsGroup !== null && !compiled.source.includes(`(?<${needsGroup}>`)) {
    fail(`${path}.pattern`, `must hold the named group ${needsGroup}`);
  }
  const column = whole(field(node, "column", path), `${path}.column`, 0);
  const maxColumn = node.maxColumn === undefined ? undefined : whole(node.maxColumn, `${path}.maxColumn`, column);
  const base: FrameAnchor = maxColumn === undefined ? { pattern: compiled.source, column } : { pattern: compiled.source, column, maxColumn };
  const withCells = node.minCells === undefined ? base : { ...base, minCells: whole(node.minCells, `${path}.minCells`, 1) };
  if (node.open !== undefined) {
    if (node.open !== true) fail(`${path}.open`, "must be true when present");
    return { ...withCells, open: true };
  }
  if (node.flush !== undefined && (node.blank !== true || !path.endsWith(".top"))) fail(`${path}.flush`, "needs a blank top anchor");
  if (node.blank === undefined) return withCells;
  if (node.blank !== true) fail(`${path}.blank`, "must be true when present");
  if (!mayBeBlank) fail(`${path}.blank`, "only the top and bottom anchors may be blank");
  if (!compiled.test("")) fail(`${path}.pattern`, "of a blank anchor must match the empty string");
  if (column !== 0) fail(`${path}.column`, "of a blank anchor must be 0");
  const blank: FrameAnchor = { ...withCells, blank: true };
  return node.flush === undefined ? blank : { ...blank, flush: pattern(node.flush, `${path}.flush`).source };
}

function parseVersions(value: JsonValue | undefined, path: string): [VersionRange, ...VersionRange[]] {
  const parsedRows = list(value, path).map((row, i): VersionRange => {
    const at = `${path}[${String(i)}]`;
    const node = object(row, at);
    const range = text(field(node, "range", at), `${at}.range`);
    const parts = RANGE.exec(range);
    const low = parts?.[1];
    const high = parts?.[2];
    if (low === undefined || high === undefined) {
      return fail(`${at}.range`, "must read X.Y.Z - X.Y.Z, with * allowed for the upper end");
    }
    if (high !== "*" && compareSemver(low, high) > 0) fail(`${at}.range`, "starts above where it ends");
    const status = oneOf(field(node, "status", at), `${at}.status`, STATUSES);
    const verifiedThrough = nullableMatch(field(node, "verifiedThrough", at), `${at}.verifiedThrough`, SEMVER, "X.Y.Z");
    const verifiedOn = nullableMatch(field(node, "verifiedOn", at), `${at}.verifiedOn`, ISO_DAY, "YYYY-MM-DD");
    if (status === "verified" && (verifiedThrough === null || verifiedOn === null)) {
      fail(at, "a verified range must carry verifiedThrough and verifiedOn");
    }
    return { range, low, high: high === "*" ? null : high, status, verifiedThrough, verifiedOn };
  });
  const [first, ...rest] = parsedRows;
  return first === undefined ? fail(path, "must hold at least one range") : [first, ...rest];
}

/**
 * Check one profile file's parsed JSON and return it typed. Every field is checked; the first
 * problem throws a {@link ProfileError} that names the field path.
 */

/** `idle.volatile.above`: its row count, and `losesText`, `ticks`, `scrollbar` and `snow` only when the profile sets them (each may only be true). */
function volatileAbove(node: JsonObject): Profile["idle"]["volatile"]["above"] {
  const maxRows = whole(field(node, "maxRows", "idle.volatile.above"), "idle.volatile.above.maxRows", 0);
  if (node.losesText !== undefined && node.losesText !== true) fail("idle.volatile.above.losesText", "must be true when present");
  if (node.ticks !== undefined && node.ticks !== true) fail("idle.volatile.above.ticks", "must be true when present");
  if (node.scrollbar !== undefined && node.scrollbar !== true) fail("idle.volatile.above.scrollbar", "must be true when present");
  if (node.snow !== undefined && node.snow !== true) fail("idle.volatile.above.snow", "must be true when present");
  let above: Profile["idle"]["volatile"]["above"] = { maxRows };
  if (node.losesText === true) above = { ...above, losesText: true };
  if (node.ticks === true) above = { ...above, ticks: true };
  if (node.scrollbar === true) above = { ...above, scrollbar: true };
  if (node.snow === true) above = { ...above, snow: true };
  return above;
}

/** `idle.volatile.below.footerRows`: each row a unique name and a pattern that cannot match a blank row. */
function footerRows(value: JsonValue | undefined): FooterRow[] {
  const path = "idle.volatile.below.footerRows";
  const names = new Set<string>();
  return list(value, path).map((item, i) => {
    const at = `${path}[${String(i)}]`;
    const node = object(item, at);
    const name = text(field(node, "name", at), `${at}.name`);
    if (names.has(name)) fail(`${at}.name`, "is used twice");
    names.add(name);
    const compiled = pattern(field(node, "pattern", at), `${at}.pattern`);
    if (compiled.test("")) fail(`${at}.pattern`, "must not match a blank row");
    if (node.chrome !== undefined && node.chrome !== true) fail(`${at}.chrome`, "must be true when it is set");
    return node.chrome === true ? { name, pattern: compiled.source, chrome: true as const } : { name, pattern: compiled.source };
  });
}

/** The most blank rows an edge gap may name: one is what Claude draws, two leaves room and no more. */
const EDGE_GAP_MAX_ROWS = 2;

/** `idle.volatile.below.edgeGap`: one or two rows, and a status row pattern that cannot match a blank row. */
function edgeGap(value: JsonValue): EdgeGap {
  const path = "idle.volatile.below.edgeGap";
  const node = object(value, path);
  const rows = whole(field(node, "rows", path), `${path}.rows`, 1);
  if (rows > EDGE_GAP_MAX_ROWS) fail(`${path}.rows`, `must be at most ${String(EDGE_GAP_MAX_ROWS)}`);
  const compiled = pattern(field(node, "statusRow", path), `${path}.statusRow`);
  if (compiled.test("")) fail(`${path}.statusRow`, "must not match a blank row");
  return { rows, statusRow: compiled.source };
}

/** `idle.volatile.below.otherScreens`: each row a unique name and a pattern that cannot match a blank row. */
function otherScreens(value: JsonValue | undefined): OtherScreenRow[] {
  const path = "idle.volatile.below.otherScreens";
  const names = new Set<string>();
  return list(value, path).map((item, i) => {
    const at = `${path}[${String(i)}]`;
    const node = object(item, at);
    const name = text(field(node, "name", at), `${at}.name`);
    if (names.has(name)) fail(`${at}.name`, "is used twice");
    names.add(name);
    const compiled = pattern(field(node, "pattern", at), `${at}.pattern`);
    if (compiled.test("")) fail(`${at}.pattern`, "must not match a blank row");
    return { name, pattern: compiled.source };
  });
}

/**
 * `idle.volatile.below.commandList`: three patterns that cannot match a blank row, the pointer and the
 * entry holding the group `command`; a lead with no space in it, the sides as unique words, and a footer
 * whose pattern cannot match a blank row, only when the profile names them.
 */
function commandList(value: JsonValue | undefined): CommandListRows {
  const path = "idle.volatile.below.commandList";
  const node = object(value, path);
  const one = (key: "pointer" | "entry" | "wrapped"): string => {
    const at = `${path}.${key}`;
    const compiled = pattern(field(node, key, path), at);
    if (compiled.test("")) fail(at, "must not match a blank row");
    if (key !== "wrapped" && !compiled.source.includes("(?<command>")) fail(at, "must hold the named group command");
    return compiled.source;
  };
  const base: CommandListRows = { pointer: one("pointer"), entry: one("entry"), wrapped: one("wrapped") };
  const withLead = node.lead === undefined ? base : { ...base, lead: commandListLead(node.lead, `${path}.lead`) };
  const withSides = node.sides === undefined ? withLead : { ...withLead, sides: commandListSides(node.sides, `${path}.sides`) };
  const withHeader = node.header === undefined ? withSides : { ...withSides, header: commandListBand(node.header, `${path}.header`) };
  const withFooter = node.footer === undefined ? withHeader : { ...withHeader, footer: commandListBand(node.footer, `${path}.footer`) };
  const withNamespaces = node.namespaces === undefined ? withFooter : { ...withFooter, namespaces: commandListNamespaces(node.namespaces, `${path}.namespaces`) };
  if (node.pointerBold !== undefined && node.pointerBold !== true && node.pointerBold !== false) fail(`${path}.pointerBold`, "must be true or false");
  if (node.argumentHint !== undefined && node.argumentHint !== true && node.argumentHint !== false) fail(`${path}.argumentHint`, "must be true or false");
  if (node.argumentList !== undefined && node.argumentList !== true && node.argumentList !== false) fail(`${path}.argumentList`, "must be true or false");
  if (node.leadOpens !== undefined && node.leadOpens !== true && node.leadOpens !== false) fail(`${path}.leadOpens`, "must be true or false");
  if (node.leadOpens === true && (node.lead === undefined || node.lead === "")) fail(`${path}.leadOpens`, "needs a lead");
  if (node.staleWhenEmpty !== undefined && node.staleWhenEmpty !== true && node.staleWhenEmpty !== false) fail(`${path}.staleWhenEmpty`, "must be true or false");
  if (node.pointerFill !== undefined && node.pointerFill !== true && node.pointerFill !== false) fail(`${path}.pointerFill`, "must be true or false");
  if (node.pointerFill === true && node.pointerBold === true) fail(`${path}.pointerFill`, "cannot go with pointerBold");
  if (node.inEdgeRun !== undefined && node.inEdgeRun !== true && node.inEdgeRun !== false) fail(`${path}.inEdgeRun`, "must be true or false");
  if (node.inEdgeRun === true && !(withSides.sides ?? ["under", "above"]).includes("above")) fail(`${path}.inEdgeRun`, 'needs the side "above"');
  const withPointerBold = node.pointerBold === true ? { ...withNamespaces, pointerBold: true } : withNamespaces;
  const withArgumentHint = node.argumentHint === true ? { ...withPointerBold, argumentHint: true } : withPointerBold;
  const withArgumentList = node.argumentList === true ? { ...withArgumentHint, argumentList: true } : withArgumentHint;
  const withLeadOpens = node.leadOpens === true ? { ...withArgumentList, leadOpens: true } : withArgumentList;
  const withStaleOnly = node.staleWhenEmpty === true ? { ...withLeadOpens, staleWhenEmpty: true } : withLeadOpens;
  const withFill = node.pointerFill === true ? { ...withStaleOnly, pointerFill: true } : withStaleOnly;
  const withStale = node.inEdgeRun === true ? { ...withFill, inEdgeRun: true } : withFill;
  if (node.notForText === undefined) return withStale;
  const notFor = pattern(node.notForText, `${path}.notForText`);
  if (notFor.test("")) fail(`${path}.notForText`, "must not match an empty text");
  return { ...withStale, notForText: notFor.source };
}

/** `commandList.namespaces`: unique words with no space in them. */
function commandListNamespaces(value: JsonValue, path: string): string[] {
  const namespaces = textList(value, path, 1);
  namespaces.forEach((namespace, i) => {
    if (namespace.length === 0 || /\s/u.test(namespace)) fail(`${path}[${String(i)}]`, "must be a word with no space");
    if (namespaces.indexOf(namespace) !== i) fail(`${path}[${String(i)}]`, "is named twice");
  });
  return namespaces;
}

function commandListLead(value: JsonValue, path: string): string {
  const lead = text(value, path);
  if (/\s/u.test(lead)) fail(path, "must hold no space");
  return lead;
}

function commandListSides(value: JsonValue, path: string): CommandListSide[] {
  const sides = textList(value, path, 1);
  const known: ReadonlySet<string> = new Set(["under", "above", "inside"]);
  sides.forEach((side, i) => {
    if (!known.has(side)) fail(`${path}[${String(i)}]`, 'must be "under", "above" or "inside"');
    if (sides.indexOf(side) !== i) fail(`${path}[${String(i)}]`, "is named twice");
  });
  return sides.filter((side): side is CommandListSide => side === "under" || side === "above" || side === "inside");
}

function commandListBand(value: JsonValue, path: string): CommandListHeader {
  const node = object(value, path);
  const compiled = pattern(field(node, "pattern", path), `${path}.pattern`);
  if (compiled.test("")) fail(`${path}.pattern`, "must not match a blank row");
  return { pattern: compiled.source, maxRows: whole(field(node, "maxRows", path), `${path}.maxRows`, 1) };
}

/** `idle.volatile.below`: its row counts, `losesText` (only true, only beside hints) and `losesRows` (only true), the hint rows, named footer rows, the edge gap (only beside named footer rows), other screens' rows and command list only when the profile names them. */
function volatileBelow(node: JsonObject): Profile["idle"]["volatile"]["below"] {
  const maxRows = whole(field(node, "maxRows", "idle.volatile.below"), "idle.volatile.below.maxRows", 0);
  const footerMaxRows = whole(field(node, "footerMaxRows", "idle.volatile.below"), "idle.volatile.below.footerMaxRows", 0);
  if (node.losesText !== undefined && node.losesText !== true) fail("idle.volatile.below.losesText", "must be true when present");
  if (node.losesText === true && node.hints === undefined) fail("idle.volatile.below.losesText", "needs idle.volatile.below.hints: only a hint row may lose text");
  if (node.losesRows !== undefined && node.losesRows !== true) fail("idle.volatile.below.losesRows", "must be true when present");
  const base: Profile["idle"]["volatile"]["below"] = Object.assign(
    { maxRows, footerMaxRows },
    node.losesText === true ? { losesText: true as const } : {},
    node.losesRows === true ? { losesRows: true as const } : {},
  );
  const withHints =
    node.hints === undefined
      ? base
      : { ...base, hints: list(node.hints, "idle.volatile.below.hints").map((item, i) => pattern(item, `idle.volatile.below.hints[${String(i)}]`).source) };
  const withFooter = node.footerRows === undefined ? withHints : { ...withHints, footerRows: footerRows(node.footerRows) };
  if (node.edgeGap !== undefined && node.footerRows === undefined) fail("idle.volatile.below.edgeGap", "needs idle.volatile.below.footerRows: the gap stands only over a named footer run");
  const withGap = node.edgeGap === undefined ? withFooter : { ...withFooter, edgeGap: edgeGap(node.edgeGap) };
  const withScreens = node.otherScreens === undefined ? withGap : { ...withGap, otherScreens: otherScreens(node.otherScreens) };
  const withList = node.commandList === undefined ? withScreens : { ...withScreens, commandList: commandList(node.commandList) };
  return node.popups === undefined ? withList : { ...withList, popups: popupRows(node.popups) };
}

/**
 * `idle.volatile.below.popups`: `submitIgnores` true, the most rows, and at least one rule with a unique
 * name, a text pattern that cannot match an empty text and a row pattern that holds the group `pointer`
 * and cannot match a blank row.
 */
function popupRows(value: JsonValue): PopupRows {
  const path = "idle.volatile.below.popups";
  const node = object(value, path);
  if (node.submitIgnores !== true) fail(`${path}.submitIgnores`, "must be true");
  const maxRows = whole(field(node, "maxRows", path), `${path}.maxRows`, 1);
  const names = new Set<string>();
  const rules = list(field(node, "rules", path), `${path}.rules`).map((item, i): PopupRule => {
    const at = `${path}.rules[${String(i)}]`;
    const rule = object(item, at);
    const name = text(field(rule, "name", at), `${at}.name`);
    if (names.has(name)) fail(`${at}.name`, "is used twice");
    names.add(name);
    const opens = pattern(field(rule, "text", at), `${at}.text`);
    if (opens.test("") || opens.test(" ")) fail(`${at}.text`, "must not match an empty text");
    const rowPattern = pattern(field(rule, "rows", at), `${at}.rows`);
    if (rowPattern.test("") || rowPattern.test(" ")) fail(`${at}.rows`, "must not match a blank row");
    if (!rowPattern.source.includes("(?<pointer>")) fail(`${at}.rows`, "must hold the named group pointer");
    if (rule.staleWhenEmpty !== undefined && rule.staleWhenEmpty !== true) fail(`${at}.staleWhenEmpty`, "must be true when named");
    if (rule.closedWhenTyped !== undefined && rule.closedWhenTyped !== true) fail(`${at}.closedWhenTyped`, "must be true when named");
    if (rule.closedWhenTyped === true && !rowPattern.source.includes("(?<entry>")) fail(`${at}.closedWhenTyped`, "needs the named group entry in rows");
    return Object.assign(
      { name, text: opens.source, rows: rowPattern.source },
      rule.staleWhenEmpty === true ? { staleWhenEmpty: true as const } : {},
      rule.closedWhenTyped === true ? { closedWhenTyped: true as const } : {},
    );
  });
  if (rules.length === 0) fail(`${path}.rules`, "must name at least one rule");
  if (node.hides === undefined) return { submitIgnores: true, maxRows, rules };
  const hides = pattern(node.hides, `${path}.hides`);
  if (hides.test("") || hides.test(" ")) fail(`${path}.hides`, "must not match a blank row");
  return { submitIgnores: true, maxRows, hides: hides.source, rules };
}
/** `idle.notices`: each an object whose head pattern compiles and cannot match a blank row, and whose `body` and `letters`, when named, are true. */
function parseNotices(value: JsonValue | undefined): NoticeHead[] {
  const path = "idle.notices";
  return list(value, path).map((item, i) => {
    const at = `${path}[${String(i)}]`;
    const node = object(item, at);
    const head = pattern(field(node, "head", at), `${at}.head`);
    if (head.test("") || head.test(" ")) fail(`${at}.head`, "must not match a blank row");
    if (node.body !== undefined && node.body !== true) fail(`${at}.body`, "must be true when named");
    if (node.letters !== undefined && node.letters !== true) fail(`${at}.letters`, "must be true when named");
    if (node.body === true && node.letters === true) return { head: head.source, body: true, letters: true };
    if (node.body === true) return { head: head.source, body: true };
    if (node.letters === true) return { head: head.source, letters: true };
    return { head: head.source };
  });
}

/** `idle.noticeGaps`: each a pattern that compiles and cannot match a blank row. */
function parseNoticeGaps(value: JsonValue | undefined): string[] {
  const path = "idle.noticeGaps";
  return list(value, path).map((item, i) => {
    const at = `${path}[${String(i)}]`;
    const gap = pattern(item, at);
    if (gap.test("") || gap.test(" ")) fail(at, "must not match a blank row");
    return gap.source;
  });
}

/** The fewest characters a gap item's stem holds: a cut row must show this much of an item to be skipped. */
const MIN_GAP_STEM = 6;
/** A keyed item as a notice prints one (`1: Bad`, `y: Yes`): no gap item may hold one, so a cut key row is never a gap. */
const KEYED_ITEM = /(?:^|\s)[A-Za-z0-9][:)]/u;

/** `idle.noticeGapItems`: each an object with a stem of at least {@link MIN_GAP_STEM} characters and a non-empty rest, neither holding "…" or a key, only the rest holding `{n}`. */
function parseNoticeGapItems(value: JsonValue | undefined): NoticeGapItem[] {
  const path = "idle.noticeGapItems";
  return list(value, path).map((item, i) => {
    const at = `${path}[${String(i)}]`;
    const node = object(item, at);
    const stem = text(field(node, "stem", at), `${at}.stem`);
    if ([...stem.trim()].length < MIN_GAP_STEM || stem.includes("…") || stem.includes("{") || KEYED_ITEM.test(stem)) fail(`${at}.stem`, `must be text of at least ${String(MIN_GAP_STEM)} characters with no "…", no placeholder and no key`);
    const rest = text(field(node, "rest", at), `${at}.rest`);
    if (rest.includes("…") || rest.replaceAll("{n}", "").includes("{") || KEYED_ITEM.test(rest)) fail(`${at}.rest`, "must be text with no \"…\", no placeholder but {n} and no key");
    return { stem, rest };
  });
}

/** A list of foreground colours: at least one, each `rgb(r,g,b)` or `var(--ansi-N)` (0–15) as the ANSI reader gives it, none twice. */
function colourList(value: JsonValue, path: string): string[] {
  const fg = textList(value, path, 1);
  fg.forEach((colour, i) => {
    const at = `${path}[${String(i)}]`;
    const isAnsiVar = /^var\(--ansi-(1[0-5]|[0-9])\)$/u.test(colour);
    const parts = /^rgb\((\d{1,3}),(\d{1,3}),(\d{1,3})\)$/u.exec(colour);
    const isRgb = parts !== null && parts.slice(1).every((part) => Number(part) <= 255);
    if (!isAnsiVar && !isRgb) fail(at, "must read rgb(r,g,b) with each part 0 to 255, or var(--ansi-N) with N 0 to 15");
    if (fg.indexOf(colour) !== i) fail(at, "is named twice");
  });
  return fg;
}

/** `idle.inlineHint`: the ghost text's foreground colours. */
function parseInlineHint(value: JsonValue): InlineHint {
  const path = "idle.inlineHint";
  const node = object(value, path);
  return { fg: colourList(field(node, "fg", path), `${path}.fg`) };
}

/** `idle.placeholders`: the texts and the SGR attribute, and the prefixes, patterns and colours only when the profile names them. */
function parsePlaceholders(node: JsonObject): Profile["idle"]["placeholders"] {
  const base = {
    texts: textList(field(node, "texts", "idle.placeholders"), "idle.placeholders.texts", 0),
    sgr: whole(field(node, "sgr", "idle.placeholders"), "idle.placeholders.sgr", 0),
  };
  const withPrefixes = node.prefixes === undefined ? base : { ...base, prefixes: textList(node.prefixes, "idle.placeholders.prefixes", 1) };
  const withPatterns =
    node.patterns === undefined
      ? withPrefixes
      : { ...withPrefixes, patterns: textList(node.patterns, "idle.placeholders.patterns", 1).map((item, i) => pattern(item, `idle.placeholders.patterns[${String(i)}]`).source) };
  const withFlush =
    node.flushRight === undefined
      ? withPatterns
      : { ...withPatterns, flushRight: textList(node.flushRight, "idle.placeholders.flushRight", 1).map((item, i) => pattern(item, `idle.placeholders.flushRight[${String(i)}]`).source) };
  if (node.anyText !== undefined && node.anyText !== true && node.anyText !== false) fail("idle.placeholders.anyText", "must be true or false");
  const withAnyText = node.anyText === true ? { ...withFlush, anyText: true as const } : withFlush;
  if (node.anyStyle !== undefined && node.anyStyle !== true && node.anyStyle !== false) fail("idle.placeholders.anyStyle", "must be true or false");
  const withAnyStyle = node.anyStyle === true ? { ...withAnyText, anyStyle: true as const } : withAnyText;
  if (node.caretOnGhost !== undefined && node.caretOnGhost !== true && node.caretOnGhost !== false) fail("idle.placeholders.caretOnGhost", "must be true or false");
  const withCaret = node.caretOnGhost === false ? { ...withAnyStyle, caretOnGhost: false as const } : withAnyStyle;
  if (node.fg === undefined) return withCaret;
  return { ...withCaret, fg: colourList(node.fg, "idle.placeholders.fg") };
}

/** `idle.frame.trailer`: the last row inside the box, and the padding rows under it. */
function parseTrailer(value: JsonValue): FrameTrailer {
  const node = object(value, "idle.frame.trailer");
  const row = pattern(field(node, "row", "idle.frame.trailer"), "idle.frame.trailer.row").source;
  const maxPad = node.maxPad === undefined ? 0 : whole(node.maxPad, "idle.frame.trailer.maxPad", 0);
  if (node.hint !== undefined && node.hint !== true) fail("idle.frame.trailer.hint", "must be true when named");
  const hint = node.hint === true ? { hint: true as const } : {};
  if (node.pad === undefined) {
    if (maxPad > 0) fail("idle.frame.trailer.maxPad", "needs a pad pattern");
    return { row, maxPad, ...hint };
  }
  return { row, pad: pattern(node.pad, "idle.frame.trailer.pad").source, maxPad, ...hint };
}

/** The fields of a box that answers a question, as {@link parseAnswerBox} gathers them. */
type AnswerBoxFields = { answers?: true; submit?: readonly string[]; newlineSubmits?: true; secret?: SecretField; precedes?: true };

/** `idle.frame.secret`: a sign-in field ({@link FrameLayout.secret}). */
/** {@link SecretField} while {@link parseSecret} builds it. */
type SecretFields = { lead?: string; mask?: SecretMask; tail?: true; wrap?: true };

function parseSecret(value: JsonValue, frameNode: JsonObject): SecretField {
  const node = object(value, "idle.frame.secret");
  if (frameNode.answers !== true || frameNode.newlineSubmits !== true) fail("idle.frame.secret", "needs answers and newlineSubmits");
  const secret: SecretFields = {};
  if (node.lead !== undefined) secret.lead = pattern(node.lead, "idle.frame.secret.lead").source;
  if (node.tail !== undefined && node.tail !== true) fail("idle.frame.secret.tail", "must be true when named");
  if (node.tail === true) secret.tail = true;
  if (node.wrap !== undefined && node.wrap !== true) fail("idle.frame.secret.wrap", "must be true when named");
  if (node.wrap === true) secret.wrap = true;
  if (node.mask !== undefined) {
    const mask = object(node.mask, "idle.frame.secret.mask");
    const glyph = text(field(mask, "glyph", "idle.frame.secret.mask"), "idle.frame.secret.mask.glyph");
    if ([...glyph].length !== 1) fail("idle.frame.secret.mask.glyph", "must be one character");
    const clear = whole(field(mask, "clear", "idle.frame.secret.mask"), "idle.frame.secret.mask.clear", 0);
    const cut = mask.cut === undefined ? undefined : text(mask.cut, "idle.frame.secret.mask.cut");
    if (cut !== undefined && [...cut].length !== 1) fail("idle.frame.secret.mask.cut", "must be one character");
    secret.mask = cut === undefined ? { glyph, clear } : { glyph, clear, cut };
  }
  return secret;
}

/** `idle.frame.answers`, `submit` and `newlineSubmits`: what a box that answers a question takes ({@link FrameLayout.answers}). */
function parseAnswerBox(frameNode: JsonObject): AnswerBoxFields {
  for (const key of ["answers", "newlineSubmits"] as const) {
    if (frameNode[key] !== undefined && frameNode[key] !== true) fail(`idle.frame.${key}`, "must be true when named");
  }
  const submit = frameNode.submit === undefined ? undefined : textList(frameNode.submit, "idle.frame.submit", 1);
  if (submit?.some((key) => /^(?:esc|escape)$/iu.test(key)) === true) fail("idle.frame.submit", "must not name Escape");
  const box: AnswerBoxFields = {};
  if (frameNode.answers === true) box.answers = true;
  if (submit !== undefined) box.submit = submit;
  if (frameNode.newlineSubmits === true) box.newlineSubmits = true;
  if (frameNode.secret !== undefined) box.secret = parseSecret(frameNode.secret, frameNode);
  if (frameNode.precedes !== undefined && frameNode.precedes !== true) fail("idle.frame.precedes", "must be true when named");
  if (frameNode.precedes === true) box.precedes = true;
  return box;
}

/** `idle.frame.scroll`: which rows a scrolled box keeps in view, and its height then. */
function parseScroll(value: JsonValue, maxDraftRows: number): FrameScroll {
  const node = object(value, "idle.frame.scroll");
  const keeps = oneOf(field(node, "keeps", "idle.frame.scroll"), "idle.frame.scroll.keeps", SCROLL_KEEPS);
  const rows = whole(field(node, "rows", "idle.frame.scroll"), "idle.frame.scroll.rows", 1);
  if (rows > maxDraftRows) fail("idle.frame.scroll.rows", "must not pass maxDraftRows: the walk would never read a box that tall");
  let scroll: FrameScroll = { keeps, rows };
  if (node.marker !== undefined) scroll = { ...scroll, marker: pattern(node.marker, "idle.frame.scroll.marker").source };
  if (node.promptMarker !== undefined) scroll = { ...scroll, promptMarker: pattern(node.promptMarker, "idle.frame.scroll.promptMarker").source };
  return scroll;
}

/** The most rows `idle.frame.bottomWraps` may name: each one is a row of the bottom edge's shape the walk passes. */
export const MAX_BOTTOM_WRAPS = 2;

/** `idle.frame.popupFooter`: `{ pattern, maxRows }`, or with `only` true. */
function parsePopupFooter(value: JsonValue): PopupFooterRows {
  const node = object(value, "idle.frame.popupFooter");
  const read = {
    pattern: pattern(field(node, "pattern", "idle.frame.popupFooter"), "idle.frame.popupFooter.pattern").source,
    maxRows: whole(field(node, "maxRows", "idle.frame.popupFooter"), "idle.frame.popupFooter.maxRows", 0),
  };
  if (node.only !== undefined && node.only !== true && node.only !== false) fail("idle.frame.popupFooter.only", "must be true or false");
  return node.only === true ? { ...read, only: true } : read;
}

/** `idle.frame`: the three anchors, the bounds, and the interior walk's own fields when the profile names that walk. */
function parseFrame(frameNode: JsonObject): FrameLayout {
  const walk = frameNode.walk === undefined ? "edges" : oneOf(frameNode.walk, "idle.frame.walk", FRAME_WALKS);
  const maxDraftRows = whole(field(frameNode, "maxDraftRows", "idle.frame"), "idle.frame.maxDraftRows", 1);
  const anchors = {
    top: anchor(field(frameNode, "top", "idle.frame"), "idle.frame.top", null, true),
    prompt: anchor(field(frameNode, "prompt", "idle.frame"), "idle.frame.prompt", "draft", false),
    continuationIndent: whole(field(frameNode, "continuationIndent", "idle.frame"), "idle.frame.continuationIndent", 0),
    maxDraftRows,
    maxTailRows: whole(field(frameNode, "maxTailRows", "idle.frame"), "idle.frame.maxTailRows", 0),
  };
  const maxWidgetRows = frameNode.maxWidgetRows === undefined ? undefined : whole(frameNode.maxWidgetRows, "idle.frame.maxWidgetRows", 1);
  const withWidgets = maxWidgetRows === undefined ? anchors : { ...anchors, maxWidgetRows };
  const withIndent = frameNode.draftIndent === undefined ? withWidgets : { ...withWidgets, draftIndent: whole(frameNode.draftIndent, "idle.frame.draftIndent", 1) };
  if (frameNode.draftLines !== undefined && frameNode.draftLines !== true && frameNode.draftLines !== false) fail("idle.frame.draftLines", "must be true or false");
  const withLines = frameNode.draftLines === true ? { ...withIndent, draftLines: true } : withIndent;
  if (frameNode.draftCaret !== undefined && frameNode.draftCaret !== true && frameNode.draftCaret !== false) fail("idle.frame.draftCaret", "must be true or false");
  const withCaretCell = frameNode.draftCaret === true ? { ...withLines, draftCaret: true } : withLines;
  if (frameNode.draftInk !== undefined && frameNode.draftInk !== true && frameNode.draftInk !== false) fail("idle.frame.draftInk", "must be true or false");
  const withInk = frameNode.draftInk === true ? { ...withCaretCell, draftInk: true } : withCaretCell;
  const popupFooter = frameNode.popupFooter === undefined ? undefined : parsePopupFooter(frameNode.popupFooter);
  const withPopup = popupFooter === undefined ? withInk : { ...withInk, popupFooter };
  const withHints =
    frameNode.placeholderPatterns === undefined
      ? withPopup
      : { ...withPopup, placeholderPatterns: textList(frameNode.placeholderPatterns, "idle.frame.placeholderPatterns", 1).map((item, i) => pattern(item, `idle.frame.placeholderPatterns[${String(i)}]`).source) };
  const scrolled = frameNode.scroll === undefined ? withHints : { ...withHints, scroll: parseScroll(frameNode.scroll, maxDraftRows) };
  const base = { ...scrolled, ...parseAnswerBox(frameNode) };
  if (walk === "edges") {
    for (const key of ["rows", "trailer", "continuation", "ownPrompt", "maxWidgetRows", "secret"] as const) {
      if (frameNode[key] !== undefined) fail(`idle.frame.${key}`, "belongs to the interior walk");
    }
    if (popupFooter?.only === true) fail("idle.frame.popupFooter.only", "belongs to an open box");
    const edgeBottom = anchor(field(frameNode, "bottom", "idle.frame"), "idle.frame.bottom", null, true);
    if (edgeBottom.open === true) fail("idle.frame.bottom.open", "belongs to the interior walk");
    const typedPrompt = frameNode.typedPrompt === undefined ? undefined : pattern(frameNode.typedPrompt, "idle.frame.typedPrompt").source;
    // Without the group the prompt row's own text would drop out of the compare with the typed text.
    if (typedPrompt?.includes("(?<draft>") === false) fail("idle.frame.typedPrompt", "must hold the named group draft");
    const edges = typedPrompt === undefined ? base : { ...base, typedPrompt };
    if (frameNode.bottomWraps === undefined) return { ...edges, bottom: edgeBottom };
    const bottomWraps = whole(frameNode.bottomWraps, "idle.frame.bottomWraps", 1);
    if (bottomWraps > MAX_BOTTOM_WRAPS) fail("idle.frame.bottomWraps", `must be at most ${String(MAX_BOTTOM_WRAPS)}`);
    if (edgeBottom.blank === true) fail("idle.frame.bottomWraps", "needs a bottom edge that is not a blank row");
    return { ...edges, bottom: edgeBottom, bottomWraps };
  }
  if (frameNode.bottomWraps !== undefined) fail("idle.frame.bottomWraps", "belongs to the edges walk");
  if (frameNode.typedPrompt !== undefined) fail("idle.frame.typedPrompt", "belongs to the edges walk");
  const interior = { ...base, bottom: anchor(field(frameNode, "bottom", "idle.frame"), "idle.frame.bottom", null, true), walk };
  if (popupFooter?.only === true && interior.bottom.open !== true) fail("idle.frame.popupFooter.only", "belongs to an open box");
  if (maxWidgetRows !== undefined) {
    if (interior.bottom.open !== true) fail("idle.frame.maxWidgetRows", "belongs to an open box");
    if (maxWidgetRows <= anchors.maxTailRows) fail("idle.frame.maxWidgetRows", "must be more than maxTailRows");
  }
  const withRows = frameNode.rows === undefined ? interior : { ...interior, rows: pattern(frameNode.rows, "idle.frame.rows").source };
  const withTrailer = frameNode.trailer === undefined ? withRows : { ...withRows, trailer: parseTrailer(frameNode.trailer) };
  const withUnder = frameNode.under === undefined ? withTrailer : { ...withTrailer, under: pattern(frameNode.under, "idle.frame.under").source };
  if (frameNode.underPainted !== undefined && frameNode.underPainted !== true && frameNode.underPainted !== false) {
    fail("idle.frame.underPainted", "must be true or false");
  }
  if (frameNode.underPainted === true && frameNode.under === undefined) fail("idle.frame.underPainted", "needs an under pattern");
  const withPainted = frameNode.underPainted === true ? { ...withUnder, underPainted: true } : withUnder;
  if (frameNode.ownPrompt !== undefined && frameNode.ownPrompt !== true && frameNode.ownPrompt !== false) fail("idle.frame.ownPrompt", "must be true or false");
  if (frameNode.ownPrompt === true && frameNode.rows === undefined) fail("idle.frame.ownPrompt", "needs a rows pattern");
  const withOwnPrompt = frameNode.ownPrompt === true ? { ...withPainted, ownPrompt: true } : withPainted;
  if (frameNode.continuation === undefined) return withOwnPrompt;
  const continuation = pattern(frameNode.continuation, "idle.frame.continuation");
  if (!continuation.source.includes("(?<text>")) fail("idle.frame.continuation", "must hold the named group text");
  return { ...withOwnPrompt, continuation: continuation.source };
}

/** `identity.viewerInFront`: exactly `{ "hostFlag": "--<name>" }`. Any other key, or a boolean, is refused. */
function parseViewerInFront(value: JsonValue): ViewerInFront {
  const node = object(value, "identity.viewerInFront");
  for (const key of Object.keys(node)) {
    if (key !== "hostFlag") fail(`identity.viewerInFront.${key}`, "is not a field of viewerInFront");
  }
  const hostFlag = text(field(node, "hostFlag", "identity.viewerInFront"), "identity.viewerInFront.hostFlag");
  if (!/^--[a-z0-9][a-z0-9-]*$/u.test(hostFlag)) fail("identity.viewerInFront.hostFlag", "must be a long flag: two dashes, then lower-case letters, digits and dashes");
  return { hostFlag };
}

export function parseProfile(raw: JsonValue): Profile {
  const root = object(raw, "profile");
  const id = text(field(root, "id", ""), "id");
  if (!/^[a-z][a-z0-9-]*$/.test(id)) fail("id", "must be lower-case letters, digits and dashes");

  const identityNode = object(field(root, "identity", ""), "identity");
  const bare: Profile["identity"] = {
    binary: text(field(identityNode, "binary", "identity"), "identity.binary"),
    versionCommand: textList(field(identityNode, "versionCommand", "identity"), "identity.versionCommand", 1),
    versionRegex: pattern(field(identityNode, "versionRegex", "identity"), "identity.versionRegex").source,
  };
  const identity = identityNode.viewerInFront === undefined ? bare : { ...bare, viewerInFront: parseViewerInFront(identityNode.viewerInFront) };
  let agentNames: readonly string[] | undefined;
  if (identityNode.agentNames !== undefined) {
    agentNames = textList(identityNode.agentNames, "identity.agentNames", 1);
    for (const name of agentNames) {
      if (!/^[a-z][a-z0-9-]*$/.test(name)) fail("identity.agentNames", `${name} must be lower-case letters, digits and dashes`);
      if (name === id) fail("identity.agentNames", "must not repeat the id");
    }
  }

  const versions = parseVersions(field(root, "versions", ""), "versions");

  const idleNode = object(field(root, "idle", ""), "idle");
  const frameNode = object(field(idleNode, "frame", "idle"), "idle.frame");
  const placeholderNode = object(field(idleNode, "placeholders", "idle"), "idle.placeholders");
  const volatileNode = object(field(idleNode, "volatile", "idle"), "idle.volatile");
  const aboveNode = object(field(volatileNode, "above", "idle.volatile"), "idle.volatile.above");
  const belowNode = object(field(volatileNode, "below", "idle.volatile"), "idle.volatile.below");
  if (frameNode.precedes !== undefined) fail("idle.frame.precedes", "belongs to idle.frameAlternates");
  const idle: Profile["idle"] = {
    frame: parseFrame(frameNode),
    placeholders: parsePlaceholders(placeholderNode),
    volatile: { above: volatileAbove(aboveNode), below: volatileBelow(belowNode) },
  };

  const runningRows =
    idleNode.runningRows === undefined
      ? undefined
      : list(idleNode.runningRows, "idle.runningRows").map((item, i) => pattern(item, `idle.runningRows[${String(i)}]`).source);
  const withRunningRows: Profile["idle"] = runningRows === undefined ? idle : { ...idle, runningRows };
  const stoppedRows =
    idleNode.stoppedRows === undefined
      ? undefined
      : list(idleNode.stoppedRows, "idle.stoppedRows").map((item, i) => {
          const row = pattern(item, `idle.stoppedRows[${String(i)}]`);
          if (row.test("")) fail(`idle.stoppedRows[${String(i)}]`, "must not match a blank row");
          return row.source;
        });
  const withRunning: Profile["idle"] = stoppedRows === undefined ? withRunningRows : { ...withRunningRows, stoppedRows };
  const overlayRows =
    idleNode.overlayRows === undefined
      ? undefined
      : list(idleNode.overlayRows, "idle.overlayRows").map((item, i) => pattern(item, `idle.overlayRows[${String(i)}]`).source);
  const withRows: Profile["idle"] = overlayRows === undefined ? withRunning : { ...withRunning, overlayRows };
  const form = idleNode.unfocusedForm === undefined ? undefined : object(idleNode.unfocusedForm, "idle.unfocusedForm");
  const part = (name: "title" | "pointer" | "submit" | "end"): string => pattern(form![name], `idle.unfocusedForm.${name}`).source;
  const withOverlayRows: Profile["idle"] = form === undefined ? withRows : { ...withRows, unfocusedForm: { title: part("title"), pointer: part("pointer"), submit: part("submit"), end: part("end") } };
  const signInRows =
    idleNode.signInRows === undefined
      ? undefined
      : list(idleNode.signInRows, "idle.signInRows").map((item, i) => {
          const row = pattern(item, `idle.signInRows[${String(i)}]`);
          if (row.test("")) fail(`idle.signInRows[${String(i)}]`, "must not match a blank row");
          return row.source;
        });
  const withSignInRows: Profile["idle"] = signInRows === undefined ? withOverlayRows : { ...withOverlayRows, signInRows };
  const signInErrors =
    idleNode.signInErrors === undefined
      ? undefined
      : list(idleNode.signInErrors, "idle.signInErrors").map((item, i) => {
          const row = pattern(item, `idle.signInErrors[${String(i)}]`);
          if (row.test("")) fail(`idle.signInErrors[${String(i)}]`, "must not match a blank row");
          return row.source;
        });
  const withSignInErrors: Profile["idle"] = signInErrors === undefined ? withSignInRows : { ...withSignInRows, signInErrors };
  const signInPending =
    idleNode.signInPending === undefined
      ? undefined
      : list(idleNode.signInPending, "idle.signInPending").map((item, i) => {
          const row = pattern(item, `idle.signInPending[${String(i)}]`);
          if (row.test("")) fail(`idle.signInPending[${String(i)}]`, "must not match a blank row");
          return row.source;
        });
  const withSignInPending: Profile["idle"] = signInPending === undefined ? withSignInErrors : { ...withSignInErrors, signInPending };
  const withSignIn: Profile["idle"] =
    idleNode.signInSettleMs === undefined
      ? withSignInPending
      : { ...withSignInPending, signInSettleMs: millis(idleNode.signInSettleMs, "idle.signInSettleMs", 0, 30_000) };
  const dialogRows =
    idleNode.dialogRows === undefined
      ? undefined
      : list(idleNode.dialogRows, "idle.dialogRows").map((item, i) => {
          const row = pattern(item, `idle.dialogRows[${String(i)}]`);
          if (row.test("")) fail(`idle.dialogRows[${String(i)}]`, "must not match a blank row");
          return row.source;
        });
  const withOverlay0: Profile["idle"] = dialogRows === undefined ? withSignIn : { ...withSignIn, dialogRows };
  const withOverlay: Profile["idle"] =
    idleNode.frameAlternates === undefined
      ? withOverlay0
      : {
          ...withOverlay0,
          frameAlternates: list(idleNode.frameAlternates, "idle.frameAlternates").map((item, i) => {
            try {
              return parseFrame(object(item, `idle.frameAlternates[${String(i)}]`));
            } catch (error) {
              // A field of the alternate says its own place, not the main frame's.
              if (error instanceof ProfileError && error.path.startsWith("idle.frame.")) {
                fail(`idle.frameAlternates[${String(i)}].${error.path.slice("idle.frame.".length)}`, error.message.split(": ").slice(1).join(": "));
              }
              throw error;
            }
          }),
        };
  if (idleNode.dialogsInBox !== undefined && idleNode.dialogsInBox !== true && idleNode.dialogsInBox !== false) {
    fail("idle.dialogsInBox", "must be true or false");
  }
  const withDialogs0: Profile["idle"] = idleNode.dialogsInBox === true ? { ...withOverlay, dialogsInBox: true } : withOverlay;
  if (idleNode.promptEchoes !== undefined && idleNode.promptEchoes !== true && idleNode.promptEchoes !== false) {
    fail("idle.promptEchoes", "must be true or false");
  }
  const withDialogs: Profile["idle"] = idleNode.promptEchoes === true ? { ...withDialogs0, promptEchoes: true } : withDialogs0;
  const withNotices: Profile["idle"] = idleNode.notices === undefined ? withDialogs : { ...withDialogs, notices: parseNotices(idleNode.notices) };
  const withGaps: Profile["idle"] = idleNode.noticeGaps === undefined ? withNotices : { ...withNotices, noticeGaps: parseNoticeGaps(idleNode.noticeGaps) };
  const withGapItems: Profile["idle"] = idleNode.noticeGapItems === undefined ? withGaps : { ...withGaps, noticeGapItems: parseNoticeGapItems(idleNode.noticeGapItems) };
  const withHint: Profile["idle"] = idleNode.inlineHint === undefined ? withGapItems : { ...withGapItems, inlineHint: parseInlineHint(idleNode.inlineHint) };
  const idleBlock: Profile["idle"] =
    idleNode.answerPrompt === undefined ? withHint : { ...withHint, answerPrompt: pattern(idleNode.answerPrompt, "idle.answerPrompt").source };

  const keysNode = object(field(root, "keys", ""), "keys");
  const clearNode = object(field(keysNode, "clear", "keys"), "keys.clear");
  const navNode = object(field(keysNode, "navigation", "keys"), "keys.navigation");
  const platformSubmit = platformLists(field(keysNode, "submit", "keys"), "keys.submit");
  const baseKeys = {
    submit: platformSubmit.default,
    newline: textList(field(keysNode, "newline", "keys"), "keys.newline", 1),
    interrupt: textList(field(keysNode, "interrupt", "keys"), "keys.interrupt", 1),
    clear: {
      key: text(field(clearNode, "key", "keys.clear"), "keys.clear.key"),
      slack: whole(field(clearNode, "slack", "keys.clear"), "keys.clear.slack", 0),
    },
    navigation: {
      up: text(field(navNode, "up", "keys.navigation"), "keys.navigation.up"),
      down: text(field(navNode, "down", "keys.navigation"), "keys.navigation.down"),
      confirm: text(field(navNode, "confirm", "keys.navigation"), "keys.navigation.confirm"),
      cancel: text(field(navNode, "cancel", "keys.navigation"), "keys.navigation.cancel"),
    },
  };
  let keys: Profile["keys"] = Object.keys(platformSubmit.byPlatform).length === 0 ? baseKeys : { ...baseKeys, submitByPlatform: platformSubmit.byPlatform };
  if (keysNode.interruptClearsDraft !== undefined) {
    if (keysNode.interruptClearsDraft !== true && keysNode.interruptClearsDraft !== false) fail("keys.interruptClearsDraft", "must be true or false");
    keys = { ...keys, interruptClearsDraft: keysNode.interruptClearsDraft };
  }
  if (keysNode.enterWhileRunning !== undefined) {
    keys = { ...keys, enterWhileRunning: oneOf(keysNode.enterWhileRunning, "keys.enterWhileRunning", ENTER_MODES) };
  }
  if (keysNode.queuedRow !== undefined) {
    const queuedNode = object(keysNode.queuedRow, "keys.queuedRow");
    const rowPattern = pattern(field(queuedNode, "pattern", "keys.queuedRow"), "keys.queuedRow.pattern");
    if (!rowPattern.source.includes("(?<text>")) fail("keys.queuedRow.pattern", "must hold the named group text");
    if (queuedNode.hintAbove !== undefined && queuedNode.hintAbove !== true && queuedNode.hintAbove !== false) {
      fail("keys.queuedRow.hintAbove", "must be true or false");
    }
    const queuedBase: QueuedRow = {
      pattern: rowPattern.source,
      hint: pattern(field(queuedNode, "hint", "keys.queuedRow"), "keys.queuedRow.hint").source,
      hintGap: whole(field(queuedNode, "hintGap", "keys.queuedRow"), "keys.queuedRow.hintGap", 0),
    };
    const queuedBetween = betweenRows(queuedNode, "keys.queuedRow");
    const queuedHeader = headerRow(queuedNode, "keys.queuedRow");
    const queuedBetweenWith: QueuedRow = queuedBetween === undefined ? queuedBase : { ...queuedBase, between: queuedBetween };
    const queuedWith: QueuedRow = queuedHeader === undefined ? queuedBetweenWith : { ...queuedBetweenWith, header: queuedHeader };
    const queuedRow: QueuedRow = queuedNode.hintAbove === true ? { ...queuedWith, hintAbove: true } : queuedWith;
    keys = { ...keys, queuedRow };
  }
  if (keysNode.queueKey !== undefined) {
    const queueObject = asJsonObject(keysNode.queueKey);
    const queueNode = platformLists(
      queueObject === undefined ? [text(keysNode.queueKey, "keys.queueKey")] : Object.fromEntries(Object.entries(queueObject).map(([key, value]) => [key, [text(value, `keys.queueKey.${key}`)]])),
      "keys.queueKey",
      true,
    );
    const checkQueueKey = (key: string): void => {
      if (/^(?:escape|esc)$/i.test(key)) fail("keys.queueKey", "must not be Escape");
      if (/^(?:enter|return)$/i.test(key)) fail("keys.queueKey", "must not be Enter: keys.enterWhileRunning says what Enter does in a turn");
    };
    const queueKey = queueNode.default[0] ?? fail("keys.queueKey", "must name one key");
    checkQueueKey(queueKey);
    if (keys.enterWhileRunning === "queues") fail("keys.queueKey", "is for a harness whose Enter does not queue");
    const queueByPlatform = Object.fromEntries(Object.entries(queueNode.byPlatform).map(([platform, names]) => [platform, names[0] ?? ""]));
    for (const key of Object.values(queueByPlatform)) checkQueueKey(key);
    keys = Object.keys(queueByPlatform).length === 0 ? { ...keys, queueKey } : { ...keys, queueKey, queueKeyByPlatform: queueByPlatform };
  }
  if (keysNode.commandWhileRunning !== undefined) {
    const commandWhileRunning = oneOf(keysNode.commandWhileRunning, "keys.commandWhileRunning", COMMAND_MODES);
    keys = { ...keys, commandWhileRunning };
  }
  if (keysNode.commandWhileRunningNote !== undefined) {
    keys = { ...keys, commandWhileRunningNote: text(keysNode.commandWhileRunningNote, "keys.commandWhileRunningNote") };
  }
  if (keysNode.neverHeld !== undefined) {
    const neverHeld = textList(keysNode.neverHeld, "keys.neverHeld", 1);
    if (neverHeld.some((entry) => entry.trim() !== entry || entry.length === 0)) fail("keys.neverHeld", "entries must be trimmed and not empty");
    keys = { ...keys, neverHeld };
  }
  if (keysNode.commandSubmit !== undefined) {
    const commandSubmit = textList(keysNode.commandSubmit, "keys.commandSubmit", 1);
    if (commandSubmit.some((key) => /^(?:escape|esc)$/i.test(key))) fail("keys.commandSubmit", "must not hold Escape");
    keys = { ...keys, commandSubmit };
  }
  // Escape is never cleanup (ARCHITECTURE.md, Send Protocol): a profile cannot name it as the clear key.
  if (/^(?:escape|esc)$/i.test(keys.clear.key)) fail("keys.clear.key", "must not be Escape");
  if (keysNode.clearAll !== undefined) {
    const clearAllNode = object(keysNode.clearAll, "keys.clearAll");
    const clearAll = { key: text(field(clearAllNode, "key", "keys.clearAll"), "keys.clearAll.key") };
    if (/^(?:escape|esc)$/i.test(clearAll.key)) fail("keys.clearAll.key", "must not be Escape");
    keys = { ...keys, clearAll };
  }
  if (keysNode.draftEnd !== undefined) {
    const draftEnd = textList(keysNode.draftEnd, "keys.draftEnd", 1);
    if (draftEnd.some((key) => key.toLowerCase().split("+").some((token) => token === "escape" || token === "esc"))) fail("keys.draftEnd", "must not hold Escape");
    keys = { ...keys, draftEnd };
  }

  const collapseNode = object(field(root, "collapse", ""), "collapse");
  const collapseBase = { pattern: pattern(field(collapseNode, "pattern", "collapse"), "collapse.pattern").source };
  if (collapseNode.refuseLiteral !== undefined && collapseNode.refuseLiteral !== true && collapseNode.refuseLiteral !== false) fail("collapse.refuseLiteral", "must be true or false");
  const collapse = collapseNode.refuseLiteral === true ? { ...collapseBase, refuseLiteral: true } : collapseBase;

  const reservedLeads = textList(field(root, "reservedLeads", ""), "reservedLeads", 1);
  let reservedLeadNotes: Readonly<Record<string, string>> | undefined;
  if (root.reservedLeadNotes !== undefined) {
    const notesNode = object(root.reservedLeadNotes, "reservedLeadNotes");
    const notes: Record<string, string> = {};
    for (const lead of Object.keys(notesNode)) {
      if (!reservedLeads.includes(lead)) fail("reservedLeadNotes", `${lead} is not in reservedLeads`);
      const leadNote = text(notesNode[lead], `reservedLeadNotes.${lead}`);
      if (leadNote.trim().length === 0) fail(`reservedLeadNotes.${lead}`, "must not be empty");
      notes[lead] = leadNote;
    }
    reservedLeadNotes = notes;
  }
  // Read after the leads: each entry is one command word that starts with one of them.
  if (keysNode.commandsRunInTurn !== undefined) {
    const commandsRunInTurn = textList(keysNode.commandsRunInTurn, "keys.commandsRunInTurn", 1);
    for (const entry of commandsRunInTurn) {
      if (/\s/u.test(entry) || [...entry].length < 2) fail("keys.commandsRunInTurn", `${entry} must be one command word, with no space`);
      if (!reservedLeads.some((lead) => entry.startsWith(lead))) fail("keys.commandsRunInTurn", `${entry} must start with a reserved lead`);
      if (keys.neverHeld?.includes(entry) === true) fail("keys.commandsRunInTurn", `${entry} is in keys.neverHeld`);
    }
    keys = { ...keys, commandsRunInTurn };
  }
  if (keysNode.commandsRunInTurnNote !== undefined) {
    keys = { ...keys, commandsRunInTurnNote: text(keysNode.commandsRunInTurnNote, "keys.commandsRunInTurnNote") };
  }
  keys = parseSteer(keysNode, keys);

  const probeNode = object(field(root, "probe", ""), "probe");
  const probe = {
    char: text(field(probeNode, "char", "probe"), "probe.char"),
    status: oneOf(field(probeNode, "status", "probe"), "probe.status", PROBE_STATUSES),
    note: text(field(probeNode, "note", "probe"), "probe.note"),
  };
  if ([...probe.char].length !== 1) fail("probe.char", "must be exactly one character");

  let paste: Profile["paste"];
  if (root.paste !== undefined) {
    const pasteNode = object(root.paste, "paste");
    const bracketed = pasteNode.bracketed;
    if (bracketed !== true && bracketed !== false) fail("paste.bracketed", "must be true or false");
    const settleMs = asJsonNumber(pasteNode.settleMs);
    if (pasteNode.settleMs !== undefined && (settleMs === undefined || !Number.isInteger(settleMs) || settleMs < 1 || settleMs > 5000)) {
      fail("paste.settleMs", "must be a whole number of ms from 1 to 5000");
    }
    const block = pasteNode.block;
    if (block !== undefined && block !== true && block !== false) fail("paste.block", "must be true or false");
    if (block === true && bracketed !== true) fail("paste.block", "needs paste.bracketed");
    paste = settleMs === undefined ? { bracketed: bracketed === true } : { bracketed: bracketed === true, settleMs };
    if (block === true) paste = { ...paste, block: true };
    if (pasteNode.drawsLate !== undefined) {
      if (pasteNode.drawsLate !== true) fail("paste.drawsLate", "must be true when present");
      paste = { ...paste, drawsLate: true };
    }
    const foldLines = pasteNode.foldLines;
    if (foldLines !== undefined) {
      if (foldLines !== "breaks" && foldLines !== "lines") fail("paste.foldLines", 'must be "breaks" or "lines"');
      if (block !== true) fail("paste.foldLines", "needs paste.block");
      paste = { ...paste, foldLines };
    }
    if (pasteNode.blockChars !== undefined) {
      if (block !== true) fail("paste.blockChars", "needs paste.block");
      const blockChars = text(pasteNode.blockChars, "paste.blockChars");
      if (blockChars.length === 0) fail("paste.blockChars", "must be a non-empty string");
      paste = { ...paste, blockChars };
    }
    if (pasteNode.image !== undefined) {
      if (block !== true) fail("paste.image", "needs paste.block");
      paste = { ...paste, image: pattern(pasteNode.image, "paste.image").source };
    }
  }

  let ask: Profile["ask"];
  if (root.ask !== undefined) {
    const askNode = object(root.ask, "ask");
    const lifetimeMs = asJsonNumber(askNode.lifetimeMs);
    if (lifetimeMs === undefined || !Number.isInteger(lifetimeMs) || lifetimeMs < 500 || lifetimeMs > 600_000) {
      fail("ask.lifetimeMs", "must be a whole number of ms from 500 to 600000");
    }
    ask = { lifetimeMs };
    if (askNode.overflowRow !== undefined) {
      const row = pattern(askNode.overflowRow, "ask.overflowRow");
      if (row.test("")) fail("ask.overflowRow", "must not match a blank row");
      ask = { ...ask, overflowRow: row.source };
    }
  }

  const hooksNode = object(field(root, "hooks", ""), "hooks");
  const hooks = Object.fromEntries(
    Object.keys(hooksNode).map((event) => [event, oneOf(hooksNode[event], `hooks.${event}`, HOOK_KINDS)]),
  );

  const edges = root.edges === undefined ? undefined : parseEdges(root.edges, hooks);

  const hold = root.hold === undefined ? undefined : parseHold(root.hold, hooks);

  const nativeHooks = root.nativeHooks === undefined ? undefined : parseNativeHooks(root.nativeHooks, hooks, edges);

  const parsedProfile: Profile = { id, identity: agentNames === undefined ? identity : { ...identity, agentNames }, versions, idle: idleBlock, keys, collapse, reservedLeads, probe, hooks };
  const withNotes = reservedLeadNotes === undefined ? parsedProfile : { ...parsedProfile, reservedLeadNotes };
  const withPaste = paste === undefined ? withNotes : { ...withNotes, paste };
  const withAsk = ask === undefined ? withPaste : { ...withPaste, ask };
  const withEdges = edges === undefined ? withAsk : { ...withAsk, edges };
  const withHold = hold === undefined ? withEdges : { ...withEdges, hold };
  const withNative = nativeHooks === undefined ? withHold : { ...withHold, nativeHooks };
  return root.mention === undefined ? withNative : { ...withNative, mention: parseMention(root.mention, idleBlock) };
}

/**
 * The `nativeHooks` block: event to the seconds the harness's hook file gives Collie's command. Each
 * event must be an `edge` in `hooks` and map to a {@link NATIVE_HOOK_KINDS} kind in `edges.events`, so
 * the event's status is data too and never a second table in code.
 */
function parseNativeHooks(value: JsonValue, hooks: Readonly<Record<string, HookKind>>, edges: EdgeProfile | undefined): Readonly<Record<string, number>> {
  const node = object(value, "nativeHooks");
  const events = Object.keys(node);
  if (events.length === 0) fail("nativeHooks", "must name at least one event");
  return Object.fromEntries(
    events.map((event) => {
      const at = `nativeHooks.${event}`;
      if (hooks[event] !== "edge") fail(at, `names ${event}, which hooks does not list as an edge`);
      const kind = edges?.events[event];
      if (kind === undefined || !NATIVE_HOOK_KINDS.some((k) => k === kind)) fail(at, `names ${event}, which edges.events does not map to ${NATIVE_HOOK_KINDS.join(", ")}`);
      const seconds = asJsonNumber(node[event]);
      if (seconds === undefined || !Number.isInteger(seconds) || seconds < 1 || seconds > 60) fail(at, "must be a whole number of seconds from 1 to 60");
      return [event, seconds];
    }),
  );
}

/**
 * The `mention` block (ADR 0203, ADR 0208). `lead` is what the harness's pick writes before the path, a short
 * sign or empty for a plain path; `opens` is the sign that opens its list, never empty. `end: "submit"` needs
 * the popups block that says the submit key ignores the harness's list.
 */
function parseMention(value: JsonValue, idle: Profile["idle"]): MentionProfile {
  const node = object(value, "mention");
  const lead = asJsonString(field(node, "lead", "mention")) ?? fail("mention.lead", "must be a string");
  if (!mentionSign(lead, 0)) fail("mention.lead", "must be 0 to 8 code points with no white space, quote or control character");
  const opens = asJsonString(field(node, "opens", "mention")) ?? fail("mention.opens", "must be a string");
  if (!mentionSign(opens, 1)) fail("mention.opens", "must be 1 to 8 code points with no white space, quote or control character");
  const quoteNode = field(node, "quote", "mention");
  if (quoteNode !== null && quoteNode !== "double") fail("mention.quote", 'must be "double" or null');
  const end = oneOf(field(node, "end", "mention"), "mention.end", MENTION_ENDS);
  if (end === "submit" && idle.volatile.below.popups?.submitIgnores !== true) fail("mention.end", "submit needs idle.volatile.below.popups");
  const proof = text(field(node, "note", "mention"), "mention.note");
  if (proof.trim().length === 0) fail("mention.note", "must not be empty");
  return { lead, opens, quote: quoteNode === "double" ? "double" : null, end, note: proof };
}

/**
 * A sign of the mention block (`lead`, `opens`): `min` to 8 code points, counted as code points and not
 * UTF-16 units, with no white space, quote, control character or line or paragraph separator. The bridge's
 * wire check (bridge/mention.ts) holds the same rule for `lead`.
 */
function mentionSign(sign: string, min: number): boolean {
  const points = [...sign].length;
  return points >= min && points <= 8 && !/[\s\p{Cc}"\u2028\u2029]/u.test(sign);
}

/**
 * The `hold` block. Its event must be a key of `hooks` with kind `ask`, its tool event one with kind
 * `edge`. The limit plus the hook's own grace must stay below the hook timeout, so the bridge lets go
 * before the harness kills the hook.
 */
function parseHold(value: JsonValue, hooks: Readonly<Record<string, HookKind>>): HoldProfile {
  const node = object(value, "hold");
  const event = text(field(node, "event", "hold"), "hold.event");
  if (hooks[event] !== "ask") fail("hold.event", `names ${event}, which hooks does not list as an ask`);
  const toolEvent = text(field(node, "toolEvent", "hold"), "hold.toolEvent");
  if (hooks[toolEvent] !== "edge") fail("hold.toolEvent", `names ${toolEvent}, which hooks does not list as an edge`);
  const limitMs = millis(field(node, "limitMs", "hold"), "hold.limitMs", 5000, 3_600_000);
  const hookTimeoutS = whole(field(node, "hookTimeoutS", "hold"), "hold.hookTimeoutS", 10);
  if (limitMs + HOLD_GRACE_MS >= hookTimeoutS * 1000) {
    fail("hold.limitMs", `plus ${String(HOLD_GRACE_MS)} ms must stay below hold.hookTimeoutS`);
  }
  const minVersion = text(field(node, "minVersion", "hold"), "hold.minVersion");
  if (!/^\d+\.\d+\.\d+$/u.test(minVersion)) fail("hold.minVersion", "must read X.Y.Z");
  const inputShown = textList(field(node, "inputShown", "hold"), "hold.inputShown", 1);
  const screenOnly = textList(field(node, "screenOnly", "hold"), "hold.screenOnly", 0);
  const headersNode = object(field(node, "headers", "hold"), "hold.headers");
  const headers = Object.fromEntries(Object.keys(headersNode).map((tool) => [tool, textList(headersNode[tool], `hold.headers.${tool}`, 1)]));
  const agentMark = pattern(field(node, "agentMark", "hold"), "hold.agentMark").source;
  // The first group names the subagent's type: the bridge compares it with the request's.
  if ((new RegExp(`${agentMark}|`, "u").exec("")?.length ?? 0) < 2) fail("hold.agentMark", "must hold one group, the subagent's type");
  const detailsNode = object(field(node, "inputDetails", "hold"), "hold.inputDetails");
  const inputDetails = Object.fromEntries(
    Object.keys(detailsNode).map((tool) => {
      const at = `hold.inputDetails.${tool}`;
      const detail = object(detailsNode[tool], at);
      const flags = detail.flags === undefined ? [] : textList(detail.flags, `${at}.flags`, 0);
      const body = detail.body === undefined ? [] : textList(detail.body, `${at}.body`, 0);
      return [tool, { flags, body }];
    }),
  );
  const options = list(field(node, "options", "hold"), "hold.options").map((item, i) => {
    const at = `hold.options[${String(i)}]`;
    const option = object(item, at);
    return { label: text(field(option, "label", at), `${at}.label`), decision: oneOf(field(option, "decision", at), `${at}.decision`, HOLD_DECISIONS) };
  });
  if (!options.some((o) => o.decision === "allow") || !options.some((o) => o.decision === "deny")) {
    fail("hold.options", "must offer one allow and one deny");
  }
  const decisions = list(field(node, "decisions", "hold"), "hold.decisions").map((item, i) => {
    const at = `hold.decisions[${String(i)}]`;
    const rule = object(item, at);
    return { match: pattern(field(rule, "match", at), `${at}.match`).source, decision: oneOf(field(rule, "decision", at), `${at}.decision`, HOLD_DECISIONS) };
  });
  const decidedLine = pattern(field(node, "decidedLine", "hold"), "hold.decidedLine").source;
  const deniedLine = pattern(field(node, "deniedLine", "hold"), "hold.deniedLine").source;
  const denyMessage = text(field(node, "denyMessage", "hold"), "hold.denyMessage");
  return { event, toolEvent, limitMs, hookTimeoutS, minVersion, inputShown, inputDetails, screenOnly, headers, agentMark, options, decisions, decidedLine, deniedLine, denyMessage };
}

/** A whole number of ms inside a range. */
function millis(value: JsonValue | undefined, path: string, min: number, max: number): number {
  const ms = asJsonNumber(value);
  return ms !== undefined && Number.isInteger(ms) && ms >= min && ms <= max
    ? ms
    : fail(path, `must be a whole number of ms from ${String(min)} to ${String(max)}`);
}

/**
 * The `edges` block. Each key is a hook event, or `Event:detail` for one detail of it (a notification
 * type). The event part must be a key of `hooks` with kind `edge`: an event the profile does not
 * register as an edge cannot be one.
 */
function parseEdges(value: JsonValue, hooks: Readonly<Record<string, HookKind>>): EdgeProfile {
  const node = object(value, "edges");
  const rereadMs = millis(field(node, "rereadMs", "edges"), "edges.rereadMs", 100, 5000);
  const settleMs = millis(field(node, "settleMs", "edges"), "edges.settleMs", 100, 10_000);
  const eventsNode = object(field(node, "events", "edges"), "edges.events");
  const events = Object.fromEntries(
    Object.keys(eventsNode).map((key) => {
      const at = `edges.events.${key}`;
      if (!/^[A-Za-z][A-Za-z-]*(?::[a-z_-]+)?$/.test(key)) fail(at, "must read Event or Event:detail");
      const event = key.split(":")[0] ?? key;
      if (hooks[event] !== "edge") fail(at, `names ${event}, which hooks does not list as an edge`);
      return [key, oneOf(eventsNode[key], at, EDGE_KINDS)];
    }),
  );
  return { rereadMs, settleMs, events };
}

/** The version a binary printed: the first match of the profile's own version expression, or null. */
export function versionFromOutput(profile: Profile, output: string): string | null {
  return new RegExp(profile.identity.versionRegex, "u").exec(output)?.[0] ?? null;
}

export interface ProfileMatch {
  readonly profile: Profile;
  /** What Collie may trust: `provisional` and `revoked` send through the probed path. */
  readonly status: ProfileStatus;
  /** The version asked for, or null when the binary could not be read. */
  readonly version: string | null;
  /** The range that held the version, the nearest older one on the fallback, null when the version is unreadable. */
  readonly range: VersionRange | null;
}

export interface ProfileForOptions {
  /** Where the once-per-version note goes. Defaults to `console.warn`. */
  readonly log?: (line: string) => void;
  /** The profiles to look in. Defaults to every file in `profiles/`. For tests. */
  readonly profiles?: ReadonlyMap<string, Profile>;
}

let parsed: ReadonlyMap<string, Profile> | null = null;

/** Every profile in `profiles/`, parsed and checked once. A bad file throws on first use. */
export function loadProfiles(): ReadonlyMap<string, Profile> {
  if (parsed !== null) return parsed;
  const out = new Map<string, Profile>();
  for (const [stem, raw] of Object.entries(PROFILE_FILES)) {
    const profile = parseProfile(raw);
    if (profile.id !== stem) throw new ProfileError("id", `${profile.id} does not match its file name ${stem}`);
    out.set(profile.id, profile);
  }
  const claimed = new Set(out.keys());
  for (const profile of out.values()) {
    for (const name of profile.identity.agentNames ?? []) {
      if (claimed.has(name)) throw new ProfileError("identity.agentNames", `${name} of ${profile.id} is already a profile id or another profile's name`);
      claimed.add(name);
    }
  }
  parsed = out;
  return out;
}

/**
 * The profile with this id, for a reader that serves one harness and needs its anchors whatever the
 * version (the frame module's callers). Throws when no file carries the id: such a reader ships with
 * its profile, so a missing one is a build mistake, not a state to handle.
 */
export function requireProfile(id: string): Profile {
  const profile = loadProfiles().get(id);
  if (profile === undefined) throw new ProfileError("id", `no profile file carries the id ${id}`);
  return profile;
}

/** The profile a multiplexer's agent name belongs to: the id itself, or a name in `identity.agentNames`. */
export function findProfile(profiles: ReadonlyMap<string, Profile>, name: string): Profile | undefined {
  const direct = profiles.get(name);
  if (direct !== undefined) return direct;
  for (const profile of profiles.values()) if (profile.identity.agentNames?.includes(name) === true) return profile;
  return undefined;
}

/**
 * The profile with the keys of one platform (`process.platform`): `keys.submit` and `keys.queueKey`
 * take the platform's entry where the profile names one. A profile with no platform entry comes back as it is.
 */
export function forPlatform(profile: Profile, platform: string): Profile {
  const { submitByPlatform, queueKeyByPlatform } = profile.keys;
  const submit = submitByPlatform?.[platform];
  const queueKey = queueKeyByPlatform?.[platform];
  if (submit === undefined && queueKey === undefined) return profile;
  const keys: Profile["keys"] = { ...profile.keys, submit: submit ?? profile.keys.submit };
  return { ...profile, keys: queueKey === undefined ? keys : { ...keys, queueKey } };
}

/**
 * {@link profileFor} for one platform: the match carries the profile with that platform's keys
 * ({@link forPlatform}). The bridge calls this with `process.platform`.
 */
export function profileForPlatform(harness: string, version: string | null, platform: string, options?: ProfileForOptions): ProfileMatch | null {
  const match = profileFor(harness, version, options);
  return match === null ? null : { ...match, profile: forPlatform(match.profile, platform) };
}

const logged = new Set<string>();

/** Forget which versions were logged. For tests. */
export function resetProfileLog(): void {
  logged.clear();
}

function holds(range: VersionRange, version: string): boolean {
  return compareSemver(version, range.low) >= 0 && (range.high === null || compareSemver(version, range.high) <= 0);
}

/** The range whose upper end is the nearest one at or below `version`; else the lowest range. */
function nearestOlder(ranges: readonly [VersionRange, ...VersionRange[]], version: string): VersionRange {
  let best: VersionRange | null = null;
  let lowest = ranges[0];
  for (const range of ranges) {
    if (compareSemver(range.low, lowest.low) < 0) lowest = range;
    const top = range.high ?? range.low;
    if (compareSemver(top, version) > 0) continue;
    if (best === null || compareSemver(top, best.high ?? best.low) > 0) best = range;
  }
  return best ?? lowest;
}

function note(options: ProfileForOptions | undefined, harness: string, version: string | null, status: ProfileStatus): void {
  const key = `${harness}@${version ?? "unreadable"}`;
  if (logged.has(key)) return;
  logged.add(key);
  const write = options?.log ?? ((line: string) => console.warn(line));
  write(
    version === null
      ? `input profile ${harness}: the binary version could not be read, so the profile is ${status}`
      : `input profile ${harness} ${version}: ${status}`,
  );
}

/**
 * The profile for `harness` at `version`, with the status Collie may trust it at.
 *
 * - A version inside a range gets that range's status (`verified`, `provisional` or `revoked`).
 * - A version no range holds, above them all or in a gap, gets the nearest older range's profile as
 *   `provisional`. So does a version below every range, with the lowest range.
 * - `version` null (the binary could not be read) gets `provisional`. The screen is never read for it.
 *
 * `provisional` and `revoked` are logged once per version. Null when no profile exists for the harness.
 */
export function profileFor(
  harness: string,
  version: string | null,
  options?: ProfileForOptions,
): ProfileMatch | null {
  const profile = findProfile(options?.profiles ?? loadProfiles(), harness);
  if (profile === undefined) return null;

  if (version === null || !SEMVER.test(version)) {
    note(options, harness, null, "provisional");
    return { profile, status: "provisional", version: null, range: null };
  }

  const range = profile.versions.find((candidate) => holds(candidate, version)) ?? null;
  if (range !== null) {
    if (range.status !== "verified") note(options, harness, version, range.status);
    return { profile, status: range.status, version, range };
  }

  const older = nearestOlder(profile.versions, version);
  note(options, harness, version, "provisional");
  return { profile, status: "provisional", version, range: older };
}
