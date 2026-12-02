// A VIEWER IN FRONT (2026-12-02). A harness can move a session into a host process of its own and leave a
// viewer in the pane. The viewer is what the multiplexer names as the pane's foreground: it draws the hosted
// session's screen and passes the pane's keys on to it. The hosted agent, the process that writes the hooks,
// runs under the viewer in a pseudo-terminal of its own, so its pid is never in the pane's foreground and
// every edge it wrote was dropped `not-foreground`. The pane then had no hook state at all while the agent
// on its screen worked, asked and stopped.
//
// The field case: Claude Code 2.1.334 on macOS over the Herdr core. The pane's foreground is the `claude`
// the person started; under it run a `claude daemon run --spawned-by <viewer pid>`, a `claude --bg-pty-host`
// and the session's own binary (`versions/<version>`), which writes the hooks. No shell sits between them.
//
// So an edge whose pid is not in the foreground is still the pane's when its parent chain reaches a
// foreground pid through the edge's OWN harness binary alone: every process above the writer, up to and
// including the foreground one, runs a program with the profile's binary name (`identity.binary`, argv[0]'s
// last part). One process of any other program in the chain ends the walk. That is what keeps the case the
// edge router drops on purpose: an agent the pane's agent started from its own shell has that shell (or an
// interpreter, a test runner, a script) between it and the foreground, and stays dropped. Each parent must
// be no younger than its child, so a reused pid breaks the chain, and the walk climbs at most
// {@link RELAY_HOPS_MAX} parents.
//
// What this proves is that the writer is a process the pane's own agent program started for itself. It does
// not prove the viewer shows that session right now: a viewer that can switch between hosted sessions could
// show another one. That is why an edge placed this way is still told as another process of the pane
// (`EdgeRouterDeps.onForeign`), so the inside wire keeps sending by the screen, and why an answer to a stamped
// ask still needs the stamped process in the foreground itself (hill/ask-ended.ts): an edge only marks a read
// stale and hints at what the screen shows, it never types.
//
// No filesystem call and no subprocess here: the process table is a seam ({@link ProcessTable}), filled by
// bridge/beacon-io.ts `procProcessTable`. No harness name lives here (no-harness-names.test.ts): the binary
// comes from the edge's own profile.

import type { EdgeRecord } from "../beacon/types.ts";
import { parseLstart } from "../beacon/liveness.ts";
import { findProfile, loadProfiles } from "../../web/src/lib/surface/profile.ts";

/** How many parents the walk climbs at most. The field case climbs three. */
export const RELAY_HOPS_MAX = 6;

/**
 * One process as the walk reads it: its parent, its start time in the unit of the pid probe
 * (beacon/liveness.ts, the unit `EdgeRecord.pidStartTime` holds) and its argv[0] as the host reports it
 * (Linux `/proc/<pid>/cmdline`, macOS `ps -o comm=`).
 */
export interface ProcessRow {
  readonly ppid: number;
  readonly start: number;
  readonly argv0: string;
}

/** The host's process table. Null for a process that cannot be read, or a host with no reading. Never throws. */
export interface ProcessTable {
  row(pid: number): Promise<ProcessRow | null>;
}

/** The last name of a path, without a Windows program suffix, lower case (as bridge/launch-window.ts reads argv[0]). */
export function programNameOf(word: string): string {
  const last = word.split(/[\\/]/u).at(-1) ?? "";
  return last.replace(/\.(exe|cmd|bat|ps1)$/iu, "").toLowerCase();
}

/** The binary name the edge's own harness profile declares, lower case, or null when no profile has one. */
export function harnessBinaryOf(record: EdgeRecord): string | null {
  const binary = findProfile(loadProfiles(), record.harness)?.identity.binary;
  return binary === undefined || binary === "" ? null : programNameOf(binary);
}

/**
 * The foreground pid the edge's process relays through (the rule is in the header), or null. `binary` is
 * the edge's harness binary ({@link harnessBinaryOf}); null proves nothing.
 */
export async function relayedBy(record: EdgeRecord, foreground: readonly number[], table: ProcessTable, binary: string | null): Promise<number | null> {
  if (binary === null || foreground.length === 0) return null;
  const writer: ProcessRow | null = await table.row(record.pid).catch(() => null);
  if (writer === null || writer.start !== record.pidStartTime) return null;
  let current: ProcessRow = writer;
  let start = current.start;
  for (let hop = 0; hop < RELAY_HOPS_MAX; hop += 1) {
    const parentPid: number = current.ppid;
    if (!Number.isSafeInteger(parentPid) || parentPid <= 1) return null;
    const parent: ProcessRow | null = await table.row(parentPid).catch(() => null);
    // A parent younger than its child is a reused pid: the real parent is gone, and the chain is broken.
    if (parent === null || parent.start > start) return null;
    // A shell, an interpreter or any other program in between: a nested run, not the agent's own host.
    if (programNameOf(parent.argv0) !== binary) return null;
    if (foreground.includes(parentPid)) return parentPid;
    current = parent;
    start = parent.start;
  }
  return null;
}

/** `Mon Nov  2 10:15:33 2026` between the parent and the name of a `ps -o ppid=,lstart=,comm=` line. */
const PS_ROW = /^\s*(\d+)\s+((?:Sun|Mon|Tue|Wed|Thu|Fri|Sat) [A-Z][a-z]{2} {1,2}\d{1,2} \d{2}:\d{2}:\d{2} \d{4})\s+(\S.*?)\s*$/u;

/**
 * One macOS `ps -o ppid=,lstart=,comm= -p <pid>` line (C locale, zone UTC, as the pid probe runs it) as a
 * {@link ProcessRow}, or null. The start is epoch seconds, as `ps -o lstart=` gives the pid probe. The name
 * may hold spaces (a path under `Application Support`), so it is the rest of the line.
 */
export function parsePsRow(text: string): ProcessRow | null {
  const match = PS_ROW.exec(text.split("\n").find((line) => line.trim() !== "") ?? "");
  if (match === null) return null;
  const start = parseLstart(match[2]!);
  if (start === null) return null;
  return { ppid: Number(match[1]), start, argv0: match[3]! };
}

/**
 * The parent (field 4) and start time (field 22) of a Linux `/proc/<pid>/stat` line, with argv[0] from
 * `/proc/<pid>/cmdline` (NUL separated), or null. The name in field 2 may hold spaces and parentheses, so the
 * fields are read after its LAST `)`. A process with an empty command line (a kernel thread, a zombie) is no row.
 */
export function parseProcRelayRow(stat: string, cmdline: string): ProcessRow | null {
  const close = stat.lastIndexOf(")");
  if (close < 0) return null;
  const fields = stat.slice(close + 1).trim().split(/\s+/u);
  const ppid = Number(fields[1]);
  const start = Number(fields[19]);
  if (!Number.isSafeInteger(ppid) || ppid < 0 || !Number.isSafeInteger(start) || start < 0) return null;
  const argv0 = cmdline.split("\0")[0] ?? "";
  return argv0 === "" ? null : { ppid, start, argv0 };
}
