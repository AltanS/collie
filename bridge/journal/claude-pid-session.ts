// WHICH CLAUDE CONVERSATION A HERDR PANE SHOWS, when Herdr names the wrong one.
//
// Herdr learns a Claude pane's session from its own `SessionStart` hook, which sends
// `pane.report_agent_session` for the pane named by `HERDR_PANE_ID`. That report carries no pid. A
// `claude -p …` started from the pane's agent (a tool call, a script) inherits the pane's Herdr
// variables, so its own `SessionStart` reports the CHILD's session id for the PARENT's pane. Herdr keeps
// it, and the pane's Chat and History showed the child's conversation until the parent's next
// `SessionStart` (live-observed: over two hours, until a compact). A folder check is no cure: a child in
// the same folder passes it.
//
// Claude Code (2.1.332 checked) writes `<config dir>/sessions/<pid>.json` for each live process, with its
// `pid`, its `sessionId` and `procStart`. On Linux `procStart` is field 22 of `/proc/<pid>/stat`, the
// process's start in clock ticks since boot (checked against the live table, 2026-11-29). So for a pane
// whose agent is `claude`:
//
//  1. THE PANE'S AGENT PROCESS is the leader of the pane's foreground process group: the foreground pid
//     whose `/proc/<pid>/stat` names itself as its group (field 5). Never a descendant: a child the agent
//     started without a group of its own sits in the same group, and is not its leader. An interactive
//     Claude started from a shell, or as the pane's own command, leads its group.
//  2. ONLY `<dir>/sessions/<pid>.json` is read, for that one pid, built from a validated positive
//     integer, inside the folder (journal/files.ts `containedRealpath`), at most
//     {@link CLAUDE_PID_FILE_MAX_BYTES}. The file must name the same `pid`, a uuid `sessionId`, and a
//     `procStart` equal to the process's start time, so a pid the system gave to a new process never
//     passes with an old file. A file with no `procStart` (an older Claude) is not used.
//  3. A file that passes names the pane's session; Herdr's id is set aside for that reading. Anything
//     else (no file, unreadable, malformed, a failed check, no leader, no foreground read, a host with no
//     `/proc`) keeps Herdr's id exactly as before.
//
// BOTH IDS ARE HINTS (ADR 0024). This picks which conversation the pane's readers show, nothing more:
// it routes no key, no send and no answer. The asks decide on Collie's own hook edges and the foreground
// pids (hill/ask-ended.ts, hill/ask-foreground.ts), never on this id.
//
// COST. The foreground read is one `pane.process_info` call. It runs, with the stat reads and the file
// read, when Herdr's id for the pane changes, and otherwise at most every {@link CLAUDE_PANE_RECHECK_MS}
// per pane. While the file and Herdr disagree, the FILE alone (no Herdr call) is read again every
// {@link CLAUDE_PANE_DISAGREE_RECHECK_MS}, so a `/clear` whose file lags Herdr's hook trails by seconds,
// not by the full interval. At most {@link CLAUDE_PANE_MAX} panes are kept.

import { open } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";

import { ACCOUNT_ADAPTERS } from "../account-adapters.ts";
import { parseProcStartTime, procStatPath } from "../beacon/liveness.ts";
import { HOST } from "../host.ts";
import type { JsonValue } from "../json.ts";
import { asRecord } from "./cache-probe.ts";
import { containedRealpath } from "./files.ts";

/** The largest pid file read; a bigger one is not Claude's and is not used. */
export const CLAUDE_PID_FILE_MAX_BYTES = 64 * 1024;
/** How often a pane's foreground and pid file are read again while Herdr's id stays the same. */
export const CLAUDE_PANE_RECHECK_MS = 10_000;
/** How often the pid file alone is read again while it names another session than Herdr does. */
export const CLAUDE_PANE_DISAGREE_RECHECK_MS = 2_000;
/** How long one pane's reading may hold a snapshot; a late one keeps Herdr's id for that poll. */
export const CLAUDE_PANE_READ_MS = 1_000;
/** How many panes are kept; the oldest goes first. */
export const CLAUDE_PANE_MAX = 512;
/** How many foreground processes are looked at for the leader. */
const MAX_FOREGROUND = 32;
/** How many Claude config folders are tried for one pid. */
const MAX_DIRS = 8;
/** Linux's ceiling for a pid (`pid_max` at most 2^22). */
const MAX_PID = 4_194_304;

const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

/** A process named by its pid and its start time (field 22 of its stat line). */
export interface ClaudeAgentProcess {
  readonly pid: number;
  readonly start: number;
}

