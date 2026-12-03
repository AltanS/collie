import { afterAll, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { trickCodeHash } from "./code-hash.ts";
import { powersOfDir } from "./approved.ts";
import type { OfficialEntry } from "./official.ts";
import type { TrickOrigin } from "./origin.ts";
import { compareByName, isOfficialFolder, officialIds, trickOrder, type OrderedTrick } from "./order.ts";
import { OfficialTricks } from "./official-install.ts";
import { TRICKS_DIR } from "./paths.ts";
import { projectTrickRead } from "./read.ts";
import type { RunOutcome } from "./run.ts";
import { TricksService, type TricksServiceDeps } from "./service.ts";
import { TricksStore } from "./store.ts";
import { trickListRows } from "../../web/src/lib/tricks/list-order.ts";
import { parseTrickDocument } from "../../web/src/lib/tricks/schema.ts";
import { withSwitch, writeSwitches, type Switches } from "./switches.ts";

// THE ONE ORDER of tricks (order.ts): the official ones in the official list's order, then the others by a
// locale-blind lower-case name, then id, then host, by code unit. The service computes it and sends it; the
// state of a trick never moves it.

const t = (id: string, name: string, host = "here"): OrderedTrick => ({ id, name, host });

describe("compareByName", () => {
  test("a lower-case name by code unit, then id, then host", () => {
    const rows = [t("b", "beta"), t("a2", "Alpha"), t("a1", "alpha"), t("z", "Zulu"), t("u", "émile"), t("c", "Beta", "there"), t("c", "Beta", "away")];
    expect(rows.toSorted(compareByName).map((r) => `${r.id}@${r.host}`)).toEqual(["a1@here", "a2@here", "b@here", "c@away", "c@there", "z@here", "u@here"]);
  });

  test("the cleaned name: a leading zero-width or control character does not move a trick", () => {
    const rows = [t("b", "beta"), t("a", "\u200bAlpha"), t("c", "\u0007Charlie"), t("z", "\u202ezulu")];
    expect(rows.toSorted(compareByName).map((r) => r.id)).toEqual(["a", "b", "c", "z"]);
    // A name that cleans to nothing compares as its id.
    expect([t("m", "\u200b"), t("l", "lima")].toSorted(compareByName).map((r) => r.id)).toEqual(["l", "m"]);
  });

  test("blind to the locale: the same order whatever the runtime's language", () => {
    // A locale compare would put "é" beside "e"; the code unit puts it after "z", the same on every client.
    expect([t("e", "eve"), t("u", "émile"), t("z", "zed")].toSorted(compareByName).map((r) => r.id)).toEqual(["e", "z", "u"]);
  });
});

describe("trickOrder", () => {
  const tricks = [t("legs", "Browser leg"), t("clock", "Clock"), t("notes", "notes"), t("aaa", "Zebra"), t("weather", "Weather")];

  test("official first in the list's order, then the rest by name; an official id with no trick is left out", () => {
    expect(trickOrder(tricks, ["weather", "missing", "clock"])).toEqual(["weather", "clock", "legs", "notes", "aaa"]);
    expect(trickOrder(tricks, [])).toEqual(["legs", "clock", "notes", "weather", "aaa"]);
  });

  test("the order of the input never moves the answer, and each id comes once", () => {
    const official = ["weather", "clock", "weather"];
    const want = trickOrder(tricks, official);
    for (const shuffled of [tricks.toReversed(), [tricks[2], tricks[0], tricks[4], tricks[1], tricks[3]]]) {
      expect(trickOrder(shuffled.filter((x): x is OrderedTrick => x !== undefined), official)).toEqual(want);
    }
    expect(new Set(want).size).toBe(want.length);
  });

  test("a trick's state is not read: the same ids in the same order whatever else a row carries", () => {
    const on = tricks.map((x) => Object.assign(structuredClone(x), { on: true, state: "ok" }));
    const off = tricks.map((x) => Object.assign(structuredClone(x), { on: false, state: "failed" }));
    expect(trickOrder(on, ["clock"])).toEqual(trickOrder(off, ["clock"]));
  });
});

const COMMIT = "3f2a91c0d4e5f60718293a4b5c6d7e8f90a1b2c3";
const OLD_COMMIT = "1f2a91c0d4e5f60718293a4b5c6d7e8f90a1b2c3";
const HASH = "a".repeat(64);
const OLD_HASH = "b".repeat(64);
const REPO = "https://github.com/AltanS/collie-tricks";

function entry(id: string, hash = HASH): OfficialEntry {
  return { id, name: id, description: "d", repo: REPO, dir: id, commit: COMMIT, hash, extras: "c".repeat(64), rules: null, contract: 1, places: ["belt"], previous: [{ commit: OLD_COMMIT, hash: OLD_HASH }] };
}

function origin(id: string, commit = COMMIT, official = true): TrickOrigin {
  const record: TrickOrigin = { url: REPO, ref: null, commit, subdir: id, at: "2026-11-10T09:41:00.000Z" };
  if (official) record.official = true;
  return record;
}

describe("isOfficialFolder", () => {
  test("a listed origin whose code hashes to that version's hash", () => {
    expect(isOfficialFolder(entry("legs"), { origin: origin("legs"), codeHash: HASH })).toBe(true);
    expect(isOfficialFolder(entry("legs"), { origin: origin("legs", OLD_COMMIT), codeHash: OLD_HASH })).toBe(true);
  });

  test("anything else is the person's own", () => {
    const e = entry("legs");
    expect(isOfficialFolder(e, { origin: undefined, codeHash: HASH })).toBe(false);
    expect(isOfficialFolder(e, { origin: origin("legs"), codeHash: undefined })).toBe(false);
    // edited code
    expect(isOfficialFolder(e, { origin: origin("legs"), codeHash: "d".repeat(64) })).toBe(false);
    // the hash of the other version
    expect(isOfficialFolder(e, { origin: origin("legs", OLD_COMMIT), codeHash: HASH })).toBe(false);
    // a commit the list never named
    expect(isOfficialFolder(e, { origin: origin("legs", "9".repeat(40)), codeHash: HASH })).toBe(false);
    // a record with no official mark, another folder, another repository
    expect(isOfficialFolder(e, { origin: origin("legs", COMMIT, false), codeHash: HASH })).toBe(false);
    expect(isOfficialFolder(e, { origin: origin("other"), codeHash: HASH })).toBe(false);
    expect(isOfficialFolder(e, { origin: { ...origin("legs"), url: "https://github.com/someone/collie-tricks" }, codeHash: HASH })).toBe(false);
  });

  test("officialIds keeps the list's order and each id once", () => {
    const found = new Map([
      ["b", { origin: origin("b"), codeHash: HASH }],
      ["a", { origin: origin("a"), codeHash: HASH }],
      ["c", { origin: origin("c"), codeHash: "e".repeat(64) }],
    ]);
    expect(officialIds([entry("b"), entry("c"), entry("a"), entry("b"), entry("gone")], (id) => found.get(id))).toEqual(["b", "a"]);
  });
});

// The service: the order rides in the device answer of `GET /api/tricks` and in a client's read, from a real
// scan of a tricks folder.

const dirs: string[] = [];
afterAll(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })));
});

