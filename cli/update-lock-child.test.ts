import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { installLockDir as lockDirOnDisk, installLockHolderOnDisk } from "../bridge/install-lock-file.ts";
import { lockHolderAlive, parseUpdateLock, updateLockHeld, updateLockPath } from "../bridge/update-run.ts";
import { fakeExec, fakeFiles, ROOT, STATE } from "./fakes.ts";
import { beatInstallLock, installLockDir, installLockHolder, markInstallLockChild, readInstallLock, takeInstallLock } from "./install-lock.ts";
import { idleRun, reduce, writeRun } from "./update-run.ts";
import { clockTime, cmdApplyUpdate, cmdUpdateStatus } from "./update.ts";
import { harness } from "./update.rig.ts";

// Round 5 of the update scope fix, from the VM lab's U4, U5 and U6 (2026-12-02).

const TEN_MIN = 10 * 60 * 1000;
const scratch: string[] = [];
afterEach(() => {
  for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("U4: the lock holds while its parent OR its `_apply-update` child lives", () => {
  const deps = (now: number, pid: number, ps: Record<number, string>, files = fakeFiles({})) => ({ files, exec: fakeExec({ ps }), now: () => now, pid });

  test("a file with no `child` reads as before; with one, a dead parent and a live child still hold", () => {
    expect(parseUpdateLock('{"pid":100,"at":5}')).toEqual({ pid: 100, at: 5 });
    expect(parseUpdateLock('{"pid":100,"at":5,"child":101}')).toEqual({ pid: 100, at: 5, child: 101 });
    expect(parseUpdateLock('{"pid":100,"at":5,"child":"x"}')).toEqual({ pid: 100, at: 5 });
    const alive = (pid: number): boolean => pid === 101;
    expect(lockHolderAlive({ pid: 100, at: 0, child: 101 }, alive)).toBe(true);
    expect(lockHolderAlive({ pid: 100, at: 0 }, alive)).toBe(false);

    const dir = "/locks/c";
    const files = fakeFiles({});
    files.write(`${dir}/update.lock`, JSON.stringify({ pid: 100, at: 0, instance: "default", child: 101 }));
    // Past ten minutes the dead parent alone would free it; its live child holds it, up to the hour.
    expect(installLockHolder(deps(TEN_MIN + 1, 200, { 101: "bun cli/main.ts _apply-update" }, files), dir)?.child).toBe(101);
    expect(takeInstallLock(deps(TEN_MIN + 1, 200, { 101: "bun cli/main.ts _apply-update" }, files), dir, "next").ok).toBe(false);
    expect(installLockHolder(deps(60 * 60 * 1000, 200, { 101: "bun" }, files), dir)).toBeNull();
    // Both gone: the ten minute rule, as before.
    expect(installLockHolder(deps(TEN_MIN + 1, 200, {}, files), dir)).toBeNull();
  });

  test("the child marks its parent's entry with a beat; the parent's beat keeps the mark; another entry is left alone", () => {
    const dir = "/locks/d";
    const parent = deps(1_000, 100, {});
    expect(takeInstallLock(parent, dir, "hc").ok).toBe(true);
    const child = deps(2_000, 101, {}, parent.files);
    markInstallLockChild(child, dir, 100);
    expect(readInstallLock(parent.files, dir)).toEqual({ pid: 100, at: 2_000, instance: "hc", child: 101 });
    beatInstallLock({ ...parent, now: () => 3_000 }, dir);
    expect(readInstallLock(parent.files, dir)).toEqual({ pid: 100, at: 3_000, instance: "hc", child: 101 });
    // A lock some other process holds is not this child's to mark.
    markInstallLockChild(deps(4_000, 102, {}, parent.files), dir, 999);
    expect(readInstallLock(parent.files, dir)?.child).toBe(101);
  });

  test("the in-place `_apply-update` child writes the mark into both locks its parent holds, as it starts", async () => {
    const h = harness({ installed: "0.32.0" });
    const parent = 777;
    h.deps.ppid = parent;
    h.files.write(`${STATE}/update.lock`, JSON.stringify({ pid: parent, at: 1 }));
    const dir = installLockDir(h.deps.ctx.home, ROOT, (p) => h.files.realpath(p));
    h.files.write(`${dir}/update.lock`, JSON.stringify({ pid: parent, at: 1, instance: "default" }));
    await cmdApplyUpdate(h.deps);
    expect(parseUpdateLock(h.files.read(`${STATE}/update.lock`))?.child).toBe(h.deps.pid);
    expect(readInstallLock(h.files, dir)?.child).toBe(h.deps.pid);
  });

  test("the bridge's readers use the same rule, from real files in a scratch HOME", () => {
    const home = mkdtempSync(join(tmpdir(), "collie-lock-child-"));
    scratch.push(home);
    const root = join(home, "inst");
    mkdirSync(root);
    const dir = lockDirOnDisk(home, root, () => null);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "update.lock"), JSON.stringify({ pid: 100, at: 0, instance: "next", child: 101 }));
    const now = (): number => TEN_MIN + 1;
    expect(installLockHolderOnDisk(home, root, { alive: (pid) => pid === 101, now })?.instance).toBe("next");
    expect(installLockHolderOnDisk(home, root, { alive: () => false, now })).toBeNull();
    const state = join(home, "state");
    mkdirSync(state);
    writeFileSync(updateLockPath(state), JSON.stringify({ pid: 100, at: 0, child: 101 }));
    expect(updateLockHeld(state, (pid) => pid === 101, now)).toBe(true);
    expect(updateLockHeld(state, (pid) => pid === 102, now)).toBe(false);
  });
});

describe("U5: the clear time is never early", () => {
  test("rounded up to the next full minute; a time on the minute stays", () => {
    expect(clockTime(new Date(2026, 11, 2, 8, 3, 12).getTime())).toBe("08:04");
    expect(clockTime(new Date(2026, 11, 2, 8, 3, 0).getTime())).toBe("08:03");
    expect(clockTime(new Date(2026, 11, 2, 23, 59, 30).getTime())).toBe("00:00");
  });
});

describe("U6: `update --status` of a stuck record", () => {
  const stuck = (attempts: number) => {
    const h = harness({ installed: "1.33.0" });
    let run = reduce(idleRun(1), { kind: "begin", from: "1.32.0", to: "1.33.0", pid: 1, runId: null }, 1);
    for (const kind of ["stage", "restart", "verify"] as const) run = reduce(run, { kind }, 2);
    if (attempts > 0) {
      run = reduce(run, { kind: "fail", reason: "no answer", rollbackTo: "v1.32.0", recovery: "x", logTail: "" }, 3);
      run = reduce(run, { kind: "verify" }, 4);
    }
    const recovery = "COLLIE_INSTANCE=hc /inst/bin/collie update --to-tag v1.32.0 --downgrade";
    writeRun(h.files, STATE, reduce(run, { kind: "fail", reason: "the bridge did not come up on 1.33.0 after the update", rollbackTo: null, recovery, logTail: "" }, 5));
    cmdUpdateStatus(h.deps, []);
    return h.io.stdout;
  };

  test("a failed in-place update says no roll back ran, and names the command back", () => {
    const out = stuck(0);
    expect(out[0]).toBe("FAILED — 1.33.0 did not come up; nothing was rolled back");
    expect(out).toContain("  recover with: COLLIE_INSTANCE=hc /inst/bin/collie update --to-tag v1.32.0 --downgrade");
  });

  test("a staged run whose roll back ran and failed keeps its sentence", () => {
    expect(stuck(1)[0]).toBe("STUCK — 1.33.0 did not come up and neither did the rollback");
  });
});
