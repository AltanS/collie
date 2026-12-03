import { describe, expect, test } from "bun:test";

import type { JsonObject, JsonValue } from "../json.ts";
import { asJsonObject, asJsonString } from "../../web/src/lib/json.ts";
import { isHiddenChar } from "../../web/src/lib/hidden-chars.ts";
import { parseTrickDocument, PLACE_KINDS, type WireTrickInfo, type WireTrickPart } from "../../web/src/lib/tricks/schema.ts";
import { projectTrickRead, TRICK_READ_TIERS, type ClientTricksSource } from "./read.ts";

// WHICH CHARACTERS REACH A CLIENT. A trick writes its parts as a JSON document; the document parse
// (web/src/lib/tricks/schema.ts) refuses most control and hidden characters, and the read cleans what the parse
// lets through. This test puts each character class into each text field a trick writes, runs the real parse, and
// projects what it accepts. Two things are pinned: the exact table of what the parse lets through (so a change
// to the parse shows here), and that no hidden character reaches a client in any tier, but `\n` and `\t` in
// the value form of the kinds whose text holds lines (`line`, `diff`).

const CHARS = {
  NUL: "\u0000",
  BEL: "\u0007",
  TAB: "\t",
  LF: "\n",
  ESC: "\u001b",
  DEL: "\u007f",
  NEL: "\u0085",
  CSI: "\u009b",
  ZWSP: "​",
  LRM: "‎",
  LSEP: " ",
  PSEP: " ",
  RLO: "‮",
  LRI: "⁦",
  PDI: "⁩",
  ALM: "؜",
  BOM: "﻿",
  TAG: "\u{e0041}",
} satisfies Record<string, string>;

type Build = (text: string) => JsonObject;

const session = (extra: JsonObject): JsonObject => ({ at: "session", id: "p", name: "N", view: [{ kind: "para", text: "x" }], ...extra });
const view = (node: JsonObject): JsonObject => session({ view: [node] });
const card = (kid: JsonObject): JsonObject => view({ kind: "card", kids: [kid] });

/** Every text field a trick writes that the read passes on, by a name for the table. */
const FIELDS = {
  "belt.mark.label": (s) => ({ at: "belt", id: "b", mark: { label: s, intent: "x" } }),
  "status.chip.text": (s) => ({ at: "status", id: "s", chip: { text: s } }),
  "dashboard.item.label": (s) => ({ at: "dashboard", id: "d", item: { label: s } }),
  "dashboard.item.badge": (s) => ({ at: "dashboard", id: "d", item: { label: "L", badge: s } }),
  "tabbar.item.label": (s) => ({ at: "tabbar", id: "t", item: { label: s } }),
  "menu.row.label": (s) => ({ at: "menu", id: "m", rows: [{ id: "r", kind: "button", label: s, intent: "x" }] }),
  "session.name": (s) => session({ name: s }),
  "session.subtitle": (s) => session({ subtitle: s }),
  "session.badge.text": (s) => session({ badge: { text: s } }),
  "session.action.label": (s) => session({ actions: [{ id: "a", label: s, intent: "x" }] }),
  "para.text": (s) => view({ kind: "para", text: s }),
  "para.attrs.term": (s) => view({ kind: "para", text: "x", attrs: { term: s } }),
  "line.text": (s) => view({ kind: "line", text: s }),
  "code>line.text": (s) => view({ kind: "code", kids: [{ kind: "line", text: s }] }),
  "diff.text": (s) => view({ kind: "diff", text: s }),
  "diff.attrs.file": (s) => view({ kind: "diff", text: "x", attrs: { file: s } }),
  "button.attrs.label": (s) => card({ kind: "button", attrs: { label: s, intent: "x" } }),
  "chip.text": (s) => card({ kind: "chip", text: s }),
  "chip.attrs.short": (s) => card({ kind: "chip", text: "x", attrs: { short: s } }),
  "group.attrs.label": (s) => view({ kind: "group", attrs: { label: s }, kids: [{ kind: "para", text: "x" }] }),
  "bar>link.text": (s) => view({ kind: "bar", kids: [{ kind: "link", text: s, attrs: { href: "https://example.com" } }] }),
  "para>run.text": (s) => view({ kind: "para", kids: [{ kind: "run", text: s }] }),
  "list>row.text": (s) => view({ kind: "list", kids: [{ kind: "row", text: s }] }),
  "list>row.attrs.end": (s) => view({ kind: "list", kids: [{ kind: "row", text: "x", attrs: { end: s } }] }),
  "number.attrs.unit": (s) => view({ kind: "number", text: "1", attrs: { unit: s } }),
  "meter.attrs.label": (s) => view({ kind: "meter", attrs: { label: s, role: "progress" } }),
  "table>cell.text": (s) => view({ kind: "table", kids: [{ kind: "col", text: "A" }, { kind: "cell", text: s }] }),
} satisfies Record<string, Build>;

