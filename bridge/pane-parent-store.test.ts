import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { JsonValue } from "./json.ts";
import { coerceParentFile, PaneParentStore, parentFileIo, PARENT_ENTRY_MAX, PARENT_KEY_MAX, sameEntry, type ParentIo } from "./pane-parent-store.ts";

// The store of a person's parent choices (ADR 0205): its file round-trips, reads a damaged or newer file as no
// entry and never writes over a newer one, keeps its bounds, drops a gone child on the sweep, and writes 0600.

function memoryIo(start?: JsonValue): ParentIo & { readonly writes: string[] } {
  const writes: string[] = [];
  return {
    writes,
    read: async () => start,
    write: async (text) => {
      writes.push(text);
    },
  };
}

describe("the parent store", () => {
  test("round-trips an entry of each kind through its file", async () => {
    const io = memoryIo();
    const store = new PaneParentStore(io);
    await store.load();
    await store.set("default", "p2", { parent: "p1" });
    await store.set("default", "p3", { root: true });
    const written = io.writes.at(-1) ?? "";
    expect(JSON.parse(written)).toEqual({ v: 1, sessions: { default: { p2: { parent: "p1" }, p3: { root: true } } } });
    const again = new PaneParentStore(memoryIo(JSON.parse(written)));
    await again.load();
    expect(again.get("default", "p2")).toEqual({ parent: "p1" });
    expect(again.get("default", "p3")).toEqual({ root: true });
    expect(again.session("other")).toBeUndefined();
  });

  test("drops an entry, and a session with no entry left leaves the file", async () => {
    const io = memoryIo();
    const store = new PaneParentStore(io);
    await store.set("default", "p2", { parent: "p1" });
    await store.set("default", "p2", null);
    expect(store.session("default")).toBeUndefined();
    expect(JSON.parse(io.writes.at(-1) ?? "")).toEqual({ v: 1, sessions: {} });
  });

  test("a damaged file reads as no entry at all and never throws", async () => {
    const damaged: (JsonValue | undefined)[] = [undefined, null, "x", 3, [], { v: 1 }, { v: 1, sessions: [] }, { v: "1", sessions: {} }, { sessions: { a: { b: { parent: "c" } } } }];
    for (const bad of damaged) {
      const store = new PaneParentStore(memoryIo(bad));
      await store.load();
      expect(store.session("a")).toBeUndefined();
    }
  });

  test("reads every entry alone: a bad one is skipped, the good ones count", () => {
    const read = coerceParentFile({
      v: 1,
      sessions: {
        s: {
          ok: { parent: "p1" },
          root: { root: true },
          both: { parent: "p1", root: true },
          wrong: { root: false },
          number: { parent: 7 },
          empty: { parent: "" },
          long: { parent: "p".repeat(PARENT_KEY_MAX + 1) },
          self: { parent: "self" },
          text: "parent",
        },
        [""]: { a: { parent: "b" } },
      },
    });
    expect(read.newer).toBe(false);
    expect([...(read.sessions.get("s") ?? new Map()).entries()]).toEqual([
      ["ok", { parent: "p1" }],
      ["root", { root: true }],
    ]);
    expect(read.sessions.has("")).toBe(false);
  });

  test("a file of a newer Collie is read as no entry and never written over; a choice stays in memory", async () => {
    const io = memoryIo({ v: 2, sessions: { default: { p2: { under: "p1", why: "later form" } } } });
    const lines: string[] = [];
    const store = new PaneParentStore(io, (line) => lines.push(line));
    await store.load();
    expect(store.session("default")).toBeUndefined();
    await store.set("default", "p2", { parent: "p1" });
    expect(store.get("default", "p2")).toEqual({ parent: "p1" });
    await store.sweep("default", new Set());
    expect(io.writes).toEqual([]);
    expect(lines.some((line) => line.includes("newer"))).toBe(true);
  });

  test("keeps at most PARENT_ENTRY_MAX entries per session, the newest ones", async () => {
    const store = new PaneParentStore(memoryIo());
    for (let i = 0; i <= PARENT_ENTRY_MAX; i += 1) await store.set("default", `c${String(i)}`, { root: true });
    expect(store.session("default")?.size).toBe(PARENT_ENTRY_MAX);
    expect(store.get("default", "c0")).toBeUndefined();
    expect(store.get("default", `c${String(PARENT_ENTRY_MAX)}`)).toEqual({ root: true });
  });

  test("refuses a key it cannot store, and writes nothing for it", async () => {
    const io = memoryIo();
    const store = new PaneParentStore(io);
    expect(await store.set("default", "p".repeat(PARENT_KEY_MAX + 1), { root: true })).toBe(false);
    expect(await store.set("default", "p1", { parent: "q".repeat(PARENT_KEY_MAX + 1) })).toBe(false);
    expect(io.writes).toEqual([]);
  });

  test("the sweep drops the entries of gone children, keeps one whose parent is gone, and writes only when it dropped one", async () => {
    const io = memoryIo();
    const store = new PaneParentStore(io);
    await store.set("default", "kid", { parent: "gone-parent" });
    await store.set("default", "old", { root: true });
    await store.set("other", "x", { root: true });
    const writes = io.writes.length;
    await store.sweep("default", new Set(["kid", "old"]));
    expect(io.writes.length).toBe(writes);
    await store.sweep("default", new Set(["kid"]));
    expect(store.get("default", "kid")).toEqual({ parent: "gone-parent" });
    expect(store.get("default", "old")).toBeUndefined();
    // Another session's entries are not touched by this session's sweep.
    expect(store.get("other", "x")).toEqual({ root: true });
    expect(io.writes.length).toBe(writes + 1);
  });

  test("a session's map is the same object until it changes", async () => {
    const store = new PaneParentStore(memoryIo());
    await store.set("default", "p2", { parent: "p1" });
    const first = store.session("default");
    await store.sweep("default", new Set(["p2"]));
    expect(store.session("default")).toBe(first);
    await store.set("default", "p3", { root: true });
    expect(store.session("default")).not.toBe(first);
  });

  test("two entries are the same only when they say the same", () => {
    expect(sameEntry(undefined, undefined)).toBe(true);
    expect(sameEntry({ root: true }, { root: true })).toBe(true);
    expect(sameEntry({ parent: "a" }, { parent: "a" })).toBe(true);
    expect(sameEntry({ parent: "a" }, { parent: "b" })).toBe(false);
    expect(sameEntry({ parent: "a" }, { root: true })).toBe(false);
    expect(sameEntry(undefined, { root: true })).toBe(false);
  });
});

describe("the parent store's file on disk", () => {
  const dir = mkdtempSync(join(tmpdir(), "collie-pane-parents-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  test("is written atomically at mode 0600 and read back; a broken file reads as none", async () => {
    const io = parentFileIo(dir);
    const store = new PaneParentStore(io);
    await store.load();
    await store.set("default", "p2", { parent: "p1" });
    const file = join(dir, "pane-parents.json");
    // NTFS has no POSIX mode bits (stat() says 0o666), so the mode is read only where there are some.
    if (process.platform !== "win32") expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ v: 1, sessions: { default: { p2: { parent: "p1" } } } });
    const again = new PaneParentStore(parentFileIo(dir));
    await again.load();
    expect(again.get("default", "p2")).toEqual({ parent: "p1" });
    writeFileSync(file, "{ not json");
    const broken = new PaneParentStore(parentFileIo(dir));
    await broken.load();
    expect(broken.session("default")).toBeUndefined();
  });
});
