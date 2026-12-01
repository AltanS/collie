// WHERE A START LANDS (M110, ADR 0193). The one parser from a launch body to one `Placement`.
//
// A start (`POST /api/launch`) opens its pane in one of three places: a new space, a new tab in the
// space of a pane, or a new pane beside a pane, on its right or below it. The body says which with the
// optional object `place`. The phone's older field `paneId` stays: it is the old spelling of
// `{ kind: "tab", anchorPaneId }`, it is FROZEN, and no new meaning is ever added to it. A body with both
// is refused, `paneId: null` included (a field that is there is there).
//
// STRICT, AND THAT IS THE POINT. Inside `place` an unknown key, an unknown `kind`, an unknown
// `direction`, a missing anchor, a `direction` on another kind and a value that is not a string are all
// refused with `launch.bad_place`. So a later build can add `ratio`, `left`, `up`, a tab in a named
// space or an anchor of another kind, and an older build refuses that body instead of reading it as
// something it did not say (a tab where a split was asked for). An id is matched exactly: a value with
// white space around it is refused (`padded`), never trimmed into another pane's id.
//
// EVERY LATER ADDITION INSIDE `place` RAISES {@link LAUNCH_PLACE_VERSION}, and the number is not
// remembered but DERIVED: every kind, key and direction in {@link GRAMMAR} names the version it came in
// (`since`), the parser reads its lists from that one table, and {@link placeVersionNeeded} is the
// highest `since` the parsed placement uses. A crew member announces the number it reads (`launchPlace`
// in its `hello`, CREW_PROTOCOL.md), and the lead refuses a body that needs a higher one before it dials.
//
// Pure: no I/O, no clock. Everything after this file sees only the `Placement` union.

import type { JsonObject, JsonValue } from "./json.ts";

/**
 * THE GRAMMAR, with the version each part came in. One table: the parser takes its kinds, keys and
 * directions from here, and the version a body needs is derived from here. An addition is one entry with
 * its own `since`, and {@link LAUNCH_PLACE_VERSION} follows by itself.
 */
export const GRAMMAR = {
  kinds: {
    space: { since: 1, keys: { kind: 1 } },
    tab: { since: 1, keys: { kind: 1, anchorPaneId: 1 } },
    pane: { since: 1, keys: { kind: 1, anchorPaneId: 1, direction: 1 } },
  },
  directions: { right: 1, down: 1 },
} as const satisfies {
  kinds: Record<string, { since: number; keys: Record<string, number> }>;
  directions: Record<string, number>;
};

export type PlaceKind = keyof typeof GRAMMAR.kinds;
export type SplitDirection = keyof typeof GRAMMAR.directions;

/** Every `since` in the table, in one list. */
export function grammarVersions(): number[] {
  const versions: number[] = [];
  for (const kind of Object.values(GRAMMAR.kinds)) versions.push(kind.since, ...Object.values(kind.keys));
  versions.push(...Object.values(GRAMMAR.directions));
  return versions;
}

/** The placement grammar this build reads: the newest `since` in {@link GRAMMAR}. */
export const LAUNCH_PLACE_VERSION: number = Math.max(...grammarVersions());

/** The sides a pane may be split on, from the table. */
export const SPLIT_DIRECTIONS: readonly SplitDirection[] = Object.keys(GRAMMAR.directions).filter(isDirection);

/** The wire's `place` object, as a client sends it, and as an answer's `placed` names what was done. */
export type LaunchPlace =
  | { readonly kind: "space" }
  | { readonly kind: "tab"; readonly anchorPaneId: string }
  | { readonly kind: "pane"; readonly anchorPaneId: string; readonly direction: SplitDirection };

/** Where a start lands, after the parser: the same three shapes. */
export type Placement = LaunchPlace;

/**
 * Why a `place` was refused. A token, never a sentence: it rides in `detail.problem` of
 * `launch.bad_place`, and a client may branch on it. `no_request_id` is the route's, not the parser's: a
 * start with `place` must name a `requestId`.
 */
export type PlaceProblem =
  | "not_object"
  | "unknown_key"
  | "missing_kind"
  | "unknown_kind"
  | "unknown_direction"
  | "no_anchor"
  | "direction_not_allowed"
  | "anchor_not_allowed"
  | "not_string"
  | "blank"
  | "padded"
  | "with_pane_id"
  | "no_request_id";

