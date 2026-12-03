// A CLIENT'S READ OF TRICKS: `GET /api/tricks/parts`, a token at level `read` and above.
//
// A token client and a terminal client read a trick's parts as whole documents, in the one order of the
// service (order.ts), and say what they draw. Nothing here acts: a token still cannot tap, switch, add,
// update or remove a trick, and the media route stays closed to it.
//
//   GET /api/tricks/parts?tier=<text|base|rich>&schema=<n>[&places=<a,b>][&hash=<hex>][&looks=1]
//     → { ok, now, rev, hash, schemaMax, tricks, parts[, off] }, or { ok, now, rev, hash, unchanged: true }
//
// EVERY TIME in the answer is an ISO 8601 instant in UTC, as `new Date(ms).toISOString()` writes it: `now`, `asOf`,
// `lastRunAt`, a status chip's `at` and the `at` of a view's chip or run ({@link instantOf}). The phone's own form
// of an instant, epoch milliseconds as digits, is converted; a value that is neither is left out. `now` is the
// service's clock when the answer is made, so a client tells "ago", "elapsed" and "left" from it, not from its own.
//
// THE ANSWER IS AN ALLOW LIST, built field by field from the store's wire types ({@link projectTrickRead}).
// No object of those types is spread into it, so a field added to `WireTrickInfo`, `WireTrickPart` or a
// place's value later stays out until someone classifies it here (the field tables below are tied to the
// phone's types, so such a field is a compile error first; read-projection.test.ts plants every field):
//   * a trick: `id`, `name`, `icon`, `on`, `state`, `lastRunAt`, `error`, in the service's order. Never its
//     About text, code, rules, values, inputs, environment names, a version waiting for a yes, the hash a yes
//     approves, refusals or where it came from.
//   * a part: `trick`, `part`, `place`, `rev`, `asOf`, `fresh`, `stale`, `problem`, `fallback`, and EITHER
//     `value` (the part as the trick wrote it, less what a client cannot use) OR `text` (the text form,
//     tree/text-form.ts). Never half of each, never a bound part, never the sessions a part names, never a
//     control's `value` or `intent` (no tap route is open to a token).
//
// EVERY STRING passes the shared cleaning before it leaves: one-line text through `normalizeText` (no control,
// format, direction or separator character), the two kinds whose text holds lines and tabs (`line`, `diff`)
// keep `\n` and `\t` and lose every other hidden character (`isHiddenChar`). The document parser already
// refuses controls and direction marks; it lets U+2028 and U+2029 through in most text, and a terminal reads
// them as a line break, so the read does not rely on it. `error` and `problem` are masked for secrets again.
//
// WHICH FORM, per part, whole: `tier=text` gets `text`; `tier=base` gets `value` when the part holds base kinds
// only, else `text` with `fallback: "kinds"`; `tier=rich` gets `value`. A part that holds a picture is `text`
// with `fallback: "picture"` for every client, because the picture's route is not open to a token. A part
// that needs a higher schema number than the client stated is `text`, each of its controls carries
// `disabled: "client.schema"`, and `fallback: "schema"` unless the client asked for text.
//
// `hash` is a hash of the projected answer without `rev` and `now`; `unchanged` is decided by it alone, because
// `rev` moves for parts a client never sees (a bound part, a place it filtered out), and `now` moves on every read.

import { createHash } from "node:crypto";

import { redactText } from "../redact.ts";
import { normalizeText } from "../session-title.ts";
import type { JsonObject, JsonValue } from "../json.ts";
import { isHiddenChar } from "../../web/src/lib/hidden-chars.ts";
import { asJsonBoolean, asJsonNumber, asJsonObject, asJsonString, parseJsonObject } from "../../web/src/lib/json.ts";
import {
  ACTION_ICONS,
  CHIP_STATES,
  CLOCKS,
  isInstant,
  MENU_ROW_KINDS,
  NAME_MAX,
  parseDuration,
  PLACE_KINDS,
  PROBLEM_MAX,
  TONES,
  TRICK_ICONS,
  TRICK_STATES,
  type BeltPart,
  type DashboardPart,
  type FloatPart,
  type Mark,
  type MenuPart,
  type MenuRow,
  type PartProgress,
  type PlaceItem,
  type PlaceKind,
  type SessionPart,
  type StatusChip,
  type StatusPart,
  type TabbarPart,
  type TrickAction,
  type WireTrickInfo,
  type WireTrickPart,
} from "../../web/src/lib/tricks/schema.ts";
import { textForm, type Note, type Target } from "../../tree/text-form.ts";
import { attrOf, isKindName, MAX_DEPTH, tierOf, type KindName } from "../../tree/vocabulary.ts";

/** The number `/api/config` carries as `tricks` while this machine serves the read. Absent means no. */
export const TRICKS_API_VERSION = 1;

/**
 * The schema number of every kind, attribute and action a part may hold today: the highest this service
 * writes (`schemaMax`). A client states its own as `schema`. schema-number.test.ts freezes the node table as of
 * this number: a new kind, tier or attribute fails it until this number rises and {@link partSchemaNeed} learns
 * which parts need the new one.
 */
