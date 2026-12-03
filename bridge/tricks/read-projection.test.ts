import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import type { JsonObject, JsonValue } from "../json.ts";
import { asJsonObject, asJsonString, parseJsonObject } from "../../web/src/lib/json.ts";
import { httpRouteOf, clientMay, ownerMay } from "../api/http-routes.ts";
import { projectTrickRead, trickReadAnswer, TRICK_READ_TIERS, type ClientTricksSource, type TrickReadAsk } from "./read.ts";
import { CALLERS, get, startReadRig, type Caller, type ReadRig } from "./read.rig.ts";

// THE LEAK TEST OF A CLIENT'S TRICKS READ. Every field the wire types declare (read off the schema's source, so a
// field added later is planted too) carries a planted text, and only an exact list of kept fields comes back: in
// the pure projection, for every tier, and end to end on the front door for every caller that reaches the route.
// Then the reach: who reaches the read at all, and that every other trick route stays as closed as before.

const REPO = join(import.meta.dir, "..", "..");
const SCHEMA = readFileSync(join(REPO, "web/src/lib/tricks/schema.ts"), "utf8");

/** The field names of one declaration, up to its close. */
function fieldsOf(opener: string): string[] {
  const at = SCHEMA.indexOf(opener);
  if (at < 0) throw new Error(`no declaration ${opener}`);
  const end = SCHEMA.indexOf("\n}", at);
  return [...SCHEMA.slice(at + opener.length, end).matchAll(/^ {2}(?:readonly )?(\w+)\??:/gm)].map((m) => m[1]!);
}

const PLANTED = [
  "leak.person@example.org",
  "/home/someone/private-project/notes.md",
  "PLANTED approved hash 0123456789abcdef",
  "PLANTED about text of a trick",
  "PLANTED session instance token",
  "sk-or-v1-planted-planted-planted",
] as const;

/** A value that carries every planted string, for a field of any type. */
const blob = (): JsonValue => ({ text: PLANTED[3], list: [...PLANTED], nested: { title: PLANTED[1], body: [PLANTED[2], { out: PLANTED[4] }] } });

const kept = (field: string): string => `KEPT-${field}`;

function planted(fields: readonly string[], keptValues: JsonObject): JsonObject {
  const out: JsonObject = {};
  for (const f of fields) out[f] = f in keptValues ? keptValues[f] : blob();
  return out;
}

const TRICK = fieldsOf("export interface WireTrickInfo {");
const PART = [...fieldsOf("export interface TrickPartKey {"), ...fieldsOf("export interface WireTrickPart extends TrickPartKey {")];
const STAMP = "2026-12-03T10:00:00.000Z";

/** A session part with every field it has, each of a real shape, plus fields no part has. */
function sessionValue(): JsonObject {
  return {
    at: "session",
    id: "page",
    name: kept("value.name"),
    icon: "plug",
    tone: "accent",
    subtitle: kept("value.subtitle"),
    badge: { count: 3, extra: blob() },
    progress: { value: 1, max: 3, extra: blob() },
    actions: [{ id: "rerun", label: kept("action.label"), intent: "rerun", value: kept("action.value"), icon: "refresh", disabled: false, secret: blob() }],
    view: [
      // A node keeps its kind, text, the attributes a trick may write, and kids: never another key, an `id`, or an
      // attribute only Collie's own screens write (`state` on a card), or a node of a kind a trick may not use.
      { kind: "card", id: PLANTED[0], attrs: { tone: "warn", state: PLANTED[1] }, extra: blob(), kids: [{ kind: "para", text: kept("para.text"), attrs: { role: "heading", hidden: PLANTED[2] } }, { kind: "pane", text: PLANTED[3] }, { kind: "button", attrs: { label: kept("button.label"), intent: "go", value: kept("button.value"), anchor: PLANTED[4] } }] },
    ],
    sessions: [PLANTED[4]],
    extra: blob(),
  };
}

/**
 * A planted source handed to the projection as it comes off the wire: plain JSON, read by name. Its fields are
 * not the source's types on purpose; the planted ones are the point of these tests.
 */
function asSource(raw: JsonObject): ClientTricksSource {
  const parsed: ClientTricksSource = JSON.parse(JSON.stringify(raw));
  return parsed;
}

/** The world: two tricks with every field planted, one plain part, one bound part, and an order. */
function world(): ClientTricksSource {
  const trick = (id: string): JsonObject => planted(TRICK, { id, name: kept(`${id}.name`), icon: "plug", on: true, state: "failing", lastRunAt: STAMP, error: kept(`${id}.error`) });
  const part = planted(PART, { trick: "legs", part: "page", rev: 1007, value: sessionValue(), asOf: STAMP, fresh: STAMP, stale: true, problem: kept("problem") });
  delete part.bound;
  const bound = planted(PART, { trick: "legs", part: "bound", rev: 1008, value: { at: "belt", id: "bound", mark: { label: PLANTED[3] } }, asOf: STAMP, fresh: STAMP });
  const raw = parseJsonObject(JSON.stringify({ rev: 1009, tricks: [trick("legs"), trick("clock")], parts: [part, bound], order: ["clock", "legs"] })) ?? {};
  return asSource(raw);
}

