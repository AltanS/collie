// The omp `/resume` SESSION PICKER grammar (.adr/0076), the one omp screen this adapter lifts.
//
// omp paints `/resume` in three layouts, and all three are recognised.
//
// COMPACT (omp 19.9, `omp--v19-9-0-*resume*.txt`): the box and search row of 18.4, then ONE row per
// session, nothing between them, with the age, size and model flush right,
//
//     │ ❯ Garden planner current ■ aborted             now  98.7KB  lab/stub-1 │
//     │   Garden planner                                1m  66.4KB  lab/stub-1 │
//
// and under a session, at most one detail row three columns in (its folder in the all-projects view).
// A list longer than the box shows a window of whole sessions with a scroll bar (`█`/`│`) before the
// frame; the card lists that window, and a walk inside it does not scroll it. An unfolded fork family
// indents its rows and declines, as does a row with no size (an imported session): taken for a detail
// it would hide a session and shift every walk, so a detail row is a path, and one that ends like a
// session row declines too.
//
// NEW, boxed (omp 18.4, `omp--v18-4-resume*.txt`): a rounded box that fills the pane,
//
//     ╭─ Resume Session (current folder) ───────────────────────────╮     <- also `(all projects)`
//     │                                                             │
//     │ > ab                                                        │     <- the search row, `>` + typed text
//     │                                                             │
//     │ ❯ Render Fancy Content in Terminal                          │     <- a session: a TITLE row …
//     │   lets push the boundaries here abit and render some fancy  │     <- … its first-PROMPT row …
//     │   7 minutes ago  ·  138.1KB  ·  current  ·  ✔ done  ·  ⑂ fork │   <- … and its META row
//     │                                                             │
//     │   Render Fancy Content in Terminal                          │
//     │   …                                                         │
//     │                                                             │     <- blank rows down to the footer
//     │ [⌦/⌫ delete · ⏎ select · ⇥ all projects · ⎋ cancel]         │     <- `⇥ current folder` in the other view
//     │                                                             │
//     ╰─────────────────────────────────────────────────────────────╯
//
// OLD, unboxed (omp 17.x to 18.1, `omp--menu-resume*.txt`): the same rows with no box, a rule under the
// title, the pointer in column 0, and the footer in text keycaps,
//
//      Resume Session (current folder)
//
//     ─────────────────────────────────────────────────────────────
//
//     >
//
//     ❯ 1
//       count from 1 to 20 slowly in your reply, one number per line, no tools
//       1 minute ago  ·  1.9KB  ·  ✔ done
//
//       run the shell command: ls -la                                         <- an UNTITLED session: two
//       3 minutes ago  ·  14.4KB  ·  ⚠ interrupted                               rows, first prompt + meta
//
//       [Del/⌫ delete · Enter select · Tab all projects · Esc cancel]
//
//     ─────────────────────────────────────────────────────────────
//
// WHY THIS IS NOT ADR 0058's EXCEPTION. ADR 0058 had to carve out an unprinted Enter for Claude's
// picker, whose footer never names it. omp's does: `⏎ select` / `Enter select` is in the
// footer of both layouts, and the `❯` is the row it takes. So a tap is the arrow walk from the pointed
// row plus a key the screen printed, inside ADR 0009's rule, and no digit is invented (ADR 0055). The
// action layer does not send the plan as one batch: it walks, verifies, then commits (ADR 0080), so
// `Enter` goes out only bound to a fresh read that shows the pointer on the tapped row.
//
// TWO SIGNATURES. `signature` is the region verbatim (pointer and ages included), so the entry guard
// refuses a tap on a screen that changed. `coreSignature`, which the verify read of a walked tap
// compares (ADR 0080 point 5), blanks the `❯` column and each session's age token, because a redraw
// moves both without a key and the walk's own arrows move the first. Only the age token that
// `readMeta` parsed is blanked; size and the rest of the meta row stay.
//
// TWIN ROWS KEEP THEIR AGES. Two sessions with the same title and the same meta row apart from the
// age (same size, marks, folder) are told apart only by the age. With ages blanked, a re-sort that
// swapped them during the walk would pass identity, and the Enter would resume the other session. So
// when two or more sessions are identical in title AND in meta-minus-age, `coreSignature` keeps the
// ages of THOSE sessions verbatim; every other session still gets the age token. A tick on a twin row
// then makes a walked tap answer `changed`, which is the safe side. Every blank here is a safety
// decision: `coreSignature` is the only link between the tapped dialog and the committed Enter.
//
// FAIL CLOSED. Every piece of evidence is required, and any one missing returns null, which leaves the
// raw mirror and the unread-dialog card (omp/modal.ts) exactly as they were before this file:
//   * the layout's own bottom border at the tail, one spacer row, and a bracketed footer above it that
//     is a hint list ending in a way out (`⎋ cancel`) and naming `select`;
//   * the layout's own title, search row and blank rows, in order, directly above the list;
//   * the list itself as blank-separated groups, each ending in a meta row that carries an age (or the
//     date omp prints from seven days on) and a size: three rows (title, first prompt, meta), or two rows (first prompt, meta) for an
//     untitled session, in both layouts (captured in `omp--menu-resume.txt` and
//     `omp--v18-4-resume-untitled-dated.txt`); nothing else
//     between the last group and the footer;
//   * exactly one `❯`. None, or two, is not one list, and a walk needs a start.
// The no-match screen ("No sessions in current folder. Press ⇥ to view all.") has no rows and declines.
//
// NOT MODELLED, on purpose: `⌦/⌫ delete` and `⇥ all projects` act on the picker, not on a session, and
// `PromptModel` has no field for footer actions (ADR 0058 point 5), so they stay off the card; the Keys
// drawer reaches them. The search box is typed through Type mode. Sessions that share a title are
// common (a forked session keeps its parent's), so the description carries the whole meta row, and the
// signature carries the whole region verbatim.
//
// A REGION LONGER THAN THE BRIDGE ACCEPTS DECLINES. The box fills the pane, so the signature (which is
// also the bound `expected_prompt`) is about rows times columns. The bridge refuses a binding over
// 32768 characters (bridge/server.ts MAX_EXPECTED_PROMPT_CHARS) with a 400, and every tap would fail on
// a very wide pane (about 550 columns at 59 rows). Declining up front leaves the card honest: the raw mirror plus the Cancel card.
//
// Pure functions over `StyledLine[]`, tail-anchored like every other grammar.

