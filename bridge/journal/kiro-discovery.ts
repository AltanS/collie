// Kiro discovery: the session a pane's foreground Kiro TUI owns, for a pane that names no session.
//
// Several Kiro sessions can share one cwd and one set of workspace folders (two tabs in one
// project), so neither cwd nor the newest session says which one a pane shows. Discovery needs the
// pane's foreground process list and refuses without it; there is no folder fallback.
//
// Observed on kiro-cli 2.32.0 (3.10: the lock is held by the TUI's child): the V3 TUI holds <bucket>/<id>/.lock, {pid, started_at}, for the
// session it shows. The lock moves on /clear, /rewind and a /sessions switch. A switch holds both
// locks for tens of milliseconds; discovery refuses that overlap. A sub-agent holds no lock.
//
// What has to agree before a session is returned:
//  - exactly one foreground process is the Kiro TUI, by its argv, or, when no TUI is listed (the
//    Herdr core lists only the group leader), exactly one `kiro-cli` launcher. The multiplexer reads
//    that list for each request (Herdr asks the OS every time), so it is as fresh as the request;
//  - exactly one lock under the roots names that pid, in a scan that saw every session folder; with
//    none, exactly one lock held by a process at most 8 parents below it (kiro-cli 3.10);
//  - the source's own resolve lands on that very log.
// A Kiro that crashed leaves its lock behind. If a later process in the pane gets the same pid, this
// would show it the crashed session; pids are reused rarely enough that discovery accepts that. The
// match by ancestry widens this to any process below the pane's Kiro, still rare.

import { readFile, readdir, stat } from "node:fs/promises";
import { basename, join } from "node:path";
import type { JsonValue } from "../json.ts";
import { asRecord } from "./cache-probe.ts";
import { containedRealpath } from "./files.ts";
import { isKiroSessionId, KIRO_LOG_NAME } from "./kiro-sessions.ts";
import type { AgentSessionRef, DiscoverHints, TranscriptSource } from "./types.ts";

const MAX_PID = 4194304;
const MAX_HINT_PROCESSES = 64;
const MAX_LOCK_BYTES = 4096;
/** Folder entries one lock scan may list, across every root and bucket. A scan cut short finds nothing. */
const MAX_SCAN_ENTRIES = 8192;

/** A session folder whose lock names the pane's TUI, with the root it was found under. */
interface Candidate {
  readonly id: string;
  readonly path: string;
  readonly root: string;
}

function validPid(pid: number | undefined): pid is number {
  return pid !== undefined && Number.isSafeInteger(pid) && pid > 0 && pid <= MAX_PID;
}

// Bun flags whose next word is code to run, so that word is not the script.
const BUN_CODE_FLAGS = new Set(["-e", "--eval", "-p", "--print"]);

function kiroArgv(argv: readonly string[]): boolean {
  // The TUI runs as `<data>/kiro-cli/bun --no-env-file <data>/kiro-cli/tui.js chat ...`. The
  // kiro-cli and kiro-cli-chat processes above it share its process group but do not own the lock.
  // Only the script Bun runs counts, never a later argument that happens to mention Kiro.
  if (basename(argv[0] ?? "") !== "bun") return false;
  const at = argv.findIndex((arg, index) => index > 0 && !arg.startsWith("-"));
  if (at < 0 || argv.slice(1, at).some((flag) => BUN_CODE_FLAGS.has(flag))) return false;
  // kiro-cli 3.10 moved the script to kiro-cli/runtime/<version>/tui.js.
  return /(?:^|[/\\])kiro-cli[/\\](?:runtime[/\\][^/\\]+[/\\])?tui\.js$/.test(argv[at] ?? "");
}

/** The pid the lock in a session folder under `root` names, or null when there is no such lock. */
async function lockPid(session: string, root: string): Promise<number | null> {
  const path = await containedRealpath(join(session, ".lock"), root);
  if (path === null) return null;
  const size = await stat(path).then((st) => (st.isFile() ? st.size : null), () => null);
  if (size === null || size > MAX_LOCK_BYTES) return null;
  const text = await readFile(path, "utf8").catch(() => null);
  if (text === null) return null;
  try {
    // SAFETY: JSON.parse returns JSON values; asRecord checks the object boundary.
    const pid = asRecord(JSON.parse(text) as JsonValue)?.pid;
    return typeof pid === "number" && validPid(pid) ? pid : null;
  } catch {
    return null;
  }
}

