import { createHash } from "node:crypto";
import { join } from "node:path";

import { parseUpdateLock } from "../bridge/update-run.ts";
import { lockVerdict } from "./update-run.ts";
import type { Exec, Files } from "./sys.ts";

// ONE WRITER PER INSTALL. The update lock and the run record live in each instance's state folder, so
// two instances of one checkout (`collie` and `collie-next`) could each build, swap or restart over
// the same files at once. This lock is per INSTALL ROOT, and every path that rewrites the install's
// files takes it (the in-place build, the staged runner's swap) and so does the "nothing to take"
// heal's restart.
//
// WHERE IT LIVES: `~/.local/state/collie-install-locks/<key>/update.lock`, `<key>` being the first 16
// hex digits of the SHA-256 of the install root's real path. Not in the install root: an in-place
// checkout is a git work tree (a stray file there is an untracked file in every `git status`), and a
// staged root's `current` and `versions/` are what the swap replaces. Not in an instance's state
// folder: that is per instance, which is the gap this closes. The home state folder is writable on
// every install kind that updates itself (a packaged install does not), and is the same folder for
// every instance of the user, whatever `COLLIE_STATE_DIR` each one sets.
//
// A 1.31.0 binary takes no such lock: a sibling still on it can build or swap while this one holds it.

/** The lock on disk: who holds it, since when, and for which instance (the name a person knows). */
export interface InstallLock {
  readonly pid: number;
  readonly at: number;
  readonly instance: string;
}

/** The folder of the lock of the install at `installRoot` (see the comment at the top). */
export function installLockDir(home: string, installRoot: string, realpath: (path: string) => string | null): string {
  const real = realpath(installRoot) ?? installRoot;
  const key = createHash("sha256").update(real.replace(/[\\/]+$/, "")).digest("hex").slice(0, 16);
  return join(home, ".local", "state", "collie-install-locks", key);
}

const lockFile = (dir: string): string => join(dir, "update.lock");

/** The lock in `dir`, or null when there is none or it cannot be read as one. */
export function readInstallLock(files: Pick<Files, "read">, dir: string): InstallLock | null {
  const text = files.read(lockFile(dir));
  const lock = parseUpdateLock(text);
  if (lock === null) return null;
  let doc: { instance?: string };
  try {
    // SAFETY: a parsed JSON document whose one string field is shape-checked before use.
    doc = JSON.parse(text ?? "") as { instance?: string };
  } catch {
    return null;
  }
  const instance = String(doc.instance ?? "").trim();
  return { ...lock, instance: instance === "" ? "another instance" : instance };
}

/** What {@link takeInstallLock} and {@link installLockHolder} read. */
export interface InstallLockDeps {
  readonly files: Files;
  readonly exec: Pick<Exec, "processCommand">;
  readonly now: () => number;
  readonly pid: number;
  /** The age past which a lock whose pid is gone frees itself (the update lock's own rule). */
  readonly staleAfterMs: number;
}

/**
 * The lock another process holds on this install, or null when this process may write: no lock, its
 * own lock, or a lock the update lock's staleness rule frees (a dead pid past `staleAfterMs`, or any
 * lock past the longest hold).
 */
export function installLockHolder(deps: InstallLockDeps, dir: string): InstallLock | null {
  const held = readInstallLock(deps.files, dir);
  if (held === null || held.pid === deps.pid) return null;
  const alive = deps.exec.processCommand(held.pid) !== null;
  return lockVerdict(held, deps.now(), alive, deps.staleAfterMs).ok ? null : held;
}

/** A taken lock, or the holder that refused it. `release` drops it only if it is still this process's. */
export type InstallLockTaken = { readonly ok: true; readonly release: () => void } | { readonly ok: false; readonly held: InstallLock };

/**
 * Take the lock for this process, as `instance`. A process that holds it already keeps it, and its
 * `release` is then a no-op, so the outer holder releases. `adopt` is the pid this process inherits the
 * lock from (the staging process of a detached runner), which is not a refusal.
 */
export function takeInstallLock(deps: InstallLockDeps, dir: string, instance: string, adopt: number | null = null): InstallLockTaken {
  const before = readInstallLock(deps.files, dir);
  if (before !== null && before.pid === deps.pid) return { ok: true, release: () => undefined };
  const holder = before !== null && before.pid === adopt ? null : installLockHolder(deps, dir);
  if (holder !== null) return { ok: false, held: holder };
  deps.files.mkdirp(dir, 0o700);
  deps.files.write(lockFile(dir), `${JSON.stringify({ pid: deps.pid, at: deps.now(), instance })}\n`, 0o600);
  // Read back: two processes can both pass the check and both write, and the later write wins.
  const after = readInstallLock(deps.files, dir);
  if (after !== null && after.pid !== deps.pid) return { ok: false, held: after };
  return {
    ok: true,
    release: () => {
      if (readInstallLock(deps.files, dir)?.pid === deps.pid) deps.files.remove(lockFile(dir));
    },
  };
}
