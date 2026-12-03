import { afterAll, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

import { asJsonObject, parseJsonObject } from "../../web/src/lib/json.ts";
import { trickCodeHash } from "./code-hash.ts";
import { powersOfDir } from "./approved.ts";
import type { OfficialEntry } from "./official.ts";
import { TRICKS_DIR } from "./paths.ts";
import type { TrickReadAnswer } from "./read.ts";
import { get, startReadRig, type ReadRig } from "./read.rig.ts";
import type { RunOutcome, RunSpec } from "./run.ts";
import { TricksService, WATCH_WINDOW_MS } from "./service.ts";
import { withSwitch, writeSwitches, type Switches } from "./switches.ts";

// THE READ END TO END: the real tricks service and its store behind the real route on the front door. Real
// trick folders (one added from the official list, two of the person's own), real runs through a stand-in
// runner that prints each trick's document, and a token at `read`. Then the quiet read: a read with no `looks`
// starts no program, however often it comes.

const dirs: string[] = [];
afterAll(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })));
});

const T0 = Date.parse("2026-11-08T09:00:00Z");
const ASOF = "2026-11-08T09:00:00Z";
const COMMIT = "3f2a91c0d4e5f60718293a4b5c6d7e8f90a1b2c3";
const REPO = "https://github.com/AltanS/collie-tricks";
/** The one agent session of this machine, which a part may bind to. */
const SESSION = "lodge:w6X:3";

/** Each trick's document, by trick id. A trick may print another document on a later run. */
type Documents = Map<string, string>;

const doc = (parts: unknown[], v = 1): string => JSON.stringify({ v, asOf: ASOF, parts });

async function makeTrick(configDir: string, id: string, name: string, places: string, contract = 1): Promise<string> {
  const dir = join(configDir, TRICKS_DIR, id);
  await mkdir(join(dir, "media"), { recursive: true });
  await writeFile(join(dir, "trick.toml"), `id = "${id}"\nname = "${name}"\nrun = "./${id}.sh"\nevery = "30s"\ncontract = ${String(contract)}\nplaces = ${places}\n`);
  await writeFile(join(dir, `${id}.sh`), "#!/bin/sh\nprintf '{}'\n", { mode: 0o755 });
  await writeFile(join(dir, "media", "shot.png"), "not really a picture");
  return dir;
}

async function hashOf(dir: string): Promise<string> {
  const code = await trickCodeHash(dir);
  if (!code.ok) throw new Error("the folder does not hash");
  return code.hash;
}

/** The official list the service reads, set once the official folder exists. */
interface EntriesHolder {
  entries: OfficialEntry[];
}

interface World {
  service: TricksService;
  documents: Documents;
  clock: { t: number };
  spawns: string[];
  on: { value: boolean };
}

/** Three switched-on tricks in a real folder: `legs` (official), `notes` and `board` (the person's own). */
async function world(): Promise<World> {
  const root = await mkdtemp(join(tmpdir(), "collie-tricks-e2e-"));
  dirs.push(root);
  const configDir = join(root, "config");
  const stateDir = join(root, "state");
  await mkdir(configDir, { recursive: true });
  await mkdir(stateDir, { recursive: true });
  const clock = { t: T0 };
  const documents: Documents = new Map();
  const spawns: string[] = [];
  const on = { value: true };
  const holder: EntriesHolder = { entries: [] };
  const run = (spec: RunSpec): Promise<RunOutcome> => {
    // The run line names the trick's own script (`./<id>.sh`).
    const id = /([a-z]+)\.sh/u.exec(spec.command)?.[1] ?? basename(spec.cwd);
    spawns.push(id);
    return Promise.resolve({ kind: "exited", code: 0, stdout: documents.get(id) ?? "{}", stderr: "", ms: 5 });
  };
  const service = new TricksService({
    configDir,
    stateDir,
    feature: { on: () => on.value },
    memberId: "lodge",
    env: { PATH: process.env.PATH ?? "/usr/bin:/bin" },
    now: () => clock.t,
    world: (memberId) => ({
      machine: "desk",
      sessions: [{ id: SESSION, memberId, sessionId: SESSION, paneId: "w6X:3", host: "desk", name: "composer", agent: "claude", status: "working", reachable: true }],
      spaces: [],
    }),
    instanceOf: () => "ab12",
    warn: () => undefined,
    revBase: 1000,
    run,
    officialEntries: () => holder.entries,
  });
  const places = '["belt", "status", "dashboard", "session", "float"]';
  const legs = await makeTrick(configDir, "legs", "Browser leg", places);
  await writeFile(join(legs, ".collie-origin.json"), JSON.stringify({ v: 1, url: REPO, ref: null, commit: COMMIT, subdir: "legs", at: "2026-11-10T09:41:00.000Z", official: true }));
  holder.entries = [{ id: "legs", name: "legs", description: "d", repo: REPO, dir: "legs", commit: COMMIT, hash: await hashOf(legs), extras: "c".repeat(64), rules: null, contract: 1, places: ["belt"], previous: [] }];
  // `notes` writes contract 2, so a part of it may bind to a session.
  await makeTrick(configDir, "notes", "Notes", places, 2);
  await makeTrick(configDir, "board", "Board", places);
  let switches: Switches = { on: new Map() };
  for (const id of ["legs", "notes", "board"]) {
    const dir = join(configDir, TRICKS_DIR, id);
    switches = withSwitch(switches, id, true, ASOF, await hashOf(dir), await powersOfDir(dir, id));
  }
  await writeSwitches(stateDir, switches);
  return { service, documents, clock, spawns, on };
}