import type { StyledLine } from "../../blocks";
import { MAX_REGION_CHARS } from "../bound-region";
import { pointerWalk } from "../menu-hints";
import type { PromptModel, PromptOption } from "../prompt-model";
import { isBlank, lineText, rstrip } from "./markers";
import { readOmpHintList } from "./modal";

export interface ResumePickerRegion {
  model: PromptModel;
  /** Index of the title row: the region is [`startLine` … the bottom border at the tail]. */
  startLine: number;
}

/** How far above the footer the title may sit. A tall pane is a few dozen rows; the bound keeps
 *  scrollback out of the search. */
const TITLE_SCAN_WINDOW = 120;

/** The pointer omp's default `unicode` symbol preset prints. The `nerd` and `ascii` presets print
 *  another glyph, and the grammar declines them rather than guess. */
const POINTER = "❯";

/** A session's meta row: an age, then a size, then anything (`current`, `✔ done`, `⚠ interrupted`,
 *  `⑂ fork`, a cwd in the all-projects view). Segments are separated by ` · ` with a double space on
 *  each side. The age is `just now`, `N minute(s) ago`, `N hour(s) ago` or `N day(s) ago` up to six
 *  days; from seven days on omp 18.4.10 prints `toLocaleDateString()` instead (`9/23/2026` in en-US,
 *  `23.9.2026` in de, `2026-09-23` in sv), read from its source, not from a capture. A locale whose
 *  date is not three numbers joined by one of `/`, `.` or `-` declines. */
