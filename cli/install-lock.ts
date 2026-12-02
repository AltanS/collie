import { randomBytes } from "node:crypto";

import type { Host } from "../bridge/host.ts";
import {
  type InstallLock,
  installLockDir,
  installLockFile,
  installLockHolds,
  installLockSentence,
  installRootOf,
  parseInstallLock,
} from "../bridge/install-lock-file.ts";
import { lockHolderAlive } from "../bridge/update-run.ts";
import type { Exec, Files } from "./sys.ts";

// ONE WRITER PER INSTALL. The update lock and the run record live in each instance's state folder, so
// two instances of one checkout (`collie` and `collie-next`) could each build, swap or restart over
// the same files at once. This lock is per INSTALL ROOT. Every path that rewrites the install's files
// takes it (the in-place build, the staging of a staged or binary install, the runner's swap, the two
// terminal roll backs) and so does the "nothing to take" heal's restart. Where it lives and the rule it
// holds by are in `bridge/install-lock-file.ts`, which the bridge reads before it answers an update.
//
// A 1.31.0 binary takes no such lock: a sibling still on it can build or swap while this one holds it.

export { type InstallLock, installLockDir };

const lockFile = installLockFile;

/** The lock in `dir`, or null when there is none or it cannot be read as one. */
export function readInstallLock(files: Pick<Files, "read">, dir: string): InstallLock | null {
  return parseInstallLock(files.read(lockFile(dir)));
}

/** What {@link takeInstallLock} and {@link installLockHolder} read. */
export interface InstallLockDeps {
  readonly files: Files;
  readonly exec: Pick<Exec, "processCommand">;
  readonly now: () => number;
  readonly pid: number;
}

/**
 * The lock another process holds on this install, or null when this process may write: no lock, its
 * own lock, or a lock the update lock's staleness rule frees (a dead pid past `staleAfterMs`, or any
 * lock past the longest hold).
 */
export function installLockHolder(deps: InstallLockDeps, dir: string): InstallLock | null {
  const held = readInstallLock(deps.files, dir);
  if (held === null || held.pid === deps.pid) return null;
  return installLockHolds(held, deps.now(), holderAlive(deps, held)) ? held : null;
}

/** Is the lock's holder alive in the process table: its `pid`, or its `child`? */
function holderAlive(deps: InstallLockDeps, held: InstallLock): boolean {
  return lockHolderAlive(held, (pid) => deps.exec.processCommand(pid) !== null);
}

/**
 * A taken lock, or the holder that refused it. `release` drops it only if it is still this process's;
 * `beat` is {@link beatInstallLock} for it.
 */
export type InstallLockTaken =
  | { readonly ok: true; readonly release: () => void; readonly beat: () => void }
  | { readonly ok: false; readonly held: InstallLock };

/**
 * Take the lock for this process, as `instance`. A process that holds it already keeps it, and its
 * `release` is then a no-op, so the outer holder releases. `adopt` is the pid this process inherits the
 * lock from (the staging process of a detached runner), which is not a refusal.
 *
 * ATOMIC, ALSO OVER A LOCK IT REPLACES. A free path is CREATED (`O_EXCL`, {@link Files.create}), so of
 * two takers exactly one gets it. A lock this process may replace (the hand-off's, or one the
 * staleness rule frees) is first RENAMED to a name only this taker uses (pid plus random): of two
 * takers of one stale lock only one rename moves it, and the other finds the path empty and goes to
 * the create, where it wins or is refused honestly. The moved text is then compared with the text
 * judged: equal, it is deleted; not equal (a fresh lock was moved by mistake), it goes back with a
 * link that cannot overwrite ({@link Files.link}) and its holder is named.
 */
