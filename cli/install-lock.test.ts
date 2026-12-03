import { describe, expect, test } from "bun:test";
import { join, sep } from "node:path";

import { installLockInstance, installLockSentence, parseInstallLock } from "../bridge/install-lock-file.ts";
import { parseUpdateRun } from "../bridge/update-run.ts";
import { fakeExec, fakeFiles, HOME, STATE } from "./fakes.ts";
import { EXIT } from "./io.ts";
import { beatInstallLock, installLockDir, installLockHolder, markInstallLockChild, readInstallLock, takeInstallLock } from "./install-lock.ts";
import { idleRun, reduce, writeRun } from "./update-run.ts";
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
  });

  test("lives in the home state folder, keyed by the install root's real path, never inside the install", () => {
    const deps = at(0);
    const dir = installLockDir(HOME, "/inst", (p) => deps.files.realpath(p));
    expect(dir.startsWith(`${join(HOME, ".local", "state", "collie-install-locks")}${sep}`)).toBe(true);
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

  test("atomic: of two takers that both passed the check, the one whose create loses is refused with the winner", () => {
    const dir = "/locks/d";
    const loser = at(1_000, 200, { 100: "collie update" });
    const create = loser.files.create.bind(loser.files);
    // The other taker creates the file between this one's check and its create.
    loser.files.create = (p, text, mode) => {
      create(p, `${JSON.stringify({ pid: 100, at: 1_000, instance: "default" })}\n`, mode);
      return create(p, text, mode);
    };
    expect(takeInstallLock(loser, dir, "next")).toEqual({ ok: false, held: { pid: 100, at: 1_000, instance: "default" } });
    expect(readInstallLock(loser.files, dir)?.pid).toBe(100);
  });

  test("two takers of one stale lock: the second one's take lands between the first one's check and its rename, and exactly one holds", () => {
    const dir = "/locks/e";
    const files = fakeFiles({});
    files.write(`${dir}/update.lock`, JSON.stringify({ pid: 100, at: 0, instance: "gone" }));
    const a = { ...at(TEN_MIN, 200), files };
    const b = { ...at(TEN_MIN, 300), files };
    let bTook: ReturnType<typeof takeInstallLock> | null = null;
    const rename = files.rename.bind(files);
    // A has judged the lock stale; B takes the whole lock before A's rename runs.
    files.rename = (from, to) => {
      if (bTook === null && to.includes(".200.")) bTook = takeInstallLock(b, dir, "tree");
      rename(from, to);
    };
    const aTook = takeInstallLock(a, dir, "next");
    expect(bTook).toMatchObject({ ok: true });
    // A moved B's fresh lock aside by mistake, saw a text it did not judge, and put it back.
    expect(aTook).toEqual({ ok: false, held: { pid: 300, at: TEN_MIN, instance: "tree" } });
    expect(readInstallLock(files, dir)).toEqual({ pid: 300, at: TEN_MIN, instance: "tree" });
    // Nothing is left beside the lock.
    expect([...files.entries.keys()].filter((k) => k.startsWith(dir))).toEqual([`${dir}/update.lock`]);
  });

  test("two takers of one stale lock: the second one finds the path already moved and loses the create honestly", () => {
    const dir = "/locks/f";
    const files = fakeFiles({});
    files.write(`${dir}/update.lock`, JSON.stringify({ pid: 100, at: 0, instance: "gone" }));
    const a = { ...at(TEN_MIN, 200), files };
    const b = { ...at(TEN_MIN, 300), files };
    let bTook: ReturnType<typeof takeInstallLock> | null = null;
    const create = files.create.bind(files);
    // A has moved the stale lock away and deleted it; B (which judged the same stale text) runs now.
    files.create = (p, text, mode) => {
      if (bTook === null && text.includes('"pid":200')) {
        bTook = takeInstallLock(b, dir, "tree");
      }
      return create(p, text, mode);
    };
    const aTook = takeInstallLock(a, dir, "next");
    // B saw a free path and created; A's create then lost and names B.
    expect(bTook).toMatchObject({ ok: true });
    expect(aTook).toEqual({ ok: false, held: { pid: 300, at: TEN_MIN, instance: "tree" } });
  });

  test("the heartbeat: a run whose `at` is refreshed past the hour keeps its lock against a second taker", () => {
    const dir = "/locks/g";
    const holder = at(0, 100, { 100: "collie update" });
    const taken = takeInstallLock(holder, dir, "default");
    expect(taken.ok).toBe(true);
    // Phases begin at 50 and 100 minutes; the one hour counts from the last of them.
    beatInstallLock({ ...holder, now: () => 50 * 60_000 }, dir);
    beatInstallLock({ ...holder, now: () => 100 * 60_000 }, dir);
    const second = { ...at(140 * 60_000, 200, { 100: "collie update" }), files: holder.files };
    expect(takeInstallLock(second, dir, "next")).toEqual({ ok: false, held: { pid: 100, at: 100 * 60_000, instance: "default" } });
    // No temp file is left from the beats.
    expect([...holder.files.entries.keys()].filter((k) => k.startsWith(dir))).toEqual([`${dir}/update.lock`]);
  });

  test("a holder that stops refreshing is freed by the rules as before: gone after 10 minutes, any after 1 hour", () => {
    const live = at(0, 100, { 100: "collie update" });
    expect(takeInstallLock(live, "/locks/h", "default").ok).toBe(true);
    beatInstallLock({ ...live, now: () => 30 * 60_000 }, "/locks/h");
    // Alive, but 1 hour past its last heartbeat.
    expect(takeInstallLock({ ...at(90 * 60_000, 200, { 100: "collie update" }), files: live.files }, "/locks/h", "next").ok).toBe(true);
    const dead = at(0, 100);
    expect(takeInstallLock(dead, "/locks/i", "default").ok).toBe(true);
    beatInstallLock({ ...dead, now: () => 30 * 60_000 }, "/locks/i");
    expect(takeInstallLock({ ...at(39 * 60_000, 200), files: dead.files }, "/locks/i", "next").ok).toBe(false);
    expect(takeInstallLock({ ...at(40 * 60_000, 200), files: dead.files }, "/locks/i", "next").ok).toBe(true);
  });

  test("a heartbeat never writes over another holder's entry, also when that holder takes it during the beat", () => {
    const dir = "/locks/j";
    const files = fakeFiles({});
    files.write(`${dir}/update.lock`, JSON.stringify({ pid: 200, at: 5, instance: "tree" }));
    beatInstallLock({ ...at(10, 100), files }, dir);
    expect(readInstallLock(files, dir)).toEqual({ pid: 200, at: 5, instance: "tree" });
    // Its own entry, replaced by a taker between the beat's read and its swap.
    files.write(`${dir}/update.lock`, JSON.stringify({ pid: 100, at: 5, instance: "default" }));
    const write = files.write.bind(files);
    files.write = (p, text, mode) => {
      write(p, text, mode);
      if (p.endsWith(".beat")) write(`${dir}/update.lock`, JSON.stringify({ pid: 300, at: 7, instance: "next" }), 0o600);
    };
    beatInstallLock({ ...at(10, 100), files }, dir);
    expect(readInstallLock(files, dir)).toEqual({ pid: 300, at: 7, instance: "next" });
    expect([...files.entries.keys()].filter((k) => k.startsWith(dir))).toEqual([`${dir}/update.lock`]);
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
    expect(held.io.stderr.join("\n")).toContain("error: the instance collie-next of this install is updating it — this runner will not touch `current`.");
    expect(held.restarts).toBe(0);

    const free = binaryHarness({ others: ["0.9.0"] });
    expect(await cmdApplyUpdate(free.deps, applyArgv({ ...BINARY_APPLY, handoff: FAKE_PID }))).toBe(EXIT.OK);
    expect(free.files.read(lockOf(free))).toBeNull();
  });

  /** Another instance's process, alive, asking for the lock while this run is under way. */
  const otherTaker = (h: ReturnType<typeof binaryHarness>) => takeInstallLock({ files: h.files, exec: fakeExec({ ps: { [FAKE_PID]: "collie update" } }), now: h.deps.now, pid: 999 }, installLockDir(h.deps.ctx.home, INST, (p) => h.files.realpath(p)), "next");

  test("staging holds it from before the fetch: a second taker during staging is refused with this instance's name", async () => {
    const h = binaryHarness();
    const during: ReturnType<typeof otherTaker>[] = [];
    const download = h.deps.net.download;
    h.deps.net = {
      ...h.deps.net,
      download: (url, dest, opts) => {
        during.push(otherTaker(h));
        return download(url, dest, opts);
      },
    };
    expect(await cmdUpdate(h.deps)).toBe(EXIT.OK);
    expect(during).toEqual([{ ok: false, held: expect.objectContaining({ pid: FAKE_PID, instance: "default" }) }]);
  });

  test("a staging that ends without a handoff lets the lock go", async () => {
    const h = binaryHarness({ manifest: null });
    expect(await cmdUpdate(h.deps)).not.toBe(EXIT.OK);
    expect(h.files.read(lockOf(h))).toBeNull();
  });

  test("the terminal roll back holds it: a second taker during the roll back is refused, and it is free after", async () => {
    const h = binaryHarness({ others: ["0.9.0"], currentSays: "0.9.0" });
    const during: ReturnType<typeof otherTaker>[] = [];
    h.deps.restart = () => {
      during.push(otherTaker(h));
      return Promise.resolve(EXIT.OK);
    };
    expect(await cmdUpdate(h.deps, ["--rollback"])).toBe(EXIT.OK);
    expect(during).toEqual([{ ok: false, held: expect.objectContaining({ pid: FAKE_PID }) }]);
    expect(h.files.read(lockOf(h))).toBeNull();
  });

  test("a roll back is refused while another instance holds it, and the refusal says when a gone holder's lock clears", async () => {
    const h = binaryHarness({ others: ["0.9.0"], currentSays: "0.9.0" });
    h.files.write(lockOf(h), JSON.stringify({ pid: 999, at: h.deps.now(), instance: "next" }));
    expect(await cmdUpdate(h.deps, ["--rollback"])).toBe(EXIT.FAIL);
    const err = h.io.stderr.join("\n");
    expect(err).toContain("error: the instance collie-next of this install is updating it (pid 999). Nothing was changed.");
    expect(err).toMatch(/If that update is gone, the lock clears at \d\d:\d\d/);
    expect(h.link.ops).toEqual([]);
  });

  test("a runner refused after the bridge said 202 ends its run's record with the reason, under its run id", async () => {
    const h = binaryHarness({ others: ["0.9.0"] });
    h.files.write(lockOf(h), JSON.stringify({ pid: 999, at: h.deps.now(), instance: "next" }));
    const now = h.deps.now();
    const begun = reduce(idleRun(now), { kind: "begin", from: "1.0.0", to: "1.1.0", pid: FAKE_PID, runId: "run-7" }, now);
    writeRun(h.files, STATE, reduce(begun, { kind: "stage" }, now));
    h.files.write(`${STATE}/update.lock`, JSON.stringify({ pid: FAKE_PID, at: now }));
    expect(await cmdApplyUpdate(h.deps, applyArgv({ ...BINARY_APPLY, handoff: FAKE_PID }))).toBe(EXIT.FAIL);
    const run = parseUpdateRun(h.files.read(`${STATE}/update.json`));
    expect(run).toMatchObject({ state: "idle", runId: "run-7" });
    expect(run?.reason).toContain("the instance collie-next of this install is updating");
    // The state lock it inherited is let go, so the next tap is not refused on it.
    expect(h.files.read(`${STATE}/update.lock`)).toBeNull();
  });

  test("a run the phone started (`--run-id`) and the lock refuses says why in its record", async () => {
    const h = binaryHarness();
    h.files.write(lockOf(h), JSON.stringify({ pid: 999, at: h.deps.now(), instance: "next" }));
    expect(await cmdUpdate(h.deps, ["--run-id", "run-8"])).toBe(EXIT.FAIL);
    const run = parseUpdateRun(h.files.read(`${STATE}/update.json`));
    expect(run).toMatchObject({ state: "idle", runId: "run-8" });
    expect(run?.reason).toBe("the instance collie-next of this install is updating; nothing was changed");
  });
});