const AGE = /^(?:\d+ \w+ ago|now|just now|\d{1,4}([./-])\d{1,2}\1\d{1,4})$/;
const SIZE = /^\d+(?:\.\d+)?[KMG]?B$/;
const META_SPLIT = /\s+·\s+/;

interface Layout {
  /** Whether a session may print without a title row, as two rows (first prompt, meta) instead of
   *  three. True where a capture shows it: `omp--menu-resume.txt` (unboxed) lists two of its three
   *  sessions that way, and `omp--v18-4-resume-untitled-dated.txt` shows it in the boxed layout. */
  untitledGroups: boolean;
  /** The title row that opens the region. */
  title: (text: string) => string | null;
  /** Rows directly under the title down to the first session row, as predicates, in order. */
  header: ((text: string) => boolean)[];
  /** A blank row of this layout (the box's blank row, or an empty row). */
  blank: (text: string) => boolean;
  /** The row's interior from the pointer column on, with the frame taken off; null when the row is not
   *  of this layout's frame. `strict` requires the closing border where the layout has one. */
  interior: (text: string, strict: boolean) => string | null;
  /** The bottom border that must be the last non-blank row. */
  bottom: (text: string) => boolean;
  /** The footer row's bracketed hint list, taken out of this layout's frame. */
  footer: (text: string) => string | null;
}

const BOXED: Layout = {
  untitledGroups: true,
  // `(all projects)` is the second state omp 18.4 prints, captured in `omp--v18-4-resume-all-projects.txt`.
  title: (t) => /^╭─ (Resume Session \((?:current folder|all projects)\)) ─+╮$/.exec(t)?.[1] ?? null,
  header: [
    (t) => BOXED.blank(t),
    (t) => /^│ >(?: .*)?│$/.test(t), // the search row: `>` and whatever is typed
    (t) => BOXED.blank(t),
  ],
  blank: (t) => /^│\s*│$/.test(t),
  interior(t, strict) {
    if (!t.startsWith("│ ")) return null;
    const body = t.slice(2);
    if (!strict) return body;
    return /\s*│$/.test(body) ? body.replace(/\s*│$/, "") : null;
  },
  bottom: (t) => /^╰─+╯$/.test(t),
  footer: (t) => /^│ \[(.*)\]\s*│$/.exec(t)?.[1] ?? null,
};

const BARE: Layout = {
  untitledGroups: true,
  // Only `(current folder)` is in the corpus for this layout; the all-projects title is not guessed.
  title: (t) => /^ (Resume Session \(current folder\))$/.exec(t)?.[1] ?? null,
  header: [
    (t) => BARE.blank(t),
    (t) => /^─+$/.test(t),
    (t) => BARE.blank(t),
    (t) => /^>(?: .*)?$/.test(t), // the search row: `>` and whatever is typed
    (t) => BARE.blank(t),
  ],
  blank: (t) => t.trim() === "",
  interior: (t) => (t.length === 0 ? null : t),
  bottom: (t) => /^─+$/.test(t),
  footer: (t) => /^ {2}\[(.*)\]$/.exec(t)?.[1] ?? null,
};

/** A compact session row's interior: pointer column, title with its badges, then age, size and, when
 *  there is room, the model, flush against the frame (or the scroll bar in front of it). */
const COMPACT_ROW =
  /^│ ([❯ ]) (\S.*?) +(now|\d+(?:mo|[mhdwy]))  (\d+(?:\.\d+)?[KMG]?B)(?:  ([^\s█│]+))?([█│]?) │$/;
/** The one row a compact session may carry under it, three columns in: its folder, a path. Anything else
 *  there may be a session with no age or size. */
const COMPACT_DETAIL = /^│ {3}((?:[/~…]|[A-Za-z]:\\).*?) *([█│]?) │$/;
/** A would-be detail row that ends like a session row (an age with no size, or a size column) is not a
 *  detail we can vouch for: it may be a session whose age this reader does not know. */
const LIKE_A_SESSION = / (?:now|\d+(?:mo|[mhdwy]))(?:  .*)?$|  \d+(?:\.\d+)?[KMG]?B(?:  .*)?$/;