export const TRICK_PARTS_SCHEMA = 1;

/** The reason a control of a part the client cannot draw carries: a code, which the client words. */
export const SCHEMA_DISABLED = "client.schema";

/** What a client says it draws: the text form only, the base kinds, or every kind a trick may use. */
export const TRICK_READ_TIERS = ["text", "base", "rich"] as const;
export type TrickReadTier = (typeof TRICK_READ_TIERS)[number];

/** Why a part came as `text` although the client draws values: a picture, a higher schema, a rich kind. */
export type ReadFallback = "picture" | "schema" | "kinds";

/** What the service hands the read: the list in its order, and every part of this machine with no binding. */
export interface ClientTricksSource {
  readonly rev: number;
  /** This machine's tricks. */
  readonly tricks: readonly WireTrickInfo[];
  /** This machine's parts with no binding, each trick's in the order of its last document. */
  readonly parts: readonly WireTrickPart[];
  /** The service's order of the tricks' ids (order.ts). */
  readonly order: readonly string[];
  /** Tricks are switched off as a whole on this machine: the list stays, no part is sent. Absent otherwise. */
  readonly off?: true;
}

/** The query fields the read takes, in the order a refusal names the first one at fault. */
export const TRICK_READ_FIELDS = ["tier", "schema", "places", "hash", "looks"] as const;

/** The field a `trick.bad_query` names: one the read takes, or `unknown` for one it does not (never echoed). */
export type TrickReadField = (typeof TRICK_READ_FIELDS)[number] | "unknown";

/** Every refusal of the read: status, code and sentence. No sentence names a trick, a part or a token. */
export const TRICK_READ_REFUSALS = {
  "trick.bad_query": {
    status: 400,
    error:
      "the query cannot be read: tier and schema are required; tier is text, base or rich; schema is a whole number from 1; places is a comma list of belt, session, dashboard, status, tabbar, menu and float; hash is 64 hex; looks is 1 or 0; each field once, and no other field; `field` names the first one at fault",
  },
  "trick.local_only": { status: 400, error: "this read serves the tricks of this machine only; ?host= is refused, and a crew member's tricks are not read through its lead" },
  "trick.unavailable": { status: 404, error: "this machine serves no tricks read: tricks do not run here, or they run on its lead" },
  "trick.read_failed": { status: 500, error: "the tricks read failed on this machine; try again later" },
} as const;

export type TrickReadRefusal = keyof typeof TRICK_READ_REFUSALS;

/** A refusal of the query: its code, and for a bad query the first field at fault. */
export type TrickReadQueryRefusal = { readonly code: "trick.bad_query"; readonly field: TrickReadField } | { readonly code: "trick.local_only" };

/** A refusal's JSON body: `{ok: false, error, code}`, and `field` for a bad query. */
export function trickReadRefusalBody(code: TrickReadRefusal, field?: TrickReadField): JsonObject {
  const body: JsonObject = { ok: false, error: TRICK_READ_REFUSALS[code].error, code };
  if (field !== undefined) body.field = field;
  return body;
}

/** The query of one read, as parsed. */
export interface TrickReadQuery {
  readonly hash?: string;
  /** The places asked for, or null for every place. */
  readonly places: ReadonlySet<PlaceKind> | null;
  readonly tier: TrickReadTier;
  readonly schema: number;
  /** The client says a person looks: the read counts as a look, and timers run. */
  readonly looks: boolean;
}

const HASH = /^[0-9a-f]{64}$/u;
const SCHEMA = /^[1-9]\d{0,5}$/u;

function isTier(word: string | null): word is TrickReadTier {
  return TRICK_READ_TIERS.some((tier) => tier === word);
}

function isPlace(word: string): word is PlaceKind {
  return PLACE_KINDS.some((place) => place === word);
}

function isField(word: string): word is (typeof TRICK_READ_FIELDS)[number] {
  return TRICK_READ_FIELDS.some((field) => field === word);
}

/** A query while it is built: the fields of {@link TrickReadQuery}, writable. */
type BuiltReadQuery = { -readonly [K in keyof TrickReadQuery]: TrickReadQuery[K] };

/** What reading a query gives: the query, or its refusal. */
export type TrickReadQueryResult = { readonly ok: true; readonly query: TrickReadQuery } | { readonly ok: false; readonly refusal: TrickReadQueryRefusal };

function badQuery(field: TrickReadField): TrickReadQueryResult {
  return { ok: false, refusal: { code: "trick.bad_query", field } };
}

/**
 * Read the query, closed: every field at most once, each of its own shape, `tier` and `schema` required, no
 * field the read does not take. `?host=` with any value is `trick.local_only`: the read is this machine's.
 */
