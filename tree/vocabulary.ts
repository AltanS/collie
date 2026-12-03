// The one table of node kinds. A node is an optional id, a kind, attributes, a text and children. This
// file says, for each kind, what it MEANS: its tier, whether a trick may use it, the kinds it may
// hold, and its attributes with their value types. It names no markup element, no markup attribute and
// no terminal cell word. A client keeps its own table from a kind to its drawing (an element, a widget,
// a cell). `neutral.guard.test.ts` holds that.
//
// MEANING AND HINTS. Most attributes carry meaning: a label, a count, an address, a state, a value. A
// few are HINTS (`hint: true`): a tone, an icon, a hue, a fold, a placement, a fit. A hint says how an
// author would like a node to look or sit, and a client may ignore every one of them: a client with no
// colour, a screen reader and an agent all do. The text form (`text-form.ts`) reads no hint for its
// lines. An attribute that makes a control act (`acts: true`: an intent, an action on the phone, an
// address, a sheet to open, a preference to set) says what a tap does; a node with none of them does
// nothing when tapped, and the text form shows it as off.
//
// THE APP'S OWN TERMS. `own` attributes, `client` attributes and the preference keys are the terms of
// Collie's own app and screens. They sit in this table so one list holds every kind; they are not a
// layer a trick or another client has to implement.
//
// WHO READS IT. The trick schema (`web/src/lib/tricks/schema.ts`) takes its kinds and their tiers from
// `kinds.ts`, the names alone, so the web bundle does not carry this table. The check (`validate.ts`)
// and the text form (`text-form.ts`) read the whole table, and `scripts/tree-vocabulary.ts` writes it
// as `vocabulary.json` for a client that is not TypeScript. The bridge, the phone and the tests import
// this folder by relative path, so it imports nothing but itself and stays pure data: no Node, Bun or
// DOM global.
//
// WHY THE NAMES OF A TRICK'S JSON STAND. A trick document is written by people and agents today, and
// it must not change. Where one of its attribute names is also a markup word (`href`, `style`,
// `src`, `alt`, `rel`, `role`), the table keeps the trick's name, and the guard test holds those
// names in one commented allow list. Every attribute that only Collie's own screens use has a
// neutral name instead (`entry` where a markup attribute would be `inputmode`).
//
// THE TWO ATTRIBUTE GROUPS. `attrs` are the attributes a trick may write. `own` are the ones only
// Collie's own screens set; a trick that writes one is refused (the trick schema says why, per name).
// `client` are the phone's own state on a node; a sender never sends them.
//
// WHAT THE TRICK SCHEMA ADDS. The table is the shape of the vocabulary: names, tiers, children, value
// types. The trick schema keeps its own narrower rules on top (character caps, kid counts, the lists a
// trick may name, `para` holding no `image`) and stays the gate for a trick. Nothing in the table
// loosens a trick's rules, and a trick document that parses today parses the same.

import { CLOSED_KIND_NAMES, KIND_NAMES, OPEN_KIND_NAMES, RICH_KIND_NAMES, type KindName, type OpenKindName } from "./kinds.ts";

export { CLOSED_KIND_NAMES, KIND_NAMES, OPEN_KIND_NAMES, RICH_KIND_NAMES };
export type { ClosedKindName, KindName, OpenKindName } from "./kinds.ts";

// ---------------------------------------------------------------------------------------------- lists
/** The two tiers a trick may use, and `closed` for a kind only Collie's own screens use. */
export const TIERS = ["base", "rich", "closed"] as const;
export type Tier = (typeof TIERS)[number];

/** A tree is read at most this many levels down: a chain of at most this many nodes, the root the first. */
export const MAX_DEPTH = 64;

/**
 * Characters a text form never shows: the direction marks and embeddings, the zero-width characters, the
 * isolates, the byte order mark and the tag block. This folder imports nothing, so it keeps its own
 * list; a test holds every code point of it to `web/src/lib/hidden-chars.ts`. Both ends are inside.
 */
