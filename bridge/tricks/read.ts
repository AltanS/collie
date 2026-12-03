// A CLIENT'S READ OF TRICKS: `GET /api/tricks/parts`, a token at level `read` and above.
//
// A token client and a terminal client read a trick's parts as whole documents, in the one order of the
// service (order.ts), and say what they draw. Nothing here acts: a token still cannot tap, switch, add,
// update or remove a trick, and the media route stays closed to it.
//
//   GET /api/tricks/parts?tier=<text|base|rich>&schema=<n>[&places=<a,b>][&since=<rev>&hash=<hex>][&looks=1]
//     → { ok, rev, hash, schema, order, tricks, parts, present }, or { ok, rev, hash, unchanged: true }
//
// THE ANSWER IS AN ALLOW LIST, built field by field from the store's wire types ({@link projectTrickRead}).
// No object of those types is spread into it, so a field added to `WireTrickInfo` or `WireTrickPart` later
// stays out until someone adds it here on purpose (read-projection.test.ts plants every declared field):
//   * a trick: `id`, `name`, `icon`, `on`, `state`, `lastRunAt`, `error`. Never its About text, code, rules,
//     values, inputs, environment names, a version waiting for a yes, the hash a yes approves, refusals or
//     where it came from. `name` and `error` pass the shared cleaning of program text (`normalizeText`).
//   * a part: `trick`, `part`, `place`, `rev`, `asOf`, `fresh`, `stale`, `problem`, and EITHER `value` (its
//     nodes, copied kind by kind with the attributes the node table lets a trick write) OR `text` (the text
//     form, tree/text-form.ts). Never half of each, never a bound part, never the sessions a part names.
//
// WHICH FORM, per part, whole: `tier=text` gets `text`; `tier=base` gets `value` when the part holds base kinds
// only, else `text`; `tier=rich` gets `value`. A part that holds a picture is `text` for every client, because
// the picture's route is not open to a token. A part that needs a higher schema number than the client stated
// is `text`, and each of its controls carries `disabled: "client.schema"`: a code the client words.
//
// `hash` is a hash of the projected answer, so a client that kept a revision across a restart of the service
// is not told `unchanged` by chance: `unchanged` needs both `since` and `hash` to match.

import { createHash } from "node:crypto";

import { normalizeText } from "../session-title.ts";
import type { JsonObject, JsonValue } from "../json.ts";
import { asJsonBoolean, asJsonNumber, asJsonObject, asJsonString, parseJsonObject } from "../../web/src/lib/json.ts";
import { NAME_MAX, PLACE_KINDS, PROBLEM_MAX, TRICK_ICONS, TRICK_STATES, type PlaceKind, type WireTrickInfo, type WireTrickPart } from "../../web/src/lib/tricks/schema.ts";
import { textForm, type TextForm } from "../../tree/text-form.ts";
import { attrOf, isKindName, MAX_DEPTH, tierOf } from "../../tree/vocabulary.ts";

/** The number `/api/config` carries as `tricks` while this machine serves the read. Absent means no. */
export const TRICKS_API_VERSION = 1;

/** The schema number of every kind, attribute and action a part may hold today. A client states its own. */
export const TRICK_PARTS_SCHEMA = 1;

/** The reason a control of a part the client cannot draw carries: a code, which the client words. */
export const SCHEMA_DISABLED = "client.schema";

/** What a client says it draws: the text form only, the base kinds, or every kind a trick may use. */
export const TRICK_READ_TIERS = ["text", "base", "rich"] as const;
export type TrickReadTier = (typeof TRICK_READ_TIERS)[number];

/** What the service hands the read: the list, the order, and every part with no binding. */
export interface ClientTricksSource {
  readonly rev: number;
  readonly tricks: readonly WireTrickInfo[];
  /** The parts with no binding, each trick's in the order of its last document. */
  readonly parts: readonly WireTrickPart[];
  readonly order: readonly string[];
  /** Tricks are switched off as a whole on this machine: the list stays, no part is sent. Absent otherwise. */
  readonly off?: true;
}

/** Every refusal of the read: status, code and sentence. No sentence names a trick, a part or a token. */
export const TRICK_READ_REFUSALS = {
  "trick.bad_query": {
    status: 400,
    error: "the query cannot be read: tier is text, base or rich; schema is a whole number from 1; places is a comma list of belt, session, dashboard, status, tabbar, menu and float; since is a rev and hash 64 hex; looks is 1 or 0; each once, and nothing else",
  },
  "trick.local_only": { status: 400, error: "this read serves the tricks of this machine only; ?host= is refused, and a crew member's tricks are not read through its lead" },
  "trick.unavailable": { status: 404, error: "this machine serves no tricks read: tricks do not run here" },
} as const;

