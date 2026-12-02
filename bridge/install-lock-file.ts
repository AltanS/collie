import { createHash } from "node:crypto";
import { readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";

import type { Host } from "./host.ts";
import { DEFAULT_INSTANCE, fullNameOf, storedInstanceValue } from "./instance-name.ts";
import { LOCK_MAX_HOLD_MS, lockHolderAlive, parseUpdateLock, pidIsAlive, STALE_AFTER_MS } from "./update-run.ts";

// THE PER-INSTALL LOCK'S FILE: where it lives, how it reads, and whether it holds. The bridge reads
// it before it answers an update or a roll back (so the phone hears who holds it), and the CLI takes
// it (`cli/install-lock.ts`). One place for the path and the rule, so the two never disagree.
//
// WHERE IT LIVES: `~/.local/state/collie-install-locks/<key>/update.lock`, `<key>` being the first 16
// hex digits of the SHA-256 of the install root's real path. Not in the install root: an in-place
// checkout is a git work tree (a stray file there is an untracked file in every `git status`), and a
// staged root's `current` and `versions/` are what the swap replaces. Not in an instance's state
// folder: that is per instance, which is the gap this closes. The home state folder is writable on
// every install kind that updates itself, and is the same folder for every instance of the user,
// whatever `COLLIE_STATE_DIR` each one sets.

/**
 * The lock on disk: who holds it (`pid`), since its last beat (`at`, ms since the epoch), for which
 * instance (`instance`, the name a person knows), and the `_apply-update` child working for it
 * (`child`, optional; see `UpdateLock.child`). The holder lives while `pid` or `child` lives.
 */
export interface InstallLock {
  readonly pid: number;
  readonly at: number;
  readonly instance: string;
  readonly child?: number;
}

/** The folder of the lock of the install at `installRoot` (see the comment at the top). */
export function installLockDir(home: string, installRoot: string, realpath: (path: string) => string | null): string {
  const real = realpath(installRoot) ?? installRoot;
  const key = createHash("sha256").update(real.replace(/[\\/]+$/, "")).digest("hex").slice(0, 16);
  return join(home, ".local", "state", "collie-install-locks", key);
}

/** The lock file inside {@link installLockDir}. */
export const installLockFile = (dir: string): string => join(dir, "update.lock");

/** The install root of the code at `root`: the folder above `versions/` for a staged or binary install, else `root`. */
export function installRootOf(root: string, host: Host): string {
  const parent = host.path.dirname(root);
  return host.path.basename(parent) === "versions" ? host.path.dirname(parent) : root;
}

/** A lock file's text read as a lock, or null when it is none. */
export function parseInstallLock(text: string | null): InstallLock | null {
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

/**
 * Does `held` still hold, at `now`? The update lock's own rule (`lockVerdict` in `cli/update-run.ts`):
 * a live holder for up to {@link LOCK_MAX_HOLD_MS}, a gone one for {@link STALE_AFTER_MS}.
 */
export function installLockHolds(held: InstallLock, now: number, alive: boolean): boolean {
  const age = now - held.at;
  if (age >= LOCK_MAX_HOLD_MS) return false;
  return alive || age < STALE_AFTER_MS;
}

/** `realpathSync`, null for a path that does not resolve. */
function realpathOrNull(p: string): string | null {
  try {
    return realpathSync(p);
  } catch {
    return null;
  }
}

/**
 * The holder of the lock of the install at `installRoot`, read from disk, when it holds against
 * `self`; null when there is no lock, it is `self`'s, or it no longer holds. What the bridge asks.
 */
export function installLockHolderOnDisk(
  home: string,
  installRoot: string,
  a: { readonly self?: number; readonly alive?: (pid: number) => boolean; readonly now?: () => number } = {},
): InstallLock | null {
  let text: string | null;
  try {
    text = readFileSync(installLockFile(installLockDir(home, installRoot, realpathOrNull)), "utf8");
  } catch {
    return null;
  }
  const held = parseInstallLock(text);
  if (held === null || held.pid === a.self) return null;
  return installLockHolds(held, (a.now ?? Date.now)(), lockHolderAlive(held, a.alive ?? pidIsAlive)) ? held : null;
}

/**
 * The word the lock file stores for the first instance. The file's form is the 1.31 line's: `instance`
 * holds the short word (`next`) or this word, so a build on either side of the instance name (ADR 0194)
 * reads the other's lock during an update and a roll back.
 */
export const LOCK_FIRST_INSTANCE = "default";

/** The `instance` field this build writes for the instance with the full name `name` ({@link LOCK_FIRST_INSTANCE}). */
export const installLockInstance = (name: string): string => storedInstanceValue(name) ?? LOCK_FIRST_INSTANCE;

/** The full name of the holder a lock names, for a person to read; the parser's fallback stays as it is. */
function holderName(stored: string): string {
  if (stored === "another instance") return stored;
  return stored === LOCK_FIRST_INSTANCE ? DEFAULT_INSTANCE : fullNameOf(stored);
}

/** "the instance collie-next of this install is updating": what the phone and the terminal are told. */
export const installLockSentence = (held: InstallLock): string => `the instance ${holderName(held.instance)} of this install is updating`;
