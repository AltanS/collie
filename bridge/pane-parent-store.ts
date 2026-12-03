// A PERSON'S CHOICE OF A PANE'S PARENT, KEPT BY THE BRIDGE (ADR 0205).
//
// A person may put a session under another one by hand, and take it out again. The choice is a fact of the
// machine the pane is on, so the bridge of that machine keeps it, in its own state folder, in this file. It
// works on every multiplexer: nothing is written to a multiplexer and no pane tag is set. The state engine
// puts the entry on the pane's raw claim (`RelationClaim.person`) on every poll, and the one resolver
// (bridge/pane-relation.ts) judges it below the multiplexer's record and above a program's tag.
//
// ONE ENTRY PER CHILD PANE, keyed as the order store keys a pane: the session, then the pane id. The value is
//   - `{ "parent": "<pane id>" }`: under that pane of the same machine and session (the resolver also asks
//     for the same space), or
//   - `{ "root": true }`: a root whatever a tag says.
// No entry: the claims decide, as before ADR 0205.
//
// THE RULES OF THE FILE (the order store's, bridge/order-store.ts):
//   - `<stateDir>/pane-parents.json`, written atomically (a temporary file and a rename), mode 0600, in a
//     folder of mode 0700;
//   - versioned (`v: 1`). A damaged file reads as no entry at all and never throws. A file of a NEWER form
//     (`v` above 1) also reads as no entry, and this build never writes over it: its choices stay in memory
//     and the log says so, so a roll back and a roll forward lose nothing;
//   - bounded: at most {@link PARENT_SESSION_MAX} sessions, {@link PARENT_ENTRY_MAX} entries per session,
//     each id at most {@link PARENT_KEY_MAX} characters. An entry past a bound is not read; a write keeps the
//     newest entries;
//   - a gone child is pruned by {@link PaneParentStore.sweep}, which the state engine calls after a poll the
//     multiplexer answered (never at a start before it answered once, so a restart drops nothing). An entry
//     whose PARENT is gone stays and joins nothing; it goes when its child goes.

