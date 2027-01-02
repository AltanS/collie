// The fold: a numbered log of inputs in, one Surface out (M56 spec 04; the contract is in the M56
// README and experiments/reader-stability/ARCHITECTURE.md section 1).
//
// The log is a list of numbered inputs, each from one source: screen reads, ticks and hook edges
// (spec 11). Each source has one step in SOURCE_STEPS, so a later source (a mux hint) is one more row
// there and one more claim rule below, not a rewrite.
//
// The rules, from the contract:
//  - Only the screen may say `modal: none` and `composer: empty | draft`.
//  - `turn`: idle when the frame is found and no running sign is in its volatile rows, running when
//    one is, unknown otherwise.
//  - `modal`: the ask a reader lifted; else `unreadable` on a strong generic cue; else `unknown` on a
//    weak one; else `unreadable` when a row of the profile's `overlayRows` stands above the frame
//    (a dialog drawn over the transcript, the box left on screen); else `none` when the frame is
//    found; else `unknown`.
//  - `composer`: empty on the placeholder or an empty interior, draft on text, unreachable when the
//    pane could not be read, unknown otherwise.
//  - `reason`: stale when the newest read is older than two poll intervals at the newest input (an
//    edge newer than the read counts only once the read is that old too); torn when the read's rows end inside a frame; no-match when there is
//    no frame, no cue and no lift; contested when the screen reads free while a running edge is
//    younger than the settle time.
//  - No clock makes a `free`. A tick can only take one away (stale).
//
// Edges (spec 11) are edges, not levels. An edge newer than the last read makes it stale only once
// that read is older than two poll intervals (2026-10-17: Claude Code fires a tool edge about once a
// second while subagents work, and each one flipped a fresh read to stale, so the composer flickered
// "Last read 0 s ago"). Below that age the read's own verdict stands, with the blocks applied, and the
// fresh read the edge asks for replaces it. A `prompt` edge opens a
// running block: the turn reads running while the screen says idle. A `dialog` edge opens a modal
// block: the modal reads `unreadable` while the screen says none. The screen lifting an ask ends a
// modal block. A block ends on a closing edge (`stop`, `start`, `end`), or on the screen reading free
// on LOST_STOP_READS reads over LOST_STOP_SPAN_MS, which counts as one lost-Stop incident. A `stop`
// edge never makes a free: after it, the turn is the screen's claim. A read that shows one of the
// profile's stopped rows (`idle.stoppedRows`: a turn the person interrupted, which fires no stop hook)
// among the last rows with text above the box, on a screen that reads idle with no dialog, ends both
// blocks too, as a stop edge would, once each is older than the settle time; a draft in the box does
// not keep it open. It is no lost Stop. Collie's own Stop receipt `stopped` reaches the fold as a
// `stop` edge (the bridge's shadow, `stopSeen`): Collie saw the end the hook did not report, and the
// screen may show nothing that ends the block (Escape before the first token puts the prompt back
// into the box, a draft).
//
// The fold is a reduction: `stepFold` takes one input, `readFold` reads the state. The bridge keeps
// the state per pane, because a turn and its blocks outlive any short log. `foldSurface` reduces a
// whole log, for tests and traces.
//
// Pure: no DOM, no Bun API, no harness name. One log and one context always give one Surface.

import { signInShown } from "./secret-field";
import { edgeListHolds, noticeOver, readCuesFor, runningSign, type CueKind, type CueRead } from "./cues";
import { coveredFrame, dialogRowShown, findInputFrame, frameEdge, otherScreenUnder, overlayInRows, pastPrompt, rowText, type Frame, type FrameRow, type IdleProfile } from "./frame";
import { LOST_STOP_READS, LOST_STOP_SPAN_MS, SETTLE_MS, type EdgeKind } from "./edges";
import { snowless } from "./snow";
import { isFree, type Ask, type Surface, type SurfaceComposer, type SurfaceModal, type SurfaceReason, type SurfaceTurn } from "./surface";

/** The sources the fold reads. */
export const SURFACE_SOURCES = ["screen", "tick", "edge"] as const;
export type SurfaceSource = (typeof SURFACE_SOURCES)[number];

/** A screen read: the rows the multiplexer returned, or null when the pane could not be read. */
export interface ScreenInput {
  readonly seq: number;
  readonly source: "screen";
  /** Milliseconds, on the caller's clock. */
  readonly at: number;
  /** The multiplexer's revision of the read. The Surface carries it. */
  readonly revision: number;
  readonly rows: readonly FrameRow[] | null;
  /** The ask a reader lifted from these rows, or null. */
  readonly ask: Ask | null;
}