/** Every string anywhere in a JSON value. */
function stringsOf(value: JsonValue | undefined): string[] {
  const s = asJsonString(value);
  if (s !== undefined) return [s];
  if (Array.isArray(value)) return value.flatMap(stringsOf);
  const o = asJsonObject(value);
  return o === undefined ? [] : Object.values(o).flatMap(stringsOf);
}

const ALL: TrickReadAsk = { tier: "rich", schema: 1, places: null };

/** The kept texts a rich answer says: exactly these, each named. */
const KEPT_RICH = ["legs.name", "legs.error", "clock.name", "clock.error", "problem", "value.name", "value.subtitle", "action.label", "action.value", "para.text", "button.label", "button.value"].map(kept).toSorted();

describe("the planted world", () => {
  test("the scans found the declarations, so the world is not empty", () => {
    expect(TRICK.length).toBeGreaterThan(30);
    expect(PART).toEqual(expect.arrayContaining(["host", "trick", "part", "rev", "value", "asOf", "fresh", "stale", "problem", "bound"]));
    const text = JSON.stringify(world());
    for (const value of PLANTED) expect(text.includes(value)).toBe(true);
  });
});

describe("projectTrickRead: an allow list, built field by field", () => {
  test("each trick keeps exactly id, name, icon, on, state, lastRunAt and error", () => {
    const body = projectTrickRead(world(), ALL);
    expect(body.tricks).toEqual([
      { id: "clock", name: kept("clock.name"), icon: "plug", on: true, state: "failing", lastRunAt: STAMP, error: kept("clock.error") },
      { id: "legs", name: kept("legs.name"), icon: "plug", on: true, state: "failing", lastRunAt: STAMP, error: kept("legs.error") },
    ]);
  });

  test("the answer's top level is exactly ok, hash, rev, schema, order, tricks, parts, present, and off only when switched off", () => {
    const on = trickReadAnswer(world(), { ...ALL, looks: false });
    expect(Object.keys(on).toSorted()).toEqual(["hash", "ok", "order", "parts", "present", "rev", "schema", "tricks"]);
    const off = trickReadAnswer({ ...world(), off: true }, { ...ALL, looks: false });
    expect(Object.keys(off).toSorted()).toEqual(["hash", "off", "ok", "order", "parts", "present", "rev", "schema", "tricks"]);
    if ("unchanged" in off || "unchanged" in on) throw new Error("both reads are whole");
    expect(off.off).toBe(true);
    expect(off.parts).toEqual([]);
    expect(off.present).toEqual([]);
    expect(off.tricks.map((t) => t.id)).toEqual(["clock", "legs"]);
    // `off` is in the hashed body: the same rev and tricks with no parts hash apart from a machine that is on.
    const empty = trickReadAnswer({ ...world(), parts: [] }, { ...ALL, looks: false });
    if ("unchanged" in empty) throw new Error("whole");
    expect(off.hash).not.toBe(empty.hash);
    // A planted `off` of another value is not `off`.
    const odd = trickReadAnswer(asSource({ ...parseJsonObject(JSON.stringify(world())), off: "yes" }), { ...ALL, looks: false });
    expect("off" in odd).toBe(false);
  });

  test("a part keeps exactly its key, place, rev, stamps, stale, problem and one form; a bound part is not sent", () => {
    const body = projectTrickRead(world(), ALL);
    expect(body.parts.map((p) => Object.keys(p))).toEqual([["trick", "part", "place", "rev", "asOf", "fresh", "stale", "problem", "value"]]);
    expect(body.present).toEqual([{ trick: "legs", part: "page" }]);
    expect(body.parts[0]?.value).toEqual({
      at: "session",
      id: "page",
      name: kept("value.name"),
      icon: "plug",
      tone: "accent",
      subtitle: kept("value.subtitle"),
      badge: { count: 3 },
      progress: { value: 1, max: 3 },
      actions: [{ id: "rerun", label: kept("action.label"), intent: "rerun", value: kept("action.value"), icon: "refresh", disabled: false }],
      view: [{ kind: "card", attrs: { tone: "warn" }, kids: [{ kind: "para", text: kept("para.text"), attrs: { role: "heading" } }, { kind: "button", attrs: { label: kept("button.label"), intent: "go", value: kept("button.value") } }] }],
    });
  });

  test("no planted text in any tier, and the kept texts are exactly the named ones", () => {
    for (const tier of TRICK_READ_TIERS) {
      const text = JSON.stringify(projectTrickRead(world(), { ...ALL, tier }));
      for (const value of PLANTED) expect({ tier, value, found: text.includes(value) }).toEqual({ tier, value, found: false });
    }
    const said = stringsOf(parseJsonObject(JSON.stringify(projectTrickRead(world(), ALL)))).filter((s) => s.startsWith("KEPT-"));
    expect([...new Set(said)].toSorted()).toEqual(KEPT_RICH);
  });

  test("the text form is built from the kept value only: no planted text, the kept words in lines", () => {
    const body = projectTrickRead(world(), { ...ALL, tier: "text" });
    const part = body.parts[0];
    expect(part?.value).toBeUndefined();
    expect(Object.keys(part?.text ?? {})).toEqual(["version", "lines", "targets", "notes", "truncated"]);
    expect(part?.text?.lines).toEqual([`# ${kept("value.name")}`, kept("value.subtitle"), "3", "1/3", kept("para.text"), `  [1] ${kept("button.label")}`, `[2] ${kept("action.label")}`]);
    expect(part?.text?.targets.map((t) => [t.number, t.intent, t.value])).toEqual([[1, "go", kept("button.value")], [2, "rerun", kept("action.value")]]);
  });

  test("program text is cleaned: a name or an error with control and hidden characters, and a name left empty", () => {
    const source = world();
    const raw = parseJsonObject(JSON.stringify(source)) ?? {};
    const tricks = Array.isArray(raw.tricks) ? raw.tricks : [];
    Object.assign(asJsonObject(tricks[0]) ?? {}, { name: "Legs\u0007​‮  now\n", error: "exit\u001b[31m 2\u0000" });
    Object.assign(asJsonObject(tricks[1]) ?? {}, { name: "​\u0001", error: "" });
    const body = projectTrickRead(asSource(raw), ALL);
    const legs = body.tricks.find((t) => t.id === "legs");
    expect(legs?.name).toBe("Legs now");
    expect(legs?.error).toBe("exit [31m 2");
    // A name left empty after cleaning is the trick's id; an empty error is no error.
    expect(body.tricks.find((t) => t.id === "clock")).toEqual({ id: "clock", name: "clock", icon: "plug", on: true, state: "failing", lastRunAt: STAMP });
  });

  test("a field the wire types gain later stays out until it is added to the read on purpose", () => {
    const raw = parseJsonObject(JSON.stringify(world())) ?? {};
    const tricks = Array.isArray(raw.tricks) ? raw.tricks : [];
    const parts = Array.isArray(raw.parts) ? raw.parts : [];
    Object.assign(asJsonObject(tricks[0]) ?? {}, { aFieldAddedLater: PLANTED[0] });
    Object.assign(asJsonObject(parts[0]) ?? {}, { aFieldAddedLater: PLANTED[0] });
    Object.assign(raw, { aFieldAddedLater: PLANTED[0] });
    expect(JSON.stringify(projectTrickRead(asSource(raw), ALL)).includes(PLANTED[0])).toBe(false);
  });
});