/** One watched run of every trick: a look, a forced scan, a tick, and the runs settled. */
async function runAll(w: World): Promise<void> {
  w.service.noteWatched();
  await w.service.refresh(true);
  await w.service.tick();
  await w.service.idle();
}

async function readAs(rig: ReadRig, path: string): Promise<{ status: number; text: string; body: TrickReadAnswer }> {
  const res = await get(rig, path, "read");
  const text = await res.text();
  const parsed = parseJsonObject(text);
  if (parsed === undefined) throw new Error(`no JSON: ${text}`);
  // The shape is the route's answer; the asserts below read it field by field.
  const body: TrickReadAnswer = JSON.parse(text);
  return { status: res.status, text, body };
}

describe("the read end to end, with the real service", () => {
  test("tricks in the one order, each part in its form, a picture as text with no path, a bound part absent, a stale part marked", async () => {
    const w = await world();
    w.documents.set(
      "legs",
      doc([
        { at: "belt", id: "mark", mark: { label: "Legs", badge: "2", intent: "open" } },
        { at: "session", id: "page", name: "Leg run", view: [{ kind: "para", text: "3 cases" }, { kind: "image", attrs: { src: "media/shot.png", w: "10", h: "10", alt: "the shot" } }] },
        { at: "session", id: "both", name: "Before and after", view: [{ kind: "compare", kids: [{ kind: "image", attrs: { src: "media/shot.png", w: "10", h: "10", alt: "before" } }, { kind: "image", attrs: { src: "media/shot.png", w: "10", h: "10", alt: "after" } }] }] },
      ]),
    );
    w.documents.set(
      "notes",
      doc([
        { at: "status", id: "chip", chip: { text: "2 notes" } },
        { at: "belt", id: "bound", sessions: [SESSION], mark: { label: "Bound mark", intent: "open" } },
      ], 2),
    );
    w.documents.set("board", doc([{ at: "float", id: "pet", mode: "stay", motion: "perch", sprite: { src: "media/shot.png" } }, { at: "dashboard", id: "tile", item: { label: "Board", badge: 3 } }]));
    await runAll(w);
    // A second run of `notes` refuses its chip: the old chip stays, marked stale.
    w.documents.set("notes", doc([{ at: "status", id: "chip", chip: { text: "" } }, { at: "belt", id: "bound", sessions: [SESSION], mark: { label: "Bound mark", intent: "open" } }], 2));
    w.clock.t += 31_000;
    await runAll(w);
    // The store holds the bound part: the phone's own list carries it, with its binding.
    const held = (await w.service.reply(undefined, { bound: true })).parts.find((p) => p.part === "bound");
    expect(held?.bound).toBeDefined();

    const rig = await startReadRig({ rev: 0, tricks: [], parts: [], order: [] }, { rev: 0, tricks: [], parts: [], present: [] }, w.service);
    try {
      const rich = await readAs(rig, "/api/tricks/parts?tier=rich&schema=1");
      expect(rich.status).toBe(200);
      // Official first, then the person's own by name.
      expect(rich.body.tricks.map((t) => t.id)).toEqual(["legs", "board", "notes"]);
      const parts = Object.fromEntries(rich.body.parts.map((p) => [`${p.trick}/${p.part}`, p]));
      expect(Object.keys(parts)).not.toContain("notes/bound");
      expect(rich.text.includes("Bound mark")).toBe(false);
      expect(parts["legs/mark"]?.value).toEqual({ at: "belt", id: "mark", mark: { label: "Legs", badge: "2" } });
      expect(parts["board/tile"]?.value).toEqual({ at: "dashboard", id: "tile", item: { label: "Board", badge: 3 } });
      // The picture parts: text for every tier, `fallback: "picture"`, and the file's path never appears.
      for (const key of ["legs/page", "legs/both", "board/pet"]) {
        expect({ key, fallback: parts[key]?.fallback, value: parts[key]?.value }).toEqual({ key, fallback: "picture", value: undefined });
      }
      expect(parts["legs/both"]?.text?.lines.join("\n")).toContain("before");
      const stale = parts["notes/chip"];
      expect(stale?.stale).toBe(true);
      expect(stale?.problem).toBe('"text" is empty.');
      expect(stale?.value).toEqual({ at: "status", id: "chip", chip: { text: "2 notes" } });
      // The stamps as the service holds them: when the data was true, and how long it stays so.
      // The trick wrote `asOf` without milliseconds; the read gives every time as an ISO instant in UTC.
      expect({ asOf: stale?.asOf, fresh: stale?.fresh }).toEqual({ asOf: new Date(ASOF).toISOString(), fresh: "90s" });
      for (const tier of ["text", "base", "rich"]) {
        const read = await readAs(rig, `/api/tricks/parts?tier=${tier}&schema=1`);
        expect({ tier, path: read.text.includes("media/") || read.text.includes("shot.png") }).toEqual({ tier, path: false });
        expect({ tier, order: read.body.tricks.map((t) => t.id) }).toEqual({ tier, order: ["legs", "board", "notes"] });
      }

      // Switched off as a whole: the list stays, `off` is named, and no part rides along.
      w.on.value = false;
      const off = await readAs(rig, "/api/tricks/parts?tier=text&schema=1");
      expect({ status: off.status, off: off.body.off, parts: off.body.parts, tricks: off.body.tricks.map((t) => t.id) }).toEqual({ status: 200, off: true, parts: [], tricks: ["legs", "board", "notes"] });
      const config = parseJsonObject(await (await get(rig, "/api/config", "read")).text());
      expect(asJsonObject(config)?.tricks).toBe(1);
    } finally {
      rig.stop();
    }
  });
});

