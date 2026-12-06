import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { HOST, hostFor } from "../host.ts";
import {
  childPidsOf,
  createLinuxProc,
  fileKey,
  flockHolders,
  flocksOf,
  heldCandidates,
  MAX_LOCK_HOLDER_PIDS,
  mountDevice,
  pgrpOf,
  type LinuxProcFs,
  type ProcReader,
} from "./proc-locks.ts";

const temps: string[] = [];
afterAll(() => {
  for (const dir of temps) rmSync(dir, { recursive: true, force: true });
});

/** Linux's dev_t encoding of `<major>:<minor>`, the inverse of what fileKey decodes. */
function makedev(major: bigint, minor: bigint): bigint {
  return (minor & 0xffn) | ((major & 0xfffn) << 8n) | ((minor & ~0xffn) << 12n) | ((major & ~0xfffn) << 32n);
}

/** A folder with real files (realpath needs them), and a mount table that puts it on `0:36`, btrfs. */
function btrfsFolder(names: readonly string[]) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "collie-proc-locks-")));
  temps.push(dir);
  for (const name of names) writeFileSync(join(dir, name), "");
  const mounts = [
    "22 1 259:2 / / rw,relatime shared:1 - ext4 /dev/nvme0n1p2 rw",
    `61 22 0:36 /home ${dir.replaceAll(" ", "\\040")} rw,relatime shared:174 - btrfs /dev/mapper/luks rw,subvolid=257`,
  ].join("\n");
  return { dir, path: (name: string) => join(dir, name), mounts };
}

/** A reader whose lock rows are `table` and whose mount table is `mounts`. */
function reader(table: string, mounts: string | null | undefined): ProcReader {
  const proc: ProcReader = { flocks: async (pid) => flocksOf(table, pid) };
  if (mounts !== undefined) proc.mounts = async () => mounts;
  return proc;
}

/** A btrfs subvolume's anonymous device, as stat reports it: 0:57. */
const SUBVOLUME = makedev(0n, 57n);
const PID = 4242;

describe("mountDevice", () => {
  const table = [
    "22 1 259:2 / / rw - ext4 /dev/nvme0n1p2 rw",
    "61 22 0:36 /home /var/home rw shared:1 - btrfs /dev/sda1 rw",
    "62 61 0:40 / /var/home/a\\040b rw - tmpfs tmpfs rw",
    "63 22 0:41 / /var/home rw - tmpfs tmpfs rw",
    "garbage",
    "64 22 zz / /var/home/x rw - tmpfs tmpfs rw",
    "65 22 0:42 / relative rw - tmpfs tmpfs rw",
    "66 22 0:43 / /var/home/y",
  ].join("\n");

  test("names the deepest mount, the later of two at one point, and undoes escapes", () => {
    expect(mountDevice(table, "/etc/passwd")).toBe("259:2");
    expect(mountDevice(table, "/var/home/a b/file")).toBe("0:40");
    expect(mountDevice(table, "/var/home/ab")).toBe("0:41");
    expect(mountDevice(table, "/var/homework")).toBe("259:2");
  });

  test("skips rows of another shape", () => {
    expect(mountDevice(table, "/var/home/x/f")).toBe("0:41");
    expect(mountDevice(table, "/var/home/y/f")).toBe("0:41");
    expect(mountDevice("garbage\n\n", "/a")).toBeNull();
  });
});

