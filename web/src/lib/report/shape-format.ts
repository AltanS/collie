// The shape capture's format (ADR 0123, amendment 2026-11-25): what the bridge packs, what the phone
// prints into the issue, and what the maintainer's decoder (`scripts/report-shape.ts`) reads back. Pure,
// and shared by all three. It holds NO blanking code: the blanking runs in the bridge only
// (bridge/report-shape.ts), so unblanked rows never reach the phone for this feature.
//
// ── WHAT LEAVES ──────────────────────────────────────────────────────────────
// The issue's `shape` field is three lines:
//
//   shape1 cols=<n> rows=<kept>/<total> at=<refusal|report> h=<16 hex>
//   reader: src=… profile=… status=… range=… version=… frame=… placeholder=… cues=… strength=… sign=…
//   <the body, raw deflate then base64url>
//
// The body is JSON: `{"v":1,"cols":n,"styles":[[fg,bg,flags],…],"rows":[["<text>",[style,len,…]],…]}`. A
// colour is an index 0 to 255, `#rrggbb`, or null; `flags` is the bitmask of {@link STYLE_FLAGS}; a run's
// length counts UTF-16 units of the row's text. The hash is the first 16 hex of SHA-256 over the body's
// UTF-8 bytes. Row numbers in the `reader:` line count from the top of the full capture (`total` rows).
//
// ── WHAT A GOOD CAPTURE HOLDS ────────────────────────────────────────────────
// {@link silhouetteTextProblem} is the check both the phone and the decoder run on every row: no letter (or
// anything that blanks as one) but `a`, `A`, `ａ` and `Ａ`, no digit of another script but `０`, no
// digit other than zero that is not the one digit of its token (or that stands in a row of one-digit
// tokens), and no control or format character but the emoji's zero-width joiner. A row that fails is refused, never repaired.

import type { CueKind, CueStrength } from "../surface/cues";
import { MENU_SIGN_KINDS, type MenuSignKind } from "../surface/menu-sign";
import type { ProfileStatus } from "../surface/profile";
import { asJsonBoolean, asJsonNumber, asJsonObject, asJsonString, parseJson, type JsonValue } from "../json";
import { displayWidth } from "../text-width";

/** The body's version, and the tag the header starts with. */
export const SILHOUETTE_VERSION = 1;
export const SILHOUETTE_TAG = `shape${String(SILHOUETTE_VERSION)}`;

/** The capture's sizes, in rows from the bottom: the link cuts by picking a smaller one. */
export const SILHOUETTE_SIZES = [40, 30, 20, 10] as const;

/** The decoder's limits: the unpacked body, the rows, the columns, the styles. */
export const SILHOUETTE_BODY_MAX = 64 * 1024;
export const SILHOUETTE_ROWS_MAX = 200;
export const SILHOUETTE_COLS_MAX = 1000;
export const SILHOUETTE_STYLES_MAX = 512;
/** The longest packed string the phone puts into a link. */
export const SILHOUETTE_PACKED_MAX = 8000;

export type SilhouetteColor = number | string | null;
/** One style: foreground, background, flags. */
export type SilhouetteStyle = readonly [SilhouetteColor, SilhouetteColor, number];

/** The unpacked body. */
export interface SilhouetteBody {
  readonly v: number;
  readonly cols: number;
  readonly styles: readonly SilhouetteStyle[];
  readonly rows: ReadonlyArray<readonly [string, readonly number[]]>;
}

/** The capture packed at one size, with the same blanked rows as plain text for the preview. */
export interface SilhouetteVariant {
  /** The rows this variant holds, from the bottom. */
  readonly rows: number;
  /** The rows of the full capture. */
  readonly total: number;
  readonly hash: string;
  readonly packed: string;
  /** The variant's rows, blanked, as text: what the phone shows. Unpacking `packed` gives exactly these. */
  readonly text: readonly string[];
}

/** The style attributes a run may carry, as bits. */
export const STYLE_FLAGS = { bold: 1, dim: 2, italic: 4, underline: 8, strike: 16, inverse: 32 } as const;
const FLAGS_MAX = 63;

