// The shape capture's format on the phone (ADR 0123, amendment 2026-11-25): a variant the bridge sends is
// checked before any of it reaches a link, and the body check refuses everything a blanked screen cannot hold.

import { describe, expect, it } from "vitest";

import type { JsonValue } from "../json";
import { readReportContext } from "./context";
import { headerLine, readHeader, readSilhouetteBody, readVariant, silhouetteTextProblem } from "./shape-format";

const GOOD = { rows: 1, total: 1, hash: "0123456789abcdef", packed: "q1YqU7IyNNJRyixJzVWyUspMUaoFAA", text: ["│ Aaa 0 ａ │"] };
const READER = { src: "styled", profile: null, status: null, range: null, version: null, frame: null, placeholder: null, cues: [], strength: "none", sign: null };

describe("silhouetteTextProblem", () => {
  it("passes a blanked row, and names a fixed reason for each thing a blanked row cannot hold", () => {
    expect(silhouetteTextProblem("╭─ Aa aa 00 000 ０ ａＡ 🎉 •• ─╮")).toBeNull();
    expect(silhouetteTextProblem("❯ 1. Aaa  a2 · 0a")).toBeNull();
    expect(silhouetteTextProblem("a secret")).toBe("a letter other than a and A");
    expect(silhouetteTextProblem("Ж")).toBe("a letter other than a and A");
    expect(silhouetteTextProblem("中")).toBe("a letter other than a and A");
    expect(silhouetteTextProblem("pin 123")).toBe("a letter other than a and A");
    expect(silhouetteTextProblem("aaa 123")).toBe("a digit other than zero that is not alone in its token");
    expect(silhouetteTextProblem("00.0.0.5")).toBe("a digit other than zero that is not alone in its token");
    expect(silhouetteTextProblem("aa 12")).toBe("a digit other than zero that is not alone in its token");
    expect(silhouetteTextProblem("0 0 7")).toBe("a digit other than zero in a row of one-digit tokens");
    expect(silhouetteTextProblem("aaa ٣")).toBe("a digit of another script");
    expect(silhouetteTextProblem("aa\u001b[0m")).toBe("a control character or an escape");
    expect(silhouetteTextProblem("aa‮")).toBe("a format character");
  });
});

describe("readVariant", () => {
  it("takes a good variant, and refuses one with a word, a bad hash or a packed string with other characters", () => {
    expect(readVariant(GOOD)).toEqual(GOOD);
    expect(readVariant({ ...GOOD, text: ["│ hello │"] })).toBeNull();
    expect(readVariant({ ...GOOD, hash: "zz" })).toBeNull();
    expect(readVariant({ ...GOOD, packed: "abc def" })).toBeNull();
    expect(readVariant({ ...GOOD, text: [] })).toBeNull();
  });

  it("a context whose shape holds one bad variant carries no shape at all", () => {
    const base = { collie: "1", os: "linux", arch: "x64", mux: "herdr", screenable: true };
    expect(readReportContext({ ...base, silhouette: { at: "report", cols: 9, variants: [GOOD], reader: READER } })?.silhouette?.variants).toEqual([GOOD]);
    expect(readReportContext({ ...base, silhouette: { at: "report", cols: 9, variants: [GOOD, { ...GOOD, text: ["leak"] }], reader: READER } })?.silhouette).toBeUndefined();
    expect(readReportContext({ ...base, silhouette: { at: "later", cols: 9, variants: [GOOD], reader: READER } })?.silhouette).toBeUndefined();
  });
});

describe("readSilhouetteBody", () => {
  const body = (over: Readonly<Record<string, JsonValue>> = {}) => JSON.stringify({ v: 1, cols: 10, styles: [[null, null, 0], [6, "#ff000a", 33]], rows: [["│ Aa 0", [1, 1, 0, 5]]], ...over });
  it("takes a good body and refuses each bad part", () => {
    expect(readSilhouetteBody(body()).ok).toBe(true);
    expect(readSilhouetteBody(body({ v: 2 }))).toEqual({ ok: false, why: "an unknown version" });
    expect(readSilhouetteBody(body({ rows: [["│ Hi", [0, 4]]] }))).toEqual({ ok: false, why: "a letter other than a and A" });
    expect(readSilhouetteBody(body({ rows: [["│ Aa 0", [0, 2]]] }))).toEqual({ ok: false, why: "runs that do not cover the row" });
    expect(readSilhouetteBody(body({ rows: [["│ Aa 0", [9, 6]]] }))).toEqual({ ok: false, why: "bad run style" });
    expect(readSilhouetteBody(body({ styles: [["red", null, 0]] }))).toEqual({ ok: false, why: "bad colour" });
    expect(readSilhouetteBody(body({ rows: Array.from({ length: 201 }, () => ["a", [0, 1]]) }))).toEqual({ ok: false, why: "too many rows" });
    expect(readSilhouetteBody("x".repeat(70_000))).toEqual({ ok: false, why: "the body is over 64 KB" });
    expect(readSilhouetteBody("{not json")).toEqual({ ok: false, why: "the body is not a JSON object" });
  });
});

describe("the header", () => {
  it("reads back what it writes, and refuses anything else", () => {
    const line = headerLine({ cols: 120, rows: 30, total: 40, at: "refusal", hash: "0123456789abcdef" });
    expect(line).toBe("shape1 cols=120 rows=30/40 at=refusal h=0123456789abcdef");
    expect(readHeader(line)).toEqual({ version: 1, cols: 120, rows: 30, total: 40, at: "refusal", hash: "0123456789abcdef" });
    expect(readHeader("shape1 cols=120 rows=30/40 at=later h=0123456789abcdef")).toBeNull();
  });
});
