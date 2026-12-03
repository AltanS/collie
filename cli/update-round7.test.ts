import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { installLockDir, installLockFile, parseInstallLock } from "../bridge/install-lock-file.ts";
import { hostFor } from "../bridge/host.ts";
import { pluginRoot } from "../bridge/root.ts";
import { updateLockPath } from "../bridge/update-run.ts";
import { instanceOfProbe } from "./crew-update.ts";
import { fakeExec, fakeFiles } from "./fakes.ts";
import { cmdInstallLock, readInstallLock, takeInstallLock } from "./install-lock.ts";
import { installReleaseScript, LOCK_HELD_EXIT, restartScript } from "./remote.ts";
import { realExec, realFiles } from "./sys.ts";
import { markLockChild } from "./update-run.ts";

// Round 7 of the update scope fix: the reviewer's read of rounds 5 and 6. Point 1 is in
// `cli/sibling-bridges.test.ts` and `cli/update-heal.test.ts`, point 2 and the deputy's and `crew
// add`'s exit 29 (point 5) in `cli/crew-update.test.ts` and below, point 7 in
// `cli/context-exec.test.ts`.

// The crew push's member legs are `sh` scripts that run on a Linux or macOS member through ssh; Windows
// has no `/bin/sh` and no such leg, so the tests that run a leg in a real shell skip there. So does the
// read-only lock folder: Windows has no POSIX folder modes (`chmod 0o500` leaves it writable).
const memberShell = test.skipIf(process.platform === "win32");

const scratch: string[] = [];
afterEach(() => {
  for (const dir of scratch.splice(0)) {
    try {
      chmodSync(dir, 0o700);
    } catch {
      /* gone */
    }
    rmSync(dir, { recursive: true, force: true });
  }
});
const tempDir = (tag: string): string => {
  const dir = mkdtempSync(join(tmpdir(), `collie-r7-${tag}-`));
  scratch.push(dir);
  return dir;
};

const verb = (now: number, ps: Record<number, string>, files = fakeFiles({})) => {
  const out: string[] = [];
  return { out, deps: { files, exec: fakeExec({ ps }), now: () => now, home: "/home/op", root: "/inst", host: hostFor("linux"), out: (l: string) => void out.push(l) } };
};

describe("point 3: `collie _install-lock beat <pid> [<child>]`", () => {
  test("beat moves only the holder's own `at`, and records the build's process as `child`", () => {
    const a = verb(1_000, { 500: "sh -s" });
    expect(cmdInstallLock(["take", "500", "hc"], a.deps)).toBe(0);
    const dir = installLockDir("/home/op", "/inst", (p) => a.deps.files.realpath(p));
    const later = verb(5_000, { 500: "sh -s" }, a.deps.files);
    expect(cmdInstallLock(["beat", "500", "777"], later.deps)).toBe(0);
    expect(readInstallLock(a.deps.files, dir)).toEqual({ pid: 500, at: 5_000, instance: "hc", child: 777 });
    // A plain beat keeps the child; another pid's beat changes nothing.
    expect(cmdInstallLock(["beat", "500"], verb(6_000, {}, a.deps.files).deps)).toBe(0);
    expect(cmdInstallLock(["beat", "600", "1"], verb(9_000, {}, a.deps.files).deps)).toBe(0);
    expect(readInstallLock(a.deps.files, dir)).toEqual({ pid: 500, at: 6_000, instance: "hc", child: 777 });
    expect(cmdInstallLock(["beat", "500", "x"], later.deps)).toBe(2);
  });
});