/** The reads one pane's check makes. Every one answers null (or undefined) for "no fact", never throws. */
export interface ClaudePaneSessionSeams {
  /** The pane's foreground pids, as Herdr's `pane.process_info` names them; undefined for no read. */
  readonly foregroundPids: (paneId: string) => Promise<readonly number[] | undefined>;
  /** The text of `/proc/<pid>/stat`, or null. */
  readonly procStat: (pid: number) => string | null;
  /** The text of `<dir>/sessions/<pid>.json`, at most one byte past the cap, or null. */
  readonly readPidFile: (dir: string, pid: number) => Promise<string | null>;
  /** The Claude config folders to look in, first match wins. */
  readonly dirs: () => readonly string[];
  readonly now: () => number;
}

function validPid(pid: number): boolean {
  return Number.isSafeInteger(pid) && pid > 0 && pid <= MAX_PID;
}

/** Field 5 of a `/proc/<pid>/stat` line (the process group), read after the LAST `)`, or null. */
export function parseProcGroup(text: string): number | null {
  const close = text.lastIndexOf(")");
  if (close < 0) return null;
  const raw = text.slice(close + 1).trim().split(/\s+/u)[2];
  if (raw === undefined || !/^\d+$/u.test(raw)) return null;
  const group = Number(raw);
  return Number.isSafeInteger(group) ? group : null;
}

/**
 * The leader of the pane's foreground group, with its start time: the one foreground pid whose stat line
 * names itself as its group. Null when none or more than one does, or a stat line cannot be read.
 */
export function foregroundLeader(pids: readonly number[], procStat: (pid: number) => string | null): ClaudeAgentProcess | null {
  const leaders: ClaudeAgentProcess[] = [];
  for (const pid of pids.slice(0, MAX_FOREGROUND)) {
    if (!validPid(pid)) continue;
    const text = procStat(pid);
    if (text === null || parseProcGroup(text) !== pid) continue;
    const start = parseProcStartTime(text);
    if (start === null) continue;
    if (!leaders.some((one) => one.pid === pid)) leaders.push({ pid, start });
  }
  return leaders.length === 1 ? (leaders[0] ?? null) : null;
}

/**
 * The session id a pid file names for `agent`, or null when the file must not be used: too big, not
 * JSON, another pid, no uuid `sessionId`, or a `procStart` that is missing or is not the process's start.
 */
export function pidFileSession(text: string, agent: ClaudeAgentProcess): string | null {
  if (text.length > CLAUDE_PID_FILE_MAX_BYTES) return null;
  let parsed: JsonValue;
  try {
    // SAFETY: JSON.parse of any text yields a JSON value; the fields are narrowed one by one below.
    parsed = JSON.parse(text) as JsonValue;
  } catch {
    return null;
  }
  const row = asRecord(parsed);
  if (row === null || row.pid !== agent.pid) return null;
  const procStart = row.procStart;
  const start = typeof procStart === "number" ? String(procStart) : procStart;
  if (typeof start !== "string" || start !== String(agent.start)) return null;
  const session = row.sessionId;
  return typeof session === "string" && SESSION_ID.test(session) ? session.toLowerCase() : null;
}

interface PaneReading {
  /** Herdr's id when this reading was taken. */
  readonly reported: string;
  readonly agent: ClaudeAgentProcess | null;
  readonly agentAt: number;
  /** The id the pane's agent's pid file names, or null for none usable. */
  readonly fileId: string | null;
  readonly fileAt: number;
}

/** Per pane, which session the pane's own Claude process names. One per Herdr adapter. */
export class ClaudePaneSessions {
  private readonly readings = new Map<string, PaneReading>();
  private readonly inFlight = new Map<string, Promise<string | null>>();

  constructor(private readonly seams: ClaudePaneSessionSeams) {}

  /**
   * The session the pane's own Claude process names when it differs from `reported` (Herdr's id), or
   * null to keep Herdr's. Never throws; a check slower than {@link CLAUDE_PANE_READ_MS} keeps Herdr's id
   * for this call and lands for the next one.
   */
  async sessionOf(paneId: string, reported: string): Promise<string | null> {
    const key = `${paneId}\u0000${reported}`;
    let job = this.inFlight.get(key);
    if (job === undefined) {
      job = this.check(paneId, reported)
        .catch(() => null)
        .finally(() => this.inFlight.delete(key));
      this.inFlight.set(key, job);
    }
    const own = await bounded(job, CLAUDE_PANE_READ_MS);
    return own !== null && own !== reported.toLowerCase() ? own : null;
  }

  /** Forget every pane not in `paneIds` (the panes the snapshot listed). */
  retain(paneIds: ReadonlySet<string>): void {
    for (const paneId of this.readings.keys()) if (!paneIds.has(paneId)) this.readings.delete(paneId);
  }