/** A run's attributes as the bitmask. */
export function styleFlags(run: { readonly bold?: boolean; readonly dim?: boolean; readonly italic?: boolean; readonly underline?: boolean; readonly strike?: boolean; readonly inverse?: boolean }): number {
  const on: ReadonlyArray<readonly [boolean | undefined, number]> = [
    [run.bold, STYLE_FLAGS.bold],
    [run.dim, STYLE_FLAGS.dim],
    [run.italic, STYLE_FLAGS.italic],
    [run.underline, STYLE_FLAGS.underline],
    [run.strike, STYLE_FLAGS.strike],
    [run.inverse, STYLE_FLAGS.inverse],
  ];
  return on.reduce((flags, [set, bit]) => (set === true ? flags | bit : flags), 0);
}

// ── The reader's account ─────────────────────────────────────────────────────

/** Every cue kind the reader names. `satisfies` keeps the list and the type together. */
export const CUE_KINDS = ["pointer-row", "numbered-list", "checkbox-list", "key-hint", "single-key", "dismiss-header", "command-list", "command-query"] as const satisfies readonly CueKind[];
type MissingCueKind = Exclude<CueKind, (typeof CUE_KINDS)[number]>;
// A new cue kind fails here until it is added to the list above.
const NO_MISSING_CUE_KIND: MissingCueKind extends never ? true : false = true;
void NO_MISSING_CUE_KIND;

export const SILHOUETTE_SOURCES = ["styled", "unstyled", "partial"] as const;
export const SILHOUETTE_AT = ["refusal", "report"] as const;
const STRENGTHS = ["none", "weak", "strong"] as const satisfies readonly CueStrength[];
const STATUSES = ["verified", "provisional", "revoked"] as const satisfies readonly ProfileStatus[];

/** What the reader made of the screen: codes and row numbers, never a character of it. */
export interface SilhouetteReader {
  readonly src: (typeof SILHOUETTE_SOURCES)[number];
  readonly profile: string | null;
  readonly status: ProfileStatus | null;
  readonly range: string | null;
  readonly version: string | null;
  readonly frame: { readonly top: number; readonly prompt: number; readonly bottom: number } | null;
  readonly placeholder: boolean | null;
  readonly cues: ReadonlyArray<{ readonly kind: CueKind; readonly row: number }>;
  readonly strength: CueStrength;
  readonly sign: { readonly kind: MenuSignKind; readonly row: number } | null;
}

/** The most cues the line names. */
const CUES_MAX = 12;
const PROFILE_WORD = /^[A-Za-z0-9@._+-]{1,48}$/u;
const VERSION_WORD = /^[A-Za-z0-9._+-]{1,32}$/u;
const RANGE_WORD = /^[0-9A-Za-z.*+ -]{1,48}$/u;

const isRow = (n: number): boolean => Number.isInteger(n) && n >= 0 && n < SILHOUETTE_ROWS_MAX;
const oneOf = <T extends string>(list: readonly T[], value: string | null): value is T => list.some((item) => item === value);
const word = (re: RegExp, value: string | null): string => (value !== null && re.test(value) ? value : "-");

/**
 * The `reader:` line. Every word is checked against a closed list or a short pattern, and a word that
 * fails prints `-` (or nothing, for a cue), so a bridge cannot put free text into the line.
 */
export function readerLine(reader: SilhouetteReader): string {
  const frame = reader.frame !== null && isRow(reader.frame.top) && isRow(reader.frame.prompt) && isRow(reader.frame.bottom) ? `${String(reader.frame.top)},${String(reader.frame.prompt)},${String(reader.frame.bottom)}` : "-";
  const cues = reader.cues
    .filter((cue) => oneOf(CUE_KINDS, cue.kind) && isRow(cue.row))
    .slice(0, CUES_MAX)
    .map((cue) => `${cue.kind}@${String(cue.row)}`);
  const sign = reader.sign !== null && oneOf(MENU_SIGN_KINDS, reader.sign.kind) && isRow(reader.sign.row) ? `${reader.sign.kind}@${String(reader.sign.row)}` : "-";
  const parts = [
    `src=${oneOf(SILHOUETTE_SOURCES, reader.src) ? reader.src : "-"}`,
    `profile=${word(PROFILE_WORD, reader.profile)}`,
    `status=${oneOf(STATUSES, reader.status) ? reader.status : "-"}`,
    `range=${word(RANGE_WORD, reader.range).replaceAll(" ", "")}`,
    `version=${word(VERSION_WORD, reader.version)}`,
    `frame=${frame}`,
    `placeholder=${reader.placeholder === null ? "-" : reader.placeholder ? "yes" : "no"}`,
    `cues=${cues.length === 0 ? "-" : cues.join(",")}`,
    `strength=${oneOf(STRENGTHS, reader.strength) ? reader.strength : "-"}`,
    `sign=${sign}`,
  ];
  return `reader: ${parts.join(" ")}`;
}