describe("heldCandidates", () => {
  test("an exact device and inode match is a match", async () => {
    const dev = makedev(259n, 3n);
    const candidates = [
      { path: "/nowhere/a", dev, ino: 11n },
      { path: "/nowhere/b", dev, ino: 12n },
    ];
    const table = `1: FLOCK  ADVISORY  WRITE ${PID} 103:03:11 0 EOF`;
    expect(await heldCandidates(flocksOf(table, PID), candidates, reader(table, undefined))).toEqual([candidates[0]!]);
    expect(fileKey(dev, 11n)).toBe("259:3:11");
  });

  test("a btrfs-shaped row (the filesystem's device, the subvolume in stat) matches when unique", async () => {
    const { path, mounts } = btrfsFolder(["a.lock", "b.lock"]);
    const candidates = [
      { path: path("a.lock"), dev: SUBVOLUME, ino: 7n },
      { path: path("b.lock"), dev: SUBVOLUME, ino: 8n },
    ];
    // 00:24 is 0:36 in hex, as /proc/locks prints it.
    const table = `90: FLOCK  ADVISORY  WRITE ${PID} 00:24:7 0 EOF`;
    // A mount table names POSIX mount points. On Windows the folder's real path is `C:\...`, which no row holds, so
    // nothing matches (the product never asks there: `LINUX_PROC` answers null off Linux).
    const held = HOST.platform === "win32" ? [] : [candidates[0]!];
    expect(await heldCandidates(flocksOf(table, PID), candidates, reader(table, mounts))).toEqual(held);
  });

  test("an exact match anywhere turns the btrfs rule off", async () => {
    const { path, mounts } = btrfsFolder(["a.lock", "b.lock"]);
    const candidates = [
      { path: path("a.lock"), dev: SUBVOLUME, ino: 7n },
      { path: path("b.lock"), dev: SUBVOLUME, ino: 8n },
    ];
    const table = [`1: FLOCK  ADVISORY  WRITE ${PID} 00:24:7 0 EOF`, `2: FLOCK  ADVISORY  WRITE ${PID} 00:39:8 0 EOF`].join("\n");
    expect(await heldCandidates(flocksOf(table, PID), candidates, reader(table, mounts))).toEqual([candidates[1]!]);
  });

  test("two candidates with one inode number never match through the rule", async () => {
    const { path, mounts } = btrfsFolder(["a.lock", "b.lock"]);
    const candidates = [
      { path: path("a.lock"), dev: SUBVOLUME, ino: 7n },
      { path: path("b.lock"), dev: makedev(0n, 58n), ino: 7n },
    ];
    const table = `1: FLOCK  ADVISORY  WRITE ${PID} 00:24:7 0 EOF`;
    expect(await heldCandidates(flocksOf(table, PID), candidates, reader(table, mounts))).toEqual([]);
  });

  test("a lock held by another pid does not match", async () => {
    const { path, mounts } = btrfsFolder(["a.lock"]);
    const candidates = [{ path: path("a.lock"), dev: SUBVOLUME, ino: 7n }];
    const table = [`1: FLOCK  ADVISORY  WRITE 99 00:24:7 0 EOF`, `2: FLOCK  ADVISORY  WRITE 99 00:39:7 0 EOF`].join("\n");
    expect(await heldCandidates(flocksOf(table, PID), candidates, reader(table, mounts))).toEqual([]);
  });

  test("the same inode number on a device the mount table does not name does not match", async () => {
    const { path, mounts } = btrfsFolder(["a.lock"]);
    const candidates = [{ path: path("a.lock"), dev: SUBVOLUME, ino: 7n }];
    // 0:99 is some other anonymous filesystem (a tmpfs), the case a bare inode match let through.
    const table = `1: FLOCK  ADVISORY  WRITE ${PID} 00:63:7 0 EOF`;
    expect(await heldCandidates(flocksOf(table, PID), candidates, reader(table, mounts))).toEqual([]);
  });

  test("a file on a block device, a reader without a mount table, or an unreadable one get exact matches only", async () => {
    const { path, mounts } = btrfsFolder(["a.lock"]);
    const table = `1: FLOCK  ADVISORY  WRITE ${PID} 00:24:7 0 EOF`;
    const locked = flocksOf(table, PID);
    const onDisk = [{ path: path("a.lock"), dev: makedev(259n, 3n), ino: 7n }];
    expect(await heldCandidates(locked, onDisk, reader(table, mounts))).toEqual([]);
    const onSubvolume = [{ path: path("a.lock"), dev: SUBVOLUME, ino: 7n }];
    expect(await heldCandidates(locked, onSubvolume, reader(table, undefined))).toEqual([]);
    expect(await heldCandidates(locked, onSubvolume, reader(table, null))).toEqual([]);
    const failing: ProcReader = { flocks: async () => locked, mounts: () => Promise.reject(new Error("EACCES")) };
    expect(await heldCandidates(locked, onSubvolume, failing)).toEqual([]);
  });

  test("a file that is gone, or a path no mount holds, does not match", async () => {
    const { path, mounts } = btrfsFolder([]);
    const table = `1: FLOCK  ADVISORY  WRITE ${PID} 00:24:7 0 EOF`;
    const gone = [{ path: path("gone.lock"), dev: SUBVOLUME, ino: 7n }];
    expect(await heldCandidates(flocksOf(table, PID), gone, reader(table, mounts))).toEqual([]);
    const { path: elsewhere } = btrfsFolder(["a.lock"]);
    const unmounted = [{ path: elsewhere("a.lock"), dev: SUBVOLUME, ino: 7n }];
    expect(await heldCandidates(flocksOf(table, PID), unmounted, reader(table, "61 1 0:36 / /mnt/other rw - btrfs x rw"))).toEqual([]);
  });

  test("malformed and other-kind rows are ignored", async () => {
    const { path, mounts } = btrfsFolder(["a.lock"]);
    const candidates = [{ path: path("a.lock"), dev: SUBVOLUME, ino: 7n }];
    const table = [
      `1: POSIX  ADVISORY  WRITE ${PID} 00:24:7 0 EOF`,
      `2: -> FLOCK  ADVISORY  WRITE ${PID} 00:24:7 0 EOF`,
      `3: FLOCK  ADVISORY  READ  ${PID} 00:24:7 0 EOF`,
      `4: OFDLCK ADVISORY  WRITE -1 00:24:7 0 EOF`,
      `5: FLOCK  ADVISORY  WRITE ${PID} 00:24 0 EOF`,
      `6: FLOCK  ADVISORY  WRITE ${PID} xx:24:7 0 EOF`,
      "garbage",
    ].join("\n");
    expect(await heldCandidates(flocksOf(table, PID), candidates, reader(table, mounts))).toEqual([]);
  });
});