const T0 = Date.parse("2026-11-08T09:00:00Z");

interface Rig {
  configDir: string;
  stateDir: string;
  clock: { t: number };
  service: TricksService;
}

async function rig(extra: Partial<TricksServiceDeps>, stdout = "{}"): Promise<Rig> {
  const root = await mkdtemp(join(tmpdir(), "collie-tricks-order-"));
  dirs.push(root);
  const configDir = join(root, "config");
  const stateDir = join(root, "state");
  await mkdir(configDir, { recursive: true });
  await mkdir(stateDir, { recursive: true });
  const clock = { t: T0 };
  const outcome: RunOutcome = { kind: "exited", code: 0, stdout, stderr: "", ms: 5 };
  const service = new TricksService({
    configDir,
    stateDir,
    feature: { on: () => true },
    memberId: "lodge",
    env: { PATH: process.env.PATH ?? "/usr/bin:/bin" },
    now: () => clock.t,
    world: () => ({ machine: "desk", sessions: [], spaces: [] }),
    warn: () => undefined,
    revBase: 1000,
    run: () => Promise.resolve(outcome),
    ...extra,
  });
  return { configDir, stateDir, clock, service };
}

async function makeTrick(configDir: string, id: string, name: string, places = '["belt"]'): Promise<string> {
  const dir = join(configDir, TRICKS_DIR, id);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "trick.toml"), `id = "${id}"\nname = "${name}"\nrun = "./${id}.sh"\nevery = "30s"\nplaces = ${places}\n`);
  await writeFile(join(dir, `${id}.sh`), "#!/bin/sh\nprintf '{}'\n", { mode: 0o755 });
  return dir;
}

async function hashOf(dir: string): Promise<string> {
  const code = await trickCodeHash(dir);
  if (!code.ok) throw new Error("the folder does not hash");
  return code.hash;
}

