import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { installLockDir, installLockFile } from "../bridge/install-lock-file.ts";
import { hostFor } from "../bridge/host.ts";
import { pluginRoot } from "../bridge/root.ts";
import { awaitStartedRun } from "../bridge/update-action.ts";
import { fakeExec, fakeFiles } from "./fakes.ts";
import { cmdInstallLock, INSTALL_LOCK_HELD_EXIT, readInstallLock } from "./install-lock.ts";
import { LOCK_HELD_EXIT, restartScript } from "./remote.ts";
import { restartVerdictOf, runningVersionOf } from "./snapshot-read.ts";
import { idleRun, reduce } from "./update-run.ts";

// Round 6 of the update scope fix, from the VM lab's second pass (R1, R2, R4; R3's guard is in
// `cli/bridge-behind.test.ts`).

// The crew push's member legs are `sh` scripts that run on a Linux or macOS member through ssh; Windows
// has no `/bin/sh` and no such leg, so the tests that run a leg in a real shell skip there.
const memberShell = test.skipIf(process.platform === "win32");

const scratch: string[] = [];
afterEach(() => {
  for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const tempDir = (tag: string): string => {
  const dir = mkdtempSync(join(tmpdir(), `collie-r6-${tag}-`));
  scratch.push(dir);
  return dir;
};

describe("R1: `collie _install-lock`, the crew push's door to the one lock", () => {
  const verb = (now: number, ps: Record<number, string>, files = fakeFiles({})) => {
    const out: string[] = [];
    return { out, deps: { files, exec: fakeExec({ ps }), now: () => now, home: "/home/op", root: "/inst", host: hostFor("linux"), out: (l: string) => void out.push(l) } };
  };

  test("take holds for the named pid; another take is refused with the holder's sentence; release drops only its own", () => {
    const a = verb(1_000, { 500: "sh -s" });
    expect(cmdInstallLock(["take", "500", "hc"], a.deps)).toBe(0);
    const dir = installLockDir("/home/op", "/inst", (p) => a.deps.files.realpath(p));
    expect(readInstallLock(a.deps.files, dir)).toEqual({ pid: 500, at: 1_000, instance: "hc" });
    const b = verb(2_000, { 500: "sh -s" }, a.deps.files);
    expect(cmdInstallLock(["take", "600", "default"], b.deps)).toBe(INSTALL_LOCK_HELD_EXIT);
    expect(b.out).toEqual(["the instance collie-hc of this install is updating"]);
    expect(cmdInstallLock(["release", "600"], b.deps)).toBe(0);
    expect(readInstallLock(a.deps.files, dir)?.pid).toBe(500);
    expect(cmdInstallLock(["release", "500"], b.deps)).toBe(0);
    expect(readInstallLock(a.deps.files, dir)).toBeNull();
    expect(cmdInstallLock(["hold"], b.deps)).toBe(2);
  });

  memberShell("the whole chain in a real shell: a member's restart leg is refused while a sibling holds the lock, and runs and releases when it is free", () => {
    const home = tempDir("home");
    const member = tempDir("member");
    // The member's binary: `_install-lock` is THIS checkout's real verb; `restart` leaves a mark and
    // copies the lock it ran under.
    const lock = installLockFile(installLockDir(home, pluginRoot(), (p) => realpathSync(p)));
    mkdirSync(join(member, "bin"));
    const binary = join(member, "bin", "collie");
    writeFileSync(
      binary,
      [
        "#!/bin/sh",
        `if [ "$1" = "_install-lock" ]; then shift; exec '${process.execPath}' '${join(pluginRoot(), "cli", "main.ts")}' _install-lock "$@"; fi`,
        `if [ "$1" = "restart" ]; then cp '${lock}' '${join(member, "seen")}'; touch '${join(member, "restarted")}'; exit 0; fi`,
        "exit 3",
        "",
      ].join("\n"),
    );
    chmodSync(binary, 0o755);
    const leg = () =>
      Bun.spawnSync(["/bin/sh", "-c", restartScript(member, "hc")], { env: { HOME: home, PATH: process.env.PATH ?? "/usr/bin:/bin" }, stdout: "pipe", stderr: "pipe" });

    // A sibling instance holds it: this test process, alive, a minute ago.
    mkdirSync(join(lock, ".."), { recursive: true });
    writeFileSync(lock, JSON.stringify({ pid: process.pid, at: Date.now() - 60_000, instance: "next" }));
    const refused = leg();
    expect(refused.exitCode).toBe(LOCK_HELD_EXIT);
    expect(refused.stderr.toString()).toContain("error: the instance collie-next of this install is updating; nothing was changed");
    expect(existsSync(join(member, "restarted"))).toBe(false);
    expect(JSON.parse(readFileSync(lock, "utf8")).instance).toBe("next");

    // Free: the leg takes it with its own shell's pid, restarts under it, and releases it.
    rmSync(lock);
    const free = leg();
    expect(free.exitCode).toBe(0);
    expect(existsSync(join(member, "restarted"))).toBe(true);
    expect(JSON.parse(readFileSync(join(member, "seen"), "utf8"))).toMatchObject({ instance: "hc" });
    expect(existsSync(lock)).toBe(false);
  }, 30_000);
});

describe("R2: what a bridge runs, also with no plain loopback door", () => {
  const marker = (build: string | null, pid: number) => ({
    bootedAt: 1, pid, mode: "peer" as const, roster: [], build, checkpointedAt: 1,
    anchoredGeneration: null, leadLastDialledAt: null, leadRefusedSecretAt: null, deposed: null, pairingCollision: null,
  });

  test("health first; else the runtime marker while it names its bridge; a 1.31 member's marker carries its build too", () => {
    const alive = (m: { readonly pid: number }): boolean => m.pid === 42;
    const health = { kind: "body" as const, text: '{"ok":true,"version":"1.35.0+bbb","deposed":false,"mode":"solo"}' };
    expect(runningVersionOf({ health, marker: marker("1.34.0+aaa", 42), trusted: alive })).toBe("1.35.0+bbb");
    // A crew member's listener answers nothing on plain HTTP.
    expect(runningVersionOf({ health: { kind: "silent" }, marker: marker("1.34.0+aaa", 42), trusted: alive })).toBe("1.34.0+aaa");
    // A dead pid's marker, or a marker from a build too old to name one: nothing.
    expect(runningVersionOf({ health: { kind: "silent" }, marker: marker("1.34.0+aaa", 43), trusted: alive })).toBeNull();
    expect(runningVersionOf({ health: { kind: "silent" }, marker: marker(null, 42), trusted: alive })).toBeNull();
    expect(runningVersionOf({ health: { kind: "silent" }, marker: null, trusted: alive })).toBeNull();
  });

  test("a member whose snapshot cannot be read still gives a verdict off what it runs, with no signal of its own", () => {
    expect(restartVerdictOf({ kind: "refused", status: 401 }, "1.34.0+aaa")).toEqual({ restartNeeded: false, restartCommand: null, running: "1.34.0+aaa" });
    expect(restartVerdictOf({ kind: "silent" })).toBeNull();
  });
});

describe("R4: the start's answer names the run it began", () => {
  test("the record with this run id once it is there, else null after the wait", async () => {
    const begun = reduce(idleRun(1), { kind: "begin", from: "1.34.0", to: "1.35.0", pid: 7, runId: "r-1" }, 1);
    let reads = 0;
    const read = () => (++reads < 3 ? null : begun);
    let slept = 0;
    const sleep = (): Promise<void> => {
      slept++;
      return Promise.resolve();
    };
    expect(await awaitStartedRun(read, "r-1", { waitMs: 2_000, sleep })).toBe(begun);
    expect(slept).toBe(2);
    // Another run's record is not this one's; with no wait it is one read.
    expect(await awaitStartedRun(() => begun, "r-2", { waitMs: 0, sleep })).toBeNull();
    expect(slept).toBe(2);
  });
});