export type TrickReadRefusal = keyof typeof TRICK_READ_REFUSALS;

/** A refusal's JSON body: `{ok: false, error, code}`. */
export function trickReadRefusalBody(code: TrickReadRefusal): JsonObject {
  return { ok: false, error: TRICK_READ_REFUSALS[code].error, code };
}

/** The query of one read, as parsed. */
export interface TrickReadQuery {
  readonly since?: number;
  readonly hash?: string;
  /** The places asked for, or null for every place. */
  readonly places: ReadonlySet<PlaceKind> | null;
  readonly tier: TrickReadTier;
  readonly schema: number;
  /** The client says a person looks: the read counts as a look, and timers run. */
  readonly looks: boolean;
}

/** The query fields the read takes. `host` is its own refusal; any other field is a bad query. */
const QUERY_FIELDS: ReadonlySet<string> = new Set(["since", "hash", "places", "tier", "schema", "looks"]);
const SINCE = /^\d{1,16}$/u;
const HASH = /^[0-9a-f]{64}$/u;
const SCHEMA = /^[1-9]\d{0,5}$/u;

function isTier(word: string | null): word is TrickReadTier {
  return TRICK_READ_TIERS.some((tier) => tier === word);
}

function isPlace(word: string): word is PlaceKind {
  return PLACE_KINDS.some((place) => place === word);
}

/** A query while it is built: the fields of {@link TrickReadQuery}, writable. */
type BuiltReadQuery = { -readonly [K in keyof TrickReadQuery]: TrickReadQuery[K] };

/**
 * Read the query, closed: every field at most once, each of its own shape, `tier` and `schema` required, no
 * field the read does not take. `?host=` with any value is `trick.local_only`: the read is this machine's.
 */