/** The parent of `pid` from /proc, or null when it cannot be read (not Linux, or the process is gone). */
async function parentPid(pid: number): Promise<number | null> {
  const line = await readFile(`/proc/${pid}/stat`, "utf8").catch(() => null);
  // Format: pid (comm) state ppid ...; comm may contain spaces and parentheses, so cut at the last ")".
  const ppid = line === null ? Number.NaN : Number(line.slice(line.lastIndexOf(")") + 2).split(" ")[1]);
  return validPid(ppid) ? ppid : null;
}

/** How many parents a lock holder may sit below the pane's Kiro: kiro-cli 3.10 under a sandbox is five. */
const MAX_ANCESTRY = 8;

/** Whether `pid` is `owner` or runs below it, within {@link MAX_ANCESTRY} parents. */
async function descendsFrom(pid: number, owner: number): Promise<boolean> {
  let at: number | null = pid;
  for (let depth = 0; at !== null && at > 1 && depth <= MAX_ANCESTRY; depth += 1) {
    if (at === owner) return true;
    at = await parentPid(at);
  }
  return false;
}

/**
 * The one session whose lock `pid` holds, or null when there is none, several, or the scan reached
 * its entry limit. Every session is scanned, never only a --resume-id in the TUI's argv: the argv
 * keeps the session it started with after a /sessions switch moves the lock.
 */
async function onlyLockOf(roots: readonly string[], pid: number): Promise<Candidate | null> {
  // A lock `pid` holds itself wins, as before kiro-cli 3.10. Only without one is a lock held below it
  // taken: 3.10 takes the lock in the TUI's agent server, and herdr-core names only the launcher.
  const below = new Map<number, boolean>();
  let left = MAX_SCAN_ENTRIES;
  let exact: Candidate | null = null;
  let exactCount = 0;
  let nested: Candidate | null = null;
  let nestedCount = 0;
  for (const root of roots) {
    for (const bucket of await readdir(root).catch(() => [])) {
      const sessions = await readdir(join(root, bucket)).catch(() => []);
      left -= 1 + sessions.length;
      if (left < 0) return null;
      for (const id of sessions) {
        if (!isKiroSessionId(id)) continue;
        const path = join(root, bucket, id);
        const lock = await lockPid(path, root);
        if (lock === null) continue;
        if (lock === pid) {
          exact = { id, path, root };
          exactCount += 1;
          continue;
        }
        let mine = below.get(lock);
        if (mine === undefined) {
          mine = await descendsFrom(lock, pid);
          below.set(lock, mine);
        }
        if (!mine) continue;
        nested = { id, path, root };
        nestedCount += 1;
      }
    }
  }
  if (exactCount > 0) return exactCount === 1 ? exact : null;
  return nestedCount === 1 ? nested : null;
}

/** Discovery for one Kiro journal: it scans `roots`, the source's own, and checks its answer through the source's resolve. */
export function createKiroDiscovery(
  roots: readonly string[],
  source: TranscriptSource,
): (cwd: string, hints?: DiscoverHints) => Promise<AgentSessionRef | null> {
  return async (_cwd, hints): Promise<AgentSessionRef | null> => {
    const listed = hints?.processes;
    if (listed === undefined || listed.length > MAX_HINT_PROCESSES) return null;
    const owners = new Set<number>();
    for (const process of listed) {
      if (validPid(process.pid) && kiroArgv(process.argv)) owners.add(process.pid);
    }
    // herdr-core reports only the foreground group's leader, the `kiro-cli` launcher, so take it
    // when no TUI is listed; the lock is then matched by ancestry.
    if (owners.size === 0) {
      for (const process of listed) {
        if (validPid(process.pid) && basename(process.argv[0] ?? "") === "kiro-cli") owners.add(process.pid);
      }
    }
    // More than one foreground Kiro is not proof of which one owns this pane.
    const [pid] = owners;
    if (owners.size !== 1 || pid === undefined) return null;
    const candidate = await onlyLockOf(roots, pid);
    if (candidate === null) return null;
    const ref: AgentSessionRef = { kind: "id", value: candidate.id };
    // The same ID in another bucket or root must not resolve to some other transcript.
    const log = await containedRealpath(join(candidate.path, KIRO_LOG_NAME), candidate.root);
    return log !== null && (await source.resolve(ref)) === log ? ref : null;
  };
}
