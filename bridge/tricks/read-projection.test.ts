import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import type { JsonObject, JsonValue } from "../json.ts";
import { asJsonObject, asJsonString, parseJsonObject } from "../../web/src/lib/json.ts";
import { httpRouteOf, clientMay, ownerMay } from "../api/http-routes.ts";
import { apiPathFor, crewRouteFor } from "../crew/forward.ts";
import { PROTOCOL_HEADER } from "../crew/admission.ts";
import { CREW_PROTOCOL_VERSION } from "../crew/enrollment.ts";
import { randomToken } from "../crew/identity.ts";
import { projectTrickRead, trickReadAnswer, TRICK_READ_TIERS, type ClientTricksSource, type ReadPart, type TrickReadAsk } from "./read.ts";
import { CALLERS, get, startReadRig, type Caller, type ReadRig } from "./read.rig.ts";

// THE LEAK TEST OF A CLIENT'S TRICKS READ. Every field the wire types declare (read off the schema's source, so a
// field added later is planted too) carries a planted value, and only an exact list of kept fields comes back: in
// the pure projection, for every tier, and end to end on the front door for every caller that reaches the route.
// Each world is planted twice: once with a planted object in every field the read must drop, once with a planted
// plain string there (a string passes a text rule an object never passes). One planted part per place.
// Then the reach: who reaches the read at all, and that every other trick route stays as closed as before.

const REPO = join(import.meta.dir, "..", "..");
const SCHEMA = readFileSync(join(REPO, "web/src/lib/tricks/schema.ts"), "utf8");

/**
 * The field names of one interface, up to its close. `extendsOf`: the one base it may name, else none, so a base
 * added later (whose fields this scan would not see) fails here instead of planting too few fields.
 */
function fieldsOf(name: string, extendsOf?: string): string[] {
  const head = `export interface ${name} `;
  const at = SCHEMA.indexOf(head);
  if (at < 0) throw new Error(`no declaration ${name}`);
  const open = SCHEMA.indexOf("{", at);
  expect({ name, header: SCHEMA.slice(at + head.length, open).trim() }).toEqual({ name, header: extendsOf === undefined ? "" : `extends ${extendsOf}` });
  const end = SCHEMA.indexOf("\n}", open);
  return [...SCHEMA.slice(open + 1, end).matchAll(/^ {2}(?:readonly )?(\w+)\??:/gm)].map((m) => m[1]!);
}

const PLANTED = [
  "leak.person@example.org",
  "/home/someone/private-project/notes.md",
  "PLANTED approved hash 0123456789abcdef",
  "PLANTED about text of a trick",
  "PLANTED session instance token",
  "sk-or-v1-planted-planted-planted",
] as const;

/** How a field the read must drop is planted: as an object that carries every planted string, or as one string. */
type Mode = "blob" | "string";
const MODES: readonly Mode[] = ["blob", "string"];

/** A value that carries every planted string, for a field of any type. */
const blob = (): JsonValue => ({ text: PLANTED[3], list: [...PLANTED], nested: { title: PLANTED[1], body: [PLANTED[2], { out: PLANTED[4] }] } });

const kept = (field: string): string => `KEPT-${field}`;

let turn = 0;
function plant(mode: Mode): JsonValue {
  turn += 1;
  return mode === "blob" ? blob() : PLANTED[turn % PLANTED.length]!;
}

/** Every field of `fields` planted, but the ones `keptValues` names; plus one field no type has. */
function planted(fields: readonly string[], keptValues: JsonObject, mode: Mode): JsonObject {
  const out: JsonObject = {};
  for (const f of fields) out[f] = f in keptValues ? keptValues[f] : plant(mode);
  for (const f of Object.keys(keptValues)) if (!(f in out)) out[f] = keptValues[f];
  out.aFieldAddedLater = plant(mode);
  return out;
}