describe("the read on the front door, per caller", () => {
  let rig: ReadRig;
  beforeAll(async () => {
    rig = await startReadRig(world(), { rev: 1009, tricks: [], parts: [], present: [] });
  });
  afterAll(() => rig.stop());

  const PATH = "/api/tricks/parts?tier=rich&schema=1";

  test("read, send, control and the owner's client get the projection with no planted text; so does a paired phone", async () => {
    for (const who of ["read", "send", "control", "owner", "phone"] as const) {
      const res = await get(rig, PATH, who);
      const text = await res.text();
      expect({ who, status: res.status }).toEqual({ who, status: 200 });
      for (const value of PLANTED) expect({ who, value, found: text.includes(value) }).toEqual({ who, value, found: false });
      const said = stringsOf(parseJsonObject(text)).filter((s) => s.startsWith("KEPT-"));
      expect([...new Set(said)].toSorted()).toEqual(KEPT_RICH);
    }
  });

  test("a see token, the local key, an unknown token and no token get the gate's refusal, and the read never runs", async () => {
    const reads = rig.tricks.reads;
    const refusal = async (who: Caller | null | "unknown") => {
      const res = await get(rig, PATH, who);
      return { who, status: res.status, body: await res.text() };
    };
    expect(await refusal("see")).toEqual({ who: "see", status: 403, body: "this token's level does not reach this route" });
    // The local key: the front gate's coded refusal, the one every route outside its list gets.
    const local = await refusal("local");
    expect({ status: local.status, code: asJsonString(parseJsonObject(local.body)?.code) }).toEqual({ status: 403, code: "local.no_text" });
    expect((await refusal("unknown")).status).toBe(403);
    expect(await refusal(null)).toEqual({ who: null, status: 403, body: "device not paired" });
    expect(rig.tricks.reads).toBe(reads);
    // The same refusal on any other method: only GET is a client row.
    for (const method of ["POST", "PUT", "DELETE"]) expect({ method, status: (await get(rig, PATH, "read", method)).status }).toEqual({ method, status: 403 });
  });

  test("the answer names no token and the audit log holds no part text", async () => {
    const res = await get(rig, PATH, "read");
    const text = await res.text();
    expect(text.includes(rig.tokens.read)).toBe(false);
    expect(res.headers.get("collie-api")).toBe("experimental; v=1");
    for (const line of rig.lines) for (const value of [...PLANTED, "KEPT-"]) expect(line.includes(value)).toBe(false);
  });
});