describe("point 6: a lock that cannot be written refuses the leg, as `collie update` refuses", () => {
  test("the verb says why and exits 1 where `takeInstallLock` throws", () => {
    const files = fakeFiles({});
    const broken = {
      ...files,
      mkdirp: () => {
        throw new Error("EACCES: permission denied, mkdir '/home/op/.local/state'");
      },
    };
    const a = verb(1_000, {}, broken);
    expect(cmdInstallLock(["take", "500", "hc"], a.deps)).toBe(1);
    expect(a.out).toEqual(["could not take the install lock: EACCES: permission denied, mkdir '/home/op/.local/state'"]);
  });

  memberShell("in a real shell: the same read-only lock folder stops the member's own update (`takeInstallLock` throws) and the crew leg (exit 29), nothing changed", () => {
    const home = tempDir("home");
    const member = tempDir("member");
    const dir = installLockDir(home, pluginRoot(), (p) => realpathSync(p));
    // The folder above the lock's own exists and nobody may write into it.
    const parent = join(dir, "..");
    mkdirSync(parent, { recursive: true });
    chmodSync(parent, 0o500);
    scratch.push(parent);
    // The member's own `collie update`: its take throws, and `run` (cli/program.ts) turns that into exit 1.
    const deps = { files: realFiles, exec: realExec(process.env, home), now: () => Date.now(), pid: process.pid };
    expect(() => takeInstallLock(deps, dir, "hc")).toThrow();
    // The crew leg, with the member's real verb.
    const binary = memberBinary(member, ["exit 0"]);
    const leg = Bun.spawnSync(["/bin/sh", "-c", restartScript(member, "hc")], { env: { HOME: home, PATH: process.env.PATH ?? "/usr/bin:/bin" }, stdout: "pipe", stderr: "pipe" });
    expect(leg.exitCode).toBe(LOCK_HELD_EXIT);
    expect(leg.stderr.toString()).toContain("error: could not take the install lock: ");
    expect(leg.stderr.toString()).toContain("; nothing was changed");
    expect(existsSync(join(member, "restarted"))).toBe(false);
    expect(binary).toContain("collie");
  }, 30_000);

  memberShell("only exit 2 (a binary older than the verb) means no lock there: the leg goes on", () => {
    for (const [code, goesOn] of [[2, true], [1, false], [127, false]] as const) {
      const member = tempDir("member");
      writeFileSync(join(mkdirP(join(member, "bin")), "collie"), [
        "#!/bin/sh",
        `if [ "$1" = "_install-lock" ]; then echo "usage or worse"; exit ${String(code)}; fi`,
        `if [ "$1" = "restart" ]; then touch '${join(member, "restarted")}'; exit 0; fi`,
        "",
      ].join("\n"));
      chmodSync(join(member, "bin", "collie"), 0o755);
      const leg = Bun.spawnSync(["/bin/sh", "-c", restartScript(member, "hc")], { stdout: "pipe", stderr: "pipe" });
      expect(leg.exitCode).toBe(goesOn ? 0 : LOCK_HELD_EXIT);
      expect(existsSync(join(member, "restarted"))).toBe(goesOn);
    }
  });
});

describe.skipIf(process.platform === "win32")("points 3 and 4 in a real shell, on the release leg", () => {
  /** The release leg for `member`, with `installer` as the installer it runs. */
  const releaseLeg = (member: string, installer: string): string =>
    installReleaseScript({ installRoot: member, tag: "v1.2.3", repo: "AltanS/collie", version: "1.2.3", instance: "hc" }).replace("#__COLLIE_STDIN__", () => installer);

  test("the installer's own pid is the lock's `child` while it runs; the leg releases the lock at its end", async () => {
    const home = tempDir("home");
    const member = tempDir("member");
    const lock = installLockFile(installLockDir(home, pluginRoot(), (p) => realpathSync(p)));
    memberBinary(member, ["exit 0"]);
    const installer = [
      "sleep 1",
      `cp '${lock}' '${join(member, "seen")}'`,
      `echo $$ > '${join(member, "installer.pid")}'`,
      'mkdir -p "$COLLIE_DIR/current/bin"',
      'cp "$COLLIE_DIR/bin/collie" "$COLLIE_DIR/current/bin/collie"',
    ].join("\n");
    const proc = Bun.spawn(["/bin/sh", "-c", releaseLeg(member, installer)], { env: { HOME: home, PATH: process.env.PATH ?? "/usr/bin:/bin" }, stdout: "pipe", stderr: "pipe" });
    expect(await proc.exited).toBe(0);
    const seen = JSON.parse(readFileSync(join(member, "seen"), "utf8"));
    expect(seen).toMatchObject({ pid: proc.pid, instance: "hc", child: Number(readFileSync(join(member, "installer.pid"), "utf8").trim()) });
    expect(await new Response(proc.stdout).text()).toContain("collie-install:version=1.2.3");
    expect(existsSync(lock)).toBe(false);
  }, 30_000);

  test("TERM ends the leg at once: it does not go on to the next step, and the lock stays with the build that still runs", async () => {
    const home = tempDir("home");
    const member = tempDir("member");
    const lock = installLockFile(installLockDir(home, pluginRoot(), (p) => realpathSync(p)));
    memberBinary(member, ["exit 0"]);
    const installer = ["sleep 20"].join("\n");
    const proc = Bun.spawn(["/bin/sh", "-c", releaseLeg(member, installer)], { env: { HOME: home, PATH: process.env.PATH ?? "/usr/bin:/bin" }, stdout: "pipe", stderr: "pipe" });
    // Wait for the beat that records the installer as `child`.
    let child = 0;
    for (let i = 0; i < 200 && child === 0; i++) {
      await Bun.sleep(50);
      child = parseInstallLock(existsSync(lock) ? readFileSync(lock, "utf8") : null)?.child ?? 0;
    }
    expect(child).toBeGreaterThan(0);
    const t0 = Date.now();
    process.kill(proc.pid, "SIGTERM");
    expect(await proc.exited).toBe(143);
    expect(Date.now() - t0).toBeLessThan(10_000);
    // The build still runs, so its lock is still there, naming it.
    expect(JSON.parse(readFileSync(lock, "utf8"))).toMatchObject({ pid: proc.pid, child });
    // Stopped before stderr is read: the installer writes to the leg's stderr, so the pipe stays open
    // until it ends, and a read first would wait out its whole sleep.
    process.kill(child, "SIGKILL");
    const stderr = await new Response(proc.stderr).text();
    // The step after the installer never ran (it would say "the install left no binary").
    expect(stderr).not.toContain("left no binary");
  }, 30_000);
});