export const INVISIBLE_RANGES: readonly { readonly from: number; readonly to: number; readonly why: string }[] = Object.freeze([
  { from: 0x200b, to: 0x200f, why: "zero-width space, joiners and direction marks" },
  { from: 0x202a, to: 0x202e, why: "direction embeddings and overrides" },
  { from: 0x2060, to: 0x2060, why: "word joiner" },
  { from: 0x2066, to: 0x2069, why: "direction isolates" },
  { from: 0xfeff, to: 0xfeff, why: "byte order mark, zero-width no-break space" },
  { from: 0xe0000, to: 0xe007f, why: "tag characters" },
]);

/** The emphasis words. */
export const TONES = ["plain", "accent", "warn", "danger", "ok", "muted"] as const;
/** The eight colour slots of a machine or a harness. */
export const HUES = ["1", "2", "3", "4", "5", "6", "7", "8"] as const;
/** What a node may ask the client to have: a capability. */
export const NEEDS = ["push", "install", "vibrate", "mic", "wake", "clipboard"] as const;
/** The state words of a session or a step. */
export const STATES = ["working", "waiting", "idle", "done", "gone"] as const;
/** How an instant is told: as an age, as time since, as time left, as a time of day. */
export const CLOCKS = ["ago", "elapsed", "left", "time"] as const;
/** The closed keys of a device preference. `hint.<name>` is the one open family. */
export const PREFS = [
  "theme",
  "lang",
  "font",
  "textsize",
  "belt",
  "hand",
  "haptics",
  "zen",
  "keepchat",
  "tools",
  "summaries",
  "view",
  "order",
  "needsyou",
  "wrap",
] as const;
export const PREF_HINT_PREFIX = "hint.";

// ---------------------------------------------------------------------------------------------- values
/**
 * A value type, for an attribute that has no closed list. Every attribute value is text, as in a trick
 * document. `VALUE_RULES` says each rule in plain words, with no dependence on one language's pattern
 * dialect, and `vocabulary.json` carries the same words. A "control character" is U+0000 to U+0008,
 * U+000B, U+000C, U+000E to U+001F and U+007F to U+009F: a tab, a line feed and a carriage return pass.
 *   text     non-empty, no control character
 *   free     any text, the empty text included, no control character
 *   flag     only the empty text
 *   whole    digits: a count, a size, an index
 *   number   a decimal: an optional sign, digits with an optional fraction or a fraction alone, an optional exponent
 *   numbers  two or more numbers with one space between
 *   instant  digits: epoch milliseconds
 *   address  non-empty, no white space: where a control goes (a web address or a session's key)
 *   url      an http or https address
 *   id       a node id
 *   scope    `home`, or `s:<id>`
 *   look     a non-empty list of look words with one space between. The words belong to a client.
 *   icon     one icon word, lower case with hyphens. The set belongs to a client.
 *   intent   what a tap sends: lower case letters, digits, `.`, `_`, `-`
 *   badge    a count, or the empty text for a dot
 *   focus    `<x> <y>` or `<x> <y> <zoom>`, numbers: the point of a picture to keep in view
 *   pref     a key of PREFS, or `hint.<name>`
 */
export type ValueTag = "text" | "free" | "flag" | "whole" | "number" | "numbers" | "instant" | "address" | "url" | "id" | "scope" | "look" | "icon" | "intent" | "badge" | "focus" | "pref";
/** A closed list of values, or a value type. */
export type ValueSpec = ValueTag | readonly string[];