export function parseTrickReadQuery(params: URLSearchParams): TrickReadQueryResult {
  if (params.has("host")) return { ok: false, refusal: { code: "trick.local_only" } };
  for (const key of new Set(params.keys())) {
    if (!isField(key)) return badQuery("unknown");
    if (params.getAll(key).length > 1) return badQuery(key);
  }
  const tier = params.get("tier");
  if (!isTier(tier)) return badQuery("tier");
  const schema = params.get("schema");
  if (schema === null || !SCHEMA.test(schema)) return badQuery("schema");
  const rawPlaces = params.get("places");
  let places: Set<PlaceKind> | null = null;
  if (rawPlaces !== null) {
    places = new Set();
    for (const word of rawPlaces.split(",")) {
      if (!isPlace(word)) return badQuery("places");
      places.add(word);
    }
  }
  const hash = params.get("hash");
  if (hash !== null && !HASH.test(hash)) return badQuery("hash");
  const looks = params.get("looks");
  if (looks !== null && looks !== "1" && looks !== "0") return badQuery("looks");
  const query: BuiltReadQuery = { places, tier, schema: Number(schema), looks: looks === "1" };
  if (hash !== null) query.hash = hash;
  return { ok: true, query };
}

// ── The projection ───────────────────────────────────────────────────────────────────────────────

/** One trick of the answer. */
export interface ReadTrick {
  id: string;
  name: string;
  icon: string;
  on: boolean;
  state: string;
  lastRunAt?: string;
  error?: string;
}

/** A target of the text form as the answer carries it: for display only, a token cannot tap. */
export interface ReadTarget {
  number: number;
  line: number;
  kind: string;
  label: string;
  context?: string;
  disabled?: typeof SCHEMA_DISABLED;
}

/** A note of the text form as the answer carries it: a state word on a line. */
export interface ReadNote {
  line: number;
  kind: string;
  attr: string;
  value: string;
}

/** The text form of a part as the answer carries it. */
export interface ReadText {
  version: number;
  lines: string[];
  targets: ReadTarget[];
  notes: ReadNote[];
  truncated: boolean;
}

/** One part of the answer: `value` or `text`, never both. */
export interface ReadPart {
  trick: string;
  part: string;
  place: PlaceKind;
  rev: number;
  asOf?: string;
  fresh?: string;
  stale?: true;
  problem?: string;
  /** Why a client that draws values got `text`. Absent for `tier=text` (but for a picture) and for `value`. */
  fallback?: ReadFallback;
  value?: JsonObject;
  text?: ReadText;
}

/** The whole answer of `GET /api/tricks/parts`. */
export interface TrickReadAnswer {
  ok: true;
  /**
   * The service's clock when the answer was made, an ISO 8601 instant in UTC. A client tells a clock chip's
   * "ago", "elapsed" and "left" from it, not from its own clock. It is not in the hash.
   */
  now: string;
  /** The store's counter, for information: it moves for parts a client never sees, so it decides nothing. */
  rev: number;
  hash: string;
  /** The highest schema number this service writes ({@link TRICK_PARTS_SCHEMA}). */
  schemaMax: number;
  /** This machine's tricks, in the service's order. */
  tricks: ReadTrick[];
  /** The parts, in the order of their trick, then of their trick's document. */
  parts: ReadPart[];
  /**
   * Tricks are switched off as a whole on this machine: the list is there and no part shows. Absent when they are
   * on, so a client tells "switched off" from "no trick shows anything".
   */
  off?: true;
}

/** The answer when `hash` matches: nothing changed for this client. */
export interface TrickReadUnchanged {
  ok: true;
  /** The service's clock when the answer was made ({@link TrickReadAnswer.now}). */
  now: string;
  rev: number;
  hash: string;
  unchanged: true;
}

/** What a client asks the projection for. */
export interface TrickReadAsk {
  readonly tier: TrickReadTier;
  readonly schema: number;
  readonly places: ReadonlySet<PlaceKind> | null;
}

/**
 * The schema number one part needs. One function, so a test can raise it; today every part needs 1. When the
 * node table gains a kind, a tier or an attribute (schema-number.test.ts freezes it), raise
 * {@link TRICK_PARTS_SCHEMA} and teach this function which parts use the new item.
 */
export type PartSchemaNeed = (value: JsonObject) => number;

/** Every part of today needs {@link TRICK_PARTS_SCHEMA}. */
export const partSchemaNeed: PartSchemaNeed = () => TRICK_PARTS_SCHEMA;

/** Each item mapped, the undefined ones left out. */
function each(list: readonly JsonValue[] | undefined, fn: (item: JsonValue) => JsonObject | undefined): JsonObject[] {
  const out: JsonObject[] = [];
  for (const item of list ?? []) {
    const mapped = fn(item);
    if (mapped !== undefined) out.push(mapped);
  }
  return out;
}

/** A JSON array, or undefined. */
function asJsonArray(value: JsonValue | undefined): JsonValue[] | undefined {
  return Array.isArray(value) ? value : undefined;
}

/** The phone's form of an instant: epoch milliseconds as digits. */
const EPOCH_MS = /^\d{1,15}$/u;

