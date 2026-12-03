import type { OfficialTricksReply, WireOfficialTrick, WireTrickInfo } from "./schema";

// THE ORDER OF SETTINGS → TRICKS (2026-11-12). One list, each trick once, in an order that never depends on a
// trick's state, so adding, removing, switching on or off, or a rights change alters a row, never its place.
//
// The order of the tricks is the bridge's (`order` of `GET /api/tricks`, bridge/tricks/order.ts), so every client
// draws one order: the official tricks in the order of the list this release carries (Morph first), then every
// other trick, the community's, by name. This file draws it and computes none of it. What stays the phone's:
//
//   1. the official section is the list's: an entry that is not added yet holds its place with Add, and the
//      added trick takes the same place, under the same key, once it is installed;
//   2. then every other trick, in the bridge's order.
//
// An entry another trick holds (`taken`: the person's own folder of that id, an unlisted ref, edited files) is
// not an official row: that trick is a community row and carries the entry, so its row can say why. A trick the
// bridge's order does not name follows the named ones, in the order the list came.
//
// A reply with no `order` at all (an older bridge, a playground or a stubbed reply) draws every trick by name, the
// rule this list had before the bridge set the order: {@link compareByName}. The bridge's rule is the source; this
// is only the fallback for such a reply.

/** Where a row's trick comes from, for its label. Undefined while the phone does not know (no official list). */
export type TrickOrigin = "official" | "community";

/** One row of the list: an installed trick, or an official entry that is not added yet. */
export type TrickListRow =
  | { kind: "trick"; key: string; trick: WireTrickInfo; origin: TrickOrigin | undefined; entry: WireOfficialTrick | undefined }
  | { kind: "official"; key: string; entry: WireOfficialTrick };

/** The official entries the order may read: none from a list that is not this machine's (a crew member's). */
function officialOf(list: OfficialTricksReply | null): readonly WireOfficialTrick[] | null {
  if (list === null || list.runsOn !== undefined || list.gate !== undefined) return null;
  return list.tricks;
}

/**
 * The fallback order for a reply with no `order`: by a locale-blind lower-case name, then id, then host, each by
 * code unit. The bridge's order (bridge/tricks/order.ts) uses the same compare for its community tricks.
 */
export function compareByName(a: Pick<WireTrickInfo, "name" | "id" | "host">, b: Pick<WireTrickInfo, "name" | "id" | "host">): number {
  const byName = codeUnitCompare(textOf(a, "name").toLowerCase(), textOf(b, "name").toLowerCase());
  if (byName !== 0) return byName;
  const byId = codeUnitCompare(textOf(a, "id"), textOf(b, "id"));
  if (byId !== 0) return byId;
  return codeUnitCompare(textOf(a, "host"), textOf(b, "host"));
}

/**
 * One field as text for the order, or "" when it cannot be read. A row that cannot be drawn keeps its switch
 * behind its own boundary (TrickBoundary); the order must not throw for it and take every other row down.
 */
function textOf(trick: Pick<WireTrickInfo, "name" | "id" | "host">, key: "name" | "id" | "host"): string {
  try {
    return String(trick[key]);
  } catch {
    return "";
  }
}

function codeUnitCompare(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

/**
 * The tricks in the bridge's order: the ones `order` names first, in its order, then the rest as they came. With
 * no `order` (a reply that carries none), every trick by {@link compareByName}.
 */
export function inServiceOrder(tricks: readonly WireTrickInfo[], order: readonly string[] | undefined): WireTrickInfo[] {
  if (order === undefined) return tricks.toSorted(compareByName);
  const rank = new Map<string, number>();
  for (const id of order) if (!rank.has(id)) rank.set(id, rank.size);
  const at = (trick: WireTrickInfo): number => rank.get(trick.id) ?? rank.size;
  // A stable sort: tricks the order does not name keep the order they came in, after the named ones.
  return tricks.toSorted((a, b) => at(a) - at(b));
}

/**
 * The rows of Settings → Tricks, in order. `order` is the bridge's order of the tricks (the reply's `order`), or
 * undefined for a reply with none (then by name). It is required, so no caller forgets to pass the reply's order. `list` is the official list as read, or null while it is unknown
 * (not read, a failed read, a machine that runs none): then every trick is a row in that order, with no label.
 */
export function trickListRows(tricks: readonly WireTrickInfo[], list: OfficialTricksReply | null, order: readonly string[] | undefined): TrickListRow[] {
  const ranked = inServiceOrder(tricks, order);
  const official = officialOf(list);
  if (official === null) return ranked.map((trick) => ({ kind: "trick", key: `c:${trick.host}/${trick.id}`, trick, origin: undefined, entry: undefined }));
  const rows: TrickListRow[] = [];
  const placed = new Set<WireTrickInfo>();
  const seen = new Set<string>();
  for (const entry of official) {
    if (seen.has(entry.id) || entry.state === "taken") continue;
    seen.add(entry.id);
    const trick = ranked.find((candidate) => candidate.id === entry.id && !placed.has(candidate));
    if (trick === undefined) {
      rows.push({ kind: "official", key: `o:${entry.id}`, entry });
      continue;
    }
    placed.add(trick);
    rows.push({ kind: "trick", key: `o:${entry.id}`, trick, origin: "official", entry });
  }
  const taken = new Map(official.filter((entry) => entry.state === "taken").map((entry) => [entry.id, entry]));
  for (const trick of ranked) if (!placed.has(trick)) rows.push({ kind: "trick", key: `c:${trick.host}/${trick.id}`, trick, origin: "community", entry: taken.get(trick.id) });
  return rows;
}