export function takeInstallLock(deps: InstallLockDeps, dir: string, instance: string, adopt: number | null = null): InstallLockTaken {
  const file = lockFile(dir);
  const seen = deps.files.read(file);
  const before = parseInstallLock(seen);
  if (before !== null && before.pid === deps.pid) return { ok: true, release: () => undefined, beat: () => beatInstallLock(deps, dir) };
  if (before !== null && before.pid !== adopt && installLockHolds(before, deps.now(), holderAlive(deps, before))) {
    return { ok: false, held: before };
  }
  if (seen !== null) {
    const refused = moveAside(deps, dir, seen);
    if (refused !== null) return { ok: false, held: refused };
  }
  deps.files.mkdirp(dir, 0o700);
  if (!deps.files.create(file, `${JSON.stringify({ pid: deps.pid, at: deps.now(), instance })}\n`, 0o600)) {
    return { ok: false, held: readInstallLock(deps.files, dir) ?? { pid: 0, at: deps.now(), instance: "another instance" } };
  }
  return {
    ok: true,
    release: () => {
      if (readInstallLock(deps.files, dir)?.pid === deps.pid) deps.files.remove(file);
    },
    beat: () => beatInstallLock(deps, dir),
  };
}

/**
 * Move the lock judged replaceable (`seen`) out of the way, atomically. Null when the path is free now
 * (moved and deleted, or already gone); the holder to refuse with when the moved file was not the one
 * judged (it goes back first, without overwriting a lock taken since).
 */
function moveAside(deps: InstallLockDeps, dir: string, seen: string): InstallLock | null {
  const file = lockFile(dir);
  const aside = `${file}.${String(deps.pid)}.${randomBytes(6).toString("hex")}`;
  try {
    deps.files.rename(file, aside);
  } catch {
    return null; // gone already: another taker moved it, and the create decides
  }
  const moved = deps.files.read(aside);
  if (moved === null) return null;
  if (moved === seen) {
    deps.files.remove(aside);
    return null;
  }
  const back = deps.files.link(aside, file);
  deps.files.remove(aside);
  const holder = back ? parseInstallLock(moved) : readInstallLock(deps.files, dir);
  return holder ?? { pid: 0, at: deps.now(), instance: "another instance" };
}

/**
 * THE HEARTBEAT. Rewrite this process's `at` to now, so the two limits (a gone holder after 10 minutes,
 * any holder after 1 hour) count from the last phase this run began, not from the take. Only while the
 * file still holds this process's entry, and by write-to-temp and rename, so a reader never sees half
 * a file. Called at the start of each phase of a run that holds the lock; there is no timer.
 *
 * `child`: the pid of the process the holder just started for a step that outlives it if it dies (the
 * crew push's build, `collie _install-lock beat <pid> <child>`), recorded as the entry's `child`; the
 * lock then holds while either lives. Absent, the entry's own `child` stays.
 */
export function beatInstallLock(deps: InstallLockDeps, dir: string, child?: number): void {
  const file = lockFile(dir);
  const text = deps.files.read(file);
  const held = parseInstallLock(text);
  if (held === null || held.pid !== deps.pid) return;
  const temp = `${file}.${String(deps.pid)}.beat`;
  try {
    // `child` stays: the parent's beat after its child started keeps the child's mark.
    deps.files.write(temp, `${JSON.stringify({ pid: deps.pid, at: deps.now(), instance: held.instance, child: child ?? held.child })}\n`, 0o600);
    // Checked again just before the swap: a take between the two reads leaves its own entry alone.
    if (deps.files.read(file) !== text) {
      deps.files.remove(temp);
      return;
    }
    deps.files.rename(temp, file);
  } catch {
    /* a heartbeat that cannot be written leaves the old `at`; the limits then count from it */
  }
}

/**
 * THE CHILD'S MARK. The `_apply-update` child writes its own pid as `child` into the lock its parent
 * (`parent`, the lock's `pid`) holds, with a beat, as it starts: the parent is blocked in that one call
 * and cannot write while the child runs. From then on the lock holds while either lives, so a killed
 * parent no longer frees it under a child that still builds and restarts. Only over the parent's own
 * entry, by write-to-temp and rename as {@link beatInstallLock}; anything else is left alone.
 */