/** The latest instant whose ISO form has a four digit year: 9999-12-31T23:59:59.999Z, in epoch milliseconds. */
const INSTANT_MAX_MS = 253_402_300_799_999;

/** An ISO 8601 instant in UTC, the form `Date.prototype.toISOString` writes. */
const UTC_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u;

/**
 * The one form of time in this read: an ISO 8601 instant in UTC. A whole number of milliseconds as digits (the
 * phone's form) is converted, an ISO instant with a zone is moved to UTC, and any other text, or a time out of
 * range, is left out.
 */
export function instantOf(value: JsonValue | undefined): string | undefined {
  const text = asJsonString(value);
  if (text === undefined) return undefined;
  const ms = EPOCH_MS.test(text) ? Number(text) : isInstant(text) ? Date.parse(text) : Number.NaN;
  if (!Number.isFinite(ms) || ms < 0 || ms > INSTANT_MAX_MS) return undefined;
  const iso = new Date(ms).toISOString();
  return UTC_INSTANT.test(iso) ? iso : undefined;
}

/** A time a trick row, a part or a chip holds, in the one form ({@link instantOf}). */
const stamp = instantOf;

function oneOf<T extends string>(list: readonly T[], value: JsonValue | undefined): T | undefined {
  const text = asJsonString(value);
  return list.find((word) => word === text);
}

/** The longest text the cleaning keeps, in graphemes: above every limit of the document parser. */
const TEXT_CAP = 100_000;

/** One-line text, cleaned: no control, format, direction or separator character ({@link normalizeText}). */
function line(value: JsonValue | undefined): string | undefined {
  return normalizeText(asJsonString(value), TEXT_CAP);
}

/** Text of lines: `\n` and `\t` stay, every other hidden character goes ({@link isHiddenChar}). */
function lines(value: JsonValue | undefined): string | undefined {
  const text = asJsonString(value);
  if (text === undefined) return undefined;
  let out = "";
  for (const ch of text) if (ch === "\n" || ch === "\t" || !isHiddenChar(ch)) out += ch;
  return out;
}

/** A line a trick's program or the service wrote (`error`, `problem`): cleaned, then masked for secrets. */
function programLine(value: JsonValue | undefined): string | undefined {
  const text = normalizeText(asJsonString(value), PROBLEM_MAX);
  return text === undefined ? undefined : redactText(text);
}

/** An id a trick gave a row or an action: a short word, else left out. */
const ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u;

/** The text a trick's name shows: cleaned, or its id. The order compares the same text (order.ts). */
export function shownName(name: string | undefined, id: string): string {
  return normalizeText(name, NAME_MAX) ?? id;
}

/** One trick, field by field. */
function readTrick(raw: JsonObject): ReadTrick | undefined {
  const id = asJsonString(raw.id);
  if (id === undefined) return undefined;
  const out: ReadTrick = {
    id,
    name: shownName(asJsonString(raw.name), id),
    icon: oneOf(TRICK_ICONS, raw.icon) ?? "plug",
    on: asJsonBoolean(raw.on) === true,
    state: oneOf(TRICK_STATES, raw.state) ?? "skipped",
  };
  const lastRunAt = stamp(raw.lastRunAt);
  if (lastRunAt !== undefined) out.lastRunAt = lastRunAt;
  const error = programLine(raw.error);
  if (error !== undefined) out.error = error;
  return out;
}

// ── A place's value, field by field ──────────────────────────────────────────────────────────────
//
// Each table names every field of the phone's type of that value (`satisfies Record<keyof X, Rule>`), each kept
// by a rule or dropped, so a field added on the phone's side does not compile here until it is classified.

/** How one field is copied: cleaned text, a short id, a word of a closed list, a number, a flag, a stamp, or dropped. */
const RULE_WORDS = ["line", "id", "number", "boolean", "badge", "stamp", "drop", "nested"] as const;
type RuleWord = (typeof RULE_WORDS)[number];
type Rule = RuleWord | readonly string[];

function isRuleWord(rule: Rule): rule is RuleWord {
  return RULE_WORDS.some((word) => word === rule);
}

/** The keys of every member of a union of object types. */
type KeysOf<T> = T extends unknown ? keyof T : never;