export function parseTrickReadQuery(params: URLSearchParams): { readonly ok: true; readonly query: TrickReadQuery } | { readonly ok: false; readonly code: TrickReadRefusal } {
  if (params.has("host")) return { ok: false, code: "trick.local_only" };
  for (const key of new Set(params.keys())) {
    if (!QUERY_FIELDS.has(key) || params.getAll(key).length > 1) return { ok: false, code: "trick.bad_query" };
  }
  const tier = params.get("tier");
  const schema = params.get("schema");
  if (!isTier(tier) || schema === null || !SCHEMA.test(schema)) return { ok: false, code: "trick.bad_query" };
  const since = params.get("since");
  const hash = params.get("hash");
  const looks = params.get("looks");
  if (since !== null && (!SINCE.test(since) || !Number.isSafeInteger(Number(since)))) return { ok: false, code: "trick.bad_query" };
  if (hash !== null && !HASH.test(hash)) return { ok: false, code: "trick.bad_query" };
  if (looks !== null && looks !== "1" && looks !== "0") return { ok: false, code: "trick.bad_query" };
  const rawPlaces = params.get("places");
  let places: Set<PlaceKind> | null = null;
  if (rawPlaces !== null) {
    places = new Set();
    for (const word of rawPlaces.split(",")) {
      if (!isPlace(word)) return { ok: false, code: "trick.bad_query" };
      places.add(word);
    }
  }
  const query: BuiltReadQuery = { places, tier, schema: Number(schema), looks: looks === "1" };
  if (since !== null) query.since = Number(since);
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

/** A target of the text form, with the code of a control the client cannot draw. */
export type ReadTarget = TextForm["targets"][number] & { disabled?: typeof SCHEMA_DISABLED };

/** The text form of a part as the answer carries it. */
export interface ReadText {
  version: number;
  lines: string[];
  targets: ReadTarget[];
  notes: TextForm["notes"];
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
  value?: JsonObject;
  text?: ReadText;
}

/** A part's key in `present`. */
export interface ReadPartKey {
  trick: string;
  part: string;
}

/** The whole answer of `GET /api/tricks/parts`. */
export interface TrickReadAnswer {
  ok: true;
  rev: number;
  hash: string;
  schema: number;
  order: string[];
  tricks: ReadTrick[];
  parts: ReadPart[];
  present: ReadPartKey[];
  /**
   * Tricks are switched off as a whole on this machine: the list is there and no part shows. Absent when they are
   * on, so a client tells "switched off" from "no trick shows anything".
   */
  off?: true;
}

/** The answer when `since` and `hash` both match: nothing changed for this client. */
export interface TrickReadUnchanged {
  ok: true;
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

/** The schema number one part needs. One function, so a test can raise it; today every part needs 1. */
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

/** A time stamp the service wrote (an ISO instant): only its own alphabet, else left out. */
const STAMP = /^[0-9T:.+Z-]{1,40}$/u;

function stamp(value: JsonValue | undefined): string | undefined {
  const text = asJsonString(value);
  return text !== undefined && STAMP.test(text) ? text : undefined;
}

function oneOf<T extends string>(list: readonly T[], value: JsonValue | undefined): T | undefined {
  const text = asJsonString(value);
  return list.find((word) => word === text);
}

/** One trick, field by field. */
function readTrick(raw: JsonObject): ReadTrick | undefined {
  const id = asJsonString(raw.id);
  if (id === undefined) return undefined;
  const out: ReadTrick = {
    id,
    name: normalizeText(asJsonString(raw.name), NAME_MAX) ?? id,
    icon: oneOf(TRICK_ICONS, raw.icon) ?? "plug",
    on: asJsonBoolean(raw.on) === true,
    state: oneOf(TRICK_STATES, raw.state) ?? "skipped",
  };
  const lastRunAt = stamp(raw.lastRunAt);
  if (lastRunAt !== undefined) out.lastRunAt = lastRunAt;
  const error = normalizeText(asJsonString(raw.error), PROBLEM_MAX);
  if (error !== undefined) out.error = error;
  return out;
}

/** A kind a trick may use, of the base tier. */
function isBaseKind(kind: string): boolean {
  return isKindName(kind) && tierOf(kind) === "base";
}

/** The kinds that hold a picture: an image, and a pair of them. */
const PICTURE_KINDS: ReadonlySet<string> = new Set(["image", "compare"]);

/**
 * One node of a part's view, copied: `kind`, `text`, the attributes the node table lets a trick write (as
 * text), and the kids, to {@link MAX_DEPTH}. A node of no kind a trick may use is left out.
 */
function copyNode(raw: JsonValue | undefined, depth: number, kinds: Set<string>): JsonObject | undefined {
  const node = asJsonObject(raw);
  const kind = asJsonString(node?.kind);
  if (node === undefined || kind === undefined || !isKindName(kind) || tierOf(kind) === "closed" || depth > MAX_DEPTH) return undefined;
  kinds.add(kind);
  const out: JsonObject = { kind };
  const text = asJsonString(node.text);
  if (text !== undefined) out.text = text;
  const attrs = asJsonObject(node.attrs);
  if (attrs !== undefined) {
    const kept: JsonObject = {};
    for (const [name, value] of Object.entries(attrs)) {
      const word = asJsonString(value);
      if (word !== undefined && attrOf(kind, name)?.group === "attrs") kept[name] = word;
    }
    if (Object.keys(kept).length > 0) out.attrs = kept;
  }
  const kids = asJsonArray(node.kids);
  if (kids !== undefined) out.kids = each(kids, (kid) => copyNode(kid, depth + 1, kinds));
  return out;
}

/** Copy the named fields of an object, each when it is of its type. */
function fields(raw: JsonValue | undefined, spec: Readonly<Record<string, "string" | "number" | "boolean" | "badge">>): JsonObject | undefined {
  const object = asJsonObject(raw);
  if (object === undefined) return undefined;
  const out: JsonObject = {};
  for (const [name, type] of Object.entries(spec)) {
    const value = object[name];
    if ((type === "string" || type === "badge") && asJsonString(value) !== undefined) out[name] = value;
    if ((type === "number" || type === "badge") && asJsonNumber(value) !== undefined) out[name] = value;
    if (type === "boolean" && asJsonBoolean(value) !== undefined) out[name] = value;
  }
  return out;
}

/** A part's value, copied by its place, and the kinds it holds. Undefined for a place this read does not copy. */
function copyValue(raw: JsonObject, place: PlaceKind): { value: JsonObject; kinds: Set<string>; picture: boolean } | undefined {
  const id = asJsonString(raw.id);
  if (id === undefined) return undefined;
  const kinds = new Set<string>();
  const value: JsonObject = { at: place, id };
  switch (place) {
    case "belt": {
      value.mark = fields(raw.mark, { icon: "string", label: "string", badge: "string", tone: "string", intent: "string" }) ?? {};
      return { value, kinds, picture: false };
    }
    case "status": {
      value.chip = fields(raw.chip, { text: "string", icon: "string", tone: "string", at: "string", clock: "string" }) ?? {};
      return { value, kinds, picture: false };
    }
    case "dashboard":
    case "tabbar": {
      value.item = fields(raw.item, { icon: "string", label: "string", badge: "badge", tone: "string" }) ?? {};
      return { value, kinds, picture: false };
    }
    case "menu": {
      value.rows = each(asJsonArray(raw.rows), (row) => fields(row, { id: "string", kind: "string", label: "string", icon: "string", intent: "string", on: "boolean", disabled: "boolean", confirm: "boolean" }));
      return { value, kinds, picture: false };
    }
    case "session": {
      const top = fields(raw, { name: "string", icon: "string", tone: "string", subtitle: "string" }) ?? {};
      Object.assign(value, top);
      const badge = fields(raw.badge, { count: "number", text: "string" });
      if (badge !== undefined && Object.keys(badge).length > 0) value.badge = badge;
      const progress = fields(raw.progress, { value: "number", max: "number" });
      if (progress !== undefined) value.progress = progress;
      const actions = asJsonArray(raw.actions);
      if (actions !== undefined) value.actions = each(actions, (action) => fields(action, { id: "string", label: "string", intent: "string", value: "string", icon: "string", disabled: "boolean" }));
      value.view = each(asJsonArray(raw.view), (node) => copyNode(node, 1, kinds));
      return { value, kinds, picture: [...kinds].some((kind) => PICTURE_KINDS.has(kind)) };
    }
    case "float":
      // A float part is a picture of the trick's own folder: its text form says nothing, and no value is sent.
      return { value, kinds, picture: true };
  }
}

/** A button node for the text form, from a part's own control. */
function buttonNode(label: string | undefined, attrs: JsonObject): JsonObject {
  const kept: JsonObject = { label: label ?? "" };
  for (const [name, value] of Object.entries(attrs)) if (value !== undefined) kept[name] = value;
  return { kind: "button", attrs: kept };
}

/** The nodes of a part for its text form, built from the copied value only. */
function partNodes(value: JsonObject, place: PlaceKind): JsonValue[] {
  switch (place) {
    case "belt": {
      const mark = asJsonObject(value.mark) ?? {};
      const attrs: JsonObject = {};
      if (asJsonString(mark.intent) !== undefined) attrs.intent = mark.intent;
      if (asJsonString(mark.badge) !== undefined) attrs.badge = mark.badge;
      return [buttonNode(asJsonString(mark.label), attrs)];
    }
    case "status": {
      const chip = asJsonObject(value.chip) ?? {};
      const node: JsonObject = { kind: "chip" };
      if (asJsonString(chip.text) !== undefined) node.text = chip.text;
      return [node];
    }
    case "dashboard":
    case "tabbar": {
      const item = asJsonObject(value.item) ?? {};
      const badge = item.badge;
      const node: JsonObject = { kind: "row", text: asJsonString(item.label) ?? "" };
      if (asJsonString(badge) !== undefined || (asJsonNumber(badge) ?? 0) > 0) node.attrs = { badge: String(badge) };
      return [node];
    }
    case "menu": {
      const rows = each(asJsonArray(value.rows), (raw) => {
        const row = asJsonObject(raw);
        if (row === undefined) return undefined;
        const attrs: JsonObject = {};
        if (asJsonString(row.intent) !== undefined) attrs.intent = row.intent;
        if (row.kind === "switch") attrs.pressed = row.on === true ? "true" : "false";
        if (row.disabled === true) attrs.disabled = "";
        return buttonNode(asJsonString(row.label), attrs);
      });
      return rows.length === 0 ? [] : [{ kind: "bar", kids: rows }];
    }
    case "session": {
      const nodes: JsonValue[] = [];
      const name = asJsonString(value.name);
      if (name !== undefined) nodes.push({ kind: "para", text: name, attrs: { role: "heading" } });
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
        const attrs: JsonObject = {};
        if (asJsonString(action.intent) !== undefined) attrs.intent = action.intent;
        if (asJsonString(action.value) !== undefined) attrs.value = action.value;
        if (action.disabled === true) attrs.disabled = "";
        return buttonNode(asJsonString(action.label), attrs);
      });
      if (actions.length > 0) nodes.push({ kind: "bar", kids: actions });
      return nodes;
    }
    case "float":
      return [];
  }
}

