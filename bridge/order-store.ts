// THE ORDER OF THE ROWS: ONE ORDER, KEPT IN THE BRIDGE (ADR 0202, pull request 708).
//
// A person may move a group, a space, a tab or a pane to another place in its list. Every client draws
// the rows in the order the bridge answers them, so the phone, the desk, collie-tui and a token client
// all see one order. Where the multiplexer can move the thing itself (Herdr spaces and tabs, tmux tabs:
// the adapter's optional `moveSpace` and `moveTab`), a move is a real move there and this store keeps
// nothing for that list. Everywhere else, this store keeps Collie's own list:
//
//   - groups: the names of the sessions this bridge fronts (`sessions[]` of the snapshot);
//   - spaces, per session: the space ids;
//   - tabs, per session and space: the tab ids;
//   - panes, per session and tab: the pane ids. A pane never moves in the multiplexer: a swap there
//     changes the split layout on the desk, and that is not a list order.
//
// THE RULES OF A LIST (ported from pull request 708's device store, with its author's tests):
//   - a row with no place follows the placed rows, in the order the multiplexer gave;
//   - a group or a space that is absent keeps its place: on the next move it is put back right after the
//     key it followed, so a durable agent that is down, or a session that passes through a listing
//     without being there, comes back where it was;
//   - a tab or a pane that is gone is dropped from its list on the next move;
//   - each list holds at most {@link ORDER_LIST_MAX} keys (absent keys go first), each key at most
//     {@link ORDER_KEY_MAX} characters, and a broken file reads as no order at all. It never throws.
//
// `order` is one top-level number in `/api/config` (X1 of the 1.32 set), as `launchPlace` is: `1` means
// this host serves `POST /api/order` and answers its rows in this order. On a crew the number is per
// host: a member announces its own in `hello`, and the lead publishes the lower of its own and the
// member's ({@link memberOrder}). Machines of a crew are not movable: the lead stays first.

import { mkdir, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { MuxPane, MuxSnapshot, MuxSpace, MuxTab } from "./mux/types.ts";
import type { JsonValue } from "./json.ts";
import { asJsonObject, asJsonString } from "../web/src/lib/json.ts";

/** The version of the order route and of the order of the answers this build serves. */
export const ORDER_VERSION = 1;

/** The `hello` field that carries it (bridge/crew/router.ts, bridge/crew/peer-client.ts). */
export const CREW_ORDER_FIELD = "order";

/** A member's `order` as the lead publishes it: the lower of the member's and the lead's own, or none. */
export function memberOrder(announced: number | null): number | undefined {
  return announced === null ? undefined : Math.min(announced, ORDER_VERSION);
}

/** The levels a move names. The machine is not one: the lead stays first, then the members. */
export const ORDER_LEVELS = ["group", "space", "tab", "pane"] as const;
export type OrderLevel = (typeof ORDER_LEVELS)[number];

/** The most keys one list keeps. */
export const ORDER_LIST_MAX = 64;
/** The most lists one map (tabs per space, panes per tab) keeps, and the most sessions the file keeps. */
export const ORDER_MAP_MAX = 256;
/** The longest key kept. A longer id is never stored, and its row simply has no place. */
export const ORDER_KEY_MAX = 256;

/** Collie's own lists for one session. Every list is optional: absent means "the multiplexer's order". */
export interface SessionOrder {
  readonly spaces?: readonly string[];
  readonly tabs?: OrderLists;
  readonly panes?: OrderLists;
}

/** One level's lists, keyed by their parent's id (tabs by space, panes by tab). */
export type OrderLists = Readonly<Record<string, readonly string[]>>;

/** One level's lists while they are changed. */
type ListDraft = Record<string, readonly string[]>;

/** A session's lists while they are built or changed. */
type SessionOrderDraft = { -readonly [K in keyof SessionOrder]: SessionOrder[K] };

/** The sessions of the file, keyed by session name. */
type SessionMap = Record<string, SessionOrder>;

/** The file, `<stateDir>/order.json`. */
export interface OrderFile {
  readonly v: 1;
  readonly groups?: readonly string[];
  readonly sessions: Readonly<SessionMap>;
}

const EMPTY_FILE: OrderFile = { v: 1, sessions: {} };

/** Whether a key may be stored: a non-empty string no longer than {@link ORDER_KEY_MAX}. */
function storable(key: string): boolean {
  return key.length > 0 && key.length <= ORDER_KEY_MAX;
}

/** A stored list, read so it never throws: strings only, no repeats, capped. */
function keysOf(value: JsonValue | undefined): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const keys = [...new Set(value.map(asJsonString).filter((key): key is string => key !== undefined && storable(key)))];
  return keys.length === 0 ? undefined : keys.slice(0, ORDER_LIST_MAX);
}

