// The names of the node kinds, and nothing else: no table, no attribute, no rule. The trick schema in the
// web app imports ONLY this file from `tree/`, so the web bundle carries a few names and not the whole
// table (`vocabulary.ts`), the check or the text form. `vocabulary.ts` imports this file and holds, for
// each name, what the kind means; `tiers.test.ts` holds the two to each other.
//
// The lists are frozen: a push on one of them would corrupt both sides at once.

/** The kinds a trick may use, in the order the trick schema has always listed them. */
export const OPEN_KIND_NAMES = Object.freeze([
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
] as const);
export type OpenKindName = (typeof OPEN_KIND_NAMES)[number];

/** The open kinds of the rich tier: a client may draw one, or show its text form. The other open kinds are the base tier. */
export const RICH_KIND_NAMES = Object.freeze(["table", "col", "cell", "diff", "code", "spark", "image", "compare"] as const);

/** The kinds only Collie's own screens use: its chrome, the agent's content, the terminal, the input. */
export const CLOSED_KIND_NAMES = Object.freeze([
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
] as const);
export type ClosedKindName = (typeof CLOSED_KIND_NAMES)[number];

export const KIND_NAMES = Object.freeze([...OPEN_KIND_NAMES, ...CLOSED_KIND_NAMES] as const);
export type KindName = (typeof KIND_NAMES)[number];