describe("time in the read", () => {
  test("a chip's instant in milliseconds is an ISO instant, `now` is the service's clock, and `now` does not move the hash", async () => {
    const w = await world();
    const at = Date.parse("2026-11-08T08:59:00Z");
    w.documents.set("notes", doc([{ at: "status", id: "chip", chip: { text: "built", at: String(at), clock: "ago" } }]));
    await runAll(w);
    const rig = await startReadRig({ rev: 0, tricks: [], parts: [], order: [] }, { rev: 0, tricks: [], parts: [], present: [] }, w.service);
    try {
      const before = Date.now();
      const first = await readAs(rig, "/api/tricks/parts?tier=rich&schema=1");
      const after = Date.now();
      expect(first.status).toBe(200);
      const chipOf = (trick: string) => asJsonObject(asJsonObject(first.body.parts.find((p) => p.trick === trick && p.part === "chip")?.value)?.chip);
      expect(chipOf("notes")).toEqual({ text: "built", at: "2026-11-08T08:59:00.000Z", clock: "ago" });
      // The service's own parser refuses a chip whose instant is no whole number of milliseconds (that case is in
      // read-projection.test.ts), so no junk reaches the read from a program.
      expect(first.body.tricks.map((t) => t.lastRunAt)).toEqual(Array(3).fill(new Date(T0).toISOString()));
      // `now` is the real clock of the front door, read when the answer is made, in the one form.
      expect(first.body.now).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u);
      expect(Date.parse(first.body.now)).toBeGreaterThanOrEqual(before);
      expect(Date.parse(first.body.now)).toBeLessThanOrEqual(after);
      // A read that holds the hash is `unchanged`, with its own, later `now`.
      await Bun.sleep(5);
      const quiet = await readAs(rig, `/api/tricks/parts?tier=rich&schema=1&hash=${first.body.hash}`);
      expect(Object.keys(quiet.body).toSorted()).toEqual(["hash", "now", "ok", "rev", "unchanged"]);
      expect(quiet.body.hash).toBe(first.body.hash);
      expect(Date.parse(quiet.body.now)).toBeGreaterThan(Date.parse(first.body.now));
    } finally {
      rig.stop();
    }
  });
});

describe("the quiet read", () => {
  test("a read with no `looks` starts no program, however often it comes; a look does", async () => {
    const w = await world();
    w.documents.set("notes", doc([{ at: "status", id: "chip", chip: { text: "1" } }]));
    await runAll(w);
    const ran = w.spawns.length;
    expect(ran).toBeGreaterThan(0);
    // Past the look window and past every interval: nothing is due to anyone watching.
    w.clock.t += WATCH_WINDOW_MS + 120_000;
    const rig = await startReadRig({ rev: 0, tricks: [], parts: [], order: [] }, { rev: 0, tricks: [], parts: [], present: [] }, w.service);
    try {
      for (let i = 0; i < 5; i += 1) {
        expect((await readAs(rig, "/api/tricks/parts?tier=text&schema=1")).status).toBe(200);
        w.clock.t += 3_000;
        await w.service.tick();
        await w.service.idle();
      }
      expect(w.spawns.length).toBe(ran);
      // One read with `looks=1`: the next tick runs the tricks again.
      expect((await readAs(rig, "/api/tricks/parts?tier=text&schema=1&looks=1")).status).toBe(200);
      await w.service.tick();
      await w.service.idle();
      expect(w.spawns.length).toBeGreaterThan(ran);
    } finally {
      rig.stop();
    }
  });
});