export function markInstallLockChild(deps: InstallLockDeps, dir: string, parent: number): void {
  const file = lockFile(dir);
  const text = deps.files.read(file);
  const held = parseInstallLock(text);
  if (held === null || held.pid !== parent || parent === deps.pid) return;
  const temp = `${file}.${String(deps.pid)}.child`;
  try {
    deps.files.write(temp, `${JSON.stringify({ pid: held.pid, at: deps.now(), instance: held.instance, child: deps.pid })}\n`, 0o600);
    if (deps.files.read(file) !== text) {
      deps.files.remove(temp);
      return;
    }
    deps.files.rename(temp, file);
  } catch {
    /* a mark that cannot be written leaves the parent's entry; the lock then reads as before */
  }
}

// ── `collie _install-lock`: the lock for a run that is not a Collie process ──────────────────────

/** The exit code of a take another holder refused. Its holder's sentence is the one stdout line. */
export const INSTALL_LOCK_HELD_EXIT = 75;

/** What the hidden verb needs: the seams of the lock, and where this binary's install is. */
export interface InstallLockVerbDeps extends Omit<InstallLockDeps, "pid"> {
  /** The home whose state folder holds the lock. */
  readonly home: string;
  /** The root of the binary that runs the verb (`pluginRoot()`): its install is the one locked. */
  readonly root: string;
  readonly host: Host;
  readonly out: (line: string) => void;
}

/**
 * `collie _install-lock take <pid> <instance>`, `collie _install-lock beat <pid> [<child>]` and
 * `collie _install-lock release <pid>`.
 *
 * THE CREW PUSH'S DOOR TO THE ONE LOCK. A lead's `crew update` changes a member's install with a shell
 * script over ssh (`cli/remote.ts`), not with a Collie process of that member, so it cannot hold the
 * lock as a run does. The script asks the member's own binary instead, with its own shell's pid as the
 * holder: the lock then holds while that shell lives (or the `child` a beat recorded), under the same
 * two limits, and frees by the ten minute rule when the ssh dies. Take exits 0, or
 * {@link INSTALL_LOCK_HELD_EXIT} with the holder's sentence; beat ({@link beatInstallLock}) and release
 * touch only the holder's own entry. A lock that cannot be made or written exits 1 with the reason, as
 * `collie update` itself fails then (`takeInstallLock` throws, `run` in `cli/program.ts` says why). A
 * binary older than this verb knows no lock, and neither does any instance of its install, because every
 * instance of one install runs its binary.
 */
export function cmdInstallLock(args: readonly string[], deps: InstallLockVerbDeps): number {
  const [verb, rawPid, extra] = args;
  const holder = Number.parseInt(rawPid ?? "", 10);
  const child = extra === undefined ? undefined : Number.parseInt(extra, 10);
  const childBad = verb === "beat" && child !== undefined && (!Number.isInteger(child) || child <= 0);
  if ((verb !== "take" && verb !== "release" && verb !== "beat") || !Number.isInteger(holder) || holder <= 0 || childBad) {
    deps.out("usage: collie _install-lock take <pid> <instance> | beat <pid> [<child>] | release <pid>");
    return 2;
  }
  try {
    const dir = installLockDir(deps.home, installRootOf(deps.root, deps.host), (p) => deps.files.realpath(p));
    const lockDeps: InstallLockDeps = { files: deps.files, exec: deps.exec, now: deps.now, pid: holder };
    if (verb === "release") {
      if (readInstallLock(deps.files, dir)?.pid === holder) deps.files.remove(lockFile(dir));
      return 0;
    }
    if (verb === "beat") {
      beatInstallLock(lockDeps, dir, child);
      return 0;
    }
    const instance = (extra ?? "").trim() === "" ? "default" : (extra ?? "").trim();
    const taken = takeInstallLock(lockDeps, dir, instance);
    if (taken.ok) return 0;
    deps.out(installLockSentence(taken.held));
    return INSTALL_LOCK_HELD_EXIT;
  } catch (err) {
    deps.out(`could not take the install lock: ${err instanceof Error ? err.message : String(err)}`);
    return 1;
  }
}