// ── The header ───────────────────────────────────────────────────────────────

const HASH = /^[0-9a-f]{16}$/u;
const PACKED = /^[A-Za-z0-9_-]+$/u;
const HEADER = /^shape(\d+) cols=(\d{1,4}) rows=(\d{1,3})\/(\d{1,3}) at=(refusal|report) h=([0-9a-f]{16})$/u;

export interface SilhouetteHeader {
  readonly version: number;
  readonly cols: number;
  readonly rows: number;
  readonly total: number;
  readonly at: (typeof SILHOUETTE_AT)[number];
  readonly hash: string;
}

export function headerLine(header: Omit<SilhouetteHeader, "version">): string {
  return `${SILHOUETTE_TAG} cols=${String(header.cols)} rows=${String(header.rows)}/${String(header.total)} at=${header.at} h=${header.hash}`;
}

export function readHeader(line: string): SilhouetteHeader | null {
  const m = HEADER.exec(line.trim());
  if (m === null) return null;
  const at = m[5] ?? null;
  if (!oneOf(SILHOUETTE_AT, at)) return null;
  return { version: Number(m[1]), cols: Number(m[2]), rows: Number(m[3]), total: Number(m[4]), at, hash: m[6] ?? "" };
}

// ── The checks ───────────────────────────────────────────────────────────────

/** A code point that the bridge blanks as a letter (bridge/report-shape.ts uses this list). Variation selectors and the keycap mark belong to their emoji. */
export const LETTERY = /[\p{Alphabetic}\p{M}\p{No}\p{Nl}\p{Cn}①-⓿㈀-㋿\u{1F100}-\u{1F1FF}]/u;
export const NOT_LETTERY = /[︀-️⃣\u{E0100}-\u{E01EF}]/u;
const BLANK_LETTERS = new Set(["a", "A", "ａ", "Ａ"]);
const CONTROL = /\p{Cc}/u;
const FORMAT_BUT_JOINER = /(?!‍)\p{Cf}/u;
const DIGIT = /\p{Nd}/gu;
const NOT_A_ZERO = /[1-9]/u;
const ONLY_GAP = /^\s+$/u;

/**
 * A token as the bridge splits a row for blanking (bridge/report-shape.ts): no white space, no box
 * drawing or block element, no quote or bracket. The digit rule counts digits per token.
 */
