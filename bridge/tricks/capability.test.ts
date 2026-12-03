import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { asJsonObject, parseJsonObject } from "../../web/src/lib/json.ts";
import { bridgeConfigBody } from "../server.ts";
import { TRICK_READ_REFUSALS, TRICKS_API_VERSION, parseTrickReadQuery } from "./read.ts";
import { get, startReadRig, type ReadRig } from "./read.rig.ts";
import { TricksService } from "./service.ts";

// THE CAPABILITY NUMBER of a client's tricks read: `tricks` in `/api/config`, for this machine, while the read is
// served. And the read's own refusals: a real status, `{ok: false, error, code}`, a `trick.*` code.

const SOURCE = { rev: 1000, tricks: [], parts: [], order: [] };
const REPLY = { rev: 1000, tricks: [], parts: [], present: [] };

describe("bridgeConfigBody", () => {
  const base = { push: false, vapidPublicKey: "k", build: "b", mode: "solo" as const };
  test("carries `tricks` when given, last, and no key at all when not", () => {
    expect(TRICKS_API_VERSION).toBe(1);
    const on = bridgeConfigBody({ ...base, paneRelation: 1, tricks: TRICKS_API_VERSION });
    expect(on.tricks).toBe(1);
    expect(Object.keys(on).at(-1)).toBe("tricks");
    expect("tricks" in bridgeConfigBody(base)).toBe(false);
  });
});

describe("/api/config on the front door", () => {
  let rig: ReadRig;
  beforeAll(async () => {
    rig = await startReadRig(SOURCE, REPLY);
  });
  afterAll(() => rig.stop());

  const config = async (who: "phone" | "read" | "owner" | "see" | "local") => asJsonObject(parseJsonObject(await (await get(rig, "/api/config", who)).text())) ?? {};

  test("a read token, the owner's client and a paired phone read `tricks: 1` where the read is served", async () => {
    for (const who of ["read", "owner", "phone"] as const) expect({ who, tricks: (await config(who)).tricks }).toEqual({ who, tricks: 1 });
  });

  test("a see token and the local key read the short config, with no number in it", async () => {
    expect(await config("see")).toEqual({});
    expect(await config("local")).toEqual({});
  });

  test("a machine where tricks do not run (the Windows gate), that schedules none (a crew member, a deputy, a deposed lead), or that serves no read, carries no number, and the read is 404", async () => {
    for (const change of [{ gate: "Tricks do not run on a Windows machine yet." }, { runsElsewhere: true }, { noRead: true }] as const) {
      Object.assign(rig.tricks, change);
      try {
        expect("tricks" in (await config("read"))).toBe(false);
        const res = await get(rig, "/api/tricks/parts?tier=text&schema=1", "read");
        expect({ status: res.status, body: parseJsonObject(await res.text()) }).toEqual({ status: 404, body: { ok: false, error: TRICK_READ_REFUSALS["trick.unavailable"].error, code: "trick.unavailable" } });
      } finally {
        Object.assign(rig.tricks, { gate: null, noRead: false, runsElsewhere: false });
      }
    }
    // Served again once this machine schedules its tricks (a deputy that takes over).
    expect((await config("read")).tricks).toBe(1);
    expect((await get(rig, "/api/tricks/parts?tier=text&schema=1", "read")).status).toBe(200);
  });

  test("never for a crew member through its lead, and never through the local door, which does not serve the read", () => {
    const src = readFileSync(join(import.meta.dir, "..", "server.ts"), "utf8");
    const handler = src.slice(src.indexOf('if (pathname === "/api/config") {'));
    const body = handler.slice(0, handler.indexOf("\n      }\n"));
    expect(body).toContain('tricks: scoped?.kind !== "peer" && doorCallerOf(req) === null && clientTricksRead(opts.tricks) !== undefined ? TRICKS_API_VERSION : undefined,');
    // The route asks the same function.
    const route = src.slice(src.indexOf("if (pathname === TRICKS_PARTS_ROUTE"));
    expect(route.slice(0, route.indexOf("\n      }\n"))).toContain("const read = clientTricksRead(opts.tricks);");
  });
});