/** The official list a rig's service reads, set after the folders exist. */
interface EntriesHolder {
  entries: OfficialEntry[];
}

/** Three tricks: `zed` added from the list at a listed version, `beta` from the list but edited, `alpha` by hand. */
async function threeTricks(extra: Partial<TricksServiceDeps> = {}): Promise<Rig> {
  const holder: EntriesHolder = { entries: [] };
  const r = await rig({ officialEntries: () => holder.entries, ...extra });
  const zed = await makeTrick(r.configDir, "zed", "Zed");
  await writeFile(join(zed, ".collie-origin.json"), JSON.stringify({ v: 1, ...origin("zed") }));
  const beta = await makeTrick(r.configDir, "beta", "Beta");
  await writeFile(join(beta, ".collie-origin.json"), JSON.stringify({ v: 1, ...origin("beta") }));
  await makeTrick(r.configDir, "alpha", "alpha");
  const betaListed = await hashOf(beta);
  await writeFile(join(beta, "beta.sh"), "#!/bin/sh\nprintf '{ }'\n", { mode: 0o755 });
  holder.entries = [entry("missing"), entry("beta", betaListed), entry("zed", await hashOf(zed))];
  return r;
}

describe("the service's order", () => {
  test("the device answer and a client's read carry the same order: official first, then by name", async () => {
    const r = await threeTricks();
    const reply = await r.service.reply(undefined);
    expect(reply.order).toEqual(["zed", "alpha", "beta"]);
    expect((await r.service.clientRead()).order).toEqual(["zed", "alpha", "beta"]);
    // The device answer gains `order` and nothing else.
    expect(Object.keys(reply).toSorted()).toEqual(["order", "parts", "present", "rev", "tricks"]);
    // The rows themselves keep the store's order; the order is a list of ids beside them.
    expect(reply.tricks.map((x) => x.id).toSorted()).toEqual(["alpha", "beta", "zed"]);
  });

  test("a machine that runs no tricks of its own names no official trick", async () => {
    const r = await threeTricks({ runsOn: () => ({ lead: "lead" }) });
    expect((await r.service.reply(undefined)).order).toEqual(["alpha", "beta", "zed"]);
  });

  test("a client's read starts no outside read, where the phone's list asks for the repositories' facts", async () => {
    const asked: string[][] = [];
    const r = await threeTricks({ repoFacts: { facts: () => undefined, want: (urls: Iterable<string>) => void asked.push([...urls]) } });
    await r.service.clientRead();
    expect(asked).toEqual([]);
    await r.service.reply(undefined);
    expect(asked.length).toBe(1);
  });

  test("switched off as a whole: the read names it and holds the list and no part; switched on, no `off` key", async () => {
    let on = true;
    const r = await threeTricks({ feature: { on: () => on } });
    expect("off" in (await r.service.clientRead())).toBe(false);
    on = false;
    const read = await r.service.clientRead();
    expect(read.off).toBe(true);
    expect(read.parts).toEqual([]);
    expect(read.tricks.map((row) => row.id).toSorted()).toEqual(["alpha", "beta", "zed"]);
  });

  test("parts inside a trick follow its document, and the tricks follow the order", async () => {
    const doc = JSON.stringify({
      v: 1,
      asOf: "2026-11-08T09:00:00Z",
      parts: [
        { at: "status", id: "zz", chip: { text: "z" } },
        { at: "belt", id: "aa", mark: { label: "a", intent: "x" } },
        { at: "dashboard", id: "mm", item: { label: "m" } },
      ],
    });
    const r = await rig({ officialEntries: () => [] }, doc);
    for (const [id, name] of [
      ["two", "Bee"],
      ["one", "Ant"],
    ] as const) {
      await makeTrick(r.configDir, id, name, '["belt", "status", "dashboard"]');
    }
    let switches: Switches = { on: new Map() };
    for (const id of ["one", "two"]) {
      const dir = join(dirname(r.stateDir), "config", TRICKS_DIR, id);
      switches = withSwitch(switches, id, true, "2026-11-08T09:00:00Z", await hashOf(dir), await powersOfDir(dir, id));
    }
    await writeSwitches(r.stateDir, switches);
    r.service.noteWatched();
    await r.service.refresh(true);
    await r.service.tick();
    await r.service.idle();
    const read = await r.service.clientRead();
    expect(read.order).toEqual(["one", "two"]);
    // In the answer, every part of `one` comes before any part of `two`, each in its document's order.
    const answer = projectTrickRead(read, { tier: "text", schema: 1, places: null });
    expect(answer.parts.map((p) => `${p.trick}/${p.part}`)).toEqual(["one/zz", "one/aa", "one/mm", "two/zz", "two/aa", "two/mm"]);
    expect(answer.tricks.map((x) => x.id)).toEqual(["one", "two"]);
    expect(read.parts.filter((p) => p.trick === "one").map((p) => p.part)).toEqual(["zz", "aa", "mm"]);
    expect(read.parts.filter((p) => p.trick === "two").map((p) => p.part)).toEqual(["zz", "aa", "mm"]);
  });
});

