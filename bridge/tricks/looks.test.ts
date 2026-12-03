import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { get, startReadRig, type ReadRig } from "./read.rig.ts";
import { TricksService, WATCH_WINDOW_MS } from "./service.ts";

// LOOKS: timers of tricks run only while someone looked lately. A client's tricks read counts as a look only
// when it says so (`looks=1`); without it the read is a quiet read. The rule of a paired device is the one it
// was: its read of `GET /api/tricks` (and its snapshot poll) counts, a token's read of that route does not.

const SOURCE = { rev: 1000, tricks: [], parts: [], order: [] };
const REPLY = { rev: 1000, tricks: [], parts: [], present: [] };

describe("a client's tricks read and the looks", () => {
  let rig: ReadRig;
  beforeAll(async () => {
    rig = await startReadRig(SOURCE, REPLY);
  });
  afterAll(() => rig.stop());

  async function looksAfter(path: string, who: Parameters<typeof get>[2]): Promise<{ status: number; looks: number }> {
    const before = rig.tricks.looks;
    const res = await get(rig, path, who);
    await res.arrayBuffer();
    return { status: res.status, looks: rig.tricks.looks - before };
  }

  test("`looks=1` counts once, for every caller the route serves", async () => {
    for (const who of ["read", "send", "control", "owner", "phone"] as const) {
      expect({ who, ...(await looksAfter("/api/tricks/parts?tier=text&schema=1&looks=1", who)) }).toEqual({ who, status: 200, looks: 1 });
    }
  });

  test("no `looks`, or `looks=0`, is a quiet read, also for a paired phone", async () => {
    for (const who of ["read", "owner", "phone"] as const) {
      expect({ who, ...(await looksAfter("/api/tricks/parts?tier=text&schema=1", who)) }).toEqual({ who, status: 200, looks: 0 });
      expect({ who, ...(await looksAfter("/api/tricks/parts?tier=rich&schema=1&looks=0", who)) }).toEqual({ who, status: 200, looks: 0 });
    }
  });

  test("a refused read never counts: a level below read, no token, or a query of another shape", async () => {
    for (const who of ["see", "local", "unknown", null] as const) {
      expect({ who, ...(await looksAfter("/api/tricks/parts?tier=text&schema=1&looks=1", who)) }).toEqual({ who, status: 403, looks: 0 });
    }
    expect(await looksAfter("/api/tricks/parts?tier=text&looks=1", "read")).toEqual({ status: 400, looks: 0 });
    expect(await looksAfter("/api/tricks/parts?tier=text&schema=1&looks=1&host=other", "read")).toEqual({ status: 400, looks: 0 });
  });

  test("a machine that runs no tricks, or schedules none, counts no look", async () => {
    for (const change of [{ gate: "Tricks do not run on a Windows machine yet." }, { runsElsewhere: true }] as const) {
      Object.assign(rig.tricks, change);
      try {
        expect(await looksAfter("/api/tricks/parts?tier=text&schema=1&looks=1", "read")).toEqual({ status: 404, looks: 0 });
      } finally {
        Object.assign(rig.tricks, { gate: null, runsElsewhere: false });
      }
    }
  });

  test("a read that fails answers 500 and counts no look", async () => {
    for (const fail of ["reject", "bad"] as const) {
      rig.tricks.failRead = fail;
      try {
        const res = await get(rig, "/api/tricks/parts?tier=text&schema=1&looks=1", "read");
        const before = rig.tricks.looks;
        const text = await res.text();
        expect({ fail, status: res.status, looks: rig.tricks.looks - before, ok: text.includes('"ok":true') }).toEqual({ fail, status: 500, looks: 0, ok: false });
      } finally {
        rig.tricks.failRead = null;
      }
    }
  });

  test("the paired device's rule is the one it was: its list read counts, a token's read of the list does not", async () => {
    expect(await looksAfter("/api/tricks", "phone")).toEqual({ status: 200, looks: 1 });
    for (const who of ["see", "read", "send", "control", "owner"] as const) {
      expect({ who, ...(await looksAfter("/api/tricks", who)) }).toEqual({ who, status: 200, looks: 0 });
    }
  });
});

describe("the service's own read is not a look", () => {
  const dirs: string[] = [];
  afterAll(async () => {
    await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })));
  });

  test("clientRead leaves `watched` as it was; a look opens the window for WATCH_WINDOW_MS", async () => {
    const root = await mkdtemp(join(tmpdir(), "collie-tricks-looks-"));
    dirs.push(root);
    await mkdir(join(root, "config"), { recursive: true });
    await mkdir(join(root, "state"), { recursive: true });
    const clock = { t: Date.parse("2026-11-08T09:00:00Z") };
    const service = new TricksService({
      configDir: join(root, "config"),
      stateDir: join(root, "state"),
      feature: { on: () => true },
      memberId: "lodge",
      env: { PATH: "/usr/bin:/bin" },
      now: () => clock.t,
      world: () => ({ machine: "desk", sessions: [], spaces: [] }),
      warn: () => undefined,
      revBase: 1000,
      officialEntries: () => [],
    });
    clock.t += WATCH_WINDOW_MS + 1;
    expect(service.watched()).toBe(false);
    await service.clientRead();
    expect(service.watched()).toBe(false);
    service.noteWatched();
    expect(service.watched()).toBe(true);
    clock.t += WATCH_WINDOW_MS;
    expect(service.watched()).toBe(false);
  });
});
