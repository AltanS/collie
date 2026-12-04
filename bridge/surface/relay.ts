// A VIEWER IN FRONT (2026-12-02, PR 891; rule tightened 2026-12-04, .adr/0207). A harness can move a session
// into a host process of its own and leave a viewer in the pane. The viewer is what the multiplexer names as
// the pane's foreground: it draws the hosted session's screen and passes the pane's keys on to it. The hosted
// agent, the process that writes the hooks, runs under a session host in a pseudo-terminal of its own, so its
// pid is never in the pane's foreground and every edge it wrote was dropped `not-foreground`. The pane then
// had no hook state at all while the agent on its screen worked, asked and stopped.
//
// The shape, as the profile declares it (`identity.viewerInFront`): a SESSION HOST runs the profile's binary
// and names the viewer it was started for on its command line, after the profile's flag
// (`viewerInFront.hostFlag`, one argument, then the viewer's pid as the next argument). Under the host run
// more processes of the same binary name and, last, the writer, whose own name is not checked (it may be a
// versioned file). A second viewer in a second pane has its own session host with its own flag.
//
// THE RULE. An edge whose pid is not in the pane's foreground is the pane's only when ALL of these hold:
// - the writer's start equals the edge's `pidStartTime` (the process that wrote it);
// - every parent from the writer up to the session host runs the profile's binary (argv[0]'s last part), and
//   is no younger than its child (a reused pid breaks the chain); one process of any other program (a shell,
//   an interpreter, a test runner) ends the walk, and so does a parent that is a foreground pid before any
//   session host was met: a name chain alone never places (an agent that starts a child of its own name
//   with no shell between would otherwise have the child's conversation joined to the pane);
// - the session host names exactly one pid after the flag, that pid is in the pane's foreground, its row is
//   readable, it runs the profile's binary, it is no younger than the host, and it is none of the walk's own
//   processes;
// - the walk climbs at most {@link RELAY_HOPS_MAX} parents.
// Every read that fails is a drop. Nothing here throws to the router.
//
// The walk runs only for an edge of a profile that declares the shape, only with a process table, and only
// after the foreground read did not hold the pid (surface/edges.ts `placeEdge`): an edge from the
// foreground, and every edge of another profile, reads nothing here.
//
// WHAT IT PROVES. The writer is a session the pane's own viewer asked its host for. It does not prove the
// viewer shows that session right now. So an edge placed this way is still told as another process of the
// pane (`EdgeRouterDeps.onForeign`), so the inside wire keeps sending by the screen; an answer to a stamped
// ask still needs the stamped process itself in the foreground (hill/ask-ended.ts), so a hosted session's
// asks stay muted; the hold server and a part's hello place without the table; an end edge of a relayed
// writer ends only its own source; and two live relayed writers on one pane make it contested, where their
// edges only ask for a fresh read (surface/edges.ts, "A VIEWER IN FRONT"). An edge never types.
//
// A macOS command line is one `ps` line split at white space, so a path with a space in it reads as a
// different first word; that program name then is not the binary, and the walk drops. No filesystem call
// and no subprocess here: the process table is a seam ({@link ProcessTable}), filled by bridge/beacon-io.ts
// `procProcessTable` (Linux `/proc`, macOS `ps`, nothing on Windows). No harness name and no vendor flag
// live here (no-harness-names.test.ts): both come from the edge's own profile.

import type { EdgeRecord } from "../beacon/types.ts";
import { parseLstart, parseProcStartTime } from "../beacon/liveness.ts";
import { argvFromCmdline } from "../pane-binary.ts";
import { findProfile, loadProfiles } from "../../web/src/lib/surface/profile.ts";

/** How many parents the walk climbs at most. The field case climbs two to its session host. */
export const RELAY_HOPS_MAX = 6;

/**
 * One process as the walk reads it: its parent, its start time in the unit of the pid probe
 * (beacon/liveness.ts, the unit `EdgeRecord.pidStartTime` holds) and its argv[0] as the host reports it
 * (Linux `/proc/<pid>/cmdline`, macOS the first word of `ps -o args=`).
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

/** The viewer shape of one profile: the binary every process of the chain runs, and the flag its session host names the viewer by. */
export interface ViewerHosting {
  /** Lower case, as {@link programNameOf} reads argv[0]. */
  readonly binary: string;
  readonly hostFlag: string;
}