interface Session {
  title: string;
  /** The meta row's segments, normalised to single ` · ` separators. */
  meta: string;
  pointed: boolean;
  /** Screen row of the title, so the pointer's row is known without a second scan. */
  row: number;
  /** Screen row of the meta row, and the age token it opens with (`7 minutes ago`, `just now`, a date),
   *  so `coreSignature` can blank that one token and nothing else on the row. */
  metaRow: number;
  age: string;
}

/**
 * The compact list from row `at` down to the footer: contiguous sessions, each with at most one detail
 * row, then blank rows only. Null for anything else, or when rows disagree on carrying a scroll bar.
 */
function readCompact(texts: string[], at: number, footerAt: number): Session[] | null {
  const sessions: Session[] = [];
  const bars = new Set<boolean>();
  let detailed = false;
  let i = at;
  for (; i < footerAt && !BOXED.blank(texts[i]!); i++) {
    const row = COMPACT_ROW.exec(texts[i]!);
    if (row !== null) {
      const [, pointer, title, age, size, model, bar] = row;
      const meta = [age, size, model].filter((part) => part !== undefined).join(" · ");
      sessions.push({ title: title!, meta, age: age!, pointed: pointer === POINTER, row: i, metaRow: i });
      bars.add(bar !== "");
      detailed = false;
      continue;
    }
    const detail = COMPACT_DETAIL.exec(texts[i]!);
    const session = sessions.at(-1);
    if (detail === null || session === undefined || detailed || LIKE_A_SESSION.test(detail[1]!)) return null;
    session.meta += ` · ${detail[1]}`;
    bars.add(detail[2] !== "");
    detailed = true;
  }
  for (; i < footerAt; i++) if (!BOXED.blank(texts[i]!)) return null;
  return bars.size === 1 ? sessions : null;
}

/**
 * Detect the `/resume` session picker at the tail of `lines`. Returns a `prompt-select` model whose
 * options are the listed sessions plus the footer's own way out, and the index of the title row, or
 * null when any piece of evidence is missing.
 */