const MARK_FIELDS = { icon: TRICK_ICONS, label: "line", badge: "line", tone: TONES, intent: "drop" } as const satisfies Record<keyof Mark, Rule>;
const CHIP_FIELDS = { text: "line", icon: TRICK_ICONS, tone: TONES, at: "stamp", clock: CLOCKS } as const satisfies Record<keyof StatusChip, Rule>;
const ITEM_FIELDS = { icon: TRICK_ICONS, label: "line", badge: "badge", tone: TONES } as const satisfies Record<keyof PlaceItem, Rule>;
const ROW_FIELDS = { id: "id", kind: MENU_ROW_KINDS, label: "line", icon: TRICK_ICONS, intent: "drop", on: "boolean", disabled: "boolean", confirm: "boolean" } as const satisfies Record<keyof MenuRow, Rule>;
const ACTION_FIELDS = { id: "id", label: "line", intent: "drop", value: "drop", icon: ACTION_ICONS, disabled: "boolean" } as const satisfies Record<keyof TrickAction, Rule>;
const PROGRESS_FIELDS = { value: "number", max: "number" } as const satisfies Record<keyof PartProgress, Rule>;
const BADGE_FIELDS = { count: "number", text: "line" } as const satisfies Record<KeysOf<NonNullable<SessionPart["badge"]>>, Rule>;
const SESSION_FIELDS = {
  at: "drop",
  id: "drop",
  name: "line",
  icon: TRICK_ICONS,
  tone: TONES,
  subtitle: "line",
  badge: "nested",
  progress: "nested",
  actions: "nested",
  view: "nested",
} as const satisfies Record<keyof SessionPart, Rule>;
// The places with one nested value: `at` and `id` are set apart, and `sessions` (a binding) is never sent.
const BELT_FIELDS = { at: "drop", id: "drop", mark: "nested", sessions: "drop" } as const satisfies Record<keyof BeltPart, Rule>;
const STATUS_FIELDS = { at: "drop", id: "drop", chip: "nested" } as const satisfies Record<keyof StatusPart, Rule>;
const DASHBOARD_FIELDS = { at: "drop", id: "drop", item: "nested" } as const satisfies Record<keyof DashboardPart | keyof TabbarPart, Rule>;
const MENU_FIELDS = { at: "drop", id: "drop", sessions: "drop", rows: "nested" } as const satisfies Record<keyof MenuPart, Rule>;
// A float part is a picture of the trick's folder: nothing of it is sent but its key.
const FLOAT_FIELDS = {
  at: "drop",
  id: "drop",
  mode: "drop",
  motion: "drop",
  edge: "drop",
  along: "drop",
  from: "drop",
  sprite: "drop",
  mood: "drop",
  opens: "drop",
  sessions: "drop",
} as const satisfies Record<keyof FloatPart, Rule>;

/** The nested fields of each place, for the leak test: every one of them is copied by its own table below. */
export const PLACE_TABLES = { BELT_FIELDS, STATUS_FIELDS, DASHBOARD_FIELDS, MENU_FIELDS, SESSION_FIELDS, FLOAT_FIELDS } as const;

/** Copy the fields of an object by a table. Undefined when it is no object. */
function copyFields(raw: JsonValue | undefined, table: Readonly<Record<string, Rule>>): JsonObject | undefined {
  const object = asJsonObject(raw);
  if (object === undefined) return undefined;
  const out: JsonObject = {};
  for (const [name, rule] of Object.entries(table)) {
    const value = object[name];
    const copied = copyField(value, rule);
    if (copied !== undefined) out[name] = copied;
  }
  return out;
}

function copyField(value: JsonValue | undefined, rule: Rule): JsonValue | undefined {
  if (!isRuleWord(rule)) return oneOf(rule, value);
  switch (rule) {
    case "line":
      return line(value);
    case "id": {
      const text = asJsonString(value);
      return text !== undefined && ID.test(text) ? text : undefined;
    }
    case "number":
      return asJsonNumber(value);
    case "boolean":
      return asJsonBoolean(value);
    case "badge":
      return asJsonNumber(value) ?? line(value);
    case "stamp":
      return stamp(value);
    case "drop":
    case "nested":
      return undefined;
    default: {
      const never: never = rule;
      return never;
    }
  }
}

/** The kinds whose text holds lines or tabs, as the document parser's text rules say (`line` tabs, `diff` lines). */
const LINES_KINDS: ReadonlySet<string> = new Set(["line", "diff"]);

/**
 * Whether the read leaves an attribute out because it belongs to a control: every attribute the node table marks
 * as acting (`intent`, `does`), and the `value` a control sends with a tap. No tap route is open to a token. A
 * `value` of a kind that does not act (a meter's number) is display and stays.
 */
function isControlAttr(kind: KindName, name: string): boolean {
  if (attrOf(kind, name)?.attr.acts === true) return true;
  return name === "value" && attrOf(kind, "intent") !== undefined;
}

/**
 * Whether a kind holds a picture: the node table gives it a `src` attribute (an image). A pair of pictures
 * (`compare`) holds images as its kids, so the rule finds them there.
 */
function isPictureKind(kind: string): boolean {
  return isKindName(kind) && attrOf(kind, "src") !== undefined;
}

/** What the copy of a part found: the kinds it holds, and whether one is a picture. */
interface Copied {
  value: JsonObject;
  kinds: Set<string>;
  picture: boolean;
}

/**
 * One node of a part's view, copied: `kind`, `text`, the attributes the node table lets a trick write (as cleaned
 * text), and the kids, to {@link MAX_DEPTH}. A node of no kind a trick may use is left out. `acts`: keep a
 * control's `intent` as a mark that it acts, for the text form's numbering only (never sent).
 */
