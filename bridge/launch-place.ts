// WHERE A START LANDS (M110, ADR 0193). The one parser from a launch body to one `Placement`.
//
// A start (`POST /api/launch`) opens its pane in one of four places: a new space, a new tab in the
// space of a pane, a new tab in a named space, or a new pane beside a pane, on its right or below it.
// The body says which with the optional object `place`. The phone's older field `paneId` stays: it is
// the old spelling of `{ kind: "tab", anchorPaneId }`, it is FROZEN, and no new meaning is ever added
// to it. A body with both is refused.
//
// STRICT, AND THAT IS THE POINT. Inside `place` an unknown key, an unknown `kind`, an unknown
// `direction`, a missing or a doubled anchor, a `direction` on another kind and a value that is not a
// string are all refused with `launch.bad_place`. So a later build can add `ratio`, `left`, `up` or
// an anchor of another kind, and an older build refuses that body instead of reading it as something
// it did not say (a tab where a split was asked for).
//
// EVERY LATER ADDITION INSIDE `place` RAISES {@link LAUNCH_PLACE_VERSION}. A crew member announces the
// number it reads (`launchPlace` in its `hello`, CREW_PROTOCOL.md), and the lead refuses a body that
// needs a higher number before it dials ({@link placeVersionNeeded}). An addition that does not raise it
// would reach an older member, which would refuse it with a 400 at best.
//
// Pure: no I/O, no clock. Everything after this file sees only the `Placement` union.

import type { JsonObject, JsonValue } from "./json.ts";

/** The placement grammar this build reads. Raised by every addition inside `place`. */
export const LAUNCH_PLACE_VERSION = 1;

/** The sides a pane may be split on, in build 1. A later side gets its own entry and raises the version. */
export const SPLIT_DIRECTIONS = ["right", "down"] as const;
export type SplitDirection = (typeof SPLIT_DIRECTIONS)[number];

/** The wire's `place` object, as a client sends it. */
export type LaunchPlace =
  | { readonly kind: "space" }
  | { readonly kind: "tab"; readonly anchorPaneId: string }
  | { readonly kind: "tab"; readonly spaceId: string }
  | { readonly kind: "pane"; readonly anchorPaneId: string; readonly direction: SplitDirection };

/**
 * Where a start lands, after the parser. `legacy` marks a tab that came from the frozen `paneId`
 * field, so a caller can tell the phone's request from a program's `place` where it has to (an old
 * crew member reads only the first).
 */
export type Placement =
  | { readonly kind: "space" }
  | { readonly kind: "tab"; readonly anchor: { readonly paneId: string }; readonly legacy: boolean }
  | { readonly kind: "tab"; readonly anchor: { readonly spaceId: string }; readonly legacy: false }
  | { readonly kind: "pane"; readonly anchorPaneId: string; readonly direction: SplitDirection };

/**
 * Why a `place` was refused. A token, never a sentence: it rides in `detail.problem` of
 * `launch.bad_place`, and a client may branch on it.
 */
export type PlaceProblem =
  | "not_object"
  | "unknown_key"
  | "unknown_kind"
  | "unknown_direction"
  | "no_anchor"
  | "two_anchors"
  | "direction_not_allowed"
  | "anchor_not_allowed"
  | "not_string"
  | "blank"
  | "with_pane_id";

export type PlacementParse =
  | { readonly ok: true; readonly placement: Placement; readonly fromPlace: boolean }
  | { readonly ok: false; readonly problem: PlaceProblem };

/** The keys each kind may carry. Anything else inside `place` is `unknown_key`. */
const KEYS_OF = {
  space: ["kind"],
  tab: ["kind", "anchorPaneId", "spaceId"],
  pane: ["kind", "anchorPaneId", "direction"],
} as const satisfies Record<LaunchPlace["kind"], readonly string[]>;

function allowedKey(kind: LaunchPlace["kind"], key: string): boolean {
  return KEYS_OF[kind].some((allowed) => allowed === key);
}

/** Every key any kind may carry: a key outside it is unknown whatever the kind. */
const ALL_KEYS: ReadonlySet<string> = new Set(Object.values(KEYS_OF).flat());

function refuse(problem: PlaceProblem): PlacementParse {
  return { ok: false, problem };
}

function isKind(value: string): value is LaunchPlace["kind"] {
  return value === "space" || value === "tab" || value === "pane";
}

function isDirection(value: string): value is SplitDirection {
  return SPLIT_DIRECTIONS.some((direction) => direction === value);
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
 * exactly as the route read it before this file existed. That field is frozen, so its reading is too.
 */
export function parsePlacement(fields: JsonObject): PlacementParse {
  const place = fields.place;
  if (place === undefined) {
    const paneId = typeof fields.paneId === "string" ? fields.paneId.trim() : "";
    if (paneId === "") return { ok: true, placement: { kind: "space" }, fromPlace: false };
    return { ok: true, placement: { kind: "tab", anchor: { paneId }, legacy: true }, fromPlace: false };
  }
  if (fields.paneId !== undefined) return refuse("with_pane_id");
  if (!isObject(place)) return refuse("not_object");
  for (const key of Object.keys(place)) {
    if (!ALL_KEYS.has(key)) return refuse("unknown_key");
  }
  const kind = place.kind;
  if (typeof kind !== "string") return kind === undefined ? refuse("unknown_kind") : refuse("not_string");
  if (!isKind(kind)) return refuse("unknown_kind");
  for (const key of Object.keys(place)) {
    if (allowedKey(kind, key)) continue;
    return refuse(key === "direction" ? "direction_not_allowed" : key === "anchorPaneId" || key === "spaceId" ? "anchor_not_allowed" : "unknown_key");
  }
  for (const key of Object.keys(place)) {
    const value = place[key];
    if (typeof value !== "string") return refuse("not_string");
    if (value.trim() === "") return refuse("blank");
  }
  if (kind === "space") return { ok: true, placement: { kind: "space" }, fromPlace: true };
  const anchorPaneId = typeof place.anchorPaneId === "string" ? place.anchorPaneId.trim() : undefined;
  if (kind === "tab") {
    const spaceId = typeof place.spaceId === "string" ? place.spaceId.trim() : undefined;
    if (anchorPaneId !== undefined && spaceId !== undefined) return refuse("two_anchors");
    if (anchorPaneId !== undefined) return { ok: true, placement: { kind: "tab", anchor: { paneId: anchorPaneId }, legacy: false }, fromPlace: true };
    if (spaceId !== undefined) return { ok: true, placement: { kind: "tab", anchor: { spaceId }, legacy: false }, fromPlace: true };
    return refuse("no_anchor");
  }
  if (anchorPaneId === undefined) return refuse("no_anchor");
  const direction = typeof place.direction === "string" ? place.direction : undefined;
  if (direction === undefined || !isDirection(direction)) return refuse("unknown_direction");
  return { ok: true, placement: { kind: "pane", anchorPaneId, direction }, fromPlace: true };
}

/**
 * The `launchPlace` a member must announce to read this body: 0 when the body has no `place` (every
 * member reads the legacy fields), else the version of the grammar the `place` uses. Build 1 has one
 * version, so every `place` needs 1. A later addition maps its own shape to its own number here.
 */
export function placeVersionNeeded(fields: JsonObject): number {
  return fields.place === undefined ? 0 : LAUNCH_PLACE_VERSION;
}

/** The pane a placement is anchored on, when it has one. */
export function anchorPaneOf(placement: Placement): string | undefined {
  if (placement.kind === "pane") return placement.anchorPaneId;
  if (placement.kind === "tab" && "paneId" in placement.anchor) return placement.anchor.paneId;
  return undefined;
}