describe("a client's read holds this machine's tricks only", () => {
  test("a trick and a part the store holds for another host are not read", async () => {
    const r = await threeTricks();
    await r.service.clientRead();
    // The service's own store, as the scan left it: a test reaches past `private` to plant another host.
    const store = r.service["store"];
    expect(store).toBeInstanceOf(TricksStore);
    store.setInfo({ host: "other-machine", id: "ghost", name: "Ghost", icon: "plug", on: true, state: "ok", places: ["belt"] });
    const parsed = parseTrickDocument({ v: 1, asOf: "2026-11-08T09:00:00Z", parts: [{ at: "status", id: "far", chip: { text: "far away" } }] });
    store.applyDocument("other-machine", "alpha", parsed, { asOf: "2026-11-08T09:00:00Z", fresh: "90s" });
    // The store holds both now; the read the clients get does not.
    const all = store.reply(undefined, undefined, undefined, { bound: false });
    expect(all.tricks.some((x) => x.host === "other-machine")).toBe(true);
    expect(all.parts.some((x) => x.host === "other-machine")).toBe(true);
    const read = await r.service.clientRead();
    expect(read.tricks.map((x) => x.id).toSorted()).toEqual(["alpha", "beta", "zed"]);
    expect(read.tricks.every((x) => x.host === "lodge")).toBe(true);
    expect(read.parts.every((x) => x.host === "lodge")).toBe(true);
    expect(JSON.stringify(projectTrickRead(read, { tier: "rich", schema: 1, places: null })).includes("far away")).toBe(false);
  });
});

describe("one order on the bridge and on the phone", () => {
  test("Settings, Tricks draws the tricks in the service's order across the entry states", async () => {
    // Entries: one not added (absent), one added at the listed version, one edited (taken), one at the
    // previous version (update), and one trick added by hand.
    const holder: EntriesHolder = { entries: [] };
    const r = await rig({ officialEntries: () => holder.entries });
    const zed = await makeTrick(r.configDir, "zed", "Zed");
    await writeFile(join(zed, ".collie-origin.json"), JSON.stringify({ v: 1, ...origin("zed") }));
    const beta = await makeTrick(r.configDir, "beta", "Beta");
    await writeFile(join(beta, ".collie-origin.json"), JSON.stringify({ v: 1, ...origin("beta") }));
    const betaListed = await hashOf(beta);
    await writeFile(join(beta, "beta.sh"), "#!/bin/sh\nprintf '{ }'\n", { mode: 0o755 });
    const old = await makeTrick(r.configDir, "old", "Old");
    await writeFile(join(old, ".collie-origin.json"), JSON.stringify({ v: 1, ...origin("old", OLD_COMMIT) }));
    const oldEntry: OfficialEntry = { ...entry("old"), previous: [{ commit: OLD_COMMIT, hash: await hashOf(old) }] };
    await makeTrick(r.configDir, "alpha", "alpha");
    holder.entries = [entry("missing"), oldEntry, entry("beta", betaListed), entry("zed", await hashOf(zed))];
    const list = await new OfficialTricks({ configDir: r.configDir, stateDir: r.stateDir, env: {}, entries: () => holder.entries }).reply();
    expect(list.tricks.map((e) => [e.id, e.state])).toEqual([
      ["missing", "absent"],
      ["old", "update"],
      ["beta", "taken"],
      ["zed", "added"],
    ]);
    const reply = await r.service.reply(undefined);
    const read = await r.service.clientRead();
    expect(read.order).toEqual(reply.order ?? []);
    const drawn = trickListRows(reply.tricks.toReversed(), list, reply.order).flatMap((row) => (row.kind === "trick" ? [row.trick.id] : []));
    expect(drawn).toEqual([...read.order]);
    expect(projectTrickRead(read, { tier: "text", schema: 1, places: null }).tricks.map((x) => x.id)).toEqual(drawn);
  });
});
