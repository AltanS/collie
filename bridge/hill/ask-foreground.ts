// Who owns a pane's terminal now, for the asks (.adr/0180, amended 2026-11-24). An answer to a stamped ask is
// typed only when the stamped conversation's process still owns the pane's terminal. A process that is alive
// is no proof of that: it may be stopped (Ctrl+Z) or in the background while another agent runs in front.
//
// Two readings, one per kind of host:
//
// - THE FOREGROUND READ ({@link AskForegroundBook}). Where the multiplexer reports the pane's foreground
//   processes (`MuxAdapter.foregroundProcesses`: Herdr and the Herdr core), the same read the edge router's
//   foreground check uses (surface/edges.ts `placeEdge`). The decider is synchronous, so this keeps the last
//   reading per pane; an answer awaits a fresh one first ({@link AskForegroundBook.refresh}). A session whose
//   multiplexer has no read (tmux, zellij), or answers "unsupported", reads `none`. A read that failed, came
//   back empty or is too old reads `unknown`, which is no proof.
// - THE PROCESS TABLE ({@link procAskAncestry}). On Linux `/proc/<pid>/stat` gives a process's state and its
//   parent. A stopped process (state `T` or `t`) does not own the terminal. A process whose parent chain
//   reaches the stamped process (each parent checked by its start time, so a reused pid breaks the chain) is
//   a nested run of that conversation's own tool. Other hosts have no such read here: no process is proven
//   stopped, and no chain is proven, so the verdict there is `ended` until the conversation's next edge names
//   it again.

import { readFileSync } from "node:fs";

import { HOST } from "../host.ts";
import type { ForegroundProcess } from "../journal/types.ts";
import type { MuxOutcome } from "../mux/types.ts";
import { procStatPath } from "../beacon/liveness.ts";
import type { AskProcess } from "./ask-stamps.ts";

/** What the decider knows of a pane's foreground. */
export type AskForeground = { readonly kind: "pids"; readonly pids: readonly number[] } | { readonly kind: "none" } | { readonly kind: "unknown" };

/** How old a reading may be for an answer: the answer refreshes it first, so this only covers the await. */
export const ASK_FOREGROUND_ANSWER_MS = 3_000;
/** How old a reading may be for a mark (the sweep, an edge): a mark moves nothing that is typed. */
export const ASK_FOREGROUND_MARK_MS = 30_000;
/** A reading older than this starts a new one when asked. */
const ASK_FOREGROUND_REREAD_MS = 10_000;
/** One read waits at most this long; a late read counts as failed. */
const ASK_FOREGROUND_READ_MS = 1_500;
/** How many panes it keeps; the oldest goes first. */
const ASK_FOREGROUND_MAX = 512;

type Read = (paneId: string) => Promise<MuxOutcome<readonly ForegroundProcess[]>>;

interface Reading {
  /** The foreground pids, `null` for a failed or empty read, `"none"` for a multiplexer that has no read. */
  readonly pids: readonly number[] | null | "none";
  readonly at: number;
}

export class AskForegroundBook {
  private readonly reads = new Map<string, Read>();
  private readonly readings = new Map<string, Reading>();
  private readonly inFlight = new Map<string, Promise<void>>();

  constructor(private readonly now: () => number = Date.now) {}

  /** The foreground read of one terminal session, or undefined when its multiplexer has none. */
  setRead(session: string, read: Read | undefined): void {
    if (read === undefined) this.reads.delete(session);
    else this.reads.set(session, read);
  }

  /** The last reading, no older than `maxAgeMs`. Starts a new read when the last one is old. Never throws. */
  fact(session: string, paneId: string, maxAgeMs: number): AskForeground {
    if (!this.reads.has(session)) return { kind: "none" };
    const key = keyOf(session, paneId);
    const last = this.readings.get(key);
    const now = this.now();
    if (last === undefined || now - last.at >= ASK_FOREGROUND_REREAD_MS) void this.refresh(session, paneId);
    if (last === undefined || now - last.at > maxAgeMs || last.pids === null) return { kind: "unknown" };
    if (last.pids === "none") return { kind: "none" };
    return { kind: "pids", pids: last.pids };
  }

  /**
   * The pane's foreground pids for the local door's guard (ADR 0181): the last reading when it is at most
   * `maxAgeMs` old, a failed one included, so a caller that asks often starts at most one read per pane in
   * that time; else one read now (bounded, one in flight per pane). Null: no fact (no read for this session,
   * a failed, empty or late read, or a multiplexer with no read). Never throws.
   */
  async within(session: string, paneId: string, maxAgeMs: number): Promise<readonly number[] | null> {
    if (!this.reads.has(session)) return null;
    const key = keyOf(session, paneId);
    let last = this.readings.get(key);
    if (last === undefined || this.now() - last.at > maxAgeMs) {
      await this.refresh(session, paneId);
      last = this.readings.get(key);
    }
    return last === undefined || last.pids === null || last.pids === "none" ? null : last.pids;
  }