/** A map of lists, read so it never throws. */
function listsOf(value: JsonValue | undefined): Record<string, string[]> | undefined {
  const object = asJsonObject(value);
  if (object === undefined) return undefined;
  const out: Record<string, string[]> = {};
  let count = 0;
  for (const [parent, list] of Object.entries(object)) {
    if (count >= ORDER_MAP_MAX) break;
    const keys = keysOf(list);
    if (keys === undefined || !storable(parent)) continue;
    out[parent] = keys;
    count++;
  }
  return count === 0 ? undefined : out;
}

/** The file as read off disk, or no order at all for anything that is not one. Never throws. */
export function coerceOrderFile(value: JsonValue | undefined): OrderFile {
  const object = asJsonObject(value);
  if (object === undefined || object.v !== 1) return EMPTY_FILE;
  const sessions: Record<string, SessionOrder> = {};
  let count = 0;
  for (const [name, raw] of Object.entries(asJsonObject(object.sessions) ?? {})) {
    if (count >= ORDER_MAP_MAX) break;
    const fields = asJsonObject(raw);
    if (fields === undefined || !storable(name)) continue;
    const order: SessionOrderDraft = {};
    const spaces = keysOf(fields.spaces);
    const tabs = listsOf(fields.tabs);
    const panes = listsOf(fields.panes);
    if (spaces !== undefined) order.spaces = spaces;
    if (tabs !== undefined) order.tabs = tabs;
    if (panes !== undefined) order.panes = panes;
    sessions[name] = order;
    count++;
  }
  const groups = keysOf(object.groups);
  return groups === undefined ? { v: 1, sessions } : { v: 1, groups, sessions };
}

/**
 * The rows in the stored order: placed rows first, in the stored order; rows with no place after them, in
 * the order given. A stored key with no row takes no place. Returns a new array of the same rows.
 */
export function orderRows<T>(rows: readonly T[], keyOf: (row: T) => string, stored: readonly string[] | undefined): T[] {
  if (stored === undefined || stored.length === 0) return [...rows];
  const places = new Map(stored.map((key, place) => [key, place]));
  const placeOf = (row: T): number => places.get(keyOf(row)) ?? places.size;
  return rows.toSorted((a, b) => placeOf(a) - placeOf(b));
}

/**
 * The visible keys with `id` put in front of `before` (or at the end for `null`). The caller has checked
 * that both are in `visible` and differ.
 */
export function movedKeys(visible: readonly string[], id: string, before: string | null): string[] {
  const rest = visible.filter((key) => key !== id);
  const at = before === null ? rest.length : rest.indexOf(before);
  return rest.toSpliced(at < 0 ? rest.length : at, 0, id);
}

/**
 * The list to store after a move: the new visible order and, when `keepAbsent`, every stored key that is
 * not visible put back right after the key it followed (first when it followed none). Capped at
 * {@link ORDER_LIST_MAX}: absent keys go first, then the tail.
 */
export function listToStore(next: readonly string[], stored: readonly string[] | undefined, keepAbsent: boolean): string[] {
  const order = next.filter(storable);
  if (keepAbsent && stored !== undefined) {
    const shown = new Set(next);
    stored.forEach((key, place) => {
      if (shown.has(key)) return;
      const after = place === 0 ? -1 : order.indexOf(stored[place - 1] ?? "");
      order.splice(after + 1, 0, key);
    });
    const live = new Set(next);
    while (order.length > ORDER_LIST_MAX) {
      const absent = order.findIndex((key) => !live.has(key));
      if (absent < 0) break;
      order.splice(absent, 1);
    }
  }
  return order.slice(0, ORDER_LIST_MAX);
}

