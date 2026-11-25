// The maintainer's decoder (scripts/report-shape.ts): a good capture decodes to its rows and styles, and
// every refusal has its own case. Captures are built by the bridge's own code from neutral rows.

import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { deflateRawSync } from "node:zlib";

import { blankSilhouette, silhouetteVariants } from "../bridge/report-shape.ts";
import { parseAnsi } from "../web/src/lib/ansi.ts";
import { splitLines } from "../web/src/lib/blocks.ts";
import { headerLine, silhouetteField } from "../web/src/lib/report/shape-format.ts";
import { decodeReport } from "./report-shape.ts";

const ESC = String.fromCharCode(27);
const READER = { src: "styled", profile: "claude", status: "verified", range: null, version: null, frame: null, placeholder: null, cues: [], strength: "none", sign: null } as const;

function capture(): string {
  const rows = splitLines(parseAnsi(`${ESC}[36m╭──╮${ESC}[0m\n│ ${ESC}[1mHello${ESC}[0m 42 │\n${ESC}[7m ${ESC}[0m`));
  const blanked = blankSilhouette(rows);
  const [variant] = silhouetteVariants(blanked);
  if (variant === undefined) throw new Error("no variant");
  return silhouetteField(variant, "report", blanked.cols, READER);
}

/** A field around a body of our own, with a right header and hash. */
function fieldOf(json: string, rows = 1, cols = 10): string {
  const hash = createHash("sha256").update(json, "utf8").digest("hex").slice(0, 16);
  return [headerLine({ cols, rows, total: rows, at: "report", hash }), "reader: src=styled", deflateRawSync(Buffer.from(json, "utf8")).toString("base64url")].join("\n");
}

describe("decodeReport", () => {
  test("decodes a capture inside an issue body to its rows with styles, as a fixture skeleton", () => {
    const issue = `### The screen's shape\n\n\`\`\`text\n${capture()}\n\`\`\`\n`;
    const result = decodeReport(issue);
    if (!result.ok) throw new Error(result.why);
    expect(result.header).toMatchObject({ rows: 3, total: 3, at: "report" });
    expect(result.reader).toStartWith("reader: src=styled profile=claude");
    expect(result.ansi).toBe(`${ESC}[36m╭──╮${ESC}[0m\n│ ${ESC}[1mAaaaa${ESC}[0m 00 │\n${ESC}[7m ${ESC}[0m`);
  });

  test("refuses an input with no header", () => {
    expect(decodeReport("just words")).toEqual({ ok: false, why: "no shape1 header in the input" });
  });

  test("refuses an unknown version", () => {
    expect(decodeReport(capture().replace(/^shape1 /u, "shape2 "))).toEqual({ ok: false, why: "an unknown version" });
  });

  test("refuses a bad hash", () => {
    expect(decodeReport(capture().replace(/h=[0-9a-f]{16}/u, "h=0000000000000000"))).toEqual({ ok: false, why: "the hash does not match" });
  });

  test("refuses a packed line with other characters", () => {
    const [header, reader, packed] = capture().split("\n");
    expect(decodeReport([header, reader, `${packed ?? ""}!`].join("\n"))).toEqual({ ok: false, why: "a packed line with other characters, or over the size limit" });
  });

  test("refuses an escape in the field", () => {
    const [header, , packed] = capture().split("\n");
    expect(decodeReport([header, `reader: src=styled ${ESC}[31m`, packed].join("\n"))).toEqual({ ok: false, why: "an escape or a control character in the field" });
  });

  test("refuses a body over 64 KB unpacked, a deflate bomb included", () => {
    const bomb = deflateRawSync(Buffer.alloc(2_000_000, 32)).toString("base64url");
    const [header, reader] = capture().split("\n");
    expect(decodeReport([header, reader, bomb].join("\n"))).toEqual({ ok: false, why: "a packed body that does not unpack, or is over 64 KB unpacked" });
  });

  test("refuses an escape inside a row", () => {
    expect(decodeReport(fieldOf(JSON.stringify({ v: 1, cols: 10, styles: [[null, null, 0]], rows: [[`a${ESC}[0m`, [0, 5]]] })))).toEqual({ ok: false, why: "a control character or an escape" });
  });

  test("refuses a letter other than a and A", () => {
    expect(decodeReport(fieldOf(JSON.stringify({ v: 1, cols: 10, styles: [[null, null, 0]], rows: [["secret", [0, 6]]] })))).toEqual({ ok: false, why: "a letter other than a and A" });
  });

  test("refuses a digit other than zero that is not alone in its token", () => {
    expect(decodeReport(fieldOf(JSON.stringify({ v: 1, cols: 10, styles: [[null, null, 0]], rows: [["00.0.0.5", [0, 8]]] })))).toEqual({ ok: false, why: "a digit other than zero that is not alone in its token" });
  });

  test("refuses a digit other than zero beside another one-digit token across spaces", () => {
    expect(decodeReport(fieldOf(JSON.stringify({ v: 1, cols: 10, styles: [[null, null, 0]], rows: [["a 0 7", [0, 5]]] })))).toEqual({ ok: false, why: "a digit other than zero in a row of one-digit tokens" });
  });

  test("takes a lone digit of a menu row", () => {
    expect(decodeReport(fieldOf(JSON.stringify({ v: 1, cols: 10, styles: [[null, null, 0]], rows: [["  2. Aa", [0, 7]]] }))).ok).toBe(true);
  });

  test("refuses rows that do not match the header", () => {
    expect(decodeReport(fieldOf(JSON.stringify({ v: 1, cols: 10, styles: [[null, null, 0]], rows: [["aa", [0, 2]]] }), 2))).toEqual({ ok: false, why: "the rows do not match the header" });
  });

  test("never prints the input in a reason", () => {
    const result = decodeReport(fieldOf(JSON.stringify({ v: 1, cols: 10, styles: [[null, null, 0]], rows: [["leakword", [0, 8]]] })));
    expect(result.ok).toBe(false);
    expect(JSON.stringify(result)).not.toContain("leakword");
  });
});