import { mkdir, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { JsonValue } from "./json.ts";
import type { PersonClaim } from "./types.ts";
import { asJsonNumber, asJsonObject, asJsonString } from "../web/src/lib/json.ts";

/** The most sessions the file keeps. */
export const PARENT_SESSION_MAX = 256;
/** The most entries one session keeps. */
export const PARENT_ENTRY_MAX = 512;
/** The longest session name or pane id kept. A longer one is never stored. */
export const PARENT_KEY_MAX = 256;

/** One session's entries, keyed by the child's pane id. */
export type SessionParents = ReadonlyMap<string, PersonClaim>;

/** The file, `<stateDir>/pane-parents.json`. */
interface ParentFile {
  readonly v: 1;
  readonly sessions: Readonly<Record<string, Readonly<Record<string, PersonClaim>>>>;
}

/** Whether a key may be stored: a non-empty string no longer than {@link PARENT_KEY_MAX}. */
function storable(key: string): boolean {
  return key.length > 0 && key.length <= PARENT_KEY_MAX;
}

/** One stored value, read so it never throws: exactly a parent id or `root: true`. */
function entryOf(value: JsonValue | undefined): PersonClaim | undefined {
  const record = asJsonObject(value);
  if (record === undefined) return undefined;
  if (record.root === true && record.parent === undefined) return { root: true };
  const parent = asJsonString(record.parent);
  return parent !== undefined && storable(parent) && record.root === undefined ? { parent } : undefined;
}

/** What a read off disk found: the entries, and whether the file is of a newer form this build must not write. */
export interface ReadParents {
  readonly sessions: Map<string, Map<string, PersonClaim>>;
  readonly newer: boolean;
}

/** The file as read off disk; no entry at all for anything that is not one. Never throws. */
export function coerceParentFile(value: JsonValue | undefined): ReadParents {
  const empty = { sessions: new Map<string, Map<string, PersonClaim>>(), newer: false };
  const object = asJsonObject(value);
  if (object === undefined) return empty;
  if (object.v !== 1) {
    const version = asJsonNumber(object.v);
    return { ...empty, newer: version !== undefined && Number.isFinite(version) && version > 1 };
  }
  const sessions = new Map<string, Map<string, PersonClaim>>();
  for (const [name, raw] of Object.entries(asJsonObject(object.sessions) ?? {})) {
    if (sessions.size >= PARENT_SESSION_MAX) break;
    const fields = asJsonObject(raw);
    if (fields === undefined || !storable(name)) continue;
    const entries = new Map<string, PersonClaim>();
    for (const [child, stored] of Object.entries(fields)) {
      if (entries.size >= PARENT_ENTRY_MAX) break;
      const entry = entryOf(stored);
      if (entry === undefined || !storable(child)) continue;
      if ("parent" in entry && entry.parent === child) continue;
      entries.set(child, entry);
    }
    if (entries.size > 0) sessions.set(name, entries);
  }
  return { sessions, newer: false };
}

/** Where the store reads and writes. A test passes its own. */
export interface ParentIo {
  read(): Promise<JsonValue | undefined>;
  write(text: string): Promise<void>;
}

/** The store's file in a state dir: read so it never throws, written atomically with mode 0600. */
export function parentFileIo(stateDir: string): ParentIo {
  const file = join(stateDir, "pane-parents.json");
  return {
    async read() {
      try {
        // SAFETY: `Bun.file().json()` output IS a JsonValue by construction; coerceParentFile checks every field.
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

/** Whether two entries say the same. */
export function sameEntry(a: PersonClaim | undefined, b: PersonClaim | undefined): boolean {
  if (a === undefined || b === undefined) return a === b;
  if ("root" in a) return "root" in b;
  return "parent" in b && a.parent === b.parent;
}

/**
 * The person's choices, one file per instance. Read once at start; every change replaces the file. Reads
 * answer from memory, so the state engine may ask on every poll, and a session's map stays the same object
 * until it changes.
 */
export class PaneParentStore {
  private sessions = new Map<string, Map<string, PersonClaim>>();
  private newer = false;
  private writing: Promise<void> = Promise.resolve();

  constructor(
    private readonly io: ParentIo,
    private readonly log: (line: string) => void = (line) => console.warn(line),
  ) {}

  async load(): Promise<void> {
    const read = coerceParentFile(await this.io.read());
    this.sessions = read.sessions;
    this.newer = read.newer;
    if (this.newer) this.log("[pane-parents] the file is of a newer Collie; this build reads no entry from it and never writes over it");
  }

  /** One session's entries, or undefined for none. The same object until that session changes. */
  session(name: string): SessionParents | undefined {
    return this.sessions.get(name);
  }

  /** The entry of one pane, or undefined. */
  get(session: string, paneId: string): PersonClaim | undefined {
    return this.sessions.get(session)?.get(paneId);
  }

  /**
   * Set (`entry`) or drop (`null`) one pane's entry. Resolves when the file is written; a write that fails keeps
   * the choice in memory and says so in the log. False when the key cannot be stored (too long), true otherwise.
   */
  async set(session: string, paneId: string, entry: PersonClaim | null): Promise<boolean> {
    if (!storable(session) || !storable(paneId) || (entry !== null && "parent" in entry && !storable(entry.parent))) return false;
    const old = this.sessions.get(session);
    const next = new Map(old);
    next.delete(paneId);
    if (entry !== null) next.set(paneId, entry);
    // The newest entries stay: a map keeps its insertion order, and the entry just set is the newest.
    for (const key of [...next.keys()].slice(0, Math.max(0, next.size - PARENT_ENTRY_MAX))) next.delete(key);
    this.replace(session, next);
    await this.save();
    return true;
  }

  /**
   * Drop every entry of `session` whose child is not in `live` (the pane ids of a poll the multiplexer
   * answered). Writes only when it dropped one. An entry whose parent is gone stays.
   */
  async sweep(session: string, live: ReadonlySet<string>): Promise<void> {
    const old = this.sessions.get(session);
    if (old === undefined) return;
    const gone = [...old.keys()].filter((child) => !live.has(child));
    if (gone.length === 0) return;
    const next = new Map(old);
    for (const child of gone) next.delete(child);
    this.replace(session, next);
    await this.save();
  }

  private replace(session: string, next: Map<string, PersonClaim>): void {
    this.sessions.delete(session);
    if (next.size > 0) this.sessions.set(session, next);
    for (const name of [...this.sessions.keys()].slice(0, Math.max(0, this.sessions.size - PARENT_SESSION_MAX))) this.sessions.delete(name);
  }

  /** The file as this build writes it. */
  private text(): string {
    const sessions: Record<string, Record<string, PersonClaim>> = {};
    for (const [name, entries] of this.sessions) sessions[name] = Object.fromEntries(entries);
    const file: ParentFile = { v: 1, sessions };
    return `${JSON.stringify(file)}\n`;
  }

  /** One write of the file's text; a failure is a log line, never a throw. */
  private async writeOnce(text: string): Promise<void> {
    try {
      await this.io.write(text);
    } catch (err) {
      this.log(`[pane-parents] could not save the choice: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /** One write of the whole file, one after the other; never over a newer form, and a failure is a log line. */
  private async save(): Promise<void> {
    if (this.newer) return;
    const text = this.text();
    const write = this.writing.then(() => this.writeOnce(text));
    this.writing = write;
    await write;
  }
}