export const BLANK_TOKEN = /[^\s─-▟"'`()[\]{}<>]+/gu;

/**
 * Why a row is no blanked row, or null when it is one. The reasons are fixed words: never the row's text.
 *
 * The digit rule (amendment 2026-11-25, the security read): a digit other than zero stands only as the
 * one digit of its token, and never in a token beside another token with one digit, with only white
 * space between them. So `1.` of a menu and the `2` of `v2` pass, and `10.0.0.5`, `12:34` and `4 9 3`
 * as they stand on a screen do not.
 */
export function silhouetteTextProblem(text: string): string | null {
  if (CONTROL.test(text)) return "a control character or an escape";
  if (FORMAT_BUT_JOINER.test(text)) return "a format character";
  for (const cp of text) if (LETTERY.test(cp) && !NOT_LETTERY.test(cp) && !BLANK_LETTERS.has(cp)) return "a letter other than a and A";
  for (const m of text.matchAll(DIGIT)) if (/[^0-9０]/u.test(m[0])) return "a digit of another script";
  const tokens = [...text.matchAll(BLANK_TOKEN)].map((m) => ({ start: m.index, end: m.index + m[0].length, digits: [...m[0].matchAll(DIGIT)].map((d) => d[0]) }));
  for (const [i, token] of tokens.entries()) {
    if (!token.digits.some((d) => NOT_A_ZERO.test(d))) continue;
    if (token.digits.length > 1) return "a digit other than zero that is not alone in its token";
    const before = tokens[i - 1];
    const after = tokens[i + 1];
    const lone = (other: typeof token | undefined, gap: string): boolean => other !== undefined && other.digits.length === 1 && ONLY_GAP.test(gap);
    if (lone(before, text.slice(before?.end ?? 0, token.start)) || lone(after, text.slice(token.end, after?.start ?? 0))) return "a digit other than zero in a row of one-digit tokens";
  }
  return null;
}

/** A colour in the closed form, or undefined when the value is none: null, an index 0 to 255, or `#rrggbb`. */
function readColor(value: JsonValue | undefined): SilhouetteColor | undefined {
  if (value === null) return null;
  const n = asJsonNumber(value);
  if (n !== undefined) return Number.isInteger(n) && n >= 0 && n <= 255 ? n : undefined;
  const hex = asJsonString(value);
  return hex !== undefined && /^#[0-9a-f]{6}$/u.test(hex) ? hex : undefined;
}

/** A whole number in `[low, high]`, or undefined. */
function readInt(value: JsonValue | undefined, low: number, high: number): number | undefined {
  const n = asJsonNumber(value);
  return n !== undefined && Number.isInteger(n) && n >= low && n <= high ? n : undefined;
}

const asJsonArray = (value: JsonValue | undefined): readonly JsonValue[] | undefined => (Array.isArray(value) ? value : undefined);

export type SilhouetteRead = { readonly ok: true; readonly body: SilhouetteBody } | { readonly ok: false; readonly why: string };

const refuse = (why: string): SilhouetteRead => ({ ok: false, why });

function readStyles(value: JsonValue | undefined): SilhouetteStyle[] | string {
  const list = asJsonArray(value);
  if (list === undefined || list.length === 0 || list.length > SILHOUETTE_STYLES_MAX) return "bad styles";
  const styles: SilhouetteStyle[] = [];
  for (const item of list) {
    const parts = asJsonArray(item);
    if (parts === undefined || parts.length !== 3) return "bad style";
    const fg = readColor(parts[0]);
    const bg = readColor(parts[1]);
    const flags = readInt(parts[2], 0, FLAGS_MAX);
    if (fg === undefined || bg === undefined) return "bad colour";
    if (flags === undefined) return "bad style flags";
    styles.push([fg, bg, flags]);
  }
  return styles;
}

type RowRead = { readonly row: readonly [string, readonly number[]] } | { readonly why: string };

function readRow(value: JsonValue, styles: number, cols: number): RowRead {
  const pair = asJsonArray(value);
  if (pair === undefined || pair.length !== 2) return { why: "bad row" };
  const text = asJsonString(pair[0]);
  const runsRaw = asJsonArray(pair[1]);
  if (text === undefined || runsRaw === undefined || runsRaw.length % 2 !== 0) return { why: "bad row" };
  const problem = silhouetteTextProblem(text);
  if (problem !== null) return { why: problem };
  if (displayWidth(text) > cols) return { why: "a row wider than cols" };
  const runs: number[] = [];
  let sum = 0;
  for (let i = 0; i < runsRaw.length; i += 2) {
    const style = readInt(runsRaw[i], 0, styles - 1);
    const len = readInt(runsRaw[i + 1], 1, SILHOUETTE_BODY_MAX);
    if (style === undefined) return { why: "bad run style" };
    if (len === undefined) return { why: "bad run length" };
    runs.push(style, len);
    sum += len;
  }
  if (sum !== text.length) return { why: "runs that do not cover the row" };
  return { row: [text, runs] };
}

/**
 * The unpacked body, checked field by field: the version, the columns, at most {@link SILHOUETTE_ROWS_MAX}
 * rows and {@link SILHOUETTE_BODY_MAX} bytes, every row through {@link silhouetteTextProblem}, run lengths that
 * sum to each row, style indexes in range, colours in the closed form, and no row wider than `cols`. It
 * parses JSON only and builds a new object field by field: nothing in the input is ever run.
 */
export function readSilhouetteBody(json: string): SilhouetteRead {
  if (new TextEncoder().encode(json).length > SILHOUETTE_BODY_MAX) return refuse("the body is over 64 KB");
  const node = asJsonObject(parseJson(json));
  if (node === undefined) return refuse("the body is not a JSON object");
  if (asJsonNumber(node.v) !== SILHOUETTE_VERSION) return refuse("an unknown version");
  const cols = readInt(node.cols, 0, SILHOUETTE_COLS_MAX);
  if (cols === undefined) return refuse("bad cols");
  const styles = readStyles(node.styles);
  if (!Array.isArray(styles)) return refuse(styles);
  const rowsRaw = asJsonArray(node.rows);
  if (rowsRaw === undefined || rowsRaw.length > SILHOUETTE_ROWS_MAX) return refuse("too many rows");
  const rows: Array<readonly [string, readonly number[]]> = [];
  for (const item of rowsRaw) {
    const read = readRow(item, styles.length, cols);
    if ("why" in read) return refuse(read.why);
    rows.push(read.row);
  }
  return { ok: true, body: { v: SILHOUETTE_VERSION, cols, styles, rows } };
}

/** One variant as the bridge answered it, checked; null when any part fails, so a bad one never reaches the link. */
export function readVariant(value: JsonValue | undefined): SilhouetteVariant | null {
  const node = asJsonObject(value);
  if (node === undefined) return null;
  const rows = readInt(node.rows, 1, SILHOUETTE_ROWS_MAX);
  const total = readInt(node.total, 1, SILHOUETTE_ROWS_MAX);
  const hash = asJsonString(node.hash);
  const packed = asJsonString(node.packed);
  const text = asJsonArray(node.text);
  if (rows === undefined || total === undefined || total < rows) return null;
  if (hash === undefined || !HASH.test(hash)) return null;
  if (packed === undefined || packed.length > SILHOUETTE_PACKED_MAX || !PACKED.test(packed)) return null;
  if (text === undefined || text.length !== rows) return null;
  const lines: string[] = [];
  for (const item of text) {
    const line = asJsonString(item);
    if (line === undefined || silhouetteTextProblem(line) !== null) return null;
    lines.push(line);
  }
  return { rows, total, hash, packed, text: lines };
}

function readRowAt(value: JsonValue | undefined): number | null {
  return readInt(value, 0, SILHOUETTE_ROWS_MAX - 1) ?? null;
}

function readWord<T extends string>(list: readonly T[], value: JsonValue | undefined): T | null {
  const text = asJsonString(value) ?? null;
  return oneOf(list, text) ? text : null;
}

/** The reader's account as the bridge answered it, field by field: a field that fails reads as none. Null when it is no object. */
export function readSilhouetteReader(value: JsonValue | undefined): SilhouetteReader | null {
  const node = asJsonObject(value);
  if (node === undefined) return null;
  const frameNode = asJsonObject(node.frame);
  const top = readRowAt(frameNode?.top);
  const prompt = readRowAt(frameNode?.prompt);
  const bottom = readRowAt(frameNode?.bottom);
  const signNode = asJsonObject(node.sign);
  const signKind = readWord(MENU_SIGN_KINDS, signNode?.kind);
  const signRow = readRowAt(signNode?.row);
  const cues = (asJsonArray(node.cues) ?? []).flatMap((item) => {
    const cue = asJsonObject(item);
    const kind = readWord(CUE_KINDS, cue?.kind);
    const row = readRowAt(cue?.row);
    return kind === null || row === null ? [] : [{ kind, row }];
  });
  return {
    src: readWord(SILHOUETTE_SOURCES, node.src) ?? "styled",
    profile: asJsonString(node.profile) ?? null,
    status: readWord(STATUSES, node.status),
    range: asJsonString(node.range) ?? null,
    version: asJsonString(node.version) ?? null,
    frame: top === null || prompt === null || bottom === null ? null : { top, prompt, bottom },
    placeholder: asJsonBoolean(node.placeholder) ?? null,
    cues,
    strength: readWord(STRENGTHS, node.strength) ?? "none",
    sign: signKind === null || signRow === null ? null : { kind: signKind, row: signRow },
  };
}

/** The `shape` field for one variant: the header, the `reader:` line, the packed body. */
export function silhouetteField(variant: SilhouetteVariant, at: SilhouetteHeader["at"], cols: number, reader: SilhouetteReader): string {
  return [headerLine({ cols, rows: variant.rows, total: variant.total, at, hash: variant.hash }), readerLine(reader), variant.packed].join("\n");
}
