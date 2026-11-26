import { renameSync } from "node:fs";
import { rename } from "node:fs/promises";

// ── A RENAME OVER A LIVE FILE, TRIED AGAIN WHILE WINDOWS SAYS "NOT NOW" ───────────────────────────
//
// Windows refuses a rename over a file that another handle holds open (a reader of the old file) with
// EPERM, EACCES or EBUSY. The refusal lasts as long as the read: the Windows test VM saw 13 of 50 writes
// of `client-tokens.json` fail against a fast reader loop (2026-11-26), with the old file intact and no
// torn read. So a rename that replaces a file other processes read is tried again a few times, with a
// short pause that grows, about one second in all; then the last error is thrown as it came.

/** An error that means "another handle has the file open, try again", not "this cannot work". */
export function busyError<T>(err: T): boolean {
  return err instanceof Error && "code" in err && (err.code === "EPERM" || err.code === "EACCES" || err.code === "EBUSY");
}

/** How many times a busy rename is tried in all. */
export const BUSY_RENAME_TRIES = 10;

/** The pause after the n-th busy try (1-based): 20, 40, … 180 ms, 900 ms over the nine pauses. */
export function busyPauseMs(attempt: number): number {
  return 20 * attempt;
}

/** The rename and the pause a sync caller uses; a test swaps them. */
export interface RenameSyncSeams {
  readonly rename?: (from: string, to: string) => void;
  readonly pause?: (ms: number) => void;
}

/** Rename `from` onto `to`, trying again on a busy error ({@link busyError}); throws the last error. */
export function renameBusySync(from: string, to: string, seams: RenameSyncSeams = {}): void {
  const doRename = seams.rename ?? renameSync;
  const pause = seams.pause ?? Bun.sleepSync;
  for (let attempt = 1; attempt < BUSY_RENAME_TRIES; attempt += 1) {
    try {
      doRename(from, to);
      return;
    } catch (err) {
      if (!busyError(err)) throw err;
    }
    pause(busyPauseMs(attempt));
  }
  doRename(from, to);
}

/** The rename and the pause an async caller uses; a test swaps them. */
export interface RenameSeams {
  readonly rename?: (from: string, to: string) => Promise<void>;
  readonly pause?: (ms: number) => Promise<void>;
}

/** The async form of {@link renameBusySync}. */
export async function renameBusy(from: string, to: string, seams: RenameSeams = {}): Promise<void> {
  const doRename = seams.rename ?? rename;
  const pause = seams.pause ?? ((ms: number) => Bun.sleep(ms));
  for (let attempt = 1; attempt < BUSY_RENAME_TRIES; attempt += 1) {
    try {
      await doRename(from, to);
      return;
    } catch (err) {
      if (!busyError(err)) throw err;
    }
    await pause(busyPauseMs(attempt));
  }
  await doRename(from, to);
}