export type PlacementParse =
  | { readonly ok: true; readonly placement: Placement; readonly fromPlace: boolean }
  | { readonly ok: false; readonly problem: PlaceProblem };

function refuse(problem: PlaceProblem): PlacementParse {
  return { ok: false, problem };
}

function isKind(value: string): value is PlaceKind {
  return Object.hasOwn(GRAMMAR.kinds, value);
}

function isDirection(value: string): value is SplitDirection {
  return Object.hasOwn(GRAMMAR.directions, value);
}

/** Every key any kind may carry: a key outside it is unknown whatever the kind. */
function anyKindHas(key: string): boolean {
  return Object.values(GRAMMAR.kinds).some((kind) => Object.hasOwn(kind.keys, key));
}

function isObject(value: JsonValue | undefined): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * The placement a launch body names. `place` absent: the legacy reading, unchanged (`paneId` is a tab
 * in that pane's space, nothing is a space). `place` present: the strict grammar above, and `paneId`
 * beside it is refused.
 *
 * The legacy `paneId` keeps its old tolerance on purpose: a non-string or a blank one reads as no pane,
 * and it is trimmed, exactly as the route read it before this file existed. That field is frozen, so its
 * reading is too.
 */
export function parsePlacement(fields: JsonObject): PlacementParse {
  if (!Object.hasOwn(fields, "place")) {
    const paneId = typeof fields.paneId === "string" ? fields.paneId.trim() : "";
    if (paneId === "") return { ok: true, placement: { kind: "space" }, fromPlace: false };
    return { ok: true, placement: { kind: "tab", anchorPaneId: paneId }, fromPlace: false };
  }
  const place = fields.place;
  if (Object.hasOwn(fields, "paneId")) return refuse("with_pane_id");
  if (!isObject(place)) return refuse("not_object");
  const keys = Object.keys(place);
  for (const key of keys) {
    if (!anyKindHas(key)) return refuse("unknown_key");
  }
  if (!Object.hasOwn(place, "kind")) return refuse("missing_kind");
  const kind = place.kind;
  if (typeof kind !== "string") return refuse("not_string");
  if (!isKind(kind)) return refuse("unknown_kind");
  const allowed = GRAMMAR.kinds[kind].keys;
  for (const key of keys) {
    if (Object.hasOwn(allowed, key)) continue;
    return refuse(key === "direction" ? "direction_not_allowed" : "anchor_not_allowed");
  }
  for (const key of keys) {
    const value = place[key];
    if (typeof value !== "string") return refuse("not_string");
    if (value.trim() === "") return refuse("blank");
    if (value !== value.trim()) return refuse("padded");
  }
  if (kind === "space") return { ok: true, placement: { kind: "space" }, fromPlace: true };
  const anchorPaneId = place.anchorPaneId;
  if (typeof anchorPaneId !== "string") return refuse("no_anchor");
  if (kind === "tab") return { ok: true, placement: { kind: "tab", anchorPaneId }, fromPlace: true };
  const direction = place.direction;
  if (typeof direction !== "string" || !isDirection(direction)) return refuse("unknown_direction");
  return { ok: true, placement: { kind: "pane", anchorPaneId, direction }, fromPlace: true };
}

/**
 * The `launchPlace` a member must announce to read this placement: the highest `since` among its kind,
 * the keys it carries and its direction, from {@link GRAMMAR}. Asked only of a body that had `place`; a
 * body without one needs nothing, and every member reads the legacy fields.
 */
export function placeVersionNeeded(placement: Placement): number {
  const kind = GRAMMAR.kinds[placement.kind];
  const sinceOf = new Map<string, number>(Object.entries(kind.keys));
  let needed = Math.max(1, kind.since);
  // A key the table does not name cannot come out of the parser; were it ever to, it needs the newest grammar.
  for (const key of Object.keys(placement)) needed = Math.max(needed, sinceOf.get(key) ?? LAUNCH_PLACE_VERSION);
  if (placement.kind === "pane") needed = Math.max(needed, GRAMMAR.directions[placement.direction]);
  return needed;
}

/** The pane a placement is anchored on, when it has one. */
export function anchorPaneOf(placement: Placement): string | undefined {
  return placement.kind === "space" ? undefined : placement.anchorPaneId;
}
