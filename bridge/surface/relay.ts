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
// The walk is switched on only by the edge's own profile (`identity.viewerInFront`): an agent that starts
// children under its own name would otherwise have their edges placed on the pane. It ties the writer to
// the one viewer in the pane by the `--spawned-by` pid of the session host: a shared daemon that hosts a
// session for another pane cannot place it here. A direct child with no session host between it and the
// viewer still places by the name chain.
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
import { parseLstart, parseProcStartTime } from "../beacon/liveness.ts";
import { argvFromCmdline } from "../pane-binary.ts";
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
  /** The command line, when the host reads one (Linux `/proc/<pid>/cmdline`, macOS `ps args`). */
  readonly argv?: readonly string[];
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

/** The binary name the edge's own harness profile declares, lower case, or null when no profile has one
 * and the profile opts in to the viewer walk (`identity.viewerInFront`). An agent that starts children
 * under its own name stays out unless its profile says the walk is its shape. */
export function harnessBinaryOf(record: EdgeRecord): string | null {
  const profile = findProfile(loadProfiles(), record.harness);
  if (profile?.identity.viewerInFront !== true) return null;
  const binary = profile.identity.binary;
  return binary === "" ? null : programNameOf(binary);
}

/** The viewer pid a session host names with `--spawned-by <pid>`, or null when it names none. */
export function spawnedByOf(argv: readonly string[] | undefined): number | null {
  if (argv === undefined) return null;
  const at = argv.indexOf("--spawned-by");
  const raw = at < 0 ? undefined : argv[at + 1];
  if (raw === undefined || !/^\d+$/u.test(raw)) return null;
  const pid = Number(raw);
  return Number.isSafeInteger(pid) && pid > 0 ? pid : null;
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
    // The session host names the viewer it was spawned for. That pid, not a name further up, is the
    // pane this edge belongs to; a shared daemon that hosts a session for another pane cannot place it here.
    const spawnedBy = spawnedByOf(parent.argv);
    if (spawnedBy !== null) return foreground.includes(spawnedBy) ? spawnedBy : null;
    if (foreground.includes(parentPid)) return parentPid;
    current = parent;
    start = parent.start;
  }
  return null;
}

/** `Mon Nov  2 10:15:33 2026` between the parent and the command line of a `ps -o ppid=,lstart=,args=` line. */
const PS_ROW = /^\s*(\d+)\s+((?:Sun|Mon|Tue|Wed|Thu|Fri|Sat) [A-Z][a-z]{2} {1,2}\d{1,2} \d{2}:\d{2}:\d{2} \d{4})\s+(\S.*?)\s*$/u;

/**
 * One macOS `ps -o ppid=,lstart=,args= -p <pid>` line (C locale, zone UTC, as the pid probe runs it) as a
 * {@link ProcessRow}, or null. The start is epoch seconds, read by {@link parseLstart}; the command line
 * is the rest of the line, split into argv. The field case's paths hold no spaces.
 */
export function parsePsRow(text: string): ProcessRow | null {
  const match = PS_ROW.exec(text.split("\n").find((line) => line.trim() !== "") ?? "");
  if (match === null) return null;
  const start = parseLstart(match[2]!);
  if (start === null) return null;
  const argv = match[3]!.split(/\s+/u);
  const argv0 = argv[0];
  return argv0 === undefined || argv0 === "" ? null : { ppid: Number(match[1]), start, argv0, argv };
}

/**
 * The parent (field 4), the start (field 22, read by {@link parseProcStartTime}) and argv (from
 * {@link argvFromCmdline}) of a Linux process, or null. The name in field 2 may hold spaces and
 * parentheses, so the fields are read after its LAST `)`. A process with an empty command line (a kernel
 * thread, a zombie) is no row.
 */
export function parseProcRelayRow(stat: string, cmdline: string): ProcessRow | null {
  const close = stat.lastIndexOf(")");
  if (close < 0) return null;
  const fields = stat.slice(close + 1).trim().split(/\s+/u);
  const ppid = Number(fields[1]);
  const start = parseProcStartTime(stat);
  if (!Number.isSafeInteger(ppid) || ppid < 0 || start === null) return null;
  const argv = argvFromCmdline(cmdline);
  const argv0 = argv[0];
  return argv0 === undefined || argv0 === "" ? null : { ppid, start, argv0, argv };
}