describe("point 8", () => {
  test("markLockChild writes through a temp file and a rename, over the parent's entry only", () => {
    const files = fakeFiles({});
    const path = updateLockPath("/state");
    files.write(path, `${JSON.stringify({ pid: 10, at: 1 })}\n`);
    markLockChild(files, "/state", { parent: 10, child: 11, now: 5 });
    expect(JSON.parse(files.read(path) ?? "")).toEqual({ pid: 10, at: 5, child: 11 });
    expect([...files.entries.keys()].filter((k) => k.startsWith(`${path}.`))).toEqual([]);
    // Another holder's entry is left alone.
    files.write(path, `${JSON.stringify({ pid: 20, at: 1 })}\n`);
    markLockChild(files, "/state", { parent: 10, child: 11, now: 6 });
    expect(JSON.parse(files.read(path) ?? "")).toEqual({ pid: 20, at: 1 });
  });

  test("a member `crew add --instance hc` made in the plain folder is named hc, not default", () => {
    expect(instanceOfProbe({ configdir: "/home/pat/.config/herdr/plugins/config/herdr.collie", envinstance: "hc" })).toBe("hc");
    expect(instanceOfProbe({ configdir: "/home/pat/.config/herdr/plugins/config/herdr.collie", envinstance: "" })).toBe("default");
    expect(instanceOfProbe({ configdir: "/cfg/herdr.collie-next", envinstance: "" })).toBe("next");
    // A value that is not a name falls back to the folder.
    expect(instanceOfProbe({ configdir: "/cfg/herdr.collie-next", envinstance: "a b" })).toBe("next");
  });
});

/** `dir`, made. */
function mkdirP(dir: string): string {
  mkdirSync(dir, { recursive: true });
  return dir;
}

/**
 * The member's binary at `<member>/bin/collie`: `_install-lock` is THIS checkout's real verb, `version`
 * says 1.2.3, `restart` leaves a mark, anything else runs `rest`.
 */
function memberBinary(member: string, rest: readonly string[]): string {
  const binary = join(mkdirP(join(member, "bin")), "collie");
  writeFileSync(
    binary,
    [
      "#!/bin/sh",
      `if [ "$1" = "_install-lock" ]; then shift; exec '${process.execPath}' '${join(pluginRoot(), "cli", "main.ts")}' _install-lock "$@"; fi`,
      'if [ "$1" = "version" ]; then echo 1.2.3; exit 0; fi',
      `if [ "$1" = "restart" ]; then touch '${join(member, "restarted")}'; exit 0; fi`,
      ...rest,
      "",
    ].join("\n"),
  );
  chmodSync(binary, 0o755);
  return binary;
}