  private async check(paneId: string, reported: string): Promise<string | null> {
    const now = this.seams.now();
    const last = this.readings.get(paneId);
    const agentDue = last === undefined || last.reported !== reported || now - last.agentAt >= CLAUDE_PANE_RECHECK_MS;
    const agent = agentDue ? await this.agentOf(paneId) : last.agent;
    const agentAt = agentDue ? now : last.agentAt;
    const fileEvery = last?.fileId !== null && last?.fileId !== reported.toLowerCase() ? CLAUDE_PANE_DISAGREE_RECHECK_MS : CLAUDE_PANE_RECHECK_MS;
    const fileDue = agentDue || now - last.fileAt >= fileEvery;
    const fileId = fileDue ? await this.fileIdOf(agent) : last.fileId;
    const fileAt = fileDue ? now : last.fileAt;
    this.keep(paneId, { reported, agent, agentAt, fileId, fileAt });
    return fileId;
  }

  private async agentOf(paneId: string): Promise<ClaudeAgentProcess | null> {
    const pids = await this.seams.foregroundPids(paneId);
    return pids === undefined ? null : foregroundLeader(pids, this.seams.procStat);
  }

  private async fileIdOf(agent: ClaudeAgentProcess | null): Promise<string | null> {
    if (agent === null) return null;
    for (const dir of this.seams.dirs().slice(0, MAX_DIRS)) {
      const text = await this.seams.readPidFile(dir, agent.pid);
      if (text === null) continue;
      const session = pidFileSession(text, agent);
      if (session !== null) return session;
    }
    return null;
  }

  private keep(paneId: string, reading: PaneReading): void {
    this.readings.delete(paneId);
    this.readings.set(paneId, reading);
    while (this.readings.size > CLAUDE_PANE_MAX) {
      const oldest = this.readings.keys().next();
      if (oldest.done === true) break;
      this.readings.delete(oldest.value);
    }
  }
}

async function bounded(job: Promise<string | null>, ms: number): Promise<string | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), ms);
  });
  try {
    return await Promise.race([job, late]);
  } finally {
    clearTimeout(timer);
  }
}

// ── The real reads ───────────────────────────────────────────────────────────

/**
 * The Claude config folders the bridge knows: `CLAUDE_CONFIG_DIR` of the bridge's own environment, else
 * `~/.claude` (account-adapters.ts), then the parent of each `COLLIE_TRANSCRIPT_ROOT` entry that is a
 * `projects` folder (claude-commands.ts `claudeConfigDir` reads the first one the same way). A pane
 * whose Claude runs under another folder finds no file here and keeps Herdr's id.
 */
export function claudeConfigDirs(env: Readonly<Record<string, string | undefined>> = process.env, home: string = homedir()): string[] {
  const dirs = [ACCOUNT_ADAPTERS.claude.defaultDir(home, env)];
  for (const root of (env.COLLIE_TRANSCRIPT_ROOT ?? "").split(",")) {
    const trimmed = root.trim();
    if (trimmed !== "" && basename(trimmed) === "projects") dirs.push(dirname(trimmed));
  }
  return [...new Set(dirs)];
}

function readProcStat(pid: number): string | null {
  if (!validPid(pid)) return null;
  try {
    return readFileSync(procStatPath(pid), "utf8");
  } catch {
    return null;
  }
}

/** `<dir>/sessions/<pid>.json`, inside that folder after every link, at most one byte past the cap. */
async function readPidFile(dir: string, pid: number): Promise<string | null> {
  if (!validPid(pid)) return null;
  const folder = join(dir, "sessions");
  const real = await containedRealpath(join(folder, `${String(pid)}.json`), folder);
  if (real === null) return null;
  const handle = await open(real, "r").catch(() => null);
  if (handle === null) return null;
  try {
    const buffer = Buffer.alloc(CLAUDE_PID_FILE_MAX_BYTES + 1);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    return buffer.subarray(0, bytesRead).toString("utf8");
  } catch {
    return null;
  } finally {
    await handle.close().catch(() => undefined);
  }
}

/**
 * The real checker over a pane foreground read, or undefined on a host with no `/proc` stat line, where
 * a pid file's `procStart` cannot be checked and Herdr's id stays as it is.
 */
export function claudePaneSessions(foregroundPids: ClaudePaneSessionSeams["foregroundPids"], platform: NodeJS.Platform = HOST.platform): ClaudePaneSessions | undefined {
  if (platform !== "linux") return undefined;
  const dirs = claudeConfigDirs();
  return new ClaudePaneSessions({ foregroundPids, procStat: readProcStat, readPidFile, dirs: () => dirs, now: Date.now });
}