/** A tick: time passed and nothing was read. It can only make the newest read stale. */
export interface TickInput {
  readonly seq: number;
  readonly source: "tick";
  readonly at: number;
}

/** A hook edge, mapped to its neutral kind by the pane's profile (edges.ts). */
export interface EdgeInput {
  readonly seq: number;
  readonly source: "edge";
  /** When the bridge took the edge, on the caller's clock. */
  readonly at: number;
  readonly kind: EdgeKind;
}

export type SurfaceInput = ScreenInput | TickInput | EdgeInput;

export interface FoldContext {
  /** The pane's profile `idle` block, or null when its harness has no profile. */
  readonly idle: IdleProfile | null;
  /** The poll interval in ms. A read older than two of them is stale. */
  readonly pollMs: number;
  /** How long a running edge outvotes a free screen as `contested`. Defaults to SETTLE_MS. */
  readonly settleMs?: number;
  /**
   * The sources the fold takes. An input from any other source is skipped. Defaults to every source.
   * The CI test varies this list: every trace must stay safe with the hook source removed.
   */
  readonly sources?: readonly SurfaceSource[];
}

/** The Surface and what it was read from, for the shadow's log and the corpus table. */
export interface SurfaceRead {
  readonly surface: Surface;
  readonly frame: Frame | null;
  readonly cues: CueRead | null;
}

/** A block an edge opened: when the edge came. */
export interface EdgeBlock {
  readonly since: number;
}

/** The fold's state for one pane. Callers keep it and read the counts; only the fold changes it. */
export interface FoldState {
  readonly screen: ScreenInput | null;
  /** The Surface of `screen` alone, before time and edges, computed once per read. */
  readonly screenRead: SurfaceRead | null;
  /** The time of the newest input of any source. */
  readonly now: number;
  /** The time of the newest edge, or null. A read older than it is stale once that read is also older than two poll intervals. */
  readonly lastEdgeAt: number | null;
  /** The running block a `prompt` edge opened, or null. */
  readonly running: EdgeBlock | null;
  /** The modal block a `dialog` edge opened, or null. */
  readonly dialog: EdgeBlock | null;
  /** The times of the free screen reads in a row since a block opened. */
  readonly freeReads: readonly number[];
  /** Blocks the screen ended with free reads: lost-Stop incidents. */
  readonly lostStops: number;
}

/** The state before any input. */
export function emptyFoldState(): FoldState {
  return { screen: null, screenRead: null, now: Number.NEGATIVE_INFINITY, lastEdgeAt: null, running: null, dialog: null, freeReads: [], lostStops: 0 };
}

/** True while an edge holds a block open. */
export function hasBlock(state: FoldState): boolean {
  return state.running !== null || state.dialog !== null;
}

/**
 * A screen read: the newest read, and the block rules that only a read can apply. A read taken
 * before the one the state holds changes nothing: it can land late (a poll read behind a fresh read an
 * edge asked for), and an older idle read must never replace a newer dialog read.
 */
function stepScreen(state: FoldState, input: ScreenInput, context: FoldContext): FoldState {
  if (state.screen !== null && input.at < state.screen.at) return { ...state, now: Math.max(state.now, input.at) };
  const screenRead = surfaceOfScreen(input, context.idle);
  let next: FoldState = { ...state, screen: input, screenRead, now: Math.max(state.now, input.at) };
  // The screen lifted the ask: it carries the modal itself now, so the modal block is done.
  if (next.dialog !== null && input.ask !== null) next = { ...next, dialog: null };
  // The harness says on screen that the turn stopped without its stop hook: the blocks old enough end.
  if (hasBlock(next) && stoppedOnScreen(input, screenRead, context.idle)) {
    const settle = context.settleMs ?? SETTLE_MS;
    const settled = (block: EdgeBlock | null): boolean => block !== null && input.at - block.since >= settle;
    if (settled(next.running)) next = { ...next, running: null, freeReads: [] };
    if (settled(next.dialog)) next = { ...next, dialog: null, freeReads: [] };
  }
  if (!hasBlock(next)) return next.freeReads.length === 0 ? next : { ...next, freeReads: [] };
  if (!isFree(screenRead.surface)) return { ...next, freeReads: [] };
  const freeReads = [...next.freeReads, input.at];
  const first = freeReads[0] ?? input.at;
  if (freeReads.length >= LOST_STOP_READS && input.at - first >= LOST_STOP_SPAN_MS) {
    return { ...next, running: null, dialog: null, freeReads: [], lostStops: next.lostStops + 1 };
  }
  return { ...next, freeReads };
}

