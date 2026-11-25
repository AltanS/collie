// ── THE SHAPE OF A SCREEN, FOR A PUBLIC REPORT (ADR 0123, amendment 2026-11-25) ─────────────────
//
// "Report a problem" carries the shape of the pane's screen by default: its lines, glyphs, spacing
// and colours, with every letter blanked. A maintainer needs the shape to fix a reader; the words are
// the person's. So the words never leave this bridge: the blanking runs HERE, and the phone only ever
// receives rows that are already blanked. Unblanked rows never leave the bridge for this feature.
//
// ── THE ONE BLANKING FUNCTION ────────────────────────────────────────────────
// {@link blankRow} is the only code that blanks. Everything else in this file calls it. In order:
//
//   1. `redactText` (bridge/redact.ts) has already run over the screen ({@link blankSilhouette} does it).
//   2. Fills. A token (a run with no white space, no box glyph and no quote or bracket) that is a URL,
//      an e-mail or `user@host`, or a path, becomes `a` repeated to its display width, so no separator,
//      dot or `@` of it survives. So does a run of letters, digits, `_` and `-` at least
//      {@link MIXED_TOKEN_WIDTH} wide that mixes letters and digits (a key the mask does not know, a
//      hash). A token with one leading `/` and no other separator is a command (`/model`): only its
//      letters go.
//   3. Per grapheme cluster: a letter of any script (and marks, enclosed letters, other number signs and
//      unassigned code points, so nothing unknown slips through) becomes `a`, or `A` by case, and the
//      wide `ａ` / `Ａ` when the cluster is two columns. A digit stays only when it is one ASCII digit
//      and the one digit of its token, and its token stands beside no other one-digit token with only
//      white space between them ("1." of a menu, the 2 of `v2`, the 4 of `4s`). Every other digit
//      becomes `0` (wide: `０`), so `10.0.0.5`, `12:34`, `30 12 34 56` and `4 9 3` become zeros. Format
//      characters (bidi controls, tag characters) are taken out, and control characters become spaces.
//   4. Everything else stays: box drawing, glyphs, punctuation, emoji, private-use glyphs (Nerd Font),
//      the mask `•`, spaces. A separator (white space, box drawing, a quote, a bracket) with a mark on
//      it keeps only its first code point, so the output's tokens are the input's.
//
// THE INVARIANT: each cluster's output has the display width of its input, so every row keeps its
// display width and every glyph keeps its column. Word widths are kept on purpose: the readers key on
// columns. The ADR amendment names what that still reveals.
//
// ── NOTHING OF THE INPUT IN AN ERROR OR A LOG ─────────────────────────────────
// No function here puts input text into an Error or a log line. A caller logs only fixed words.
//
// Pure apart from `node:zlib` and `node:crypto`: no mux, no disk, no clock.

import { createHash } from "node:crypto";
import { deflateRawSync } from "node:zlib";

import { displayWidth } from "../web/src/lib/text-width.ts";
import type { Cue, CueStrength } from "../web/src/lib/surface/cues.ts";
import type { Frame, FrameRow, FrameRun } from "../web/src/lib/surface/frame.ts";
import type { MenuSign } from "../web/src/lib/surface/menu-sign.ts";
import type { ProfileStatus } from "../web/src/lib/surface/profile.ts";
import { BLANK_TOKEN, LETTERY, NOT_LETTERY, SILHOUETTE_SIZES, SILHOUETTE_VERSION, styleFlags, type SilhouetteBody, type SilhouetteColor, type SilhouetteReader, type SilhouetteStyle, type SilhouetteVariant } from "../web/src/lib/report/shape-format.ts";
import { redactText } from "./redact.ts";

export { SILHOUETTE_SIZES, SILHOUETTE_VERSION } from "../web/src/lib/report/shape-format.ts";

/** A run this wide or wider that mixes letters and digits is filled whole. */
export const MIXED_TOKEN_WIDTH = 8;

const SEGMENTER = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** A token: no white space, no box drawing or block element, no quote or bracket. */
const TOKEN = BLANK_TOKEN;
const URL_TOKEN = /^(?:[A-Za-z][A-Za-z0-9+.-]*:\/\/|www\.)/iu;
const DRIVE = /^[A-Za-z]:\\/u;
const SEPARATOR = /[/\\]/gu;
const HAS_LETTER = /\p{L}/u;
const HAS_DIGIT = /\p{N}/u;
/** The runs a mixed token is looked for in, inside one token. */
const WORDISH = /[\p{L}\p{N}\p{M}_-]+/gu;

