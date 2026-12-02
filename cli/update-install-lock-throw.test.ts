import { describe, expect, test } from "bun:test";

import { parseUpdateRun, updateLockPath } from "../bridge/update-run.ts";
import { STATE, type Scripted } from "./fakes.ts";
import { cmdUpdate } from "./update.ts";
import { GIT, harness, LS_REMOTE, MANAGED, SHALLOW, STAGED_TARGET, TAG_REMOTE } from "./update.rig.ts";

// THE VM LAB'S V1 (third pass of the update fixes, 2026-12-02). With the install lock's folder not writable
// (EACCES), `collie update` ended with the error, but its own per-state lock stayed, and the next update was
// refused for ten minutes by a lock nobody held. Every road that takes both locks frees the state lock when
// the install lock's take throws, and the run's record ends with the error, never as a run still staging.

const MOVES: NonNullable<Scripted["answers"]> = [
  ...MANAGED,
  [`${GIT} ls-remote --tags ${TAG_REMOTE}`, { stdout: LS_REMOTE }],
  [`${GIT} rev-parse HEAD`, { stdout: "a1a1a1a1\n" }],
  ...SHALLOW,
];

const EACCES = (): never => {
  throw Object.assign(new Error("EACCES: permission denied, open 'update.lock'"), { code: "EACCES" });
};

/** An in-place harness whose install lock folder this user cannot write; `unlock()` makes it writable again. */
function lockedOut() {
  const h = harness({ installed: "0.31.1", answers: MOVES });
  let locked = true;
  const raw = h.files;
  const blocked = (p: string): boolean => locked && p.includes("collie-install-locks");
  const files = {
    ...raw,
    write: (p: string, text: string, mode?: number) => (blocked(p) ? EACCES() : raw.write(p, text, mode)),
    mkdirp: (p: string, mode?: number) => (blocked(p) ? EACCES() : raw.mkdirp(p, mode)),
    rename: (from: string, to: string) => (blocked(to) ? EACCES() : raw.rename(from, to)),
  };
  return { ...h, deps: { ...h.deps, files }, unlock: () => (locked = false) };
}

describe("V1: an install lock take that throws frees the state lock", () => {
  test("a take that throws leaves no state lock, and the very next update is not refused by a left lock", async () => {
    const h = lockedOut();
    await expect(cmdUpdate(h.deps)).rejects.toThrow("EACCES");
    expect(h.files.read(updateLockPath(STATE))).toBeNull();
    h.unlock();
    await cmdUpdate(h.deps);
    expect(h.io.stderr.join("\n")).not.toContain("another update is in flight");
    expect(parseUpdateRun(h.files.read(`${STATE}/update.json`))).toMatchObject({ state: "done", to: STAGED_TARGET });
  });

  test("a run the phone started ends idle with the error under its run id, not as a run still staging", async () => {
    const h = lockedOut();
    await expect(cmdUpdate(h.deps, ["--run-id", "r-v1"])).rejects.toThrow("EACCES");
    const run = parseUpdateRun(h.files.read(`${STATE}/update.json`));
    expect(run).toMatchObject({ state: "idle", runId: "r-v1" });
    expect(run?.reason).toBe("could not take the install lock: EACCES: permission denied, open 'update.lock'; nothing was changed");
    expect(h.files.read(updateLockPath(STATE))).toBeNull();
  });
});