/** Every value type with its rule in plain words. White space is the Unicode White_Space property and U+FEFF. */
export const VALUE_RULES: Readonly<Record<ValueTag, string>> = Object.freeze({
  text: "a non-empty text with no control character",
  free: "any text, the empty text included, with no control character",
  flag: "only the empty text; a flag is present with the empty text, or absent",
  whole: "one or more ASCII digits",
  number: "a decimal number: an optional sign (+ or -), then digits with an optional fraction (a dot and digits) or a fraction alone (a dot and digits), then an optional exponent (e or E, an optional sign, digits)",
  numbers: "two or more numbers, each as the rule of number, with exactly one space between each pair",
  instant: "one or more ASCII digits: epoch milliseconds",
  address: "a non-empty text with no white space and no control character: where a control goes, a web address or a session's key",
  url: "a text that starts with http:// or https:// and has at least one character after it, with no white space",
  id: "a node id: a lower case ASCII letter, then up to 63 more of lower case ASCII letters, digits, colon, underscore and hyphen",
  scope: "the text home, or the text s: followed by 1 to 63 characters, the first a lower case ASCII letter or digit and the rest lower case ASCII letters, digits, colon, underscore or hyphen",
  look: "a non-empty list of look words with exactly one space between each pair; a word is non-empty with no white space; the words belong to a client",
  icon: "one icon word: a lower case ASCII letter, then up to 31 more of lower case ASCII letters, digits and hyphen; the set of words belongs to a client",
  intent: "1 to 48 characters: the first a lower case ASCII letter or digit, the rest lower case ASCII letters, digits, dot, underscore and hyphen",
  badge: "a count of ASCII digits, or the empty text for a dot",
  focus: "two or three numbers, each as the rule of number, with one space between: x y, or x y zoom",
  pref: "a key of the closed list of preference keys, or the text hint. followed by a node id",
});