describe("the read's refusals", () => {
  let rig: ReadRig;
  beforeAll(async () => {
    rig = await startReadRig(SOURCE, REPLY);
  });
  afterAll(() => rig.stop());

  const refused = async (query: string) => {
    const res = await get(rig, `/api/tricks/parts${query}`, "read");
    return { query, status: res.status, body: parseJsonObject(await res.text()), store: res.headers.get("cache-control") };
  };

  test("?host= is refused for this machine only, never forwarded, and the read never runs", async () => {
    const reads = rig.tricks.reads;
    for (const query of ["?tier=text&schema=1&host=laptop", "?host=&tier=text&schema=1", "?host=member-1"]) {
      expect(await refused(query)).toEqual({ query, status: 400, body: { ok: false, error: TRICK_READ_REFUSALS["trick.local_only"].error, code: "trick.local_only" }, store: "no-store" });
    }
    expect(rig.tricks.reads).toBe(reads);
  });

  test("a query of another shape is one 400 with one code and the first field at fault, and the read never runs", async () => {
    const reads = rig.tricks.reads;
    const bad: readonly (readonly [string, string])[] = [
      ["", "tier"],
      ["?tier=text", "schema"],
      ["?schema=1", "tier"],
      ["?tier=html&schema=1", "tier"],
      ["?tier=text&schema=0", "schema"],
      ["?tier=text&schema=-1", "schema"],
      ["?tier=text&schema=1.5", "schema"],
      ["?tier=text&schema=1&tier=rich", "tier"],
      ["?tier=text&schema=1&bound=1", "unknown"],
      ["?tier=text&schema=1&session=x", "unknown"],
      // The field the read no longer takes: `since` is refused like any other unknown field.
      ["?tier=text&schema=1&since=1009", "unknown"],
      ["?tier=text&schema=1&places=belt,pane", "places"],
      ["?tier=text&schema=1&places=", "places"],
      ["?tier=text&schema=1&hash=XYZ", "hash"],
      ["?tier=text&schema=1&looks=yes", "looks"],
      ["?tier=text&schema=1&looks=1&looks=1", "looks"],
    ];
    for (const [query, field] of bad) {
      expect(await refused(query)).toEqual({ query, status: 400, body: { ok: false, error: TRICK_READ_REFUSALS["trick.bad_query"].error, code: "trick.bad_query", field }, store: "no-store" });
    }
    // An unknown field's name is never echoed.
    const echoed = await refused("?tier=text&schema=1&planted-name-x=1");
    expect(JSON.stringify(echoed.body).includes("planted-name-x")).toBe(false);
    expect(rig.tricks.reads).toBe(reads);
  });

  test("the parse of a good query", () => {
    const parsed = parseTrickReadQuery(new URLSearchParams("tier=base&schema=3&places=belt,status,belt&hash=" + "a".repeat(64) + "&looks=1"));
    expect(parsed.ok && { ...parsed.query, places: [...(parsed.query.places ?? [])] }).toEqual({ tier: "base", schema: 3, places: ["belt", "status"], hash: "a".repeat(64), looks: true });
    const plain = parseTrickReadQuery(new URLSearchParams("tier=text&schema=1"));
    expect(plain).toEqual({ ok: true, query: { tier: "text", schema: 1, places: null, looks: false } });
  });

  test("no refusal sentence names a trick, a part or a token", () => {
    for (const { error } of Object.values(TRICK_READ_REFUSALS)) expect(error).not.toMatch(/ct_|\{/u);
    expect(Object.keys(TRICK_READ_REFUSALS).every((code) => code.startsWith("trick."))).toBe(true);
  });
});

describe("the service says whether this machine serves the read", () => {
  test("not while it schedules no tricks (runsOn names a lead), again once it does; never behind the Windows gate", () => {
    const root = mkdtempSync(join(tmpdir(), "collie-tricks-serves-"));
    try {
      mkdirSync(join(root, "config"));
      mkdirSync(join(root, "state"));
      let leadName: string | null = "lead-machine";
      const deps = {
        configDir: join(root, "config"),
        stateDir: join(root, "state"),
        feature: { on: () => true },
        memberId: "lodge",
        world: () => ({ machine: "desk", sessions: [], spaces: [] }),
        env: { PATH: "/usr/bin:/bin" },
        warn: () => undefined,
        revBase: 1000,
        officialEntries: () => [],
        runsOn: () => (leadName === null ? null : { lead: leadName }),
      };
      const service = new TricksService(deps);
      expect(service.servesClientRead()).toBe(false);
      leadName = null;
      expect(service.servesClientRead()).toBe(true);
      const windows = new TricksService({ ...deps, runsOn: () => null, platform: "win32" });
      expect(windows.gateLine()).not.toBeNull();
      expect(windows.servesClientRead()).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