export function detectResumePickerRegion(lines: StyledLine[]): ResumePickerRegion | null {
  const texts = lines.map((l) => rstrip(lineText(l)));

  // 1. The tail. The last non-blank row is the layout's bottom border, one spacer sits under the
  //    footer, and the footer is the row above that.
  let end = texts.length - 1;
  while (end >= 0 && isBlank(texts[end]!)) end--;
  if (end < 2) return null;
  const layout = BOXED.bottom(texts[end]!) ? BOXED : BARE.bottom(texts[end]!) ? BARE : null;
  if (layout === null) return null;
  if (!layout.blank(texts[end - 1]!)) return null;
  const footerAt = end - 2;
  const hintText = layout.footer(texts[footerAt]!);
  if (hintText === null) return null;
  const footer = readOmpHintList(hintText);
  if (footer === null) return null;
  // Both layouts print the commit key. Without it this would be a screen whose Enter nobody printed,
  // and that is ADR 0058's exception, not this grammar.
  if (!footer.segments.some((s) => /^(?:⏎|enter) select$/i.test(s))) return null;

  // 2. The title, nearest above the footer, then the layout's fixed header rows under it.
  let titleAt = -1;
  let title = "";
  for (let i = footerAt - 1, seen = 0; i >= 0 && seen < TITLE_SCAN_WINDOW; i--, seen++) {
    const found = layout.title(texts[i]!);
    if (found !== null) {
      titleAt = i;
      title = found;
      break;
    }
  }
  if (titleAt < 0) return null;
  let cursor = titleAt + 1;
  for (const rowIs of layout.header) {
    if (cursor >= footerAt || !rowIs(texts[cursor]!)) return null;
    cursor++;
  }

  // 3. The sessions. A compact first row settles the layout (only the box has it); otherwise they are
  //    blank-separated groups of rows. Either way one unknown row anywhere (a scroll counter, a notice)
  //    declines the whole screen.
  let sessions: Session[] = [];
  if (layout === BOXED && COMPACT_ROW.test(texts[cursor] ?? "")) {
    const compact = readCompact(texts, cursor, footerAt);
    if (compact === null) return null;
    sessions = compact;
    cursor = footerAt;
  }
  while (cursor < footerAt) {
    if (layout.blank(texts[cursor]!)) {
      cursor++;
      continue;
    }
    const group = readGroup(layout, texts, cursor, footerAt);
    if (group === null) return null;
    sessions.push(group.session);
    cursor += group.rows;
    // A group is closed by a blank row or by the footer, so two groups can never run together.
    if (cursor < footerAt && !layout.blank(texts[cursor]!)) return null;
  }
  if (sessions.length === 0) return null;

  // 4. The pointer. One `❯` fixes where every walk starts; none or two is not one list.
  const pointedCount = sessions.filter((s) => s.pointed).length;
  if (pointedCount !== 1) return null;
  const pointedAt = sessions.findIndex((s) => s.pointed);

  const options: PromptOption[] = sessions.map((session, i) => ({
    label: session.title,
    description: session.meta,
    keys: pointerWalk(pointedAt, i),
    // The footer never names the arrows, only the pointer: so the pointed row's badge is the
    // terminal's own `❯` and every other row carries NO badge (`""` is the explicit "no badge" signal,
    // rendered as an empty same-width slot so every title starts at one column). Same as ADR 0058.
    keyLabel: i === pointedAt ? POINTER : "",
  }));
  // The footer's own way out, in its own words (`Cancel`). `PromptModel` has no actions field, so it
  // rides as the last row, with the key's name, exactly as claude/resume.ts does.
  options.push({ label: capitalise(footer.escapeVerb), keys: ["Escape"], keyLabel: "Esc" });

  // The signature is the region verbatim, title through the bottom border, trailing padding off (the
  // bridge compares with it off). It carries the `❯` column and every row of every session, so a
  // pointer moved between the render and the tap, a session added, or an age that ticked all refuse
  // the tap at entry (ADR 0055 point 6; the age tick is the same safe-side trade ADR 0058 records).
  // `coreSignature` below blanks the ages, so the mid-walk verify survives a tick.
  const signature = texts.slice(titleAt, end + 1).join("\n");
  // The bridge refuses a longer binding outright, so a longer region is a screen this card cannot
  // drive. See the header.
  if (signature.length > MAX_REGION_CHARS) return null;
  const pointedRow = sessions[pointedAt]!.row;
  // The core signature is blind to what a redraw changes by itself: the pointer column, and each
  // session's age (`1 minute ago` becomes `2 minutes ago` with no key pressed). The verify step of a
  // walked tap compares fresh reads with it (ADR 0080 point 5), and an age that ticked between the
  // arrows and the read must not make that tap answer `changed`. Only the age token is blanked.
  // Twins (same title, same meta apart from the age) keep their ages: the age is all that tells them
  // apart, so a swap of the twins must change the identity.
  const twinCount = new Map<string, number>();
  for (const s of sessions) twinCount.set(twinKey(s), (twinCount.get(twinKey(s)) ?? 0) + 1);
  const ageAt = new Map(
    sessions.filter((s) => twinCount.get(twinKey(s)) === 1).map((s) => [s.metaRow, s.age] as const),
  );
  const coreSignature = texts
    .slice(titleAt, end + 1)
    .map((row, i) => {
      const at = titleAt + i;
      const marked = at === pointedRow ? row.replace(POINTER, " ") : row;
      const age = ageAt.get(at);
      return age === undefined ? marked : blankAge(marked, age);
    })
    .join("\n");

  const model: PromptModel = {
    question: title,
    // The card's caption is this dialog's own title, not the generic "Choose an option".
    caption: title,
    options,
    family: "select",
    signature,
    coreSignature,
  };
  return { model, startLine: titleAt };
}

/** The model alone (or null), the thin matcher tests assert on. */
export function detectResumePicker(lines: StyledLine[]): PromptModel | null {
  return detectResumePickerRegion(lines)?.model ?? null;
}