describe("pgrpOf", () => {
  test("reads field 5 (pgrp) after the last closing parenthesis in /proc/<pid>/stat", () => {
    expect(pgrpOf("23 (dsh-tui) S 22 20 1 0 20 0")).toBe(20);
    expect(pgrpOf("42 (node (worker) v2) S 41 10 1 0 10 0")).toBe(10);
  });

  test("returns null for malformed, truncated or non-positive pgrp values", () => {
    expect(pgrpOf("")).toBeNull();
    expect(pgrpOf("12 no-parens S 11 10")).toBeNull();
    expect(pgrpOf("12 (node) S 11")).toBeNull();
    expect(pgrpOf("12 (node) S 11 0")).toBeNull();
    expect(pgrpOf("12 (node) S 11 -5")).toBeNull();
    expect(pgrpOf("12 (node) S 11 abc")).toBeNull();
  });
});

describe("childPidsOf", () => {
  test("parses positive integer child pids and ignores malformed tokens", () => {
    expect(childPidsOf("11 12\t15\n")).toEqual([11, 12, 15]);
    expect(childPidsOf("")).toEqual([]);
    expect(childPidsOf("0 -4 abc 21")).toEqual([21]);
  });
});

describe("createLinuxProc", () => {
  function fakeFs(
    locks: string | null,
    stats: Record<number, string | null> = {},
    mounts: string | null = null,
    children: Record<number, readonly number[] | null> = {},
  ) {
    const statReads: number[] = [];
    const fs: LinuxProcFs = {
      readLocks: async () => locks,
      readStat: async (pid) => {
        statReads.push(pid);
        return stats[pid] ?? null;
      },
      readChildren: async (pid) => (pid in children ? children[pid]! : []),
      readMounts: async () => mounts,
    };
    return { statReads, fs };
  }

  test("pid scope reads only the pid's own locks and never inspects /proc/<pid>/stat", async () => {
    const table = [
      "1: FLOCK  ADVISORY  WRITE 10 103:03:11 0 EOF",
      "2: FLOCK  ADVISORY  WRITE 12 103:03:12 0 EOF",
    ].join("\n");
    const { fs, statReads } = fakeFs(table, { 12: "12 (dsh-tui) S 11 10 1 0 10 0" });
    const proc = createLinuxProc({ scope: "pid", fs, host: hostFor("linux") });
    expect([...(await proc.flocks(10) ?? [])]).toEqual(["259:3:11"]);
    expect(statReads).toEqual([]);
  });

  test("group scope unions the pid's locks and locks held by members of its process group", async () => {
    const table = [
      "1: FLOCK  ADVISORY  WRITE 10 103:03:10 0 EOF",
      "2: FLOCK  ADVISORY  WRITE 12 103:03:12 0 EOF",
      "3: FLOCK  ADVISORY  WRITE 15 103:03:15 0 EOF",
      "4: FLOCK  ADVISORY  WRITE 22 103:03:22 0 EOF",
    ].join("\n");
    const { fs, statReads } = fakeFs(
      table,
      {
        10: "10 (dsh-tui) S 1 10 1 0 10 0",
        11: "11 (dsh-tui.js) S 10 10 1 0 10 0",
        12: "12 (dsh-tui) S 11 10 1 0 10 0",
        // Child that moved into its own process group: excluded, mirroring lsof -p PID -g PID.
        15: "15 (detached) S 10 15 15 0 15 0",
        // Exited worker between /proc/locks and /proc/<pid>/stat: skipped without failing.
        22: null,
      },
      null,
      { 10: [11, 15], 11: [12, 22] },
    );
    let reads = 0;
    fs.readLocks = async () => (++reads === 1 ? table : table.split("\n").slice(0, -1).join("\n"));
    const proc = createLinuxProc({ scope: "group", fs, host: hostFor("linux") });
    expect([...(await proc.flocks(10) ?? [])].toSorted()).toEqual(["259:3:10", "259:3:12"]);
    expect(statReads[0]).toBe(10);
    expect(statReads.toSorted((a, b) => a - b)).toEqual([10, 11, 12, 15, 22]);
  });

  test("an unrelated unreadable live lock holder elsewhere on the machine does not hide the group's match", async () => {
    const table = [
      "1: FLOCK  ADVISORY  WRITE 12 103:03:12 0 EOF",
      "2: FLOCK  ADVISORY  WRITE 99 103:03:99 0 EOF",
    ].join("\n");
    // PID 99 is a live lock holder outside pid 10's process tree (e.g. a root daemon under hidepid).
    const { fs } = fakeFs(
      table,
      {
        10: "10 (dsh-tui) S 1 10 1 0 10 0",
        11: "11 (dsh-tui.js) S 10 10 1 0 10 0",
        12: "12 (host-entry) S 11 10 1 0 10 0",
        99: null,
      },
      null,
      { 10: [11], 11: [12] },
    );
    const proc = createLinuxProc({ scope: "group", fs, host: hostFor("linux") });
    expect([...(await proc.flocks(10) ?? [])]).toEqual(["259:3:12"]);
  });

  test("an unreadable live lock holder inside the pane's group fails closed", async () => {
    const table = [
      "1: FLOCK  ADVISORY  WRITE 10 103:03:10 0 EOF",
      "2: FLOCK  ADVISORY  WRITE 12 103:03:12 0 EOF",
      "3: FLOCK  ADVISORY  WRITE 14 103:03:14 0 EOF",
    ].join("\n");
    const { fs } = fakeFs(
      table,
      {
        10: "10 (dsh-tui) S 1 10 1 0 10 0",
        11: "11 (dsh-tui.js) S 10 10 1 0 10 0",
        12: "12 (host-entry) S 11 10 1 0 10 0",
        14: null,
      },
      null,
      { 10: [11], 11: [12, 14] },
    );
    const proc = createLinuxProc({ scope: "group", fs, host: hostFor("linux") });
    expect(await proc.flocks(10)).toBeNull();
  });

  test("a pid that does not lead its process group returns only its own locks without inspecting other holders", async () => {
    const table = [
      "1: FLOCK  ADVISORY  WRITE 10 103:03:10 0 EOF",
      "2: FLOCK  ADVISORY  WRITE 99 103:03:99 0 EOF",
    ].join("\n");
    const { fs, statReads } = fakeFs(table, {
      10: "10 (worker) S 5 5 5 0 5 0",
      99: null,
    });
    const proc = createLinuxProc({ scope: "group", fs, host: hostFor("linux") });
    expect([...(await proc.flocks(10) ?? [])]).toEqual(["259:3:10"]);
    expect(statReads).toEqual([10]);
  });

  test("an unreadable pane pid fails closed in group scope", async () => {
    const table = [
      "1: FLOCK  ADVISORY  WRITE 10 103:03:10 0 EOF",
      "2: FLOCK  ADVISORY  WRITE 12 103:03:12 0 EOF",
    ].join("\n");
    const { fs } = fakeFs(table, { 10: null, 12: "12 (host-entry) S 11 10 1 0 10 0" });
    const proc = createLinuxProc({ scope: "group", fs, host: hostFor("linux") });
    expect(await proc.flocks(10)).toBeNull();
  });

  test("a reparented live worker still in the group is matched when its stat is readable", async () => {
    const table = [
      "1: FLOCK  ADVISORY  WRITE 12 103:03:12 0 EOF",
      "2: FLOCK  ADVISORY  WRITE 99 103:03:99 0 EOF",
    ].join("\n");
    const { fs } = fakeFs(
      table,
      {
        10: "10 (dsh-tui) S 1 10 1 0 10 0",
        12: "12 (host-entry) S 1 10 1 0 10 0",
        99: null,
      },
      null,
      { 10: [] },
    );
    const proc = createLinuxProc({ scope: "group", fs, host: hostFor("linux") });
    expect([...(await proc.flocks(10) ?? [])]).toEqual(["259:3:12"]);
  });

  test("falls back to failing closed on an unreadable live holder when the group's children cannot be read", async () => {
    const table = [
      "1: FLOCK  ADVISORY  WRITE 12 103:03:12 0 EOF",
      "2: FLOCK  ADVISORY  WRITE 99 103:03:99 0 EOF",
    ].join("\n");
    const { fs } = fakeFs(
      table,
      {
        10: "10 (dsh-tui) S 1 10 1 0 10 0",
        12: "12 (host-entry) S 11 10 1 0 10 0",
        99: null,
      },
      null,
      { 10: null },
    );
    const proc = createLinuxProc({ scope: "group", fs, host: hostFor("linux") });
    expect(await proc.flocks(10)).toBeNull();
  });

  test("an exited short-lived child in the group does not make an unrelated unreadable holder fail closed", async () => {
    const table = [
      "1: FLOCK  ADVISORY  WRITE 12 103:03:12 0 EOF",
      "2: FLOCK  ADVISORY  WRITE 99 103:03:99 0 EOF",
    ].join("\n");
    const { fs } = fakeFs(
      table,
      {
        10: "10 (dsh-tui) S 1 10 1 0 10 0",
        12: "12 (host-entry) S 10 10 1 0 10 0",
        17: null,
        99: null,
      },
      null,
      { 10: [12, 17] },
    );
    let childReads10 = 0;
    const origChildren = fs.readChildren;
    fs.readChildren = async (pid) => (pid === 10 ? (++childReads10 === 1 ? [12, 17] : [12]) : origChildren(pid));
    const proc = createLinuxProc({ scope: "group", fs, host: hostFor("linux") });
    expect([...(await proc.flocks(10) ?? [])]).toEqual(["259:3:12"]);
  });

  test("group scope returns null without reading stat when /proc/locks is unreadable or exceeds the holder cap", async () => {
    const missing = fakeFs(null);
    const procMissing = createLinuxProc({ scope: "group", fs: missing.fs, host: hostFor("linux") });
    expect(await procMissing.flocks(10)).toBeNull();
    expect(missing.statReads).toEqual([]);

    const rows = Array.from(
      { length: MAX_LOCK_HOLDER_PIDS + 1 },
      (_, i) => `${i + 1}: FLOCK  ADVISORY  WRITE ${i + 100} 103:03:${i + 1} 0 EOF`,
    ).join("\n");
    const capped = fakeFs(rows);
    expect(flockHolders(rows).size).toBe(MAX_LOCK_HOLDER_PIDS + 1);
    const procCapped = createLinuxProc({ scope: "group", fs: capped.fs, host: hostFor("linux") });
    expect(await procCapped.flocks(10)).toBeNull();
    expect(capped.statReads).toEqual([]);
  });

  test("answers null off Linux", async () => {
    const { fs } = fakeFs("1: FLOCK  ADVISORY  WRITE 10 103:03:10 0 EOF", {}, "22 1 259:2 / / rw - ext4 /dev/sda1 rw");
    for (const platform of ["darwin", "win32"] as const) {
      const proc = createLinuxProc({ scope: "group", fs, host: hostFor(platform) });
      expect(await proc.flocks(10)).toBeNull();
      expect(await proc.mounts?.()).toBeNull();
    }
  });
});