/** The last name of a path, without a Windows program suffix, lower case (as bridge/launch-window.ts reads argv[0]). */
export function programNameOf(word: string): string {
  const last = word.split(/[\\/]/u).at(-1) ?? "";
  return last.replace(/\.(exe|cmd|bat|ps1)$/iu, "").toLowerCase();
}

/** The viewer shape the edge's own harness profile declares (`identity.viewerInFront`), or null: no profile, or no such shape. */
export function viewerHostingOf(record: EdgeRecord): ViewerHosting | null {
  const profile = findProfile(loadProfiles(), record.harness);
  const declared = profile?.identity.viewerInFront;
  if (profile === undefined || declared === undefined) return null;
  const binary = programNameOf(profile.identity.binary);
  return binary === "" ? null : { binary, hostFlag: declared.hostFlag };
}

/**
 * The viewer pid a session host names: the argument after `flag`, all digits, when the flag stands exactly
 * once. Null when it is absent, repeated, last, or followed by anything else.
 */
export function hostNamesViewer(argv: readonly string[] | undefined, flag: string): number | null {
  if (argv === undefined) return null;
  const at = argv.indexOf(flag);
  if (at < 0 || argv.lastIndexOf(flag) !== at) return null;
  const raw = argv[at + 1];
  if (raw === undefined || !/^\d+$/u.test(raw)) return null;
  const pid = Number(raw);
  return Number.isSafeInteger(pid) && pid > 0 ? pid : null;
}

async function rowOf(table: ProcessTable, pid: number): Promise<ProcessRow | null> {
  if (!Number.isSafeInteger(pid) || pid <= 1) return null;
  return table.row(pid).catch(() => null);
}

/**
 * The foreground pid the edge's process is hosted for (the rule is in the header), or null. `hosting` is the
 * edge's own profile's ({@link viewerHostingOf}); null proves nothing and reads nothing.
 */
export async function relayedBy(record: EdgeRecord, foreground: readonly number[], table: ProcessTable, hosting: ViewerHosting | null): Promise<number | null> {
  if (hosting === null || foreground.length === 0) return null;
  const writer = await rowOf(table, record.pid);
  if (writer === null || writer.start !== record.pidStartTime) return null;
  const walked = new Set<number>([record.pid]);
  let child = writer;
  for (let hop = 0; hop < RELAY_HOPS_MAX; hop += 1) {
    const parentPid = child.ppid;
    const parent = await rowOf(table, parentPid);
    // A parent younger than its child is a reused pid: the real parent is gone, and the chain is broken.
    if (parent === null || parent.start > child.start) return null;
    // A shell, an interpreter or any other program in between: a nested run, not the viewer's own host.
    if (programNameOf(parent.argv0) !== hosting.binary) return null;
    walked.add(parentPid);
    const named = hostNamesViewer(parent.argv, hosting.hostFlag);
    if (named !== null) return (await isViewerOf(named, parent, foreground, table, hosting, walked)) ? named : null;
    // The pane's foreground reached with no session host between: a name chain alone places nothing.
    if (foreground.includes(parentPid)) return null;
    child = parent;
  }
  return null;
}

/** The pid a session host names is the pane's viewer: in the foreground, readable, the binary, no younger than the host, not one of the walk's own. */
async function isViewerOf(pid: number, host: ProcessRow, foreground: readonly number[], table: ProcessTable, hosting: ViewerHosting, walked: ReadonlySet<number>): Promise<boolean> {
  if (!foreground.includes(pid) || walked.has(pid)) return false;
  const viewer = await rowOf(table, pid);
  return viewer !== null && programNameOf(viewer.argv0) === hosting.binary && viewer.start <= host.start;
}

/** `Mon Nov  2 10:15:33 2026` between the parent and the command line of a `ps -o ppid=,lstart=,args=` line. */
const PS_ROW = /^\s*(\d+)\s+((?:Sun|Mon|Tue|Wed|Thu|Fri|Sat) [A-Z][a-z]{2} {1,2}\d{1,2} \d{2}:\d{2}:\d{2} \d{4})\s+(\S.*?)\s*$/u;

/**
 * One macOS `ps -o ppid=,lstart=,args= -p <pid>` line (C locale, zone UTC, as the pid probe runs it) as a
 * {@link ProcessRow}, or null. The start is epoch seconds, read by {@link parseLstart}; the command line
 * is the rest of the line, split at white space. `ps` does not quote, so a path with a space reads as two
 * words: the first word's name is then not the binary, and the walk drops (see the header).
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