/**
 * Whether a read shows that the turn stopped without the harness's stop hook: one of the profile's
 * `idle.stoppedRows` among the last rows with text above the box, as many as the volatile band above
 * it is tall, on a screen that reads the turn idle and no dialog. Blank rows are not counted: a
 * harness that pins its box to the bottom of the pane (Claude Code's fullscreen TUI) leaves a short
 * transcript at the top and blank rows down to the box, so the stopped row can stand twenty rows over
 * it (live rerun 2026-10-23, second pass: a fresh session, Escape on a running Bash call). A new turn
 * draws its prompt row and a running sign under that row, so the screen then reads running and the
 * row ends nothing.
 */
function stoppedOnScreen(input: ScreenInput, read: SurfaceRead, idle: IdleProfile | null): boolean {
  const signs = idle?.stoppedRows;
  const above = read.frame?.volatile.above ?? null;
  const rows = input.rows;
  if (signs === undefined || signs.length === 0 || rows === null || above === null) return false;
  if (read.surface.turn !== "idle" || read.surface.modal !== "none") return false;
  const patterns = signs.map((source) => new RegExp(source, "u"));
  let left = above.last - above.first + 1;
  for (let i = above.last; i >= 0 && left > 0; i--) {
    const text = rowText(rows[i]!).trimEnd();
    if (text.length === 0) continue;
    if (patterns.some((pattern) => pattern.test(text))) return true;
    left--;
  }
  return false;
}

/** An edge: the read goes stale, and the kind opens or closes a block. */
function stepEdge(state: FoldState, input: EdgeInput): FoldState {
  const lastEdgeAt = Math.max(state.lastEdgeAt ?? Number.NEGATIVE_INFINITY, input.at);
  const base: FoldState = { ...state, now: Math.max(state.now, input.at), lastEdgeAt };
  switch (input.kind) {
    case "prompt":
      return { ...base, running: { since: input.at }, freeReads: [] };
    case "dialog":
      return { ...base, dialog: { since: input.at }, freeReads: [] };
    case "stop":
    case "start":
    case "end":
      return { ...base, running: null, dialog: null, freeReads: [] };
    case "reread":
    case "tool":
      return base;
  }
}

/** One step per source. A new source adds a row here. */
const SOURCE_STEPS = {
  screen: (state: FoldState, input: ScreenInput, context: FoldContext): FoldState => stepScreen(state, input, context),
  tick: (state: FoldState, input: TickInput): FoldState => ({ ...state, now: Math.max(state.now, input.at) }),
  edge: (state: FoldState, input: EdgeInput): FoldState => stepEdge(state, input),
} satisfies { readonly [K in SurfaceSource]: (state: FoldState, input: Extract<SurfaceInput, { source: K }>, context: FoldContext) => FoldState };

/** One input into the state. An input from a source outside `context.sources` changes nothing. */
export function stepFold(state: FoldState, input: SurfaceInput, context: FoldContext): FoldState {
  if (context.sources !== undefined && !context.sources.includes(input.source)) return state;
  switch (input.source) {
    case "screen":
      return SOURCE_STEPS.screen(state, input, context);
    case "tick":
      return SOURCE_STEPS.tick(state, input);
    case "edge":
      return SOURCE_STEPS.edge(state, input);
  }
}

/**
 * Whether the rows end inside a frame: no frame closed, but walking up from the last row through rows
 * that are no edge reaches the profile's prompt row with a top edge over it. A read cut under a live
 * box looks like this.
 */
export function endsInsideFrame(rows: readonly FrameRow[], idle: IdleProfile): boolean {
  const texts = rows.map(rowText);
  let i = texts.length - 1;
  while (i >= 0 && texts[i]!.trim().length === 0) i--;
  let crossed = 0;
  while (i >= 0 && frameEdge(texts[i]!, idle) === null && crossed < idle.frame.maxDraftRows) {
    crossed++;
    i--;
  }
  if (i < 0 || frameEdge(texts[i]!, idle) !== "prompt") return false;
  i--;
  while (i >= 0 && texts[i]!.trim().length === 0) i--;
  if (i < 0) return false;
  const edge = frameEdge(texts[i]!, idle);
  return edge === "top" || edge === "bottom";
}