/** Group rows by a key, keeping the order in which each key first appears and the order inside each group. */
function groupedBy<T>(rows: readonly T[], keyOf: (row: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const key = keyOf(row);
    const list = groups.get(key);
    if (list === undefined) groups.set(key, [row]);
    else list.push(row);
  }
  return groups;
}

/** Whether two arrays hold the same items in the same order. */
function sameOrder<T>(a: readonly T[], b: readonly T[]): boolean {
  return a.length === b.length && a.every((item, i) => item === b[i]);
}

/**
 * THE ONE PLACE COLLIE'S OWN ORDER IS APPLIED: the multiplexer's snapshot, with its spaces, the tabs of each
 * space and the panes of each tab in the stored order. Run once per poll, right after `mux.snapshot()` and
 * before the state engine's place order (`byPlace`), so everything after it (the snapshot, the crew wire,
 * the token API, the events) sees one order.
 *
 * A space that moves is renumbered: `number` on every space and `spaceNumber` on every pane become the
 * 1-based position after the order, which is what they already are on every adapter. So a client that sorts
 * by `workspaceNumber` (a 1.31 web app, collie-tui) draws the new order with no change. A tab keeps its
 * `number` (Herdr keeps a tab's number after a move too); its place is its index in `tabs`. A pane's place
 * is its index in `panes`, which the engine turns into `tabPosition`. Pure: no I/O, no clock.
 */
export function applyOrder(snapshot: MuxSnapshot, order: SessionOrder | undefined): MuxSnapshot {
  if (order === undefined) return snapshot;
  let { spaces, tabs, panes } = snapshot;
  if (order.spaces !== undefined) {
    const sorted = orderRows(spaces, (s) => s.spaceId, order.spaces);
    if (!sameOrder(sorted, spaces)) {
      const renumbered: MuxSpace[] = [];
      for (const [i, s] of sorted.entries()) renumbered.push(s.number === i + 1 ? s : Object.assign({}, s, { number: i + 1 }));
      const numberOf = new Map(renumbered.map((s) => [s.spaceId, s.number]));
      spaces = renumbered;
      const renumberedPanes: MuxPane[] = [];
      for (const p of panes) {
        const number = numberOf.get(p.spaceId);
        renumberedPanes.push(number === undefined || number === p.spaceNumber ? p : Object.assign({}, p, { spaceNumber: number }));
      }
      panes = renumberedPanes;
    }
  }
  const tabLists = order.tabs;
  if (tabLists !== undefined) {
    const next: MuxTab[] = [];
    for (const [spaceId, list] of groupedBy(tabs, (t) => t.spaceId)) next.push(...orderRows(list, (t) => t.tabId, tabLists[spaceId]));
    if (!sameOrder(next, tabs)) tabs = next;
  }
  const paneLists = order.panes;
  if (paneLists !== undefined) {
    const next: MuxPane[] = [];
    for (const [tabId, list] of groupedBy(panes, (p) => p.tabId)) next.push(...orderRows(list, (p) => p.paneId, paneLists[tabId]));
    if (!sameOrder(next, panes)) panes = next;
  }
  return spaces === snapshot.spaces && tabs === snapshot.tabs && panes === snapshot.panes ? snapshot : { panes, spaces, tabs };
}

/** Where the store reads and writes. A test passes its own. */
export interface OrderIo {
  read(): Promise<JsonValue | undefined>;
  write(text: string): Promise<void>;
}

/** The store's file in a state dir: read so it never throws, written atomically (a temporary file and a rename). */
export function orderFileIo(stateDir: string): OrderIo {
  const file = join(stateDir, "order.json");
  return {
    async read() {
      try {
        // SAFETY: `Bun.file().json()` output IS a JsonValue by construction; coerceOrderFile checks every field.
        return (await Bun.file(file).json()) as JsonValue;
      } catch {
        return undefined;
      }
    },
    async write(text) {
      await mkdir(stateDir, { recursive: true, mode: 0o700 });
      const tmp = `${file}.tmp`;
      await writeFile(tmp, text, { mode: 0o600 });
      await rename(tmp, file);
    },
  };
}

/** One list a move writes: which level, and for a tab or a pane, the parent the list belongs to. */
export type OrderTarget =
  | { readonly level: "group" }
  | { readonly level: "space"; readonly session: string }
  | { readonly level: "tab"; readonly session: string; readonly spaceId: string }
  | { readonly level: "pane"; readonly session: string; readonly tabId: string };

