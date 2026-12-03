// The one table of node kinds. A node is an optional id, a kind, attributes, a text and children. This
// file says, for each kind, what it MEANS: its tier, whether a trick may use it, the kinds it may
// hold, and its attributes with their value types. It never says how a kind looks. A client keeps its
// own table from a kind to its drawing (an element, a widget, a cell), and the table here names no
// element, no markup attribute and no terminal cell attribute. `neutral.guard.test.ts` holds that.
//
// WHO READS IT. The trick schema (`web/src/lib/tricks/schema.ts`) takes its kinds and their tiers from
// here. The check (`validate.ts`) and the text form (`text-form.ts`) read the whole table. The bridge,
// the phone and the tests import this folder by relative path, so it imports nothing but itself and
// stays pure data: no Node, Bun or DOM global.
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
// trick may name, `para` holding no `image`). Nothing in the table loosens a trick's rules, and a
// trick document that parses today parses the same.

// ---------------------------------------------------------------------------------------------- lists
/** The two tiers a trick may use, and `own` for a kind only Collie's own screens use. */
export const TIERS = ["base", "rich", "own"] as const;
export type Tier = (typeof TIERS)[number];

/** The kinds a trick may use, in the order the trick schema has always listed them. */
export const OPEN_KIND_NAMES = [
  "card",
  "group",
  "list",
  "row",
  "bar",
  "chip",
  "button",
  "para",
  "line",
  "run",
  "code",
  "link",
  "image",
  "meter",
  "spacer",
  "number",
  "compare",
  "table",
  "col",
  "cell",
  "diff",
  "spark",
] as const;
export type OpenKindName = (typeof OPEN_KIND_NAMES)[number];

/** The kinds only Collie's own screens use: its chrome, the agent's content, the terminal, the input. */
export const CLOSED_KIND_NAMES = [
  "screen",
  "mark",
  "pane",
  "chat",
  "turn",
  "think",
  "tool",
  "prompt",
  "field",
  "select",
  "option",
  "form",
  "composer",
  "sheet",
  "toast",
] as const;
export type ClosedKindName = (typeof CLOSED_KIND_NAMES)[number];