/**
 * One session group at row `at`, or null. A group is an optional TITLE row, a first-PROMPT row and a META
 * row, and the meta row is what tells the shapes apart: when the second row is a meta row the group is
 * two rows long and its first row, the first prompt, is the only name the session has (`omp--menu-resume.txt`
 * lists two of three sessions that way); otherwise the third row must be the meta row. Anything else
 * declines, including a first-prompt row that happens to read like a meta row, because the row after it
 * is then not blank.
 *
 * The first row opens with the pointer column (`❯` or a space) and a space. The first-prompt row of a
 * titled group is free text and is checked only for its indent: its bytes ride in the signature, nobody
 * parses them. A meta row carries an age and a size.
 */
function readGroup(
  layout: Layout,
  texts: string[],
  at: number,
  footerAt: number,
): { session: Session; rows: number } | null {
  const first = layout.interior(texts[at]!, true);
  if (first === null) return null;
  const head = /^([❯ ]) (\S.*)$/.exec(first);
  if (head === null) return null;
  const pointed = head[1] === POINTER;
  const name = head[2]!.trim();

  const second = at + 1 < footerAt ? readMeta(layout, texts[at + 1]!) : null;
  if (second !== null) {
    if (!layout.untitledGroups) return null;
    return {
      session: { title: name, meta: second.meta, age: second.age, pointed, row: at, metaRow: at + 1 },
      rows: 2,
    };
  }

  if (at + 2 >= footerAt) return null;
  const prompt = layout.interior(texts[at + 1]!, false);
  if (prompt === null || !/^ {2}\S/.test(prompt)) return null;
  const third = readMeta(layout, texts[at + 2]!);
  if (third === null) return null;
  return {
    session: { title: name, meta: third.meta, age: third.age, pointed, row: at, metaRow: at + 2 },
    rows: 3,
  };
}

/** A session's meta row as one normalised string, or null when the row is not one: an age, then a
 *  size, then anything, each separated by ` · ` with a double space on each side on screen. */
function readMeta(layout: Layout, row: string): { meta: string; age: string } | null {
  const body = layout.interior(row, true);
  if (body === null) return null;
  const text = /^ {2}(\S.*)$/.exec(body);
  if (text === null) return null;
  const segments = text[1]!.trim().split(META_SPLIT);
  if (segments.length < 2) return null;
  if (!AGE.test(segments[0]!) || !SIZE.test(segments[1]!)) return null;
  return { meta: segments.join(" · "), age: segments[0]! };
}

/** What makes two sessions twins: the title and the meta row apart from its age (which opens it). */
function twinKey(s: Session): string {
  return JSON.stringify([s.title, s.meta.slice(s.age.length)]);
}

/** The age token every `coreSignature` row carries in place of a session's real age. */
const AGE_TOKEN = "<age>";

/**
 * A meta row with its AGE token (located by the grammar's own `readMeta` parse, never by a loose
 * pattern) replaced by one fixed token. Everything else on the row stays: size, `current`, `✔ done`.
 * The age is the first thing on the row after the frame, so the first occurrence is the right one.
 * In the boxed layout the row's padding up to the closing `│` depends on the age's length, so that run
 * collapses to one space; the bare layout has no right border and no trailing padding.
 */
function blankAge(row: string, age: string): string {
  // A compact row ends `<pad><age>  <size>`: the pad depends on the age's length, and the title may
  // itself hold the age's text, so the row is located by its own grammar.
  const compact = COMPACT_ROW.exec(row);
  if (compact !== null) {
    const at = row.lastIndexOf(`${age}  ${compact[4]}`);
    return `${row.slice(0, at).trimEnd()} ${AGE_TOKEN}${row.slice(at + age.length)}`;
  }
  const at = row.indexOf(age);
  if (at < 0) return row;
  const blanked = row.slice(0, at) + AGE_TOKEN + row.slice(at + age.length);
  return blanked.replace(/\s+│$/, " │");
}

function capitalise(word: string): string {
  return word.charAt(0).toUpperCase() + word.slice(1);
}