function copyNode(raw: JsonValue | undefined, depth: number, kinds: Set<string>, acts: boolean): JsonObject | undefined {
  const node = asJsonObject(raw);
  const kind = asJsonString(node?.kind);
  if (node === undefined || kind === undefined || !isKindName(kind) || tierOf(kind) === "closed" || depth > MAX_DEPTH) return undefined;
  kinds.add(kind);
  const out: JsonObject = { kind };
  const text = LINES_KINDS.has(kind) ? lines(node.text) : line(node.text);
  if (text !== undefined) out.text = text;
  const attrs = asJsonObject(node.attrs);
  if (attrs !== undefined) {
    const kept: JsonObject = {};
    for (const [name, value] of Object.entries(attrs)) {
      if (attrOf(kind, name)?.group !== "attrs") continue;
      if (isControlAttr(kind, name)) {
        if (acts && attrOf(kind, name)?.attr.acts === true && asJsonString(value) !== undefined) kept.intent = "tap";
        continue;
      }
      // An attribute that holds an instant (a chip's or a run's `at`) comes in the one form of time.
      const word = attrOf(kind, name)?.attr.value === "instant" ? instantOf(value) : line(value);
      if (word !== undefined) kept[name] = word;
    }
    if (Object.keys(kept).length > 0) out.attrs = kept;
  }
  const kids = asJsonArray(node.kids);
  if (kids !== undefined) out.kids = each(kids, (kid) => copyNode(kid, depth + 1, kinds, acts));
  return out;
}

/** A part's value, copied by its place. `acts` marks controls for the text form (never sent). */
function copyValue(raw: JsonObject, place: PlaceKind, acts: boolean): Copied | undefined {
  const id = asJsonString(raw.id);
  if (id === undefined) return undefined;
  const kinds = new Set<string>();
  const value: JsonObject = { at: place, id };
  switch (place) {
    case "belt":
      value.mark = copyFields(raw.mark, MARK_FIELDS) ?? {};
      return { value, kinds, picture: false };
    case "status":
      value.chip = copyFields(raw.chip, CHIP_FIELDS) ?? {};
      return { value, kinds, picture: false };
    case "dashboard":
    case "tabbar":
      value.item = copyFields(raw.item, ITEM_FIELDS) ?? {};
      return { value, kinds, picture: false };
    case "menu":
      value.rows = each(asJsonArray(raw.rows), (row) => copyFields(row, ROW_FIELDS));
      return { value, kinds, picture: false };
    case "session": {
      Object.assign(value, copyFields(raw, SESSION_FIELDS));
      const badge = copyFields(raw.badge, BADGE_FIELDS);
      if (badge !== undefined && Object.keys(badge).length > 0) value.badge = badge;
      const progress = copyFields(raw.progress, PROGRESS_FIELDS);
      if (progress !== undefined) value.progress = progress;
      const actions = asJsonArray(raw.actions);
      if (actions !== undefined) value.actions = each(actions, (action) => copyFields(action, ACTION_FIELDS));
      value.view = each(asJsonArray(raw.view), (node) => copyNode(node, 1, kinds, acts));
      return { value, kinds, picture: [...kinds].some(isPictureKind) };
    }
    case "float":
      return { value, kinds, picture: true };
    default: {
      const never: never = place;
      return never;
    }
  }
}

/** A button node for the text form, from a part's own control: it acts, so the form numbers it. */
function buttonNode(label: string, extra: JsonObject = {}): JsonObject {
  return { kind: "button", attrs: { label, intent: "tap", ...extra } };
}

/** The words a control with no label shows in the text form: its badge, else the trick's name. */
function wordsOf(label: JsonValue | undefined, badge: JsonValue | undefined, fallback: string): string {
  return asJsonString(label) ?? asJsonString(badge) ?? (asJsonNumber(badge) === undefined ? fallback : String(asJsonNumber(badge)));
}