/**
 * What the box holds, as the Surface claims it: `unknown` with no box or one a key cannot reach
 * (`blocked`), `empty` for an empty box or its placeholder, else `draft`. A box at its scroll height
 * may hide text above its view (`frame.scrolled`), so it is never empty, whatever its rows in view
 * hold: a person's draft that ends in blank rows shows only blank rows there.
 */
function composerOf(frame: Frame | null, blocked: boolean): SurfaceComposer {
  if (frame === null || blocked) return "unknown";
  if (frame.scrolled === true) return "draft";
  return frame.placeholder || frame.interior.text.length === 0 ? "empty" : "draft";
}

/**
 * The input frame of a screen read ({@link findInputFrame}), with one more rule for a box scrolled past
 * its prompt row ({@link pastPrompt}): a numbered answer above it alone is no dialog, but any other
 * cue rules it out. Its anchors are an edge with a label and a plain rule, which a transcript row (an echo of such a
 * box) and a rule may also draw over a dialog; there the screen reads as it does with no box at all, so
 * a dialog under it is never read as "no dialog". A box with its prompt row in view is taken as before.
 *
 * `stood` is for a caller that proved the screen free, then typed into its box: the texts of the rows that screen
 * had over its box, top to bottom. The box scrolls as it fills, and the rows it had above it (the echo of a wrapped prompt, `❯ ` over an
 * aligned row) and the list the caller typed then read as a dialog. With `stood`, only what is new and a dialog's key
 * row count ({@link nothingNew}).
 */
export function inputFrameOf(rows: readonly FrameRow[], idle: IdleProfile, stood?: readonly string[]): Frame | null {
  const found = findInputFrame(rows, idle);
  if (found === null || !pastPrompt(found)) return found;
  const { strength, cues } = readCuesFor(rows, null, idle);
  if (strength === "none") return found;
  if (strength === "weak" && cues.length === 1 && cues[0]?.kind === "numbered-list" && cues[0].row < found.top) {
    // The cue names only the first item. Check that the answer makes a list on its own and
    // that it did not mask a second list of options under the box.
    const above = readCuesFor(rows.slice(0, found.top), null, idle);
    if (above.cues.some((cue) => cue.kind === "numbered-list") && readCuesFor(rows.slice(found.top), null, idle).strength === "none") return found;
  }
  return stood !== undefined && nothingNew(rows, found, idle, stood) ? found : null;
}

/** The cues that name a dialog's keys. */
const KEY_CUES: ReadonlySet<CueKind> = new Set(["key-hint", "single-key", "dismiss-header"]);

/**
 * Whether no dialog came up around a scrolled box since `stood`: the rows new over it ({@link rowsSince}) and the
 * rows under it hold no cue, and the box itself holds at most a bare numbered list. The three are read apart, so
 * neither a gap nor a neighbour hides a dialog. A key row over the box refuses it, old or new: an answer may have
 * quoted the very rows of the dialog that is open now. A notice the profile names ({@link noticeOver}) is no dialog.
 */
function nothingNew(rows: readonly FrameRow[], found: Frame, idle: IdleProfile, stood: readonly string[]): boolean {
  const none = (part: readonly FrameRow[]): boolean => readCuesFor(part, null, idle).strength === "none";
  const { first, last } = found.interior;
  const typed = readCuesFor(rows.slice(first, last + 1), null, idle);
  const above = rows.slice(0, found.top);
  const notice = noticeOver(rows.map(rowText), found, idle);
  if (readCuesFor(above.filter((row, i) => (notice === null || i < notice.first) && rowText(row).trim() !== ""), null, idle).cues.some((cue) => KEY_CUES.has(cue.kind))) return false;
  return none(rowsSince(above, stood, idle.volatile.above.snow === true)) && none(rows.slice(last + 1)) && typed.strength !== "strong" && typed.cues.every((cue) => cue.kind === "numbered-list");
}

/**
 * The rows over a box that came after `stood`. A box that grows pushes the rows over it up and off the top, so what
 * is left of them stands first, in order: the longest run that `stood` holds from some row on. The screen's first row
 * does not scroll with the rest (Claude Code 2.1.358 on a full screen: it stays, or turns blank), so the run may
 * start under it, and then that row counts as new. All below the run is new, a row that reads like an old one too.
 * New text with no blank row between it and the run, at either end, is read with that block of the run, since one of
 * a dialog's own rows may be the one that matched. Blank rows are left out: a few in a row end the run of rows a dialog is looked for in.
 * Where snow falls (`idle.volatile.above.snow`) both screens are compared with the marks after a row's last text taken
 * off. A mark before or inside the text stays: `❯ * Allow` is an option of its own, not the old `❯   Allow`. The rows
 * returned keep the snow.
 */