/** What the parse lets through, per field: every class not named here is refused for that field. */
const PARSE_KEEPS = {
  "belt.mark.label": ["LSEP", "PSEP"],
  "status.chip.text": ["LSEP", "PSEP"],
  "dashboard.item.label": ["LSEP", "PSEP"],
  "dashboard.item.badge": ["LSEP", "PSEP"],
  "tabbar.item.label": ["LSEP", "PSEP"],
  "menu.row.label": [],
  "session.name": ["LSEP", "PSEP"],
  "session.subtitle": ["LSEP", "PSEP"],
  "session.badge.text": ["LSEP", "PSEP"],
  "session.action.label": ["LSEP", "PSEP"],
  "para.text": ["LSEP", "PSEP"],
  "para.attrs.term": ["LSEP", "PSEP"],
  "line.text": ["TAB", "LSEP", "PSEP"],
  "code>line.text": ["TAB", "LSEP", "PSEP"],
  "diff.text": ["TAB", "LF"],
  "diff.attrs.file": ["LSEP", "PSEP"],
  "button.attrs.label": ["LSEP", "PSEP"],
  "chip.text": ["LSEP", "PSEP"],
  "chip.attrs.short": ["LSEP", "PSEP"],
  "group.attrs.label": ["LSEP", "PSEP"],
  "bar>link.text": ["LSEP", "PSEP"],
  "para>run.text": ["LSEP", "PSEP"],
  "list>row.text": ["LSEP", "PSEP"],
  "list>row.attrs.end": ["LSEP", "PSEP"],
  "number.attrs.unit": ["LSEP", "PSEP"],
  "meter.attrs.label": ["LSEP", "PSEP"],
  "table>cell.text": ["LSEP", "PSEP"],
} satisfies Record<keyof typeof FIELDS, readonly (keyof typeof CHARS)[]>;

const STAMP = "2026-12-03T10:00:00.000Z";
const OPTS = { contract: 2, places: [...PLACE_KINDS] };

/** The part the parse accepts for this text, or undefined when it refuses it. */
function parsed(build: Build, text: string): JsonValue | undefined {
  const out = parseTrickDocument({ v: 1, asOf: STAMP, parts: [build(text)] }, OPTS);
  const first = out.parts[0];
  if (first === undefined) return undefined;
  // SAFETY: a parsed part is plain JSON; the read copies it by name from its JSON text in any case.
  return JSON.parse(JSON.stringify(first.part)) as JsonValue;
}

/** A source with one trick and the one part as the service would hold it after a run. */
function sourceOf(value: JsonValue): ClientTricksSource {
  const trick: WireTrickInfo = JSON.parse(JSON.stringify({ host: "here", id: "t", name: "T", icon: "plug", on: true, state: "ok", places: [] }));
  const part: WireTrickPart = JSON.parse(JSON.stringify({ host: "here", trick: "t", part: "p", rev: 1, value, asOf: STAMP }));
  return { rev: 1, tricks: [trick], parts: [part], order: ["t"] };
}

/** Every string of a JSON value, with the key it sits under. */
function stringsOf(value: JsonValue | undefined, key = ""): { key: string; text: string }[] {
  const s = asJsonString(value);
  if (s !== undefined) return [{ key, text: s }];
  if (Array.isArray(value)) return value.flatMap((item) => stringsOf(item, key));
  const o = asJsonObject(value);
  return o === undefined ? [] : Object.entries(o).flatMap(([k, v]) => stringsOf(v, k));
}

/** The node kinds whose own `text` keeps `\n` and `\t` in the value form. */
function linesNodeTexts(value: JsonValue | undefined): Set<string> {
  const out = new Set<string>();
  const walk = (node: JsonValue | undefined): void => {
    if (Array.isArray(node)) return node.forEach(walk);
    const o = asJsonObject(node);
    if (o === undefined) return;
    const kind = asJsonString(o.kind);
    const text = asJsonString(o.text);
    if ((kind === "line" || kind === "diff") && text !== undefined) out.add(text);
    Object.values(o).forEach(walk);
  };
  walk(value);
  return out;
}

describe("the characters a client can receive", () => {
  test("the parse keeps exactly the pinned classes per field and refuses every other", () => {
    const table: Record<string, string[]> = {};
    for (const [field, build] of Object.entries(FIELDS)) {
      expect({ field, base: parsed(build, "ab") !== undefined }).toEqual({ field, base: true });
      table[field] = Object.entries(CHARS)
        .filter(([, ch]) => parsed(build, `a${ch}b`) !== undefined)
        .map(([name]) => name);
    }
    expect(table).toEqual(Object.fromEntries(Object.entries(PARSE_KEEPS).map(([field, kept]) => [field, [...kept]])));
  });

  test("no hidden character reaches a client in any tier; `\\n` and `\\t` only in the value form's line and diff text", () => {
    for (const [field, build] of Object.entries(FIELDS)) {
      for (const [name, ch] of Object.entries(CHARS)) {
        const value = parsed(build, `a${ch}b`);
        if (value === undefined) continue;
        for (const tier of TRICK_READ_TIERS) {
          const body = projectTrickRead(sourceOf(value), { tier, schema: 1, places: null });
          const json: JsonValue = JSON.parse(JSON.stringify(body));
          const allowed = linesNodeTexts(asJsonObject(json)?.parts);
          for (const { key, text } of stringsOf(json)) {
            const multi = key === "text" && allowed.has(text);
            const bad = [...text].filter((c) => (c === "\n" || c === "\t" ? !multi && !(c === "\t" && key === "lines") : isHiddenChar(c)));
            expect({ field, name, tier, key, bad }).toEqual({ field, name, tier, key, bad: [] });
          }
        }
      }
    }
  });
});