/** The nodes of a part for its text form, built from the copied value only. `name`: the trick's cleaned name. */
function partNodes(value: JsonObject, place: PlaceKind, name: string): JsonValue[] {
  switch (place) {
    case "belt": {
      const mark = asJsonObject(value.mark) ?? {};
      const extra: JsonObject = {};
      if (asJsonString(mark.badge) !== undefined) extra.badge = mark.badge;
      return [buttonNode(wordsOf(mark.label, mark.badge, name), extra)];
    }
    case "status": {
      const chip = asJsonObject(value.chip) ?? {};
      return [{ kind: "chip", text: wordsOf(chip.text, undefined, name) }];
    }
    case "dashboard":
    case "tabbar": {
      const item = asJsonObject(value.item) ?? {};
      const badge = item.badge;
      const node: JsonObject = { kind: "row", text: wordsOf(item.label, badge, name) };
      if (asJsonString(badge) !== undefined || (asJsonNumber(badge) ?? 0) > 0) node.attrs = { badge: String(badge) };
      return [node];
    }
    case "menu": {
      const rows = each(asJsonArray(value.rows), (raw) => {
        const row = asJsonObject(raw);
        if (row === undefined) return undefined;
        const extra: JsonObject = {};
        if (row.kind === "switch") extra.pressed = row.on === true ? "true" : "false";
        if (row.disabled === true) extra.disabled = "";
        return buttonNode(wordsOf(row.label, undefined, name), extra);
      });
      return rows.length === 0 ? [] : [{ kind: "bar", kids: rows }];
    }
    case "session": {
      const nodes: JsonValue[] = [];
      const title = asJsonString(value.name);
      if (title !== undefined) nodes.push({ kind: "para", text: title, attrs: { role: "heading" } });
      const subtitle = asJsonString(value.subtitle);
      if (subtitle !== undefined) nodes.push({ kind: "para", text: subtitle });
      const badge = asJsonObject(value.badge);
      const badgeText = asJsonString(badge?.text) ?? (asJsonNumber(badge?.count) === undefined ? undefined : String(asJsonNumber(badge?.count)));
      if (badgeText !== undefined) nodes.push({ kind: "chip", text: badgeText });
      const progress = asJsonObject(value.progress);
      if (progress !== undefined) {
        const attrs: JsonObject = { role: "progress" };
        const done = asJsonNumber(progress.value);
        const max = asJsonNumber(progress.max);
        if (done !== undefined) attrs.value = String(done);
        if (max !== undefined) attrs.max = String(max);
        nodes.push({ kind: "meter", attrs });
      }
      nodes.push(...(asJsonArray(value.view) ?? []));
      const actions = each(asJsonArray(value.actions), (raw) => {
        const action = asJsonObject(raw);
        if (action === undefined) return undefined;
        return buttonNode(wordsOf(action.label, undefined, name), action.disabled === true ? { disabled: "" } : {});
      });
      if (actions.length > 0) nodes.push({ kind: "bar", kids: actions });
      return nodes;
    }
    case "float":
      return [];
    default: {
      const never: never = place;
      return never;
    }
  }
}

/** The notes the read keeps, each with the words its value may be: a state word, never free text. */
const NOTE_WORDS = new Map<string, readonly string[]>([
  ["pressed", ["true", "false"]],
  ["tone", TONES],
  ["state", CHIP_STATES],
  ["current", ["", "true"]],
]);

/** One target, field by field: what a client shows. Never the control's intent, value or address. */
function readTarget(target: Target, schemaOff: boolean): ReadTarget {
  const out: ReadTarget = { number: target.number, line: target.line, kind: target.kind, label: line(target.label) ?? "" };
  const context = line(target.context);
  if (context !== undefined) out.context = context;
  if (schemaOff) out.disabled = SCHEMA_DISABLED;
  return out;
}

/** One note, field by field, when its value is one of its words; else none. */
function readNote(note: Note): ReadNote | undefined {
  const words = NOTE_WORDS.get(note.attr);
  if (words === undefined || !words.includes(note.value)) return undefined;
  return { line: note.line, kind: note.kind, attr: note.attr, value: note.value };
}

/** The text form of a part; with `schemaOff`, each control carries {@link SCHEMA_DISABLED}. */
function readText(value: JsonObject, place: PlaceKind, name: string, schemaOff: boolean): ReadText {
  const form = textForm(partNodes(value, place, name));
  const notes: ReadNote[] = [];
  for (const note of form.notes) {
    const kept = readNote(note);
    if (kept !== undefined) notes.push(kept);
  }
  return {
    version: form.version,
    lines: form.lines.map((text) => lines(text) ?? ""),
    targets: form.targets.map((target) => readTarget(target, schemaOff)),
    notes,
    truncated: form.truncated,
  };
}

/** A kind a trick may use, of the base tier. */
function isBaseKind(kind: string): boolean {
  return isKindName(kind) && tierOf(kind) === "base";
}

/** Which form a part takes for this client, whether its controls are off for the schema, and why it is text. */
interface PartForm {
  form: "value" | "text";
  schemaOff: boolean;
  fallback?: ReadFallback;
}

/** Which form a part takes for this client ({@link PartForm}). */
function formOf(copied: Copied, need: number, ask: TrickReadAsk): PartForm {
  if (copied.picture) return { form: "text", schemaOff: false, fallback: "picture" };
  if (need > ask.schema) return ask.tier === "text" ? { form: "text", schemaOff: true } : { form: "text", schemaOff: true, fallback: "schema" };
  if (ask.tier === "text") return { form: "text", schemaOff: false };
  if (ask.tier === "base" && ![...copied.kinds].every(isBaseKind)) return { form: "text", schemaOff: false, fallback: "kinds" };
  return { form: "value", schemaOff: false };
}