function rowsSince(above: readonly FrameRow[], before: readonly string[], snow: boolean): readonly FrameRow[] {
  // `snowless` keeps the columns, so its length is where the row's last text ends.
  const read = (text: string): string => (snow ? text.slice(0, snowless(text).length) : text);
  const texts = above.map((row) => read(rowText(row).trimEnd()));
  const stood = before.map(read);
  let start = 0;
  let end = 0;
  for (const first of [0, 1]) {
    for (let from = 0; from < stood.length; from++) {
      let run = 0;
      while (first + run < texts.length && from + run < stood.length && texts[first + run] === stood[from + run]) run++;
      if (run > end - start) [start, end] = [first, first + run];
    }
  }
  if (texts.slice(end).some((text) => text !== "")) while (end > start && texts[end - 1] !== "") end--;
  if (start > 0 && texts[0] !== "") while (start < end && texts[start] !== "") start++;
  return above.filter((_row, i) => (i < start || i >= end) && texts[i] !== "");
}

/** The Surface of one screen read, before time is applied. `stood`: see {@link inputFrameOf}. */
export function surfaceOfScreen(input: ScreenInput, idle: IdleProfile | null, stood?: readonly string[]): SurfaceRead {
  if (input.rows === null) {
    return { surface: { revision: input.revision, turn: "unknown", modal: "unknown", composer: "unreachable" }, frame: null, cues: null };
  }
  const rows = input.rows;
  const found = idle === null ? null : inputFrameOf(rows, idle, stood);
  const cues = readCuesFor(rows, found, idle);
  // A dialog drawn in the box's place (`idle.dialogsInBox`) hides the box: the screen makes no claim about it.
  const frame = idle?.dialogsInBox === true && cues.strength === "strong" ? null : found;

  const turn: SurfaceTurn = frame === null || idle === null ? "unknown" : runningSign(rows, frame, idle.runningRows, idle.volatile.below.commandList) ? "running" : "idle";

  // A dialog the profile names drawn over the screen above a live box (`idle.overlayRows`), or a command
  // list in the box's edge run that is not the box's own typeahead: Enter acts on it (`commandList.inEdgeRun`).
  const texts = frame === null ? [] : rows.map(rowText);
  const covered = frame !== null && idle !== null && (coveredFrame(rows, frame, idle) || edgeListHolds(texts, frame, idle, rows));
  const unreadDialog = frame === null && found === null && idle !== null && dialogRowShown(rows, idle);
  // A row under the box the profile names as another screen's (`idle.volatile.below.otherScreens`): the keys
  // do not reach the conversation's box, so the screen is never free (the protocol refuses there at S0).
  const otherScreen = frame !== null && idle !== null && otherScreenUnder(rows, frame, idle);
  let modal: SurfaceModal;
  // A box that reads as a wrapped draft but for a row cut by an ellipsis (`cutWrap`, cues.ts `draftWrap`)
  // is unreadable: a draft or a menu cut to the box's width. No ask from it either, since a tap's Enter
  // would submit the draft if it is one. Unknown keeps Send off its free path and offers no taps.
  if (cues.cutWrap === true) modal = "unknown";
  else if (input.ask !== null) modal = { ask: input.ask };
  else if (cues.strength === "strong") modal = "unreadable";
  // No frame, and a row the profile names (`idle.overlayRows`) in the cues' cluster: a full-screen picker.
  else if (frame === null && found === null && idle !== null && cues.strength !== "none" && overlayInRows(rows, cues.cluster, idle)) modal = "unreadable";
  // No box, and a row the profile names as a dialog it does not read (`idle.dialogRows`): a screen that
  // names no key, so no cue reads it (Claude Code's first-run theme step when no grammar read its list;
  // the theme grammar's ask wins above).
  else if (unreadDialog) modal = "unreadable";
  else if (cues.strength === "weak") modal = "unknown";
  else if (covered) modal = "unreadable";
  else if (otherScreen) modal = "unreadable";
  else if (frame !== null) modal = "none";
  else modal = "unknown";

  // Under a panel that takes the keys the box is not what a key reaches, so the screen claims nothing
  // of it: a panel's dismiss hint over the box, or a dialog the profile names over it.
  const composer = composerOf(frame, cues.panelFoot === true || cues.cutWrap === true || covered);

  let reason: SurfaceReason | undefined;
  // Torn is a read cut inside the box. A whole box the dialog rule hid above is not one: its strong cue
  // already keeps it from free, and the person may check the screen and confirm.
  if (found === null && idle !== null && endsInsideFrame(rows, idle)) reason = "torn";
  else if (cues.cutWrap === true || (frame === null && input.ask === null && cues.strength === "none" && !unreadDialog)) reason = "no-match";

  const read: Surface = reason === undefined ? { revision: input.revision, turn, modal, composer } : { revision: input.revision, turn, modal, composer, reason };
  // A sign-in field (`idle.frame.secret`) the screen can claim: the phone names it and keeps no draft of it.
  // Where no layout read it (a box that is no ordinary one, or none at all), a row the profile names
  // (`idle.signInRows`) still names it: the read stays as it is, so nothing is offered that was not,
  // but a code typed for it keeps no draft and no line (fail closed).
  const claimed = frame?.secret !== undefined && composer !== "unknown";
  const named = !claimed && idle !== null && (frame === null || frame.secret !== undefined) && signInShown(rows.map(rowText), idle);
  const surface: Surface = claimed || named ? { ...read, field: "secret" } : read;
  return { surface, frame, cues };
}

