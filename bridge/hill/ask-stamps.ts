// The stamp of an ask (2026-11-24, "Keep, mark ended"; .adr/0180). When an agent posts an ask, the bridge
// notes which conversation posted it: the agent session id the pane's hook edges named (remind.ts, ONE
// AGENT SESSION), the pane it was posted from, and the process that named that session. An ask whose
// conversation's process exits stays open, marked ended, and comes back when the same conversation is
// resumed in that pane (ask-ended.ts decides). So the stamp must survive a bridge restart: it is kept here.
//
//   <stateDir>/asks/stamps.json
//   { "v": 1, "stamps": [ { "id": "ak_...", "agentSession": "...", "session": "...", "paneId": "...",
//                           "process": { "pid": 123, "startTime": 456 } | null } ] }
//
// NEVER SERVED. The agent session id is the harness's own conversation id: it never reaches the phone, a
// socket answer or a log line a person reads. That is why it lives in a file of its own beside the asks
// file and not on the stored record, which every route serves. The folder is 0700 and the file 0600,
// written whole to a temp file and renamed. A file that does not read starts empty: every ask then reads
// as unstamped, which is the old rule (the sweep closes it when its session is gone), the safe side.
//
// A memory-only book (no path) is the test seam and the shape a bridge with no state dir would use.

import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import type { JsonValue } from "../json.ts";
import { asJsonNumber, asJsonObject, asJsonString, parseJsonObject } from "../../web/src/lib/json.ts";

/** The file's name inside the asks folder. */
export const ASK_STAMPS_FILE = "stamps.json";

/** How many stamps the file keeps; the oldest goes first. The open cap is 5 asks per session, so this is generous. */
export const ASK_STAMPS_MAX = 2000;

/** One process, as the edge router knows it: the pid and the start time that tell a reused pid apart. */
export interface AskProcess {
  readonly pid: number;
  readonly startTime: number;
}

/** What the bridge noted when an ask was posted. */
export interface AskStamp {
  readonly id: string;
  /** The agent session (conversation) the pane's hook edges named when the ask was posted. */
  readonly agentSession: string;
  /** The terminal session (the bridge's runtime name) and the pane id it was posted from. */
  readonly session: string;
  readonly paneId: string;
  /** The process that last named {@link agentSession} in that pane, or null when the bridge knows none. */
  readonly process: AskProcess | null;
}

function readProcess(raw: JsonValue | undefined): AskProcess | null | undefined {
  if (raw === null || raw === undefined) return null;
  const row = asJsonObject(raw);
  const pid = asJsonNumber(row?.pid);
  const startTime = asJsonNumber(row?.startTime);
  if (pid === undefined || startTime === undefined || !Number.isSafeInteger(pid) || pid <= 0 || !Number.isFinite(startTime)) return undefined;
  return { pid, startTime };
}

function readStamp(raw: JsonValue): AskStamp | null {
  const row = asJsonObject(raw);
  const id = asJsonString(row?.id);
  const agentSession = asJsonString(row?.agentSession);
  const session = asJsonString(row?.session);
  const paneId = asJsonString(row?.paneId);
  const process = readProcess(row?.process);
  if (id === undefined || agentSession === undefined || agentSession === "" || session === undefined || paneId === undefined || process === undefined) return null;
  return { id, agentSession, session, paneId, process };
}

/** Whether two processes are the same one. */
export function sameProcess(a: AskProcess | null | undefined, b: AskProcess | null | undefined): boolean {
  return a !== null && a !== undefined && b !== null && b !== undefined && a.pid === b.pid && a.startTime === b.startTime;
}

export class AskStamps {
  private readonly stamps = new Map<string, AskStamp>();
  private readonly path: string | null;
  private readonly dir: string | null;

  /** `dir`: the asks folder (store.ts `hillDir`), or null for a book in memory only. */
  constructor(dir: string | null = null) {
    this.dir = dir;
    this.path = dir === null ? null : join(dir, ASK_STAMPS_FILE);
    this.load();
  }

  /** The stamp of ask `id`, or undefined. */
  get(id: string): AskStamp | undefined {
    return this.stamps.get(id);
  }

  /** Note a new ask's stamp. The first stamp of an id stays. */
  put(stamp: AskStamp): void {
    if (this.stamps.has(stamp.id)) return;
    this.stamps.set(stamp.id, stamp);
    while (this.stamps.size > ASK_STAMPS_MAX) {
      const oldest = this.stamps.keys().next();
      if (oldest.done === true) break;
      this.stamps.delete(oldest.value);
    }
    this.write();
  }

  /** Every stamp posted from one pane. */
  inPane(session: string, paneId: string): AskStamp[] {
    return [...this.stamps.values()].filter((stamp) => stamp.session === session && stamp.paneId === paneId);
  }

  /**
   * The process that named `agentSession` in the pane now: every stamp of that conversation in that pane
   * takes it. Written only when it moved.
   */
  noteProcess(session: string, paneId: string, agentSession: string, process: AskProcess): void {
    let moved = false;
    for (const stamp of this.stamps.values()) {
      if (stamp.session !== session || stamp.paneId !== paneId || stamp.agentSession !== agentSession || sameProcess(stamp.process, process)) continue;
      this.stamps.set(stamp.id, { ...stamp, process });
      moved = true;
    }
    if (moved) this.write();
  }

  /**
   * The process `process` named another conversation than `agentSession` in the pane: the stamps it held of
   * other conversations there forget it (it is not their process any more), so they can never read it as
   * alive. Written only when one moved.
   */
  processLeft(session: string, paneId: string, agentSession: string, process: AskProcess): void {
    let moved = false;
    for (const stamp of this.stamps.values()) {
      if (stamp.session !== session || stamp.paneId !== paneId || stamp.agentSession === agentSession || !sameProcess(stamp.process, process)) continue;
      this.stamps.set(stamp.id, { ...stamp, process: null });
      moved = true;
    }
    if (moved) this.write();
  }

  /** Keep only the stamps of these ids (the asks still open); the rest go. Written only when one went. */
  keepOnly(ids: ReadonlySet<string>): void {
    let gone = false;
    for (const id of this.stamps.keys()) {
      if (ids.has(id)) continue;
      this.stamps.delete(id);
      gone = true;
    }
    if (gone) this.write();
  }

  /** Every stamp, for a test. */
  all(): AskStamp[] {
    return [...this.stamps.values()];
  }

  private load(): void {
    if (this.path === null || !existsSync(this.path)) return;
    let raw: string;
    try {
      raw = readFileSync(this.path, "utf8");
    } catch {
      return;
    }
    const row = parseJsonObject(raw);
    if (row?.v !== 1 || !Array.isArray(row.stamps)) return;
    for (const value of row.stamps) {
      const stamp = readStamp(value);
      if (stamp !== null) this.stamps.set(stamp.id, stamp);
    }
  }

  private write(): void {
    if (this.path === null || this.dir === null) return;
    try {
      mkdirSync(this.dir, { recursive: true, mode: 0o700 });
      chmodSync(this.dir, 0o700);
      const temp = `${this.path}.tmp`;
      writeFileSync(temp, `${JSON.stringify({ v: 1, stamps: [...this.stamps.values()] })}\n`, { mode: 0o600 });
      chmodSync(temp, 0o600);
      renameSync(temp, this.path);
    } catch (err) {
      console.warn(`[asks] could not save the ask stamps: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
}
