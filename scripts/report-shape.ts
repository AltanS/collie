#!/usr/bin/env bun
// The maintainer's decoder for the screen's shape in a "Report a problem" issue (ADR 0123, amendment
// 2026-11-25).
//
//   bun scripts/report-shape.ts <file or ->
//
// It reads an issue body, or just its `shape` field, finds the three lines the app wrote (the `shape1`
// header, the `reader:` line, the packed body), and prints the rows with their styles as ANSI text: a
// fixture skeleton for `web/src/fixtures/panes/`. The header and the reader line go to stderr.
// The maintainer then writes neutral words into the rows the `reader:` line names, by the house rule.
//
// IT REFUSES, and prints one fixed reason, never the input: a bad header or version, a packed line with
// other characters or over the size limit, a body over 64 KB unpacked (the inflate stops at the limit,
// so a deflate bomb stops early), a hash that does not match, an escape or other control character, a
// letter other than a, A, ａ or Ａ, a digit other than zero that is not the one digit of its token (or
// that stands beside another one-digit token with only white space between), and rows that do not
// match the header. It parses JSON only and never runs anything from the input.

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { inflateRawSync } from "node:zlib";

import { readHeader, readSilhouetteBody, SILHOUETTE_BODY_MAX, SILHOUETTE_PACKED_MAX, SILHOUETTE_VERSION, STYLE_FLAGS, type SilhouetteBody, type SilhouetteColor, type SilhouetteHeader } from "../web/src/lib/report/shape-format.ts";

const PACKED = /^[A-Za-z0-9_-]+$/u;
const CONTROL = /\p{Cc}/u;
const ESC = String.fromCharCode(27);
/** What parseAnsi writes for reverse video with no colours of its own (web/src/lib/ansi.ts MIRROR_BG / MIRROR_FG). */
const MIRROR_GROUND = "#0a0a0a";
const MIRROR_INK = "#fafafa";

export type DecodeResult =
  | { readonly ok: true; readonly header: SilhouetteHeader; readonly reader: string; readonly body: SilhouetteBody; readonly ansi: string }
  | { readonly ok: false; readonly why: string };

const refuse = (why: string): DecodeResult => ({ ok: false, why });

/** The three lines of the field, wherever they stand in the text (an issue body puts them under a heading). */
function fieldLines(text: string): readonly [string, string, string] | null {
  const lines = text.split(/\r?\n/u).map((line) => line.trim());
  const at = lines.findIndex((line) => line.startsWith("shape"));
  if (at < 0) return null;
  const header = lines[at] ?? "";
  const reader = lines[at + 1] ?? "";
  const packed = lines[at + 2] ?? "";
  return [header, reader, packed];
}

/** Decodes the field and checks every part. Every reason is a fixed sentence. */
export function decodeReport(text: string): DecodeResult {
  const lines = fieldLines(text);
  if (lines === null) return refuse("no shape1 header in the input");
  const [headerLine, reader, packed] = lines;
  if (CONTROL.test(headerLine) || CONTROL.test(reader) || CONTROL.test(packed)) return refuse("an escape or a control character in the field");
  const header = readHeader(headerLine);
  if (header === null) return refuse("a header the decoder does not know");
  if (header.version !== SILHOUETTE_VERSION) return refuse("an unknown version");
  if (!reader.startsWith("reader: ")) return refuse("no reader line under the header");
  if (packed.length === 0 || packed.length > SILHOUETTE_PACKED_MAX || !PACKED.test(packed)) return refuse("a packed line with other characters, or over the size limit");
  let json: string;
  try {
    json = inflateRawSync(Buffer.from(packed, "base64url"), { maxOutputLength: SILHOUETTE_BODY_MAX }).toString("utf8");
  } catch {
    return refuse("a packed body that does not unpack, or is over 64 KB unpacked");
  }
  if (createHash("sha256").update(json, "utf8").digest("hex").slice(0, 16) !== header.hash) return refuse("the hash does not match");
  const read = readSilhouetteBody(json);
  if (!read.ok) return refuse(read.why);
  if (read.body.rows.length !== header.rows) return refuse("the rows do not match the header");
  if (read.body.cols !== header.cols) return refuse("the columns do not match the header");
  return { ok: true, header, reader, body: read.body, ansi: ansiOf(read.body) };
}

function colorCode(color: SilhouetteColor, ground: boolean): string | null {
  if (color === null) return null;
  // The body check let only an index 0 to 255 or `#rrggbb` through (readSilhouetteBody).
  const text = String(color);
  if (!text.startsWith("#")) {
    const n = Number(text);
    if (n < 8) return String((ground ? 40 : 30) + n);
    if (n < 16) return String((ground ? 100 : 90) + n - 8);
    return `${ground ? 48 : 38};5;${text}`;
  }
  const [r, g, b] = [1, 3, 5].map((i) => Number.parseInt(text.slice(i, i + 2), 16));
  return `${ground ? 48 : 38};2;${String(r)};${String(g)};${String(b)}`;
}

/** One style as an SGR sequence. Reverse video is written as SGR 7 with the colours swapped back. */
function sgr(style: SilhouetteBody["styles"][number]): string {
  const [fgRead, bgRead, flags] = style;
  const inverse = (flags & STYLE_FLAGS.inverse) !== 0;
  const fg = inverse ? (bgRead === MIRROR_INK ? null : bgRead) : fgRead;
  const bg = inverse ? (fgRead === MIRROR_GROUND ? null : fgRead) : bgRead;
  const codes: string[] = [];
  if ((flags & STYLE_FLAGS.bold) !== 0) codes.push("1");
  if ((flags & STYLE_FLAGS.dim) !== 0) codes.push("2");
  if ((flags & STYLE_FLAGS.italic) !== 0) codes.push("3");
  if ((flags & STYLE_FLAGS.underline) !== 0) codes.push("4");
  if (inverse) codes.push("7");
  if ((flags & STYLE_FLAGS.strike) !== 0) codes.push("9");
  const fgCode = colorCode(fg, false);
  const bgCode = colorCode(bg, true);
  if (fgCode !== null) codes.push(fgCode);
  if (bgCode !== null) codes.push(bgCode);
  return codes.length === 0 ? "" : `${ESC}[${codes.join(";")}m`;
}

/** The rows as ANSI text, one line each, every styled run reset after itself. */
export function ansiOf(body: SilhouetteBody): string {
  return body.rows
    .map(([text, runs]) => {
      let out = "";
      let at = 0;
      for (let i = 0; i < runs.length; i += 2) {
        const style = body.styles[runs[i] ?? 0] ?? [null, null, 0];
        const len = runs[i + 1] ?? 0;
        const piece = text.slice(at, at + len);
        at += len;
        const open = sgr(style);
        out += open === "" ? piece : `${open}${piece}${ESC}[0m`;
      }
      return out;
    })
    .join("\n");
}

if (import.meta.main) {
  const arg = process.argv[2];
  if (arg === undefined) {
    console.error("usage: bun scripts/report-shape.ts <file or ->");
    process.exit(2);
  }
  const input = arg === "-" ? readFileSync(0, "utf8") : readFileSync(arg, "utf8");
  const result = decodeReport(input);
  if (!result.ok) {
    console.error(`refused: ${result.why}`);
    process.exit(1);
  }
  console.error(`${result.header.at}: ${String(result.header.rows)} of ${String(result.header.total)} rows, ${String(result.header.cols)} columns`);
  console.error(result.reader);
  console.log(result.ansi);
}