const UPPER = /[\p{Lu}\p{Lt}\p{Uppercase}]/u;
const DECIMAL = /\p{Nd}/u;
const ASCII_DIGIT = /^[0-9]$/u;
/** Format characters a kept cluster loses; the zero-width joiner of an emoji stays. */
const FORMAT = /(?!‍)\p{Cf}/gu;
const CONTROL = /\p{Cc}/u;

/** One grapheme cluster of a row, blanked: where it started in the input row (UTF-16 index), and what it became. */
export interface BlankCluster {
  readonly start: number;
  readonly out: string;
}

const isLettery = (cp: string): boolean => LETTERY.test(cp) && !NOT_LETTERY.test(cp);

/** The UTF-16 ranges of a row that are filled whole: URLs, addresses, paths and long mixed tokens. */
function fillRanges(text: string): Array<readonly [number, number]> {
  const ranges: Array<readonly [number, number]> = [];
  for (const m of text.matchAll(TOKEN)) {
    const token = m[0];
    const at = m.index;
    if (isFilledToken(token)) {
      ranges.push([at, at + token.length]);
      continue;
    }
    for (const w of token.matchAll(WORDISH)) {
      const word = w[0];
      if (HAS_LETTER.test(word) && HAS_DIGIT.test(word) && displayWidth(word) >= MIXED_TOKEN_WIDTH) ranges.push([at + w.index, at + w.index + word.length]);
    }
  }
  return ranges;
}

/** A URL, an e-mail or `user@host`, or a path. One leading `/` and no other separator is a command, not a path. */
function isFilledToken(token: string): boolean {
  if (URL_TOKEN.test(token)) return true;
  const atSign = token.indexOf("@", 1);
  if (atSign > 0 && atSign < token.length - 1) return true;
  if (DRIVE.test(token)) return true;
  if (!HAS_LETTER.test(token) && !HAS_DIGIT.test(token)) return false;
  const seps = [...token.matchAll(SEPARATOR)].map((s) => s.index);
  if (seps.length >= 2) return HAS_LETTER.test(token);
  return seps.length === 1 && (seps[0] ?? 0) > 0 && HAS_LETTER.test(token);
}

type Kind = "fill" | "digit" | "letter" | "separator" | "keep";