export const KIND_NAMES = [...OPEN_KIND_NAMES, ...CLOSED_KIND_NAMES] as const;
export type KindName = (typeof KIND_NAMES)[number];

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
 * document. A flag is present with the empty string, or absent.
 *   text     non-empty, no control character (a tab and a line break pass)
 *   free     any text, the empty text included
 *   flag     only the empty text
 *   whole    digits: a count, a size, an index
 *   number   an optionally signed decimal
 *   numbers  two or more numbers with one space between
 *   instant  digits: epoch milliseconds
 *   address  non-empty, no blank: where a control goes (a web address or a session's key)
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
export type AttrTable = Readonly<Record<string, ValueSpec>>;

/** An id is a string the sender chose, stable across changes. */
export const ID_PATTERN = /^[a-z][a-z0-9:_-]{0,63}$/;
/** A scope key: `home`, or `s:<id>`. */
export const SCOPE_PATTERN = /^(?:home|s:[a-z0-9][a-z0-9:_-]{0,62})$/;
export const INTENT_PATTERN = /^[a-z0-9][a-z0-9._-]{0,47}$/;
export const ICON_PATTERN = /^[a-z][a-z0-9-]{0,31}$/;

// ---------------------------------------------------------------------------------------------- kinds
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
export const UNIVERSAL_OWN = { when: "free", needs: NEEDS } satisfies AttrTable;

interface KindInput {
  readonly tier: Tier;
  readonly text?: boolean | "required";
  readonly mixed?: boolean;
  readonly children?: readonly KindName[];
  readonly limits?: Readonly<Partial<Record<KindName, number>>>;
  readonly attrs?: AttrTable;
  readonly own?: AttrTable;
  readonly required?: readonly string[];
  readonly client?: readonly string[];
}

function kind(input: KindInput): KindSpec {
  return {
    tier: input.tier,
    open: input.tier !== "own",
    text: input.text !== undefined && input.text !== false,
    textRequired: input.text === "required",
    mixed: input.mixed === true,
    children: input.children ?? [],
    limits: input.limits ?? {},
    attrs: input.attrs ?? {},
    own: input.own ?? {},
    required: input.required ?? [],
    client: input.client ?? [],
  };
}

const ICON: ValueSpec = "icon";
const TONE: ValueSpec = TONES;
const HUE: ValueSpec = HUES;
const STATE: ValueSpec = STATES;
const CLOCK: ValueSpec = CLOCKS;
/** How a change is announced to a person who cannot see it: quietly, or at once. */
const ANNOUNCE: ValueSpec = ["calm", "urgent"];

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
    attrs: { label: "text", fold: ["open", "closed"], badge: "badge" },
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
    attrs: { href: "address", end: "text", badge: "badge", tone: TONE, cut: ["end", "mid"], icon: ICON, disabled: "free" },
    own: { state: STATE, since: "instant", anchor: "text", current: "flag", holds: "id", hue: HUE },
  }),
  bar: kind({
    tier: "base",
    children: ["button", "chip", "field", "select", "link", "mark"],
    limits: { mark: 1 },
    attrs: { role: ["top", "bottom", "pinned", "over", "strip", "keys"], scroll: ["x"], label: "text" },
    own: { opens: "id" },
  }),
  chip: kind({
    tier: "base",
    text: true,
    attrs: { tone: TONE, icon: ICON, at: "instant", clock: CLOCK, state: STATE, current: "flag", short: "text" },
    own: { anchor: "text", hue: HUE, holds: "id" },
  }),
  button: kind({
    tier: "base",
    attrs: {
      intent: "intent",
      label: "text",
      tone: TONE,
      disabled: "free",
      pressed: ["true", "false", "mixed"],
      confirm: "text",
      badge: "badge",
      icon: ICON,
      hint: "text",
      does: ["copy", "draft", "install", "notify", "reload", "wipe"],
      value: "free",
    },
    own: { key: "text", opens: "id", pref: "pref", holds: "id", repeat: "flag", across: "whole" },
    required: ["label"],
    client: ["pending", "armed", "echo"],
  }),
  para: kind({
    tier: "base",
    text: true,
    children: ["run", "link", "image"],
    attrs: { role: ["heading", "quote"], bullet: "text", term: "text" },
    own: { anchor: "text", announce: ANNOUNCE },
  }),
  line: kind({
    tier: "base",
    text: true,
    children: ["run", "link"],
    attrs: { style: "look", role: ["text", "prompt", "status", "add", "del", "hunk", "note"] },
    own: { anchor: "text", old: "whole", new: "whole" },
  }),
  run: kind({
    tier: "base",
    text: "required",
    attrs: { style: "look", code: "flag", href: "url", at: "instant", clock: CLOCK },
    own: { anchor: "text" },
  }),
  code: kind({
    tier: "rich",
    children: ["line"],
    attrs: { lang: "text", max: "whole" },
  }),
  link: kind({
    tier: "base",
    text: "required",
    attrs: { href: "address", rel: ["url", "file", "pane"], badge: "badge", icon: ICON },
    own: { current: "flag", holds: "id" },
    required: ["href"],
  }),
  image: kind({
    tier: "rich",
    // A picture says what it must carry by where it sits (a part's file with its size, or a Decision's own picture), so nothing is required here.
    attrs: { src: "text", alt: "free", w: "whole", h: "whole", ref: "whole", caption: "text", fit: ["contain", "cover"], focus: "focus" },
    own: { to: "address", anchor: "text" },
  }),
  meter: kind({
    tier: "base",
    attrs: { value: "number", max: "number", tone: TONE, label: "text", role: ["meter", "progress"] },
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
    attrs: { align: ["start", "end"] },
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
    tier: "own",
    children: ["bar", "list", "group", "card", "chat", "pane", "para", "form", "field", "select", "button", "sheet", "toast", "composer", "meter", "image", "code", "link", "spacer"],
    own: { title: "text", page: ["home", "pane", "files", "settings", "crew"], up: "scope", awake: "flag" },
    client: ["stale"],
  }),
  mark: kind({
    tier: "own",
    own: { state: ["rest", "active", "lost"], anchor: "text" },
  }),
  // A slot: the client fills it with its own view of a terminal. Never a tree from somewhere else.
  pane: kind({
    tier: "own",
    children: ["line", "image"],
    own: { cols: "whole", rows: "whole", working: "flag", since: "instant" },
    client: ["tail"],
  }),
  chat: kind({
    tier: "own",
    children: ["turn"],
    own: { cursor: "text", working: "flag", since: "instant" },
  }),
  turn: kind({
    tier: "own",
    children: ["para", "code", "tool", "think", "image", "prompt", "group"],
    own: { who: ["person", "agent", "tool", "system"], at: "instant", state: ["queued", "waiting", "done", "summary"] },
  }),
  think: kind({
    tier: "own",
    children: ["para"],
    own: { state: ["open", "closed"], label: "text" },
    client: ["open"],
  }),
  tool: kind({
    tier: "own",
    children: ["code", "line", "para", "image", "prompt"],
    limits: { prompt: 1 },
    own: { name: "text", icon: ICON, state: ["running", "done", "error", "denied"], summary: "free" },
    client: ["open"],
  }),
  prompt: kind({
    tier: "own",
    children: ["para", "button", "line", "field", "bar"],
    own: { ask: ["permission", "question", "plan"], subject: "text", urgent: "flag" },
    client: ["pending"],
  }),
  field: kind({
    tier: "own",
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
      entry: ["none", "text", "tel", "url", "email", "numeric", "decimal", "search"],
      submit: ["enter", "done", "go", "next", "previous", "search", "send"],
      fill: "free",
      caps: ["none", "off", "on", "sentences", "words", "characters"],
      focused: "flag",
      locked: "flag",
      error: "text",
      intent: "intent",
      pref: "pref",
      filters: "id",
    },
  }),
  select: kind({
    tier: "own",
    children: ["option"],
    own: { name: "text", label: "text", value: "free", look: ["menu", "segments"], intent: "intent", pref: "pref", icon: ICON },
  }),
  option: kind({
    tier: "own",
    text: "required",
    own: { value: "free", disabled: "free", group: "text", icon: ICON, badge: "badge" },
  }),
  form: kind({
    tier: "own",
    children: ["field", "select", "button", "para"],
    own: { intent: "intent", disabled: "free" },
  }),
  // The input field. The service never sends text into it. A slot the client fills itself.
  composer: kind({
    tier: "own",
    own: { intent: "intent", disabled: "free", attach: ["file", "photo", "audio"] },
    client: ["draft", "direct"],
  }),
  sheet: kind({
    tier: "own",
    children: ["para", "form", "field", "select", "button", "row", "list", "group", "bar", "card", "line", "code", "meter", "image", "link", "chip", "spacer"],
    own: { title: "text", place: ["bottom", "below"] },
    client: ["open"],
  }),
  toast: kind({
    tier: "own",
    text: "required",
    own: { tone: TONE, ttl: "whole" },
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