// THE LOCK FILE KEEPS THE 1.31-LINE FORM (the merge onto the instance full name, decision 4). The update
// fixes may ship on the 1.31 line, which knows only the short word, before the full name ships; the two
// builds must read each other's lock during an update and a roll back. So the file stores what the
// 1.31-line build stores, `{"pid":N,"at":MS,"instance":"<short word>"}` with `default` for the first
// instance, and the full name a person reads is made at print time.
describe("the lock file between this build and a 1.31-line build", () => {
  const lockOf = (h: ReturnType<typeof binaryHarness>): string => `${installLockDir(h.deps.ctx.home, INST, (p) => h.files.realpath(p))}/update.lock`;

  /** The lock file's text while staging runs, for the instance with the full name `name`. */
  async function textDuringStaging(name: string): Promise<string | null> {
    const h = binaryHarness();
    h.deps.ctx = { ...h.deps.ctx, instance: name };
    let seen: string | null = null;
    const download = h.deps.net.download;
    h.deps.net = {
      ...h.deps.net,
      download: (url, dest, opts) => {
        seen = h.files.read(lockOf(h));
        return download(url, dest, opts);
      },
    };
    expect(await cmdUpdate(h.deps)).toBe(EXIT.OK);
    return seen;
  }

  test("this build writes the 1.31-line bytes: the short word for a named instance, `default` for the first", async () => {
    expect(await textDuringStaging("collie-next")).toMatch(new RegExp(`^\\{"pid":${String(FAKE_PID)},"at":\\d+,"instance":"next"\\}\\n$`));
    expect(await textDuringStaging("collie")).toMatch(new RegExp(`^\\{"pid":${String(FAKE_PID)},"at":\\d+,"instance":"default"\\}\\n$`));
    // The same bytes the 1.31-line build's writer gives (`JSON.stringify({ pid, at, instance })` and a newline).
    expect(installLockInstance("collie-next")).toBe("next");
    expect(installLockInstance("collie")).toBe("default");
  });

  test("a lock a 1.31-line build wrote is read here, and named by its full name", () => {
    const named = parseInstallLock(`{"pid":999,"at":1000,"instance":"next"}\n`);
    expect(named).toEqual({ pid: 999, at: 1000, instance: "next" });
    expect(installLockSentence(named ?? { pid: 0, at: 0, instance: "" })).toBe("the instance collie-next of this install is updating");
    const first = parseInstallLock(`{"pid":999,"at":1000,"instance":"default"}\n`);
    expect(installLockSentence(first ?? { pid: 0, at: 0, instance: "" })).toBe("the instance collie of this install is updating");
    // With the optional `child` (round 5): read, and named the same way.
    const marked = parseInstallLock(`{"pid":999,"at":1000,"instance":"next","child":1001}\n`);
    expect(marked).toEqual({ pid: 999, at: 1000, instance: "next", child: 1001 });
    expect(installLockSentence(marked ?? { pid: 0, at: 0, instance: "" })).toBe("the instance collie-next of this install is updating");
  });

  test("the child's mark writes the 1.31-line bytes with `child`, and keeps the stored short word", () => {
    const files = fakeFiles({});
    const dir = "/locks/child";
    const parent = { files, exec: fakeExec({ ps: { 100: "collie update", 200: "collie _apply-update" } }), now: () => 1_000, pid: 100 };
    expect(takeInstallLock(parent, dir, installLockInstance("collie-next")).ok).toBe(true);
    expect(files.read(`${dir}/update.lock`)).toBe(`{"pid":100,"at":1000,"instance":"next"}\n`);
    markInstallLockChild({ ...parent, now: () => 2_000, pid: 200 }, dir, 100);
    expect(files.read(`${dir}/update.lock`)).toBe(`{"pid":100,"at":2000,"instance":"next","child":200}\n`);
  });

  test("a lock this build wrote is the form a 1.31-line build reads: its parser gives the short word back", async () => {
    const text = await textDuringStaging("collie-next");
    // `parseInstallLock` is the 1.31-line build's parser, unchanged by the merge.
    expect(parseInstallLock(text)).toMatchObject({ pid: FAKE_PID, instance: "next" });
  });
});
