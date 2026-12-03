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
// bridge's order does not name (an older bridge sends none) follows the named ones, in the order the list came.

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

/** The tricks in the bridge's order: the ones `order` names first, in its order, then the rest as they came. */
export function inServiceOrder(tricks: readonly WireTrickInfo[], order: readonly string[] | undefined): WireTrickInfo[] {
  const rank = new Map<string, number>();
  for (const id of order ?? []) if (!rank.has(id)) rank.set(id, rank.size);
  const at = (trick: WireTrickInfo): number => rank.get(trick.id) ?? rank.size;
  // A stable sort: tricks the order does not name keep the order they came in, after the named ones.
  return tricks.toSorted((a, b) => at(a) - at(b));
}

/**
 * The rows of Settings → Tricks, in order. `order` is the bridge's order of the tricks (the reply's `order`). `list`
 * is the official list as read, or null while it is unknown (not read, a failed read, a machine that runs none):
 * then every trick is a row in the bridge's order, with no label.
 */
export function trickListRows(tricks: readonly WireTrickInfo[], list: OfficialTricksReply | null, order?: readonly string[]): TrickListRow[] {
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