const TRICK = fieldsOf("WireTrickInfo");
const PART = [...fieldsOf("TrickPartKey"), ...fieldsOf("WireTrickPart", "TrickPartKey")];
const MARK = fieldsOf("Mark");
const CHIP = fieldsOf("StatusChip");
const ITEM = fieldsOf("PlaceItem");
const ROW = fieldsOf("MenuRow");
const ACTION = fieldsOf("TrickAction");
const PROGRESS = fieldsOf("PartProgress");
const BELT = fieldsOf("BeltPart");
const STATUS = fieldsOf("StatusPart");
const DASHBOARD = fieldsOf("DashboardPart");
const TABBAR = fieldsOf("TabbarPart");
const MENU = fieldsOf("MenuPart");
const SESSION = fieldsOf("SessionPart");
const FLOAT = fieldsOf("FloatPart");
/** `Badge` is a union of two shapes, not an interface: its two fields. */
const BADGE = ["count", "text"];
const STAMP = "2026-12-03T10:00:00.000Z";
/** The clock the answer is made with, in epoch milliseconds. */
const NOW_MS = Date.parse("2026-12-03T10:05:00.000Z");

/** A session view: a node keeps its kind, its text and the attributes a trick may write, never a control's. */
function sessionView(mode: Mode): JsonValue[] {
  return [
    {
      kind: "card",
      id: PLANTED[0],
      attrs: { tone: "warn", state: PLANTED[1] },
      extra: plant(mode),
      kids: [
        { kind: "para", text: kept("para.text"), attrs: { role: "heading", hidden: PLANTED[2] } },
        { kind: "pane", text: PLANTED[3] },
        { kind: "button", attrs: { label: kept("button.label"), intent: PLANTED[5], value: PLANTED[4], does: "copy", anchor: PLANTED[4] } },
        { kind: "meter", attrs: { value: "2", max: "4", label: kept("meter.label") } },
      ],
    },
  ];
}

/** The planted value of one place, every field of its wire type planted but the kept ones. */
function valueOf(place: string, mode: Mode): JsonObject {
  switch (place) {
    case "belt":
      return planted(BELT, { at: "belt", id: "belt", mark: planted(MARK, { icon: "plug", label: kept("mark.label"), badge: "7", tone: "accent" }, mode) }, mode);
    case "status":
      return planted(STATUS, { at: "status", id: "status", chip: planted(CHIP, { text: kept("chip.text"), icon: "plug", tone: "accent", at: STAMP, clock: "ago" }, mode) }, mode);
    case "dashboard":
      return planted(DASHBOARD, { at: "dashboard", id: "dashboard", item: planted(ITEM, { icon: "plug", label: kept("item.label"), badge: kept("item.badge"), tone: "accent" }, mode) }, mode);
    case "tabbar":
      return planted(TABBAR, { at: "tabbar", id: "tabbar", item: planted(ITEM, { icon: "plug", label: kept("item.label"), badge: 4, tone: "accent" }, mode) }, mode);
    case "menu":
      return planted(MENU, { at: "menu", id: "menu", rows: [planted(ROW, { id: "row1", kind: "switch", label: kept("row.label"), icon: "plug", on: true, disabled: false, confirm: false }, mode)] }, mode);
    case "session":
      return planted(
        SESSION,
        {
          at: "session",
          id: "session",
          name: kept("value.name"),
          icon: "plug",
          tone: "accent",
          subtitle: kept("value.subtitle"),
          badge: planted(BADGE, { count: 3, text: kept("badge.text") }, mode),
          progress: planted(PROGRESS, { value: 1, max: 3 }, mode),
          actions: [planted(ACTION, { id: "rerun", label: kept("action.label"), icon: "refresh", disabled: false }, mode)],
          view: sessionView(mode),
        },
        mode,
      );
    case "float":
      return planted(FLOAT, { at: "float", id: "float" }, mode);
    default:
      throw new Error(`no planted value for ${place}`);
  }
}

const PLACES = ["belt", "status", "dashboard", "tabbar", "menu", "session", "float"] as const;

/**
 * A planted source handed to the projection as it comes off the wire: plain JSON, read by name. Its fields are
 * not the source's types on purpose; the planted ones are the point of these tests.
 */
