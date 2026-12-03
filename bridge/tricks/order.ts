// THE ORDER OF TRICKS: one list of trick ids, computed here, that every client draws.
//
//   1. the official tricks, in the order of the official list this release carries: a trick counts as
//      official when its folder is a listed version of the entry of its id ({@link isOfficialFolder}), the
//      rule `officialStanding` (official.ts) reads from the disk, here read from what the last scan found;
//   2. then every other trick, by name and then by id and then by host. The compare is by code unit after a
//      locale-blind lower case, so the order is the same on every client in every language.
//
// The order never depends on a trick's state: adding, removing, switching on or off, or a rights change
// alters a row, never its place. An official entry that is not added yet is not a trick and is not in the
// order; a client that offers to add it places that row itself.

import type { WireTrickInfo } from "../../web/src/lib/tricks/schema.ts";
import type { FoundTrick } from "./discover.ts";
import { isListedOrigin, listedVersion, type OfficialEntry } from "./official.ts";
import { shownName } from "./read.ts";

/** What the order reads of a trick. */
export type OrderedTrick = Pick<WireTrickInfo, "id" | "name" | "host">;

function codeUnitCompare(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

/**
 * The community order: by a locale-blind lower-case name, then id, then host, each by code unit. The name is the
 * one every client shows (read.ts `shownName`: cleaned, or the id), so a hidden character never moves a row.
 */
export function compareByName(a: OrderedTrick, b: OrderedTrick): number {
  const byName = codeUnitCompare(shownName(a.name, a.id).toLowerCase(), shownName(b.name, b.id).toLowerCase());
  if (byName !== 0) return byName;
  const byId = codeUnitCompare(a.id, b.id);
  if (byId !== 0) return byId;
  return codeUnitCompare(a.host, b.host);
}

/**
 * The order of trick ids: the tricks whose id is in `official` first, in that list's order, then every other
 * trick by {@link compareByName}. Each id once; an id of `official` with no trick is left out.
 */
export function trickOrder(tricks: readonly OrderedTrick[], official: readonly string[]): string[] {
  const placed = new Set<OrderedTrick>();
  const out: string[] = [];
  for (const id of official) {
    const trick = tricks.find((candidate) => candidate.id === id && !placed.has(candidate));
    if (trick === undefined) continue;
    placed.add(trick);
    out.push(trick.id);
  }
  const rest = tricks.filter((trick) => !placed.has(trick)).toSorted(compareByName);
  for (const trick of rest) out.push(trick.id);
  return out;
}

/**
 * Whether a trick folder, as the scan found it, is a version of the official list's entry of its id: its
 * origin record is one of the list's (the entry's repository and folder, a listed commit) and its code hashes
 * to that version's hash. Anything else (a folder made by hand, an unlisted ref, edited files) is the
 * person's own, and a community trick in the order.
 */
export function isOfficialFolder(entry: OfficialEntry, found: Pick<FoundTrick, "origin" | "codeHash">): boolean {
  const origin = found.origin;
  if (origin === undefined || !isListedOrigin(entry, origin)) return false;
  const version = listedVersion(entry, origin.commit);
  return version !== undefined && found.codeHash !== undefined && found.codeHash === version.hash;
}

/** The ids of the official list, in its order, whose folder here is one of its versions ({@link isOfficialFolder}). */
export function officialIds(entries: readonly OfficialEntry[], foundOf: (id: string) => Pick<FoundTrick, "origin" | "codeHash"> | undefined): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const entry of entries) {
    if (seen.has(entry.id)) continue;
    seen.add(entry.id);
    const found = foundOf(entry.id);
    if (found !== undefined && isOfficialFolder(entry, found)) out.push(entry.id);
  }
  return out;
}