// ── The reach: which trick routes a token gets, before and after this read ─────────────────────────

/** Every trick route of today, one sample each, with its methods. */
const TRICK_ROUTES: readonly (readonly [string, readonly string[]])[] = [
  ["/api/tricks", ["GET"]],
  ["/api/tricks/official", ["GET"]],
  ["/api/tricks/official/morph/add", ["POST"]],
  ["/api/tricks/official/morph/update", ["POST"]],
  ["/api/tricks/repo/list", ["POST"]],
  ["/api/tricks/repo/add", ["POST"]],
  ["/api/tricks/switch", ["GET", "POST"]],
  ["/api/tricks/lodge/legs/tap", ["POST"]],
  ["/api/tricks/lodge/legs/switch", ["POST"]],
  ["/api/tricks/lodge/legs/auto", ["POST"]],
  ["/api/tricks/lodge/legs/undo", ["POST"]],
  ["/api/tricks/lodge/legs/value", ["POST"]],
  ["/api/tricks/lodge/legs/remove", ["POST"]],
  ["/api/tricks/lodge/legs/code", ["GET"]],
  ["/api/tricks/lodge/legs/media/pet.png", ["GET"]],
  ["/api/hill", ["GET"]],
  ["/api/hill/answer", ["POST"]],
  ["/api/trick-views", ["GET"]],
];

/** The device family row every trick path but the two client rows matches, as it did before the read. */
const FAMILY = "^\\/api\\/(?:tricks|hill|trick-views|walky)(?:\\/.*)?$";

describe("every other trick route stays as closed as before", () => {
  test("each trick path of today matches the row it matched before; the new path alone is new", () => {
    for (const [path, methods] of TRICK_ROUTES) {
      for (const method of methods) {
        const row = httpRouteOf(path, method);
        const expected = path === "/api/tricks" && method === "GET" ? ({ level: "see", source: "^\\/api\\/tricks$" } as const) : ({ level: "device", source: FAMILY } as const);
        expect({ path, method, level: row?.level, source: row?.path.source }).toEqual({ path, method, ...expected });
      }
    }
    expect(httpRouteOf("/api/tricks/parts", "GET")?.level).toBe("read");
    for (const method of ["POST", "PUT", "DELETE", "PATCH"]) expect({ method, source: httpRouteOf("/api/tricks/parts", method)?.path.source }).toEqual({ method, source: FAMILY });
  });

  test("no token level and not the owner's client reaches a tap, a switch, a yes, an add, a picture, the code or the asks", () => {
    for (const [path, methods] of TRICK_ROUTES) {
      if (path === "/api/tricks") continue;
      for (const method of methods) {
        const reach = { see: clientMay(path, method, "see"), read: clientMay(path, method, "read"), send: clientMay(path, method, "send"), control: clientMay(path, method, "control"), owner: ownerMay(path, method) };
        expect({ path, method, reach }).toEqual({ path, method, reach: { see: false, read: false, send: false, control: false, owner: false } });
      }
    }
  });

  test("on the front door: every token kind is refused on every other trick route, and the read reaches only read and above", async () => {
    const rig = await startReadRig(world(), { rev: 1009, tricks: [], parts: [], present: [] });
    try {
      for (const [path, methods] of TRICK_ROUTES) {
        if (path === "/api/tricks") continue;
        for (const method of methods) {
          for (const who of ["see", "read", "send", "control", "owner"] as const) {
            expect({ path, method, who, status: (await get(rig, path, who, method)).status }).toEqual({ path, method, who, status: 403 });
          }
        }
      }
      const reach: Record<string, number> = {};
      for (const who of CALLERS) reach[who] = (await get(rig, "/api/tricks/parts?tier=text&schema=1", who)).status;
      expect(reach).toEqual({ phone: 200, local: 403, see: 403, read: 200, send: 200, control: 200, owner: 200 });
    } finally {
      rig.stop();
    }
  });
});