  /** Read the pane's foreground now (one read in flight per pane). Resolves when it landed or failed. */
  refresh(session: string, paneId: string): Promise<void> {
    const read = this.reads.get(session);
    if (read === undefined) return Promise.resolve();
    const key = keyOf(session, paneId);
    const running = this.inFlight.get(key);
    if (running !== undefined) return running;
    const job = bounded(read, paneId)
      .then((outcome) => {
        this.keep(key, { pids: pidsOf(outcome), at: this.now() });
        return undefined;
      })
      .finally(() => this.inFlight.delete(key));
    this.inFlight.set(key, job);
    return job;
  }

  private keep(key: string, reading: Reading): void {
    this.readings.delete(key);
    this.readings.set(key, reading);
    while (this.readings.size > ASK_FOREGROUND_MAX) {
      const oldest = this.readings.keys().next();
      if (oldest.done === true) break;
      this.readings.delete(oldest.value);
    }
  }
}

function keyOf(session: string, paneId: string): string {
  return `${session}\u0000${paneId}`;
}

/** The pids of a read, null for a failed or empty one, "none" for a multiplexer that says it has no read. */
function pidsOf(outcome: MuxOutcome<readonly ForegroundProcess[]> | null): readonly number[] | null | "none" {
  if (outcome === null) return null;
  if (!outcome.ok) return outcome.reason === "unsupported" ? "none" : null;
  const pids = outcome.value.flatMap((process) => (process.pid === undefined ? [] : [process.pid]));
  return pids.length > 0 ? pids : null;
}

async function bounded(read: Read, paneId: string): Promise<MuxOutcome<readonly ForegroundProcess[]> | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), ASK_FOREGROUND_READ_MS);
  });
  try {
    return await Promise.race([read(paneId).catch(() => null), late]);
  } finally {
    clearTimeout(timer);
  }
}

/** The process table, as the asks read it. Every answer that cannot be read is false: no proof. */
export interface AskAncestry {
  /** `process` is proven stopped (Ctrl+Z, or a background job that touched the terminal). */
  stopped(process: AskProcess): boolean;
  /** `child`'s parent chain is proven to reach `ancestor`. */
  descends(child: AskProcess, ancestor: AskProcess): boolean;
}

/** How many parents the walk climbs at most. */
export const ASK_ANCESTRY_STEPS = 32;

interface ProcRow {
  readonly state: string;
  readonly ppid: number;
  readonly start: number;
}

/**
 * State (field 3), parent (field 4) and start time (field 22) of a `/proc/<pid>/stat` line, or null. The
 * name in field 2 may hold spaces and parentheses, so the fields are read after its LAST `)`, as
 * beacon/liveness.ts `parseProcStartTime` reads them.
 */
export function parseProcRow(text: string): ProcRow | null {
  const close = text.lastIndexOf(")");
  if (close < 0) return null;
  const fields = text.slice(close + 1).trim().split(/\s+/u);
  const state = fields[0];
  const ppid = Number(fields[1]);
  const start = Number(fields[19]);
  if (state === undefined || state === "" || !Number.isSafeInteger(ppid) || ppid < 0 || !Number.isSafeInteger(start) || start < 0) return null;
  return { state, ppid, start };
}

/** The Linux reading (`/proc`); on any other host every answer is false. `readText` is the test seam. */
export function procAskAncestry(readText: (path: string) => string | null = readOrNull, platform: NodeJS.Platform = HOST.platform): AskAncestry {
  const row = (pid: number): ProcRow | null => {
    if (platform !== "linux" || !Number.isSafeInteger(pid) || pid <= 0) return null;
    const text = readText(procStatPath(pid));
    return text === null ? null : parseProcRow(text);
  };
  const same = (process: AskProcess): ProcRow | null => {
    const found = row(process.pid);
    return found !== null && found.start === process.startTime ? found : null;
  };
  return {
    stopped(process) {
      const found = same(process);
      return found !== null && (found.state === "T" || found.state === "t");
    },
    descends(child, ancestor) {
      let current = same(child);
      if (current === null || (child.pid === ancestor.pid && child.startTime === ancestor.startTime)) return false;
      let start = child.startTime;
      for (let step = 0; step < ASK_ANCESTRY_STEPS; step += 1) {
        const parentPid = current.ppid;
        if (parentPid <= 1) return false;
        const parent = row(parentPid);
        // A parent younger than its child is a reused pid: the real parent is gone, and the chain is broken.
        if (parent === null || parent.start > start) return false;
        if (parentPid === ancestor.pid && parent.start === ancestor.startTime) return true;
        current = parent;
        start = parent.start;
      }
      return false;
    },
  };
}

function readOrNull(path: string): string | null {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
}
