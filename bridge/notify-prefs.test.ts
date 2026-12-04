import { afterAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { DEFAULT_NOTIFY_PREFS, NotifyPrefsStore, coerceNotifyPrefs } from "./notify-prefs.ts";
import { loadConfig } from "./config.ts";
import { HOST } from "./host.ts";
import { ensureOwnerOnlyDir, isOwnerOnly, privateRoot } from "./owner-only.ts";

// Notify-type prefs own which agent statuses push. The coercion is pure; the merge + disk round-trip
// is verified through a throwaway temp state dir (mirrors snooze.test.ts / push.test.ts).

const dirs: string[] = [];
async function tempCfg() {
  const stateDir = await mkdtemp(join(tmpdir(), "collie-notify-prefs-"));
  dirs.push(stateDir);
  return { ...loadConfig(), stateDir };
}

afterAll(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })));
});

describe("coerceNotifyPrefs", () => {
  test("fills missing / non-boolean keys from defaults", () => {
    const defaults = { blocked: true, done: false, individual: true, updates: true, cache: false, machines: true, decisions: true, words: true, program: false };
    expect(coerceNotifyPrefs(undefined)).toEqual(defaults);
    expect(coerceNotifyPrefs(null)).toEqual(defaults);
    expect(coerceNotifyPrefs({})).toEqual(defaults);
    expect(coerceNotifyPrefs({ blocked: false })).toEqual({ ...defaults, blocked: false });
    expect(coerceNotifyPrefs({ done: true })).toEqual({ ...defaults, done: true });
    // `individual` defaults ON: a file that never named it gets the default, a stored false stays false.
    expect(coerceNotifyPrefs({ done: true }).individual).toBe(true);
    expect(coerceNotifyPrefs({ individual: false })).toEqual({ ...defaults, individual: false });
    // `updates` is a first-class key: an explicit false sticks, non-booleans fall back to the default.
    expect(coerceNotifyPrefs({ updates: false })).toEqual({ ...defaults, updates: false });
    // `cache` is the fourth, and the one that defaults OFF: an explicit true sticks.
    expect(coerceNotifyPrefs({ cache: true })).toEqual({ ...defaults, cache: true });
    // `machines` is the fifth, and defaults ON: a rule set per machine is the opt-in (ADR 0084).
    expect(coerceNotifyPrefs({ machines: false })).toEqual({ ...defaults, machines: false });
    // `decisions` is the sixth, and defaults ON: the poster's `now` is the opt-in, and the hill caps it.
    expect(coerceNotifyPrefs({ decisions: false })).toEqual({ ...defaults, decisions: false });
    // `words` is the seventh, and defaults ON: a needs-you push says what the agent waits on (ADR 0186).
    expect(coerceNotifyPrefs({ words: false })).toEqual({ ...defaults, words: false });
    expect(coerceNotifyPrefs({ words: "off" })).toEqual(defaults);
    expect(coerceNotifyPrefs({ blocked: "yes", done: 1, updates: 0, cache: "on", machines: 0, decisions: "no" })).toEqual(defaults);
  });
});

describe("NotifyPrefsStore", () => {
  test("defaults to blocked-on / done-off when nothing is saved", async () => {
    const store = new NotifyPrefsStore(await tempCfg());
    await store.load();
    expect(store.current()).toEqual(DEFAULT_NOTIFY_PREFS);
  });

  test("isNotifiable follows the current prefs; other statuses are never notifiable", async () => {
    const store = new NotifyPrefsStore(await tempCfg());
    await store.load();
    expect(store.isNotifiable("blocked")).toBe(true);
    expect(store.isNotifiable("done")).toBe(false);
    expect(store.isNotifiable("working")).toBe(false);
    expect(store.isNotifiable("idle")).toBe(false);
    await store.set({ done: true });
    expect(store.isNotifiable("done")).toBe(true);
  });

  test("set merges a partial patch, persists, and returns the updated prefs", async () => {
    const cfg = await tempCfg();
    const store = new NotifyPrefsStore(cfg);
    const updated = await store.set({ done: true, updates: false, cache: true, machines: false });
    expect(updated).toEqual({ blocked: true, done: true, individual: true, updates: false, cache: true, machines: false, decisions: true, words: true, program: false });

    // Round-trips through disk: a fresh store reloads the same values (survives a restart).
    const reloaded = new NotifyPrefsStore(cfg);
    await reloaded.load();
    expect(reloaded.current()).toEqual({ blocked: true, done: true, individual: true, updates: false, cache: true, machines: false, decisions: true, words: true, program: false });
  });

  test("current() returns a copy — callers can't mutate the store's state", async () => {
    const store = new NotifyPrefsStore(await tempCfg());
    await store.load();
    const snap = store.current();
    snap.blocked = false;
    expect(store.current()).toEqual(DEFAULT_NOTIFY_PREFS);
  });

  // Windows: the bridge gives the state dir an owner-only access list at start (M43 spec 04), and the
  // file the store writes inherits it. NTFS has no 0600, so the check reads that list instead.
  test("persists with owner-only (0600) permissions", async () => {
    const cfg = await tempCfg();
    if (process.platform === "win32") ensureOwnerOnlyDir(cfg.stateDir, HOST, { root: privateRoot("state"), repair: true });
    const store = new NotifyPrefsStore(cfg);
    await store.set({ blocked: false });
    if (process.platform === "win32") {
      expect(isOwnerOnly(join(cfg.stateDir, "notify-prefs.json"), HOST)).toEqual({ state: "private" });
      return;
    }
    const mode = (await stat(join(cfg.stateDir, "notify-prefs.json"))).mode & 0o777;
    expect(mode).toBe(0o600);
  });

  test("a partial saved file fills the missing key from defaults", async () => {
    const cfg = await tempCfg();
    await writeFile(join(cfg.stateDir, "notify-prefs.json"), JSON.stringify({ blocked: false }));
    const store = new NotifyPrefsStore(cfg);
    await store.load();
    expect(store.current()).toEqual({ blocked: false, done: false, individual: true, updates: true, cache: false, machines: true, decisions: true, words: true, program: false });
  });

  test("load tolerates a missing file (keeps defaults)", async () => {
    const store = new NotifyPrefsStore(await tempCfg());
    await store.load();
    expect(store.current()).toEqual(DEFAULT_NOTIFY_PREFS);
  });
});

describe("program notifications (ADR 0206)", () => {
  test("default off; a stored file without the key reads as off, a stored true stays on", () => {
    expect(DEFAULT_NOTIFY_PREFS.program).toBe(false);
    expect(coerceNotifyPrefs({ blocked: true, done: false }).program).toBe(false);
    expect(coerceNotifyPrefs({ program: true }).program).toBe(true);
    expect(coerceNotifyPrefs({ program: "yes" }).program).toBe(false);
  });
});