/** A stale Surface: every claim only the screen may make becomes unknown. An ask or `unreadable`
 *  stays, since neither is ever free. So does a sign-in field (`field: "secret"`): a stale read never
 *  downgrades it, so a code typed while the read is old keeps no draft and no line (fail closed). A
 *  stale read never adds one either; the next fresh read decides it again. */
function staled(surface: Surface): Surface {
  const modal: SurfaceModal = surface.modal === "none" ? "unknown" : surface.modal;
  const composer: SurfaceComposer = surface.composer === "unreachable" ? "unreachable" : "unknown";
  const stale: Surface = { revision: surface.revision, turn: "unknown", modal, composer, reason: "stale" };
  return surface.field === "secret" ? { ...stale, field: "secret" } : stale;
}

/**
 * The edges' claims on a fresh read. A running block makes an idle turn `running`, or `unknown`
 * with reason `contested` when the screen reads free and the edge is younger than the settle time.
 * A modal block makes `modal: none` read `unreadable`. Neither can make a claim free.
 */
function withBlocks(surface: Surface, state: FoldState, context: FoldContext): Surface {
  let out = surface;
  if (state.running !== null && out.turn === "idle") {
    const young = state.now - state.running.since < (context.settleMs ?? SETTLE_MS);
    out = young && isFree(out) ? { ...out, turn: "unknown", reason: "contested" } : { ...out, turn: "running" };
  }
  if (state.dialog !== null && out.modal === "none") out = { ...out, modal: "unreadable" };
  return out;
}

/** The Surface the state reads as now. */
export function readFold(state: FoldState, context: FoldContext): SurfaceRead {
  if (state.screen === null || state.screenRead === null) {
    return { surface: { revision: 0, turn: "unknown", modal: "unknown", composer: "unknown", reason: "stale" }, frame: null, cues: null };
  }
  const read = state.screenRead;
  // Stale: the read is older than two poll intervals at the newest input. An edge newer than the read
  // moves the newest input on, so an edged read goes stale at that same age and not before: a young
  // edged read keeps its verdict (with the edges' blocks) until the fresh read the edge asked for.
  const old = state.now - state.screen.at > 2 * context.pollMs;
  if (old) return { ...read, surface: staled(read.surface) };
  const surface = withBlocks(read.surface, state, context);
  return surface === read.surface ? read : { ...read, surface };
}

/** Inputs in `seq` order (ties keep their place in the list), whatever order the list holds them in. */
function inSeqOrder(log: readonly SurfaceInput[]): SurfaceInput[] {
  return log
    .map((input, index) => ({ input, index }))
    .toSorted((a, b) => a.input.seq - b.input.seq || a.index - b.index)
    .map(({ input }) => input);
}

/** The state a whole log folds to. */
export function foldState(log: readonly SurfaceInput[], context: FoldContext): FoldState {
  let state = emptyFoldState();
  for (const input of inSeqOrder(log)) state = stepFold(state, input, context);
  return state;
}

/**
 * Fold a numbered log into a Surface. Inputs are taken in `seq` order (ties keep their place in the
 * list), whatever order the list holds them in. With no screen read in the log the Surface is all
 * unknown, revision 0, reason stale: nothing fresh has been read.
 */
export function foldSurface(log: readonly SurfaceInput[], context: FoldContext): SurfaceRead {
  return readFold(foldState(log, context), context);
}