/** One part, field by field, in the form this client takes. `names`: each trick's cleaned name. */
function readPart(raw: JsonObject, ask: TrickReadAsk, need: PartSchemaNeed, names: ReadonlyMap<string, string>): ReadPart | undefined {
  const trick = asJsonString(raw.trick);
  const part = asJsonString(raw.part);
  const rev = asJsonNumber(raw.rev);
  const source = asJsonObject(raw.value);
  const place = PLACE_KINDS.find((kind) => kind === asJsonString(source?.at));
  // No such place (a newer service's, or none): the part is left out before any copy.
  if (trick === undefined || part === undefined || rev === undefined || source === undefined || place === undefined) return undefined;
  const name = names.get(trick);
  if (name === undefined) return undefined;
  if (ask.places !== null && !ask.places.has(place)) return undefined;
  const sent = copyValue(source, place, false);
  if (sent === undefined) return undefined;
  const out: ReadPart = { trick, part, place, rev };
  const asOf = stamp(raw.asOf);
  if (asOf !== undefined) out.asOf = asOf;
  const fresh = asJsonString(raw.fresh);
  if (fresh !== undefined && parseDuration(fresh) !== undefined) out.fresh = fresh;
  if (raw.stale === true) out.stale = true;
  const problem = programLine(raw.problem);
  if (problem !== undefined) out.problem = problem;
  const chosen = formOf(sent, need(sent.value), ask);
  if (chosen.fallback !== undefined) out.fallback = chosen.fallback;
  if (chosen.form === "value") {
    out.value = sent.value;
    return out;
  }
  const marked = copyValue(source, place, true);
  out.text = readText(marked?.value ?? sent.value, place, name, chosen.schemaOff);
  return out;
}

/** The answer's body without its hash. */
export type TrickReadBody = Omit<TrickReadAnswer, "ok" | "now" | "hash">;

/**
 * The projection of one read. Tricks come in the service's order; parts in the order of their trick, then
 * in the order of their trick's document. A part bound to sessions never reaches here (the service sends
 * none, and one that did is left out), and a part of a trick the list does not hold is left out. A source that
 * does not copy as JSON throws: the route answers 500, never an `ok` answer of nothing.
 */
export function projectTrickRead(source: ClientTricksSource, ask: TrickReadAsk, need: PartSchemaNeed = partSchemaNeed): TrickReadBody {
  // A JSON copy first: every field below is read as plain JSON, by name, from this copy.
  const raw = parseJsonObject(JSON.stringify(source));
  const rev = asJsonNumber(raw?.rev);
  if (raw === undefined || rev === undefined) throw new Error("the tricks read could not copy its source");
  const byId = new Map<string, ReadTrick>();
  for (const entry of asJsonArray(raw.tricks) ?? []) {
    const one = asJsonObject(entry);
    const trick = one === undefined ? undefined : readTrick(one);
    if (trick !== undefined && !byId.has(trick.id)) byId.set(trick.id, trick);
  }
  const order: string[] = [];
  for (const id of asJsonArray(raw.order) ?? []) {
    const word = asJsonString(id);
    if (word !== undefined && byId.has(word) && !order.includes(word)) order.push(word);
  }
  // A trick the order left out still shows, after the ordered ones, in the list's own order.
  for (const id of byId.keys()) if (!order.includes(id)) order.push(id);
  const tricks = order.flatMap((id) => byId.get(id) ?? []);
  const names = new Map(tricks.map((trick) => [trick.id, trick.name]));
  const rank = new Map(order.map((id, i) => [id, i]));
  // Switched off as a whole: named, and no part rides along even if one reached here.
  const off = raw.off === true;
  const parts: ReadPart[] = [];
  for (const entry of off ? [] : (asJsonArray(raw.parts) ?? [])) {
    const one = asJsonObject(entry);
    if (one === undefined || one.bound !== undefined) continue;
    const part = readPart(one, ask, need, names);
    if (part !== undefined) parts.push(part);
  }
  // A stable sort: the parts of one trick keep the order the service gave them, its document's.
  const body: TrickReadBody = { rev, schemaMax: TRICK_PARTS_SCHEMA, tricks, parts: parts.toSorted((a, b) => (rank.get(a.trick) ?? 0) - (rank.get(b.trick) ?? 0)) };
  if (off) body.off = true;
  return body;
}

/** The hash of a projected answer: SHA-256 over its JSON, rev left out (and `now`, which is not in the body), so it names the content alone. */
export function trickReadHash(body: TrickReadBody): string {
  const { rev: _rev, ...content } = body;
  return createHash("sha256").update(JSON.stringify(content)).digest("hex");
}

/**
 * The read's answer: `unchanged` when `hash` matches, else the whole projection. `now` is the service's clock in
 * epoch milliseconds, passed in by the caller, and both answers carry it as an ISO instant. It is not hashed.
 */
export function trickReadAnswer(source: ClientTricksSource, query: Pick<TrickReadQuery, "hash"> & TrickReadAsk, now: number, need: PartSchemaNeed = partSchemaNeed): TrickReadAnswer | TrickReadUnchanged {
  const clock = new Date(now).toISOString();
  const body = projectTrickRead(source, query, need);
  const hash = trickReadHash(body);
  if (query.hash !== undefined && query.hash === hash) return { ok: true, now: clock, rev: body.rev, hash, unchanged: true };
  return { ok: true, now: clock, hash, ...body };
}