/** The text form of a copied part; with `schemaOff`, each control carries {@link SCHEMA_DISABLED}. */
function readText(value: JsonObject, place: PlaceKind, schemaOff: boolean): ReadText {
  const form = textForm(partNodes(value, place));
  const targets: ReadTarget[] = schemaOff ? form.targets.map((target) => ({ ...target, disabled: SCHEMA_DISABLED })) : form.targets;
  return { version: form.version, lines: form.lines, targets, notes: form.notes, truncated: form.truncated };
}

/** Which form a part takes for this client: `value` or `text`, and whether its controls are off for the schema. */
interface PartForm {
  form: "value" | "text";
  schemaOff: boolean;
}

/** Which form a part takes for this client ({@link PartForm}). */
function formOf(copied: { kinds: Set<string>; picture: boolean }, need: number, ask: TrickReadAsk): PartForm {
  if (copied.picture) return { form: "text", schemaOff: false };
  if (need > ask.schema) return { form: "text", schemaOff: true };
  if (ask.tier === "text") return { form: "text", schemaOff: false };
  if (ask.tier === "base") return { form: [...copied.kinds].every(isBaseKind) ? "value" : "text", schemaOff: false };
  return { form: "value", schemaOff: false };
}

/** One part, field by field, in the form this client takes. */
function readPart(raw: JsonObject, ask: TrickReadAsk, need: PartSchemaNeed): ReadPart | undefined {
  const trick = asJsonString(raw.trick);
  const part = asJsonString(raw.part);
  const rev = asJsonNumber(raw.rev);
  const source = asJsonObject(raw.value);
  const place = PLACE_KINDS.find((kind) => kind === asJsonString(source?.at));
  if (trick === undefined || part === undefined || rev === undefined || source === undefined || place === undefined) return undefined;
  if (ask.places !== null && !ask.places.has(place)) return undefined;
  const copied = copyValue(source, place);
  if (copied === undefined) return undefined;
  const out: ReadPart = { trick, part, place, rev };
  const asOf = stamp(raw.asOf);
  if (asOf !== undefined) out.asOf = asOf;
  const fresh = stamp(raw.fresh);
  if (fresh !== undefined) out.fresh = fresh;
  if (raw.stale === true) out.stale = true;
  const problem = normalizeText(asJsonString(raw.problem), PROBLEM_MAX);
  if (problem !== undefined) out.problem = problem;
  const chosen = formOf(copied, need(copied.value), ask);
  if (chosen.form === "value") out.value = copied.value;
  else out.text = readText(copied.value, place, chosen.schemaOff);
  return out;
}

