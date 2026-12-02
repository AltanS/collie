import { describe, expect, test } from "bun:test";

import { fakeExec, fakeFiles, HOME } from "./fakes.ts";
import { EXIT } from "./io.ts";
import { installLockDir, installLockHolder, readInstallLock, takeInstallLock } from "./install-lock.ts";
import { applyArgv, cmdApplyUpdate, cmdUpdate } from "./update.ts";
import { BINARY_APPLY, binaryHarness, FAKE_PID, INST } from "./update.rig.ts";

// ONE WRITER PER INSTALL (round 2 of the update scope fix, point 5).

const TEN_MIN = 10 * 60 * 1000;

describe("the per-install lock", () => {
  const at = (now: number, pid = 100, ps: Record<number, string> = {}) => ({
    files: fakeFiles({ "/inst/current/bin/collie": "" }),
    exec: fakeExec({ ps }),
    now: () => now,
    pid,
    staleAfterMs: TEN_MIN,
  });

  test("lives in the home state folder, keyed by the install root's real path, never inside the install", () => {
    const deps = at(0);
    const dir = installLockDir(HOME, "/inst", (p) => deps.files.realpath(p));
    expect(dir.startsWith(`${HOME}/.local/state/collie-install-locks/`)).toBe(true);
    expect(dir.startsWith("/inst")).toBe(false);
    // A trailing slash and a link to the same root name the same lock.
    expect(installLockDir(HOME, "/inst/", (p) => deps.files.realpath(p))).toBe(dir);
    expect(installLockDir(HOME, "/link-to-inst", (p) => (p === "/link-to-inst" ? "/inst" : deps.files.realpath(p)))).toBe(dir);
    expect(installLockDir(HOME, "/other", () => null)).not.toBe(dir);
  });

  test("one holder at a time: another pid is refused, the holder re-takes it, and release drops only its own", () => {
    const dir = "/locks/a";
    const first = at(1_000, 100);
    const taken = takeInstallLock(first, dir, "default");
    expect(taken.ok).toBe(true);
    expect(readInstallLock(first.files, dir)).toEqual({ pid: 100, at: 1_000, instance: "default" });
    // The same process again (the heal inside an in-place run): kept, and its release is a no-op.
    const again = takeInstallLock(first, dir, "default");
    expect(again.ok).toBe(true);
    if (again.ok) again.release();
    expect(readInstallLock(first.files, dir)?.pid).toBe(100);
    // Another instance's process, a minute later, while the holder lives.
    const second = { ...at(61_000, 200, { 100: "collie update" }), files: first.files };
    const refused = takeInstallLock(second, dir, "next");
    expect(refused).toEqual({ ok: false, held: { pid: 100, at: 1_000, instance: "default" } });
    if (taken.ok) taken.release();
    expect(readInstallLock(first.files, dir)).toBeNull();
  });

  test("stale-safe as the update lock: a dead pid frees it after ten minutes, a young dead pid still holds", () => {
    const dir = "/locks/b";
    const files = fakeFiles({});
    files.write(`${dir}/update.lock`, JSON.stringify({ pid: 100, at: 0, instance: "default" }));
    expect(installLockHolder({ ...at(60_000, 200), files }, dir)?.pid).toBe(100);
    expect(installLockHolder({ ...at(TEN_MIN, 200), files }, dir)).toBeNull();
    expect(takeInstallLock({ ...at(TEN_MIN, 200), files }, dir, "next").ok).toBe(true);
  });

  test("a runner adopts the lock of the process that handed off to it", () => {
    const dir = "/locks/c";
    const stager = at(1_000, 100, { 100: "collie update" });
    expect(takeInstallLock(stager, dir, "next").ok).toBe(true);
    const runner = { ...at(2_000, 300, { 100: "collie update" }), files: stager.files };
    expect(takeInstallLock(runner, dir, "next", 100).ok).toBe(true);
    expect(readInstallLock(stager.files, dir)?.pid).toBe(300);
  });
});

describe("the update paths take it", () => {
  const lockOf = (h: ReturnType<typeof binaryHarness>): string => `${installLockDir(h.deps.ctx.home, INST, (p) => h.files.realpath(p))}/update.lock`;

  test("the staging process takes it before the handoff, for the runner to adopt", async () => {
    const h = binaryHarness();
    await cmdUpdate(h.deps);
    expect(h.exec.ran.at(-1)?.command).toContain("_apply-update");
    expect(JSON.parse(h.files.read(lockOf(h)) ?? "{}")).toMatchObject({ pid: FAKE_PID });
  });

  test("a runner refuses to touch `current` while another instance holds it, and the swap's runner releases its own", async () => {
    const held = binaryHarness({ others: ["0.9.0"] });
    held.files.write(lockOf(held), JSON.stringify({ pid: 999, at: held.deps.now(), instance: "next" }));
    expect(await cmdApplyUpdate(held.deps, applyArgv({ ...BINARY_APPLY, handoff: FAKE_PID }))).toBe(EXIT.FAIL);
    expect(held.io.stderr.join("\n")).toContain("error: the instance next of this install is updating it — this runner will not touch `current`.");
    expect(held.restarts).toBe(0);

    const free = binaryHarness({ others: ["0.9.0"] });
    expect(await cmdApplyUpdate(free.deps, applyArgv({ ...BINARY_APPLY, handoff: FAKE_PID }))).toBe(EXIT.OK);
    expect(free.files.read(lockOf(free))).toBeNull();
  });
});