/**
 * Collie's own order lists, one file per instance. Read once at start; every write replaces the file.
 * Reads answer from memory, so the state engine may ask on every poll.
 */
export class OrderStore {
  private file: OrderFile = EMPTY_FILE;
  private writing: Promise<void> = Promise.resolve();

  constructor(private readonly io: OrderIo) {}

  async load(): Promise<void> {
    this.file = coerceOrderFile(await this.io.read());
  }

  /** The stored group names, or undefined for none. */
  groups(): readonly string[] | undefined {
    return this.file.groups;
  }

  /** The stored lists of one session, or undefined for none. */
  session(name: string): SessionOrder | undefined {
    return this.file.sessions[name];
  }

  /** The stored list a target names, or undefined. */
  list(target: OrderTarget): readonly string[] | undefined {
    if (target.level === "group") return this.file.groups;
    const session = this.file.sessions[target.session];
    if (target.level === "space") return session?.spaces;
    if (target.level === "tab") return session?.tabs?.[target.spaceId];
    return session?.panes?.[target.tabId];
  }

  /**
   * Store the list a move left (`next`, the visible keys in their new order), with the rules of the level:
   * a group or a space keeps its absent keys, a tab or a pane does not. `null` drops the list, which is what
   * a move the multiplexer made does, so its own order shows. Resolves when the file is written; a write
   * that fails keeps the order in memory and says so in the log.
   */
  async set(target: OrderTarget, next: readonly string[] | null): Promise<void> {
    const keep = target.level === "group" || target.level === "space";
    const list = next === null ? undefined : listToStore(next, this.list(target), keep);
    this.file = withList(this.file, target, list);
    const text = `${JSON.stringify(this.file)}\n`;
    const write = this.writing.then(() => this.save(text));
    this.writing = write;
    await write;
  }

  /** One write of the whole file; a failure is a log line, and the order stays in memory. */
  private async save(text: string): Promise<void> {
    try {
      await this.io.write(text);
    } catch (err) {
      console.warn(`[order] could not save the order: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
}

/** A copy of a map of lists with one list set or dropped, capped at {@link ORDER_MAP_MAX} lists. */
function withEntry(lists: OrderLists | undefined, key: string, list: readonly string[] | undefined): OrderLists | undefined {
  const next: ListDraft = Object.assign({}, lists);
  delete next[key];
  if (list !== undefined && list.length > 0) next[key] = list;
  const keys = Object.keys(next);
  // The oldest lists go first: an object keeps its insertion order, and a list just set is the newest.
  for (const old of keys.slice(0, Math.max(0, keys.length - ORDER_MAP_MAX))) delete next[old];
  return Object.keys(next).length === 0 ? undefined : next;
}

/** A session's lists with one level's list set or dropped. */
function sessionWith(order: SessionOrder | undefined, target: Exclude<OrderTarget, { level: "group" }>, list: readonly string[] | undefined): SessionOrder | undefined {
  const next: SessionOrderDraft = Object.assign({}, order);
  if (target.level === "space") {
    delete next.spaces;
    if (list !== undefined && list.length > 0) next.spaces = list;
  }
  if (target.level === "tab") {
    const tabs = withEntry(order?.tabs, target.spaceId, list);
    delete next.tabs;
    if (tabs !== undefined) next.tabs = tabs;
  }
  if (target.level === "pane") {
    const panes = withEntry(order?.panes, target.tabId, list);
    delete next.panes;
    if (panes !== undefined) next.panes = panes;
  }
  return Object.keys(next).length === 0 ? undefined : next;
}

/** The file with one list set or dropped. */
function withList(file: OrderFile, target: OrderTarget, list: readonly string[] | undefined): OrderFile {
  if (target.level === "group") {
    return list === undefined || list.length === 0 ? { v: 1, sessions: file.sessions } : { v: 1, groups: list, sessions: file.sessions };
  }
  const sessions: SessionMap = Object.assign({}, file.sessions);
  const order = sessionWith(sessions[target.session], target, list);
  delete sessions[target.session];
  if (order !== undefined) sessions[target.session] = order;
  const names = Object.keys(sessions);
  for (const old of names.slice(0, Math.max(0, names.length - ORDER_MAP_MAX))) delete sessions[old];
  return { ...file, sessions };
}