/** An id is a string the sender chose, stable across changes. */
export const ID_PATTERN = /^[a-z][a-z0-9:_-]{0,63}$/;
/** A scope key: `home`, or `s:<id>`. */
export const SCOPE_PATTERN = /^(?:home|s:[a-z0-9][a-z0-9:_-]{0,62})$/;
export const INTENT_PATTERN = /^[a-z0-9][a-z0-9._-]{0,47}$/;
export const ICON_PATTERN = /^[a-z][a-z0-9-]{0,31}$/;
/** A number: `3`, `-3`, `+3`, `.5`, `0.5`, `1e3`, `-2.5E-4`. A client that reads a number takes this rule, not its own. */
export const NUMBER_PATTERN = /^[+-]?(?:[0-9]+(?:\.[0-9]+)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?$/;

// ---------------------------------------------------------------------------------------------- kinds
/** One attribute of a kind: its value, and whether it is a hint a client may ignore, or what makes a control act. */
export interface Attr {
  readonly value: ValueSpec;
  /** How an author would like it to look or sit. A client may ignore it, and the text form does. */
  readonly hint: boolean;
  /** Present on a control, it says what a tap does. A node with none of these does nothing. */
  readonly acts: boolean;
}
export type AttrTable = Readonly<Record<string, Attr>>;

/** An attribute as the table below writes it: a value, or a value with its mark. */
interface Marked {
  readonly value: ValueSpec;
  readonly hint?: true;
  readonly acts?: true;
}
type AttrInput = ValueSpec | Marked;

const hint = (value: ValueSpec): Marked => ({ value, hint: true });
const acts = (value: ValueSpec): Marked => ({ value, acts: true });

function isMarked(input: AttrInput): input is Marked {
  return !Array.isArray(input) && input instanceof Object;
}

function attrTable(input: Readonly<Record<string, AttrInput>>) {
  return Object.fromEntries(
    Object.entries(input).map(([name, spec]) => [name, isMarked(spec) ? { value: spec.value, hint: spec.hint === true, acts: spec.acts === true } : { value: spec, hint: false, acts: false }]),
  );
}

export interface KindSpec {
  readonly tier: Tier;
  /** A trick may use the kind. Equal to `tier` being `base` or `rich`. */
  readonly open: boolean;
  /** The node may carry a text. */
  readonly text: boolean;
  /** The text is required. */
  readonly textRequired: boolean;
  /** The text and the children may sit together (a row: its title and its second line). */
  readonly mixed: boolean;
  /** The kinds the node may hold. Empty: it holds none. */
  readonly children: readonly KindName[];
  /** At most this many children of a kind. */
  readonly limits: Readonly<Partial<Record<KindName, number>>>;
  /** What a trick may write. */
  readonly attrs: AttrTable;
  /** What only Collie's own screens write. */
  readonly own: AttrTable;
  /** Attributes that must be present. */
  readonly required: readonly string[];
  /** The phone's own state on the node. A sender never sends it. */
  readonly client: readonly string[];
}

/** The attributes any kind may carry when Collie's own screens write it. */
export const UNIVERSAL_OWN: AttrTable = attrTable({ when: "free", needs: NEEDS });

interface KindInput {
  readonly tier: Tier;
  readonly text?: boolean | "required";
  readonly mixed?: boolean;
  readonly children?: readonly KindName[];
  readonly limits?: Readonly<Partial<Record<KindName, number>>>;
  readonly attrs?: Readonly<Record<string, AttrInput>>;
  readonly own?: Readonly<Record<string, AttrInput>>;
  readonly required?: readonly string[];
  readonly client?: readonly string[];
}

function kind(input: KindInput): KindSpec {
  return {
    tier: input.tier,
    open: input.tier !== "closed",
    text: input.text !== undefined && input.text !== false,
    textRequired: input.text === "required",
    mixed: input.mixed === true,
    children: input.children ?? [],
    limits: input.limits ?? {},
    attrs: attrTable(input.attrs ?? {}),
    own: attrTable(input.own ?? {}),
    required: input.required ?? [],
    client: input.client ?? [],
  };
}

const ICON = hint("icon");
const TONE = hint(TONES);
const HUE = hint(HUES);
const STATE: ValueSpec = STATES;
const CLOCK: ValueSpec = CLOCKS;
/** How a change is announced to a person who cannot see it: quietly, or at once. */
const ANNOUNCE = hint(["calm", "urgent"]);
/** Where a client may anchor a node's own onboarding or coach mark. */
const ANCHOR = hint("text");

export const KINDS = {
  // ------------------------------------------------------------------------------ the 22 a trick may use
  card: kind({
    tier: "base",
    children: ["line", "turn", "chip", "button", "para", "meter", "image", "bar", "group", "number", "spacer", "compare", "table", "diff", "spark"],
    attrs: { tone: TONE },
    own: { state: STATE, announce: ANNOUNCE, busy: "flag" },
    client: ["expanded"],
  }),
  group: kind({
    tier: "base",
    children: ["row", "group", "bar", "para", "line", "link", "tool", "meter", "number", "spacer", "image", "compare", "table", "diff", "spark"],
    attrs: { label: "text", fold: hint(["open", "closed"]), badge: "badge" },
    own: { hue: HUE },
    client: ["open"],
  }),
  list: kind({
    tier: "base",
    children: ["group", "row"],
    own: { purpose: "text", busy: "flag" },
  }),
  row: kind({
    tier: "base",
    text: "required",
    mixed: true,
    children: ["para", "chip", "button"],
    limits: { para: 1, button: 1 },
    attrs: { href: acts("address"), end: "text", badge: "badge", tone: TONE, cut: hint(["end", "mid"]), icon: ICON, disabled: "free" },
    own: { state: STATE, since: "instant", anchor: ANCHOR, current: "flag", holds: acts("id"), hue: HUE },
  }),
  bar: kind({
    tier: "base",
    children: ["button", "chip", "field", "select", "link", "mark"],
    limits: { mark: 1 },
    attrs: { role: hint(["top", "bottom", "pinned", "over", "strip", "keys"]), scroll: hint(["x"]), label: "text" },
    own: { opens: acts("id") },
  }),
  chip: kind({
    tier: "base",
    text: true,
    attrs: { tone: TONE, icon: ICON, at: "instant", clock: CLOCK, state: STATE, current: "flag", short: hint("text") },
    own: { anchor: ANCHOR, hue: HUE, holds: acts("id") },
  }),
  button: kind({
    tier: "base",
    attrs: {
      intent: acts("intent"),
      label: "text",
      tone: TONE,
      disabled: "free",
      pressed: ["true", "false", "mixed"],
      confirm: "text",
      badge: "badge",
      icon: ICON,
      hint: hint("text"),
      does: acts(["copy", "draft", "install", "notify", "reload", "wipe"]),
      value: "free",
    },
    own: { key: acts("text"), opens: acts("id"), pref: acts("pref"), holds: acts("id"), repeat: acts("flag"), across: hint("whole") },
    required: ["label"],
    client: ["pending", "armed", "echo"],
  }),
  para: kind({
    tier: "base",
    text: true,
    children: ["run", "link", "image"],
    attrs: { role: ["heading", "quote"], bullet: "text", term: "text" },
    own: { anchor: ANCHOR, announce: ANNOUNCE },
  }),
  line: kind({
    tier: "base",
    text: true,
    children: ["run", "link"],
    attrs: { style: hint("look"), role: hint(["text", "prompt", "status", "add", "del", "hunk", "note"]) },
    own: { anchor: ANCHOR, old: "whole", new: "whole" },
  }),
  run: kind({
    tier: "base",
    text: "required",
    attrs: { style: hint("look"), code: "flag", href: acts("url"), at: "instant", clock: CLOCK },
    own: { anchor: ANCHOR },
  }),
  code: kind({
    tier: "rich",
    children: ["line"],
    attrs: { lang: "text", max: hint("whole") },
  }),
  link: kind({
    tier: "base",
    text: "required",
    attrs: { href: acts("address"), rel: ["url", "file", "pane"], badge: "badge", icon: ICON },
    own: { current: "flag", holds: acts("id") },
    required: ["href"],
  }),
  image: kind({
    tier: "rich",
    // A picture says what it must carry by where it sits (a part's file with its size, or a Decision's own picture), so nothing is required here.
    attrs: { src: "text", alt: "free", w: hint("whole"), h: hint("whole"), ref: "whole", caption: "text", fit: hint(["contain", "cover"]), focus: hint("focus") },
    own: { to: acts("address"), anchor: ANCHOR },
  }),
  meter: kind({
    tier: "base",
    attrs: { value: "number", max: "number", tone: TONE, label: "text", role: hint(["meter", "progress"]) },
  }),
  spacer: kind({
    tier: "base",
    attrs: { label: "text" },
  }),
  number: kind({
    tier: "base",
    text: "required",
    attrs: { label: "text", tone: TONE, unit: "text" },
  }),
  compare: kind({
    tier: "rich",
    children: ["image"],
  }),
  table: kind({
    tier: "rich",
    children: ["col", "cell"],
  }),
  col: kind({
    tier: "rich",
    text: "required",
    attrs: { align: hint(["start", "end"]) },
  }),
  cell: kind({
    tier: "rich",
    text: true,
    attrs: { tone: TONE },
  }),
  diff: kind({
    tier: "rich",
    text: "required",
    attrs: { file: "text" },
  }),
  spark: kind({
    tier: "rich",
    attrs: { values: "numbers", tone: TONE, label: "text" },
    required: ["values"],
  }),

  // ------------------------------------------------------------------------ the 15 only Collie's screens use
  screen: kind({
    tier: "closed",
    children: ["bar", "list", "group", "card", "chat", "pane", "para", "form", "field", "select", "button", "sheet", "toast", "composer", "meter", "image", "code", "link", "spacer"],
    own: { title: "text", page: ["home", "pane", "files", "settings", "crew"], up: "scope", awake: "flag" },
    client: ["stale"],
  }),
  mark: kind({
    tier: "closed",
    own: { state: ["rest", "active", "lost"], anchor: ANCHOR },
  }),
  // A slot: the client fills it with its own view of a terminal. Never a tree from somewhere else.
  pane: kind({
    tier: "closed",
    children: ["line", "image"],
    own: { cols: "whole", rows: "whole", working: "flag", since: "instant" },
    client: ["tail"],
  }),
  chat: kind({
    tier: "closed",
    children: ["turn"],
    own: { cursor: "text", working: "flag", since: "instant" },
  }),
  turn: kind({
    tier: "closed",
    children: ["para", "code", "tool", "think", "image", "prompt", "group"],
    own: { who: ["person", "agent", "tool", "system"], at: "instant", state: ["queued", "waiting", "done", "summary"] },
  }),
  think: kind({
    tier: "closed",
    children: ["para"],
    own: { state: ["open", "closed"], label: "text" },
    client: ["open"],
  }),
  tool: kind({
    tier: "closed",
    children: ["code", "line", "para", "image", "prompt"],
    limits: { prompt: 1 },
    own: { name: "text", icon: ICON, state: ["running", "done", "error", "denied"], summary: "free" },
    client: ["open"],
  }),
  prompt: kind({
    tier: "closed",
    children: ["para", "button", "line", "field", "bar"],
    own: { ask: ["permission", "question", "plan"], subject: "text", urgent: "flag" },
    client: ["pending"],
  }),
  field: kind({
    tier: "closed",
    own: {
      name: "text",
      label: "text",
      value: "free",
      kind: ["text", "secret", "number", "url", "multiline", "code"],
      required: "flag",
      match: "free",
      minchars: "whole",
      maxchars: "whole",
      min: "free",
      max: "free",
      step: "free",
      entry: hint(["none", "text", "tel", "url", "email", "numeric", "decimal", "search"]),
      submit: hint(["enter", "done", "go", "next", "previous", "search", "send"]),
      fill: hint("free"),
      caps: hint(["none", "off", "on", "sentences", "words", "characters"]),
      focused: hint("flag"),
      locked: "flag",
      error: "text",
      intent: acts("intent"),
      pref: acts("pref"),
      filters: acts("id"),
    },
  }),
  select: kind({
    tier: "closed",
    children: ["option"],
    own: { name: "text", label: "text", value: "free", look: hint(["menu", "segments"]), intent: acts("intent"), pref: acts("pref"), icon: ICON },
  }),
  option: kind({
    tier: "closed",
    text: "required",
    own: { value: "free", disabled: "free", group: "text", icon: ICON, badge: "badge" },
  }),
  form: kind({
    tier: "closed",
    children: ["field", "select", "button", "para"],
    own: { intent: acts("intent"), disabled: "free" },
  }),
  // The input field. The service never sends text into it. A slot the client fills itself.
  composer: kind({
    tier: "closed",
    own: { intent: acts("intent"), disabled: "free", attach: ["file", "photo", "audio"] },
    client: ["draft", "direct"],
  }),
  sheet: kind({
    tier: "closed",
    children: ["para", "form", "field", "select", "button", "row", "list", "group", "bar", "card", "line", "code", "meter", "image", "link", "chip", "spacer"],
    own: { title: "text", place: hint(["bottom", "below"]) },
    client: ["open"],
  }),
  toast: kind({
    tier: "closed",
    text: "required",
    own: { tone: TONE, ttl: hint("whole") },
  }),
} satisfies { readonly [K in KindName]: KindSpec };

// ---------------------------------------------------------------------------------------------- reads
export function isKindName(name: string): name is KindName {
  return Object.hasOwn(KINDS, name);
}

export function isOpenKindName(name: string): name is OpenKindName {
  return isKindName(name) && KINDS[name].open;
}

/** The kinds of a tier, in table order. */
export function kindsOfTier(tier: Tier): KindName[] {
  return KIND_NAMES.filter((name) => KINDS[name].tier === tier);
}

/** The kinds a node of this kind may hold, for a trick: the table's children that a trick may use. */
export function openChildren(name: KindName): OpenKindName[] {
  return KINDS[name].children.filter(isOpenKindName);
}

/** The tier of a kind. */
export function tierOf(name: KindName): Tier {
  return KINDS[name].tier;
}

function pick(table: AttrTable, attr: string): Attr | undefined {
  return Object.hasOwn(table, attr) ? table[attr] : undefined;
}

/** An attribute of a kind and the group that holds it: `attrs` a trick may write, `own` only Collie's own screens. */
export function attrOf(name: KindName, attr: string): { readonly attr: Attr; readonly group: "attrs" | "own" } | undefined {
  const spec = KINDS[name];
  const open = pick(spec.attrs, attr);
  if (open !== undefined) return { attr: open, group: "attrs" };
  const own = pick(spec.own, attr) ?? pick(UNIVERSAL_OWN, attr);
  return own === undefined ? undefined : { attr: own, group: "own" };
}