/** The answer's body without its hash: the order, the tricks in it, and the parts in it. */
export type TrickReadBody = Omit<TrickReadAnswer, "ok" | "hash">;

/**
 * The projection of one read. Tricks come in the service's order; parts in the order of their trick, then
 * in the order of their trick's document. A part bound to sessions never reaches here (the service sends
 * none), and a part of a trick the list does not hold is left out.
 */
export function projectTrickRead(source: ClientTricksSource, ask: TrickReadAsk, need: PartSchemaNeed = partSchemaNeed): TrickReadBody {
  // A JSON copy first: every field below is read as plain JSON, by name, from this copy.
  const raw = parseJsonObject(JSON.stringify(source)) ?? {};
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
  const rank = new Map(order.map((id, i) => [id, i]));
  const parts: ReadPart[] = [];
  for (const entry of asJsonArray(raw.parts) ?? []) {
    const one = asJsonObject(entry);
    if (one === undefined || one.bound !== undefined) continue;
    const part = readPart(one, ask, need);
    if (part !== undefined && rank.has(part.trick)) parts.push(part);
  }
  // A stable sort: the parts of one trick keep the order the service gave them, its document's.
  // Switched off as a whole: named, and no part rides along even if one reached here.
  const off = raw.off === true;
  const sorted = off ? [] : parts.toSorted((a, b) => (rank.get(a.trick) ?? 0) - (rank.get(b.trick) ?? 0));
  const body: TrickReadBody = {
    rev: asJsonNumber(raw.rev) ?? 0,
    schema: TRICK_PARTS_SCHEMA,
    order,
    tricks: order.flatMap((id) => byId.get(id) ?? []),
    parts: sorted,
    present: sorted.map((part) => ({ trick: part.trick, part: part.part })),
  };
  if (off) body.off = true;
  return body;
}

/** The hash of a projected answer: SHA-256 over its JSON, rev left out, so it names the content alone. */
export function trickReadHash(body: TrickReadBody): string {
  const { rev: _rev, ...content } = body;
  return createHash("sha256").update(JSON.stringify(content)).digest("hex");
}

/** The read's answer: `unchanged` when `since` and `hash` both match, else the whole projection. */
export function trickReadAnswer(source: ClientTricksSource, query: TrickReadQuery, need: PartSchemaNeed = partSchemaNeed): TrickReadAnswer | TrickReadUnchanged {
  const body = projectTrickRead(source, query, need);
  const hash = trickReadHash(body);
  if (query.since !== undefined && query.hash !== undefined && query.since === body.rev && query.hash === hash) return { ok: true, rev: body.rev, hash, unchanged: true };
  return { ok: true, hash, ...body };
}