/** A code point that ends a token (white space, box drawing, a quote or a bracket): {@link TOKEN}'s complement. */
const SEPARATOR_START = /^[\s─-▟"'`()[\]{}<>]/u;

function kindOf(cluster: string, filled: boolean): Kind {
  if (filled) return "fill";
  // A separator with a mark on it stays a separator, so the token borders of the output are the input's.
  if (SEPARATOR_START.test(cluster)) return "separator";
  // Any decimal digit in the cluster, also behind a prepended sign (`؀٣`), makes it a digit.
  if (DECIMAL.test(cluster)) return "digit";
  for (const cp of cluster) if (isLettery(cp)) return "letter";
  return "keep";
}

const spaces = (width: number): string => " ".repeat(width);

function letterOf(cluster: string, width: number): string {
  if (width === 0) return "";
  const upper = [...cluster].some((cp) => UPPER.test(cp));
  if (width >= 2) return (upper ? "Ａ" : "ａ") + spaces(width - 2);
  return upper ? "A" : "a";
}

function zeroOf(width: number): string {
  if (width === 0) return "";
  if (width >= 2) return "０" + spaces(width - 2);
  return "0";
}

/**
 * A cluster that starts with an extender (a skin tone, a joiner, a variation selector, a tag) stood
 * alone only because of what came before it, which blanking may change: next to an `a` or a space it
 * would join that cluster and change the row's width. It becomes spaces.
 */
const EXTENDER = /^(?:\p{Emoji_Modifier}|\p{M}|‍|[\u{E0020}-\u{E007F}])/u;

function keptOf(cluster: string, width: number): string {
  if (CONTROL.test(cluster) || EXTENDER.test(cluster)) return spaces(width);
  const stripped = cluster.replace(FORMAT, "");
  if (stripped === cluster) return cluster;
  return displayWidth(stripped) === width ? stripped : spaces(width);
}

interface Part {
  readonly start: number;
  readonly cluster: string;
  readonly width: number;
  readonly kind: Kind;
}

/** A cluster that is no digit, blanked by its kind. */
function plainOut(part: Part): string {
  if (part.kind === "fill") return "a".repeat(part.width);
  if (part.kind === "letter") return letterOf(part.cluster, part.width);
  if (part.kind === "separator") {
    // Its first code point alone, when that keeps the width; a mark on a box glyph goes.
    const base = String.fromCodePoint(part.cluster.codePointAt(0) ?? 32);
    const kept = keptOf(base, part.width);
    return displayWidth(kept) === part.width ? kept : spaces(part.width);
  }
  return keptOf(part.cluster, part.width);
}

/**
 * THE blanking function: one row of text (the secret mask already run) as its blanked clusters, each with
 * the UTF-16 index it started at in the input. Every cluster's output has the display width of its input.
 */
export function blankRow(text: string): BlankCluster[] {
  const ranges = fillRanges(text);
  const inFill = (i: number): boolean => ranges.some(([a, b]) => i >= a && i < b);
  const parts: Part[] = [...SEGMENTER.segment(text)].map((s) => ({ start: s.index, cluster: s.segment, width: displayWidth(s.segment), kind: kindOf(s.segment, inFill(s.index)) }));
  // A digit first as it would stand if kept (one ASCII digit) or as a zero, then the rule decides.
  const draft = parts.map((part) => (part.kind === "digit" ? (ASCII_DIGIT.test(part.cluster) ? part.cluster : zeroOf(part.width)) : plainOut(part)));
  const kept = keptDigits(text, parts, draft);
  return parts.map((part, i) => {
    if (part.kind !== "digit") return { start: part.start, out: draft[i] ?? "" };
    return { start: part.start, out: kept.has(i) ? part.cluster : zeroOf(part.width) };
  });
}

const ONLY_GAP = /^\s+$/u;

interface DigitToken {
  readonly start: number;
  readonly end: number;
  /** The indexes (into the row's parts) of the clusters in this token that hold a decimal digit. */
  readonly digits: number[];
}

/**
 * The tokens of a text, each with the parts that hold a digit, a part placed by where it starts in that
 * text. `at` gives a part's start, or undefined for a part that holds no digit in this text.
 */
function digitTokens(text: string, count: number, at: (i: number) => number | undefined): DigitToken[] {
  const tokens = [...text.matchAll(TOKEN)].map((m): DigitToken => ({ start: m.index, end: m.index + m[0].length, digits: [] }));
  for (let i = 0; i < count; i++) {
    const start = at(i);
    if (start === undefined) continue;
    tokens.find((t) => start >= t.start && start < t.end)?.digits.push(i);
  }
  return tokens;
}

/** The parts that are the one digit of their token, in a token with no one-digit token beside it across white space only. */
function aloneDigits(text: string, tokens: readonly DigitToken[]): Set<number> {
  const single = tokens.map((t) => t.digits.length === 1);
  const out = new Set<number>();
  for (const [i, token] of tokens.entries()) {
    const digit = token.digits[0];
    if (!single[i] || digit === undefined) continue;
    const before = tokens[i - 1];
    const after = tokens[i + 1];
    if (before !== undefined && single[i - 1] && ONLY_GAP.test(text.slice(before.end, token.start))) continue;
    if (after !== undefined && single[i + 1] && ONLY_GAP.test(text.slice(token.end, after.start))) continue;
    out.add(digit);
  }
  return out;
}

/**
 * The parts (by index) whose digit stays. It must be one ASCII digit, and alone by the rule twice:
 *
 * - in the INPUT's tokens, counting every cluster with a decimal digit of any script, a filled one too;
 * - in the OUTPUT's tokens (the draft), counting the digits it shows. Blanking can move a token border:
 *   a control character becomes a space, a cluster of no width goes, a cluster that starts with a format
 *   character can swallow a space. The phone's check reads the output, so the output must pass it too.
 *
 * Every other digit becomes a zero.
 */
function keptDigits(text: string, parts: readonly Part[], draft: readonly string[]): Set<number> {
  const inInput = aloneDigits(text, digitTokens(text, parts.length, (i) => (DECIMAL.test(parts[i]?.cluster ?? "") ? parts[i]?.start : undefined)));
  const starts: number[] = [];
  let length = 0;
  for (const piece of draft) {
    starts.push(length);
    length += piece.length;
  }
  const output = draft.join("");
  const inOutput = aloneDigits(output, digitTokens(output, parts.length, (i) => (parts[i]?.kind === "digit" ? starts[i] : undefined)));
  const kept = new Set<number>();
  for (const i of inInput) if (inOutput.has(i) && parts[i]?.kind === "digit" && ASCII_DIGIT.test(parts[i]?.cluster ?? "")) kept.add(i);
  return kept;
}

/** {@link blankRow} as one string. */
export function blankText(text: string): string {
  return blankRow(text)
    .map((c) => c.out)
    .join("");
}

// ── The capture ──────────────────────────────────────────────────────────────

/** A blanked screen: its width in columns, its style table (entry 0 the default), and its rows. */
export interface SilhouetteCapture {
  readonly cols: number;
  readonly styles: readonly SilhouetteStyle[];
  /** Per row: its blanked text, and its runs as `[style, length]` pairs (UTF-16 units of the text). */
  readonly rows: ReadonlyArray<{ readonly text: string; readonly runs: readonly (readonly [number, number])[] }>;
}

const VAR_COLOR = /^var\(--ansi-(\d{1,3})\)$/u;
const RGB_COLOR = /^rgb\((\d{1,3}),(\d{1,3}),(\d{1,3})\)$/u;
const HEX_COLOR = /^#[0-9a-f]{6}$/iu;

/** A parsed colour in the capture's closed form: an index 0 to 255, `#rrggbb`, or null for anything else. */
export function silhouetteColor(value: string | undefined): SilhouetteColor {
  if (value === undefined) return null;
  const v = VAR_COLOR.exec(value);
  if (v !== null) {
    const n = Number(v[1]);
    return n <= 255 ? n : null;
  }
  const rgb = RGB_COLOR.exec(value);
  if (rgb !== null) {
    const parts = [rgb[1], rgb[2], rgb[3]].map(Number);
    if (parts.some((p) => p > 255)) return null;
    return `#${parts.map((p) => p.toString(16).padStart(2, "0")).join("")}`;
  }
  return HEX_COLOR.test(value) ? value.toLowerCase() : null;
}

function styleOf(run: FrameRun): SilhouetteStyle {
  return [silhouetteColor(run.fg), silhouetteColor(run.bg), styleFlags(run)];
}

export interface BlankSilhouetteOptions {
  /** Rows that become spaces before anything else: a sign-in field's rows. */
  readonly secretRows?: ReadonlySet<number>;
}

/**
 * The blanked capture of a styled read. The secret mask runs over the whole screen first, then
 * {@link blankRow} on each row. A cluster belongs to the run it starts in; a run keeps its style. A row's
 * trailing blanks in the default style are cut. The text of a run is never read from anywhere but the
 * parsed rows, so an escape's payload (a link target, a title) cannot reach the capture.
 */
export function blankSilhouette(rows: readonly FrameRow[], options: BlankSilhouetteOptions = {}): SilhouetteCapture {
  const secret = options.secretRows ?? new Set<number>();
  const texts = rows.map((row, i) => {
    const text = row.segments.map((s) => s.text).join("");
    return secret.has(i) ? spaces(displayWidth(text)) : text;
  });
  const cols = texts.reduce((max, text) => Math.max(max, displayWidth(text)), 0);
  const masked = redactText(texts.join("\n")).split("\n");
  // The mask replaces character for character; a row whose length moved is blanked whole (fail closed).
  const lengthMoved = texts.map((text, i) => masked[i]?.length !== text.length);
  const sources = texts.map((text, i) => (lengthMoved[i] === true ? spaces(displayWidth(text)) : (masked[i] ?? "")));
  const styles: SilhouetteStyle[] = [[null, null, 0]];
  const styleKey = new Map<string, number>([[JSON.stringify(styles[0]), 0]]);
  const indexOf = (style: SilhouetteStyle): number => {
    const key = JSON.stringify(style);
    const known = styleKey.get(key);
    if (known !== undefined) return known;
    styles.push(style);
    styleKey.set(key, styles.length - 1);
    return styles.length - 1;
  };
  const out = rows.map((row, r) => {
    const source = sources[r] ?? "";
    // A sign-in row and a row blanked whole have lost their runs' lengths: they keep the default style.
    const plainRow = secret.has(r) || lengthMoved[r] === true;
    // Segment bounds in the input row, and each one's style.
    const bounds: Array<{ end: number; style: number }> = [];
    let end = 0;
    for (const seg of plainRow ? [] : row.segments) {
      end += seg.text.length;
      bounds.push({ end, style: indexOf(styleOf(seg)) });
    }
    const runs: Array<[number, number]> = [];
    let text = "";
    let at = 0;
    for (const c of blankRow(source)) {
      while (at < bounds.length - 1 && c.start >= (bounds[at]?.end ?? 0)) at++;
      const style = bounds[at]?.style ?? 0;
      text += c.out;
      const last = runs.at(-1);
      if (last !== undefined && last[0] === style) last[1] += c.out.length;
      else if (c.out.length > 0) runs.push([style, c.out.length]);
    }
    return trimRow(text, runs);
  });
  return { cols, styles, rows: out };
}

/** A row without its trailing blanks in the default style. */
/** A row of a capture while it is built. */
interface BuiltRow {
  readonly text: string;
  readonly runs: Array<[number, number]>;
}

function trimRow(text: string, runs: Array<[number, number]>): BuiltRow {
  let cut = text.length;
  for (let i = runs.length - 1; i >= 0; i--) {
    // SAFETY: `i` is inside the array by the loop's own bound.
    const [style, len] = runs[i]!;
    const piece = text.slice(cut - len, cut);
    if (style !== 0) break;
    const kept = piece.trimEnd();
    if (kept.length > 0) {
      runs[i] = [style, kept.length];
      cut = cut - len + kept.length;
      runs.length = i + 1;
      return { text: text.slice(0, cut), runs };
    }
    cut -= len;
    runs.length = i;
  }
  return { text: text.slice(0, cut), runs };
}

// ── The reader's account ─────────────────────────────────────────────────────

/** What the reader made of the read, before it is numbered for the capture. Codes and row numbers only. */
export interface ReaderSource {
  readonly unstyled: boolean;
  readonly partial: boolean;
  readonly frame: Frame | null;
  readonly cues: readonly Cue[];
  readonly strength: CueStrength;
  readonly sign: MenuSign | null;
  readonly profile: { readonly id: string; readonly status: ProfileStatus; readonly range: string | null; readonly version: string | null } | null;
}

/** The reader's account with every row number counted from the top of the kept rows; a row above them is left out. */
export function readerAccount(source: ReaderSource, offset: number, kept: number): SilhouetteReader {
  const at = (row: number): number | null => (row >= offset && row < offset + kept ? row - offset : null);
  const frame = source.frame;
  const top = frame === null ? null : at(frame.top);
  const prompt = frame === null ? null : at(frame.interior.prompt);
  const bottom = frame === null ? null : at(frame.bottom);
  const sign = source.sign === null ? null : at(source.sign.row);
  return {
    src: source.partial ? "partial" : source.unstyled ? "unstyled" : "styled",
    profile: source.profile?.id ?? null,
    status: source.profile?.status ?? null,
    range: source.profile?.range ?? null,
    version: source.profile?.version ?? null,
    frame: frame === null || top === null || prompt === null || bottom === null ? null : { top, prompt, bottom },
    placeholder: frame === null ? null : frame.placeholder,
    cues: source.cues.flatMap((cue) => {
      const row = at(cue.row);
      return row === null ? [] : [{ kind: cue.kind, row }];
    }),
    strength: source.strength,
    sign: source.sign === null || sign === null ? null : { kind: source.sign.kind, row: sign },
  };
}

// ── Packing ──────────────────────────────────────────────────────────────────

/** The unpacked body of the bottom `rows` rows: the style table pruned to what those rows use. */
export function silhouetteBody(capture: SilhouetteCapture, rows: number): SilhouetteBody {
  const kept = capture.rows.slice(-rows);
  const remap = new Map<number, number>([[0, 0]]);
  const styles: SilhouetteStyle[] = [capture.styles[0] ?? [null, null, 0]];
  const outRows = kept.map((row): [string, number[]] => [
    row.text,
    row.runs.flatMap(([style, len]) => {
      let to = remap.get(style);
      if (to === undefined) {
        to = styles.length;
        styles.push(capture.styles[style] ?? [null, null, 0]);
        remap.set(style, to);
      }
      return [to, len];
    }),
  ]);
  return { v: SILHOUETTE_VERSION, cols: capture.cols, styles, rows: outRows };
}

/** The packed form of a body: raw deflate at level 9, then base64url. */
/** A packed body and the hash of its unpacked bytes. */
export interface PackedBody {
  readonly packed: string;
  readonly hash: string;
}

export function packBody(body: SilhouetteBody): PackedBody {
  const json = JSON.stringify(body);
  return { packed: deflateRawSync(Buffer.from(json, "utf8"), { level: 9 }).toString("base64url"), hash: createHash("sha256").update(json, "utf8").digest("hex").slice(0, 16) };
}

/** The capture packed at each of {@link SILHOUETTE_SIZES} it has rows for, largest first, each with its blanked rows as plain text. */
export function silhouetteVariants(capture: SilhouetteCapture): SilhouetteVariant[] {
  const total = capture.rows.length;
  const sizes = SILHOUETTE_SIZES.filter((size, i) => size <= total || i === 0).map((size) => Math.min(size, total));
  return [...new Set(sizes)]
    .filter((size) => size > 0)
    .map((size) => {
      const body = silhouetteBody(capture, size);
      const { packed, hash } = packBody(body);
      return { rows: size, total, hash, packed, text: body.rows.map(([text]) => text) };
    });
}

// ── The screen Collie judged ─────────────────────────────────────────────────

/** What the report route answers of one capture. */
export interface SilhouetteAnswer {
  readonly at: "refusal" | "report";
  readonly cols: number;
  readonly variants: readonly SilhouetteVariant[];
  readonly reader: SilhouetteReader;
}

interface RingEntry {
  readonly session: string;
  readonly paneId: string;
  readonly generation: string | null;
  readonly requestId: string;
  readonly answer: SilhouetteAnswer;
}

/** The most refusal captures a bridge keeps. */
export const SILHOUETTE_RING_SIZE = 8;

/**
 * The shape captures of the last refused reads, for the report of that send. Already blanked and
 * packed; never a raw row. Memory only, never on disk, never on the wire but through the report route.
 * An entry goes when its pane goes or gets a new generation.
 */
export class SilhouetteRing {
  private entries: RingEntry[] = [];
  constructor(private readonly capacity = SILHOUETTE_RING_SIZE) {}

  push(entry: RingEntry): void {
    this.entries = this.entries.filter((e) => !(e.session === entry.session && e.requestId === entry.requestId));
    this.entries.push(entry);
    if (this.entries.length > this.capacity) this.entries.splice(0, this.entries.length - this.capacity);
  }

  /** The newest capture of one of `requestIds` on this pane and this generation. Entries of an older generation of the pane go. */
  of(session: string, paneId: string, generation: string | null, requestIds: readonly string[]): SilhouetteAnswer | null {
    this.entries = this.entries.filter((e) => !(e.session === session && e.paneId === paneId && e.generation !== generation));
    const hit = this.entries.findLast((e) => e.session === session && e.paneId === paneId && requestIds.includes(e.requestId));
    return hit?.answer ?? null;
  }

  /** Drops every entry of a session whose pane is not in `live`. */
  keepOnly(session: string, live: ReadonlySet<string>): void {
    this.entries = this.entries.filter((e) => e.session !== session || live.has(e.paneId));
  }

  get size(): number {
    return this.entries.length;
  }
}

/** The rows a capture keeps: the bottom of the read, blank rows under the last one dropped. */
export const SILHOUETTE_ROWS = 40;

/** The rows of a read a capture is built from, and how many rows above them were left out. */
/** The rows a capture is built from, and how many rows of the read stand above them. */
export interface CaptureWindow {
  readonly rows: readonly FrameRow[];
  readonly offset: number;
}

export function silhouetteWindow(rows: readonly FrameRow[]): CaptureWindow {
  let end = rows.length;
  while (end > 0 && (rows[end - 1]?.segments ?? []).every((s) => s.text.trim() === "")) end--;
  const offset = Math.max(0, end - SILHOUETTE_ROWS);
  return { rows: rows.slice(offset, end), offset };
}

/** A sign-in field's rows in a read, as row numbers of the read. */
export function secretRowsOf(frame: Frame | null): Set<number> {
  const rows = new Set<number>();
  if (frame?.secret === undefined) return rows;
  for (let i = frame.interior.prompt; i <= frame.interior.last; i++) rows.add(i);
  return rows;
}

/** The whole answer for one read: the window, the sign-in rows blanked, the capture, its variants and the reader's account. */
export function silhouetteAnswer(rows: readonly FrameRow[], reader: ReaderSource, at: SilhouetteAnswer["at"]): SilhouetteAnswer {
  const win = silhouetteWindow(rows);
  const secretInRead = secretRowsOf(reader.frame);
  const secret = new Set([...secretInRead].flatMap((row) => (row >= win.offset ? [row - win.offset] : [])));
  const capture = blankSilhouette(win.rows, { secretRows: secret });
  return { at, cols: capture.cols, variants: silhouetteVariants(capture), reader: readerAccount(reader, win.offset, win.rows.length) };
}
