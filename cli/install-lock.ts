import { type InstallLock, installLockDir, installLockFile, installLockHolds, parseInstallLock } from "../bridge/install-lock-file.ts";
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
  return installLockHolds(held, deps.now(), deps.exec.processCommand(held.pid) !== null) ? held : null;
}

/** A taken lock, or the holder that refused it. `release` drops it only if it is still this process's. */
export type InstallLockTaken = { readonly ok: true; readonly release: () => void } | { readonly ok: false; readonly held: InstallLock };

/**
 * Take the lock for this process, as `instance`. A process that holds it already keeps it, and its
 * `release` is then a no-op, so the outer holder releases. `adopt` is the pid this process inherits the
 * lock from (the staging process of a detached runner), which is not a refusal.
 *
 * ATOMIC: the lock file is CREATED (`O_EXCL`, {@link Files.create}), so of two takers exactly one gets
 * it and neither has to read its own write back. A lock this process may replace (the hand-off's, or
 * one the staleness rule frees) is removed first, and only while it is still the one that was read.
 */
export function takeInstallLock(deps: InstallLockDeps, dir: string, instance: string, adopt: number | null = null): InstallLockTaken {
  const file = lockFile(dir);
  const seen = deps.files.read(file);
  const before = readInstallLock(deps.files, dir);
  if (before !== null && before.pid === deps.pid) return { ok: true, release: () => undefined };
  if (before !== null && before.pid !== adopt) {
    const holder = installLockHolder(deps, dir);
    if (holder !== null) return { ok: false, held: holder };
  }
  if (seen !== null && deps.files.read(file) === seen) deps.files.remove(file);
  deps.files.mkdirp(dir, 0o700);
  if (!deps.files.create(file, `${JSON.stringify({ pid: deps.pid, at: deps.now(), instance })}\n`, 0o600)) {
    return { ok: false, held: readInstallLock(deps.files, dir) ?? { pid: 0, at: deps.now(), instance: "another instance" } };
  }
  return {
    ok: true,
    release: () => {
      if (readInstallLock(deps.files, dir)?.pid === deps.pid) deps.files.remove(file);
    },
  };
}