function asSource(raw: JsonObject): ClientTricksSource {
  const parsed: ClientTricksSource = JSON.parse(JSON.stringify(raw));
  return parsed;
}

/** The world: two tricks with every field planted, one planted part per place, one bound part, and an order. */
function world(mode: Mode = "blob"): ClientTricksSource {
  const trick = (id: string): JsonObject => planted(TRICK, { id, name: kept(`${id}.name`), icon: "plug", on: true, state: "failing", lastRunAt: STAMP, error: kept(`${id}.error`) }, mode);
  const parts = PLACES.map((place, i) => {
    const part = planted(PART, { trick: "legs", part: place, rev: 1000 + i, value: valueOf(place, mode), asOf: STAMP, fresh: "90s", stale: true, problem: kept("problem") }, mode);
    delete part.bound;
    return part;
  });
  const bound = planted(PART, { trick: "legs", part: "bound", rev: 1008, value: { at: "belt", id: "bound", mark: { label: PLANTED[3] } }, asOf: STAMP, fresh: "90s" }, mode);
  const raw = parseJsonObject(JSON.stringify({ rev: 1009, tricks: [trick("legs"), trick("clock")], parts: [...parts, bound], order: ["clock", "legs"] })) ?? {};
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
const KEPT_RICH = [
  "legs.name",
  "legs.error",
  "clock.name",
  "clock.error",
  "problem",
  "mark.label",
  "chip.text",
  "item.label",
  "item.badge",
  "row.label",
  "value.name",
  "value.subtitle",
  "badge.text",
  "action.label",
  "para.text",
  "button.label",
  "meter.label",
]
  .map(kept)
  .toSorted();

/** The rich value each place keeps, exactly. */
const RICH_VALUES = new Map<string, JsonObject>(Object.entries({
  belt: { at: "belt", id: "belt", mark: { icon: "plug", label: kept("mark.label"), badge: "7", tone: "accent" } },
  status: { at: "status", id: "status", chip: { text: kept("chip.text"), icon: "plug", tone: "accent", at: STAMP, clock: "ago" } },
  dashboard: { at: "dashboard", id: "dashboard", item: { icon: "plug", label: kept("item.label"), badge: kept("item.badge"), tone: "accent" } },
  tabbar: { at: "tabbar", id: "tabbar", item: { icon: "plug", label: kept("item.label"), badge: 4, tone: "accent" } },
  menu: { at: "menu", id: "menu", rows: [{ id: "row1", kind: "switch", label: kept("row.label"), icon: "plug", on: true, disabled: false, confirm: false }] },
  session: {
    at: "session",
    id: "session",
    name: kept("value.name"),
    icon: "plug",
    tone: "accent",
    subtitle: kept("value.subtitle"),
    badge: { count: 3, text: kept("badge.text") },
    progress: { value: 1, max: 3 },
    actions: [{ id: "rerun", label: kept("action.label"), icon: "refresh", disabled: false }],
    view: [
      {
        kind: "card",
        attrs: { tone: "warn" },
        kids: [
          { kind: "para", text: kept("para.text"), attrs: { role: "heading" } },
          { kind: "button", attrs: { label: kept("button.label") } },
          { kind: "meter", attrs: { value: "2", max: "4", label: kept("meter.label") } },
        ],
      },
    ],
  },
}));

/** The one part of a place in a body. */
function partAt(parts: readonly ReadPart[], place: string): ReadPart {
  const found = parts.find((p) => p.place === place);
  if (found === undefined) throw new Error(`no ${place} part`);
  return found;
}

describe("the planted world", () => {
  test("the scans found the declarations, so the world is not empty", () => {
    expect(TRICK.length).toBeGreaterThan(30);
    expect(PART).toEqual(expect.arrayContaining(["host", "trick", "part", "rev", "value", "asOf", "fresh", "stale", "problem", "bound"]));
    expect(ACTION).toEqual(expect.arrayContaining(["id", "label", "intent", "value"]));
    expect(FLOAT).toEqual(expect.arrayContaining(["sprite", "opens"]));
    for (const mode of MODES) {
      const text = JSON.stringify(world(mode));
      for (const value of PLANTED) expect({ mode, value, found: text.includes(value) }).toEqual({ mode, value, found: true });
    }
  });
});

describe("projectTrickRead: an allow list, built field by field", () => {
  test("each trick keeps exactly id, name, icon, on, state, lastRunAt and error, in the service's order", () => {
    for (const mode of MODES) {
      const body = projectTrickRead(world(mode), ALL);
      expect(body.tricks).toEqual([
        { id: "clock", name: kept("clock.name"), icon: "plug", on: true, state: "failing", lastRunAt: STAMP, error: kept("clock.error") },
        { id: "legs", name: kept("legs.name"), icon: "plug", on: true, state: "failing", lastRunAt: STAMP, error: kept("legs.error") },
      ]);
    }
  });

  test("the answer's top level is exactly ok, now, hash, rev, schemaMax, tricks, parts, and off only when switched off", () => {
    const on = trickReadAnswer(world(), ALL, NOW_MS);
    expect(Object.keys(on).toSorted()).toEqual(["hash", "now", "ok", "parts", "rev", "schemaMax", "tricks"]);
    const off = trickReadAnswer({ ...world(), off: true }, ALL, NOW_MS);
    expect(Object.keys(off).toSorted()).toEqual(["hash", "now", "off", "ok", "parts", "rev", "schemaMax", "tricks"]);
    if ("unchanged" in off || "unchanged" in on) throw new Error("both reads are whole");
    expect(off.off).toBe(true);
    expect(off.parts).toEqual([]);
    expect(off.tricks.map((t) => t.id)).toEqual(["clock", "legs"]);
    // `off` is in the hashed body: the same rev and tricks with no parts hash apart from a machine that is on.
    const empty = trickReadAnswer({ ...world(), parts: [] }, ALL, NOW_MS);
    if ("unchanged" in empty) throw new Error("whole");
    expect(off.hash).not.toBe(empty.hash);
    // A planted `off` of another value is not `off`.
    const odd = trickReadAnswer(asSource({ ...parseJsonObject(JSON.stringify(world())), off: "yes" }), ALL, NOW_MS);
    expect("off" in odd).toBe(false);
  });

  test("each place keeps exactly its listed fields in the value form, in both plantings; a float part is text; a bound part is not sent", () => {
    for (const mode of MODES) {
      const body = projectTrickRead(world(mode), ALL);
      expect(body.parts.map((p) => p.place)).toEqual([...PLACES]);
      for (const place of PLACES) {
        const part = partAt(body.parts, place);
        if (place === "float") {
          expect({ mode, keys: Object.keys(part) }).toEqual({ mode, keys: ["trick", "part", "place", "rev", "asOf", "fresh", "stale", "problem", "fallback", "text"] });
          expect(part.fallback).toBe("picture");
          continue;
        }
        expect({ mode, place, keys: Object.keys(part) }).toEqual({ mode, place, keys: ["trick", "part", "place", "rev", "asOf", "fresh", "stale", "problem", "value"] });
        expect({ mode, place, value: part.value }).toEqual({ mode, place, value: RICH_VALUES.get(place) });
      }
    }
  });

  test("no planted text in any tier or planting, and the kept texts are exactly the named ones", () => {
    for (const mode of MODES) {
      for (const tier of TRICK_READ_TIERS) {
        const text = JSON.stringify(projectTrickRead(world(mode), { ...ALL, tier }));
        for (const value of PLANTED) expect({ mode, tier, value, found: text.includes(value) }).toEqual({ mode, tier, value, found: false });
      }
      const said = stringsOf(parseJsonObject(JSON.stringify(projectTrickRead(world(mode), ALL)))).filter((s) => s.startsWith("KEPT-"));
      expect({ mode, said: [...new Set(said)].toSorted() }).toEqual({ mode, said: KEPT_RICH });
    }
  });

  test("the text form is built from the kept value only: targets and notes field by field, never a control's intent or value", () => {
    for (const mode of MODES) {
      const body = projectTrickRead(world(mode), { ...ALL, tier: "text" });
      for (const part of body.parts) {
        expect(part.value).toBeUndefined();
        expect(Object.keys(part.text ?? {})).toEqual(["version", "lines", "targets", "notes", "truncated"]);
        for (const target of part.text?.targets ?? []) for (const key of Object.keys(target)) expect(["number", "line", "kind", "label", "context", "disabled"]).toContain(key);
        for (const note of part.text?.notes ?? []) expect(Object.keys(note)).toEqual(["line", "kind", "attr", "value"]);
      }
      const session = partAt(body.parts, "session").text;
      expect(session?.targets.map((t) => [t.number, t.kind, t.label])).toEqual([
        [1, "button", kept("button.label")],
        [2, "button", kept("action.label")],
      ]);
      // A menu switch: a target, and its state as a note of a closed word.
      const menu = partAt(body.parts, "menu").text;
      expect(menu?.targets.map((t) => t.label)).toEqual([kept("row.label")]);
      expect(menu?.notes.map((n) => [n.attr, n.value])).toEqual([["pressed", "true"]]);
    }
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

  test("an error and a problem go through the shared secret mask after the cleaning", () => {
    const raw = parseJsonObject(JSON.stringify(world())) ?? {};
    const tricks = Array.isArray(raw.tricks) ? raw.tricks : [];
    const parts = Array.isArray(raw.parts) ? raw.parts : [];
    const key = "sk-or-v1-0123456789abcdef0123456789abcdef0123456789abcdef";
    Object.assign(asJsonObject(tricks[0]) ?? {}, { error: `exited with 1: OPENROUTER_API_KEY=${key}` });
    Object.assign(asJsonObject(parts[0]) ?? {}, { problem: `token ${key}\u0007 refused` });
    const text = JSON.stringify(projectTrickRead(asSource(raw), ALL));
    expect(text.includes(key)).toBe(false);
    expect(text.includes("exited with 1")).toBe(true);
  });

  test("a mark, chip or row with no label shows the badge, else the trick's cleaned name", () => {
    const raw = parseJsonObject(JSON.stringify(world())) ?? {};
    const parts = Array.isArray(raw.parts) ? raw.parts : [];
    const valueAt = (place: string) => asJsonObject(asJsonObject(parts.find((p) => asJsonObject(asJsonObject(p)?.value)?.at === place))?.value) ?? {};
    Object.assign(asJsonObject(valueAt("belt").mark) ?? {}, { label: undefined, badge: "7" });
    Object.assign(asJsonObject(valueAt("status").chip) ?? {}, { text: "" });
    Object.assign(asJsonObject(valueAt("dashboard").item) ?? {}, { label: "​", badge: undefined });
    const body = projectTrickRead(asSource(JSON.parse(JSON.stringify(raw))), { ...ALL, tier: "text" });
    expect(partAt(body.parts, "belt").text?.targets.map((t) => t.label)).toEqual(["7"]);
    expect(partAt(body.parts, "status").text?.lines).toEqual([kept("legs.name")]);
    expect(partAt(body.parts, "dashboard").text?.lines).toEqual([kept("legs.name")]);
  });

  test("a field the wire types gain later stays out until it is added to the read on purpose", () => {
    const raw = parseJsonObject(JSON.stringify(world())) ?? {};
    Object.assign(raw, { aFieldAddedLater: PLANTED[0] });
    // Every nested object of the world already carries `aFieldAddedLater` (planted()); the top level now too.
    expect(JSON.stringify(projectTrickRead(asSource(raw), ALL)).includes(PLANTED[0])).toBe(false);
  });
});

describe("time: one form, an ISO instant in UTC", () => {
  const MS = Date.parse(STAMP);

  /** The world with the status chip's `at` and the `at` of a chip and a run in the session view set to `at`. */
  function withAt(at: JsonValue): ClientTricksSource {
    const raw = parseJsonObject(JSON.stringify(world())) ?? {};
    const parts = Array.isArray(raw.parts) ? raw.parts : [];
    const value = (place: string) => asJsonObject(asJsonObject(parts.find((p) => asJsonObject(asJsonObject(p)?.value)?.at === place))?.value) ?? {};
    Object.assign(asJsonObject(value("status").chip) ?? {}, { at });
    const view = Array.isArray(value("session").view) ? value("session").view : [];
    const card = asJsonObject(view[0]);
    const kids = Array.isArray(card?.kids) ? card.kids : [];
    kids.push({ kind: "chip", attrs: { at, clock: "left" } }, { kind: "run", text: "since", attrs: { at, clock: "ago" } });
    return asSource(raw);
  }

  const chipAt = (body: ReturnType<typeof projectTrickRead>): JsonValue | undefined => asJsonObject(asJsonObject(partAt(body.parts, "status").value)?.chip)?.at;
  const viewAts = (body: ReturnType<typeof projectTrickRead>): (JsonValue | undefined)[] => {
    const view = asJsonObject(partAt(body.parts, "session").value)?.view;
    const card = asJsonObject(Array.isArray(view) ? view[0] : undefined);
    const kids = Array.isArray(card?.kids) ? card.kids : [];
    return kids.filter((k) => ["chip", "run"].includes(asJsonString(asJsonObject(k)?.kind) ?? "")).map((k) => asJsonObject(asJsonObject(k)?.attrs)?.at);
  };

  test("a chip's `at` in milliseconds comes out as an ISO instant, in a status part and in a view's chip and run", () => {
    const body = projectTrickRead(withAt(String(MS)), ALL);
    expect(chipAt(body)).toBe(STAMP);
    expect(viewAts(body)).toEqual([STAMP, STAMP]);
    expect(partAt(body.parts, "status").value).toEqual({ at: "status", id: "status", chip: { text: kept("chip.text"), icon: "plug", tone: "accent", at: STAMP, clock: "ago" } });
  });

  test("an ISO instant passes unchanged; one with a zone is moved to UTC", () => {
    expect(chipAt(projectTrickRead(withAt(STAMP), ALL))).toBe(STAMP);
    expect(viewAts(projectTrickRead(withAt(STAMP), ALL))).toEqual([STAMP, STAMP]);
    expect(chipAt(projectTrickRead(withAt("2026-12-03T12:00:00+02:00"), ALL))).toBe(STAMP);
    expect(chipAt(projectTrickRead(withAt("0"), ALL))).toBe("1970-01-01T00:00:00.000Z");
  });

  test("a junk value is left out: a fraction, a sign, words, a time out of range, a planted text, a number type", () => {
    for (const junk of ["1.5", "-1", "1e12", " 1794130692000", "yesterday", "2026-13-45T99:00:00Z", "2026-12-03", "99999999999999999", "253402300800000", "0x10", PLANTED[1], "", 1794130692000, true, null, { at: STAMP }]) {
      const body = projectTrickRead(withAt(junk), ALL);
      expect({ junk, chip: chipAt(body), view: viewAts(body) }).toEqual({ junk, chip: undefined, view: [undefined, undefined] });
    }
  });

  test("every time a trick row or a part holds is an ISO instant in UTC, or absent", () => {
    const raw = parseJsonObject(JSON.stringify(world())) ?? {};
    const tricks = Array.isArray(raw.tricks) ? raw.tricks : [];
    const parts = Array.isArray(raw.parts) ? raw.parts : [];
    Object.assign(asJsonObject(tricks[0]) ?? {}, { lastRunAt: "2026-12-03T12:00:00+02:00" });
    Object.assign(asJsonObject(tricks[1]) ?? {}, { lastRunAt: String(MS) });
    Object.assign(asJsonObject(parts[0]) ?? {}, { asOf: "2026-12-03T12:00:00.5+02:00" });
    Object.assign(asJsonObject(parts[1]) ?? {}, { asOf: "later" });
    const body = projectTrickRead(asSource(raw), ALL);
    expect(body.tricks.map((t) => t.lastRunAt)).toEqual([STAMP, STAMP]);
    expect(body.parts[0]?.asOf).toBe("2026-12-03T10:00:00.500Z");
    expect(body.parts[1]?.asOf).toBeUndefined();
  });

  test("no planted text can reach `now`: it is the clock passed in, whatever the source says", () => {
    const raw = parseJsonObject(JSON.stringify(world())) ?? {};
    Object.assign(raw, { now: PLANTED[0], clock: PLANTED[1], asOf: PLANTED[2] });
    for (const part of Array.isArray(raw.parts) ? raw.parts : []) Object.assign(asJsonObject(part) ?? {}, { now: PLANTED[3] });
    for (const hash of [undefined, "0".repeat(64)]) {
      const answer = trickReadAnswer(asSource(raw), { ...ALL, hash }, NOW_MS);
      expect(answer.now).toBe("2026-12-03T10:05:00.000Z");
      for (const value of PLANTED) expect(JSON.stringify(answer).includes(value)).toBe(false);
    }
    // An unchanged answer holds the clock too, and nothing else of the source.
    const whole = trickReadAnswer(asSource(raw), ALL, NOW_MS);
    const quiet = trickReadAnswer(asSource(raw), { ...ALL, hash: whole.hash }, NOW_MS + 1000);
    expect(quiet).toEqual({ ok: true, now: "2026-12-03T10:05:01.000Z", rev: 1009, hash: whole.hash, unchanged: true });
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

  test("the answer names no token; the read writes no audit line and no log line with its text", async () => {
    // No read of the API writes an audit line, so a read with `looks=1` cannot be told apart in the audit log
    // either. The test holds both: no new audit line, and no log line of the bridge's carries the read's text.
    const logged: string[] = [];
    const keep = (...args: unknown[]): void => {
      logged.push(args.map(String).join(" "));
    };
    const saved = { log: console.log, warn: console.warn, error: console.error, info: console.info };
    const before = rig.lines.length;
    Object.assign(console, { log: keep, warn: keep, error: keep, info: keep });
    let text = "";
    let res: Response | undefined;
    try {
      res = await get(rig, `${PATH}&looks=1`, "read");
      text = await res.text();
    } finally {
      Object.assign(console, saved);
    }
    expect(res?.status).toBe(200);
    expect(text.includes(rig.tokens.read)).toBe(false);
    expect(res?.headers.get("collie-api")).toBe("experimental; v=1");
    expect(rig.lines.slice(before)).toEqual([]);
    for (const line of [...rig.lines, ...logged]) for (const value of [...PLANTED, "KEPT-", rig.tokens.read]) expect(line.includes(value)).toBe(false);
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

describe("the read never crosses the crew", () => {
  test("no forward from a lead and no dispatch on a member: the route is on neither crew list", () => {
    // `?host=` is forwarded per handler, through the crew list (bridge/crew/forward.ts); this route refuses it
    // before any forward, and the list does not name it, so a member's peer surface dispatches none either.
    for (const method of ["GET", "POST"]) {
      expect({ method, lead: crewRouteFor("/api/tricks/parts", method), member: apiPathFor("tricks/parts", method) }).toEqual({ method, lead: null, member: null });
    }
  });
});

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
      // A crew peer's credential is the crew secret with a pinned certificate, admitted on the crew surface
      // (`/crew/v1`) only. Presented on the front door it is one more bearer nobody minted.
      const peer = await fetch(`${rig.base}/api/tricks/parts?tier=text&schema=1`, { headers: { authorization: `Bearer ${randomToken()}`, [PROTOCOL_HEADER]: String(CREW_PROTOCOL_VERSION) } });
      reach.crewPeer = peer.status;
      expect(reach).toEqual({ phone: 200, local: 403, see: 403, read: 200, send: 200, control: 200, owner: 200, crewPeer: 403 });
    } finally {
      rig.stop();
    }
  });
});
