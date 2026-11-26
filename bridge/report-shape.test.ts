// The shape capture (ADR 0123, amendment 2026-11-25): the one blanking function, its property over any
// input, the worked rows of the design notes, the packing, the ring, and that no word of the screen
// reaches anything the bridge hands out.

import { describe, expect, spyOn, test } from "bun:test";
import { createHash } from "node:crypto";
import { inflateRawSync } from "node:zlib";

import { parseAnsi } from "../web/src/lib/ansi.ts";
import { splitLines } from "../web/src/lib/blocks.ts";
import { BLANK_TOKEN, readSilhouetteBody, silhouetteTextProblem, SILHOUETTE_SIZES } from "../web/src/lib/report/shape-format.ts";
import { displayWidth } from "../web/src/lib/text-width.ts";
import type { FrameRow } from "../web/src/lib/surface/frame.ts";
import { blankRow, blankSilhouette, blankText, MIXED_TOKEN_WIDTH, readerAccount, silhouetteAnswer, silhouetteBody, SilhouetteRing, silhouetteVariants, type ReaderSource, type SilhouetteAnswer } from "./report-shape.ts";

const rowsOf = (ansi: string): FrameRow[] => splitLines(parseAnsi(ansi));
const NO_READER: ReaderSource = { unstyled: false, partial: false, frame: null, cues: [], strength: "none", sign: null, profile: null };

// ── The property ─────────────────────────────────────────────────────────────

/** A small seeded generator (mulberry32), so a failure replays. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Code point ranges the generator draws from: every script and symbol class a pane can show. */
const POOLS: ReadonlyArray<readonly [number, number]> = [
  [0x20, 0x7e], // ASCII
  [0x30, 0x39], // digits, often, for runs
  [0xa0, 0x24f], // Latin-1 and Latin Extended
  [0x300, 0x36f], // combining marks
  [0x370, 0x3ff], // Greek
  [0x400, 0x4ff], // Cyrillic
  [0x590, 0x5ff], // Hebrew
  [0x600, 0x6ff], // Arabic, Arabic-Indic digits
  [0x900, 0x97f], // Devanagari
  [0xe00, 0xe7f], // Thai
  [0x1100, 0x11ff], // Hangul Jamo
  [0x200b, 0x206f], // format characters, bidi controls, punctuation
  [0x2070, 0x209f], // super- and subscripts
  [0x2150, 0x218f], // number forms
  [0x2190, 0x23ff], // arrows, technical
  [0x2460, 0x24ff], // enclosed alphanumerics
  [0x2500, 0x259f], // box drawing, blocks
  [0x25a0, 0x27bf], // shapes, dingbats
  [0x3000, 0x30ff], // CJK punctuation, kana
  [0x3200, 0x32ff], // enclosed CJK
  [0x4e00, 0x4fff], // CJK
  [0xac00, 0xacff], // Hangul
  [0xfe00, 0xfe0f], // variation selectors
  [0xff00, 0xffef], // fullwidth forms
  [0x1d400, 0x1d4ff], // mathematical letters
  [0x1f100, 0x1f1ff], // enclosed supplement, regional indicators
  [0x1f300, 0x1f6ff], // emoji
  [0x1f3fb, 0x1f3ff], // skin tones
  [0xe0000, 0xe007f], // tag characters
  [0xf0000, 0xf00ff], // private use (Nerd Font)
  [0x0, 0x1f], // controls
];

function randomRow(next: () => number): string {
  const len = Math.floor(next() * 60);
  let out = "";
  for (let i = 0; i < len; i++) {
    // SAFETY: the index is below the pool count.
    const [lo, hi] = POOLS[Math.floor(next() * POOLS.length)]!;
    const cp = lo + Math.floor(next() * (hi - lo + 1));
    if (cp === 0x0a || cp === 0x0d || (cp >= 0xd800 && cp <= 0xdfff)) continue;
    out += String.fromCodePoint(cp);
  }
  // Now and then a token, a path, a URL or an address the fills must find.
  const extras = ["key xk9fA83kd02LqPzz", "~/a/b.txt", "https://x.example/p?q=123456", "me@mail.example", "1,234,567", "/model", "10.0.0.5", "12:34", "30 12 34 56", "4 9 3", "1. Yes", "v2", "attempt 1/10", "7"];
  if (next() < 0.3) out += ` ${extras[Math.floor(next() * extras.length)] ?? ""}`;
  return out;
}

/**
 * The digits of the input that stay, by the rule as the amendment states it, computed here on its own:
 * the start index of each digit cluster that is one ASCII digit, the only cluster with a decimal digit in
 * its token, in a token that has no other one-digit token beside it with only white space between.
 */
function lawfulDigits(row: string): Set<number> {
  const clusters = [...new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(row)];
  const tokens = [...row.matchAll(BLANK_TOKEN)].map((m) => ({ start: m.index, end: m.index + m[0].length, digits: clusters.filter((c) => c.index >= m.index && c.index < m.index + m[0].length && /\p{Nd}/u.test(c.segment)) }));
  const lone = tokens.map((t) => t.digits.length === 1);
  const gapOnly = (a: number, b: number): boolean => /^\s+$/u.test(row.slice(a, b));
  const out = new Set<number>();
  tokens.forEach((t, i) => {
    const d = t.digits[0];
    if (!lone[i] || d === undefined || !/^[0-9]$/u.test(d.segment)) return;
    const before = tokens[i - 1];
    const after = tokens[i + 1];
    if (before !== undefined && lone[i - 1] && gapOnly(before.end, t.start)) return;
    if (after !== undefined && lone[i + 1] && gapOnly(t.end, after.start)) return;
    out.add(d.index);
  });
  return out;
}

describe("blankRow: the property over any input", () => {
  // THE PROPERTY, as tested: for any row, (1) the output passes the phone's and the decoder's check (no
  // letter but a, A, ａ, Ａ; no digit of another script but ０; a digit other than zero only as the one
  // digit of its output token, with no one-digit token beside it across white space only; no control or
  // format character), (2) the output has the input's display width, and (3) a digit cluster of the input
  // comes out unchanged only when the rule holds on the INPUT's tokens too (lawfulDigits, computed here on
  // its own), and every other digit cluster comes out as 0 or ０ (a filled one as a). So a digit other
  // than zero survives only when it is the one ASCII digit of its token in the input AND in the output,
  // with no one-digit token beside it across white space only, in either.
  test("for any input: the output passes the row check, keeps the display width, and keeps a digit only when it is the one ASCII digit of its token with no one-digit token beside it", () => {
    const next = rng(20261125);
    for (let n = 0; n < 20000; n++) {
      const row = randomRow(next);
      const out = blankText(row);
      // The fixed reason names the seed's case without printing the row.
      expect({ n, problem: silhouetteTextProblem(out) }).toEqual({ n, problem: null });
      expect({ n, width: displayWidth(out) }).toEqual({ n, width: displayWidth(row) });
      const lawful = lawfulDigits(row);
      const clusterAt = new Map([...new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(row)].map((c) => [c.index, c.segment]));
      const wrong = blankRow(row).filter((c) => {
        const cluster = clusterAt.get(c.start) ?? "";
        if (!/\p{Nd}/u.test(cluster)) return false;
        // A filled digit (inside a path, a URL, a long mixed token) is `a`s, by the fill rule.
        if (/^a+$/u.test(c.out)) return false;
        if (lawful.has(c.start)) return c.out !== cluster && c.out !== "0";
        return /[1-9]/u.test(c.out);
      });
      expect({ n, wrong: wrong.length }).toEqual({ n, wrong: 0 });
    }
    // 20000 rows with a grapheme segmenter each: 4.2 s on an idle Windows VM (2026-11-26), over bun's 5 s default
    // as soon as the host has load. The time is the work, not a hang, so the bound is raised, not the work cut.
  }, 60_000);

  test("each cluster keeps its own display width, so every glyph keeps its column", () => {
    const next = rng(7);
    for (let n = 0; n < 500; n++) {
      const row = randomRow(next);
      const clusters = [...new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(row)];
      const out = blankRow(row);
      expect(out.length).toBe(clusters.length);
      out.forEach((c, i) => {
        // SAFETY: the two arrays have the same length (above).
        expect(displayWidth(c.out)).toBe(displayWidth(clusters[i]!.segment));
      });
    }
  });
});

// ── The worked rows (NOTES-shape.md, section b) ──────────────────────────────

describe("blankText: the worked rows", () => {
  const cases: ReadonlyArray<readonly [string, string, string]> = [
    ["prose in the box", "> Fix the login bug in 42 files, then run tests", "> Aaa aaa aaaaa aaa aa 00 aaaaa, aaaa aaa aaaaa"],
    ["CJK: wide letters stay wide, the date is one mixed token", "│ 你好，世界 2026年11月 │", "│ ａａ，ａａ aaaaaaaaaa │"],
    ["emoji and a spinner", "✻ Thinking… (4s · ↑ 1.2k tokens) 🎉👍🏽", "✻ Aaaaaaaa… (4a · ↑ 0.0a aaaaaa) 🎉👍🏽"],
    ["a token-like string is filled whole", "key xk9fA83kd02LqPzz ok", "aaa aaaaaaaaaaaaaaaa aa"],
    ["a path is filled to its width", "  Edited ~/projects/acme/src/main.ts (+12 -3)", "  Aaaaaa aaaaaaaaaaaaaaaaaaaaaaaaaaa (+00 -3)"],
    ["a URL with a query is filled to its width", "Open https://example.com/login?user=bob&code=123456 now", `Aaaa ${"a".repeat(46)} aaa`],
    ["an e-mail is filled to its width", "From: Jane Doe <jane.doe@mail.example.org>", "Aaaa: Aaaa Aaa <aaaaaaaaaaaaaaaaaaaaaaaaa>"],
    ["a number with separators", "Total: 1,234,567.89 USD, 98% of 12 345", "Aaaaa: 0,000,000.00 AAA, 00% aa 00 000"],
    ["a right-to-left row", "❯ שלום עולם 123 مرحبا ٣", "❯ aaaa aaaa 000 aaaaa 0"],
    ["a command keeps its slash", "│ > /model  claude-sonnet │", "│ > /aaaaa  aaaaaa-aaaaaa │"],
    ["a combining accent is part of its letter", "Café", "Aaaa"],
    ["a bidi control is taken out at its width", "‮abc", " aaa"],
  ];
  for (const [name, input, output] of cases) {
    test(name, () => {
      expect(blankText(input)).toBe(output);
    });
  }

  test(`a mixed token shorter than ${String(MIXED_TOKEN_WIDTH)} is not filled; its digits follow the digit rule`, () => {
    expect(blankText("v2.1.300 4s · 5h")).toBe("a0.0.000 4a · 5a");
  });

  test("a digit stays only as the one digit of its token, with no one-digit token beside it across spaces", () => {
    const rows: ReadonlyArray<readonly [string, string]> = [
      ["10.0.0.5", "00.0.0.0"],
      ["attempt 1/10", "aaaaaaa 0/00"],
      ["12:34", "00:00"],
      ["30 12 34 56", "00 00 00 00"],
      ["4 9 3 0 1", "0 0 0 0 0"],
      ["4 9", "0 0"],
      ["port 8080", "aaaa 0000"],
      ["❯ 1. Yes", "❯ 1. Aaa"],
      ["  2. No, and tell Claude what to do", "  2. Aa, aaa aaaa Aaaaaa aaaa aa aa"],
      ["v2", "a2"],
      ["Step 1 of 3", "Aaaa 1 aa 3"],
      ["5\uFEFF7", "00"],
    ];
    for (const [input, output] of rows) expect(blankText(input)).toBe(output);
  });

  test("a digit of another script always becomes a zero", () => {
    expect(blankText("٣ ０")).toBe("0 ０");
  });
});

// ── The capture ──────────────────────────────────────────────────────────────

describe("blankSilhouette", () => {
  test("a secret that redactText masks stays masked in the shape", () => {
    const key = `sk-or-v1-${"0a1b2c3d4e5f6071".repeat(4)}`;
    const capture = blankSilhouette(rowsOf(`OPENROUTER_API_KEY=${key}`));
    const text = capture.rows[0]?.text ?? "";
    expect(text).toContain("•");
    expect(text).not.toContain("0a1b");
    expect(displayWidth(text)).toBe(displayWidth(`OPENROUTER_API_KEY=${key}`));
  });

  test("keeps each style run's start, length and style, and every box glyph in its column", () => {
    const capture = blankSilhouette(rowsOf("\x1b[36m╭──\x1b[0m \x1b[1;7mHi\x1b[0m there\x1b[38;2;255;0;10m!\x1b[0m"));
    const row = capture.rows[0];
    expect(row?.text).toBe("╭── Aa aaaaa!");
    const styles = (row?.runs ?? []).map(([style, len]) => [capture.styles[style], len]);
    expect(styles).toEqual([
      [[6, null, 0], 3],
      [[null, null, 0], 1],
      // Reverse video: the parser swaps the colours and keeps the fact (a cursor cell survives so).
      [["#0a0a0a", "#fafafa", 1 | 32], 2],
      [[null, null, 0], 6],
      [["#ff000a", null, 0], 1],
    ]);
  });

  test("an escape's payload never reaches the capture: a link target and a title are not text", () => {
    const capture = blankSilhouette(rowsOf("\x1b]0;titlemarker\x07\x1b]8;;https://linkmarker.example/x\x07see\x1b]8;;\x07"));
    const all = JSON.stringify(capture);
    expect(all).not.toContain("marker");
    expect(capture.rows[0]?.text).toBe("aaa");
  });

  test("a sign-in field's rows become spaces before anything else", () => {
    const capture = blankSilhouette(rowsOf("Paste code here\n> 4f9c2a\nok"), { secretRows: new Set([1]) });
    expect(capture.rows.map((r) => r.text)).toEqual(["Aaaaa aaaa aaaa", "", "aa"]);
  });
});

// ── The reader's account ─────────────────────────────────────────────────────

describe("readerAccount", () => {
  test("counts every row from the top of the kept rows and leaves out a row above them", () => {
    const account = readerAccount({ ...NO_READER, cues: [{ kind: "pointer-row", row: 3 }, { kind: "key-hint", row: 49 }, { kind: "single-key", row: 50 }], strength: "strong", sign: { kind: "pointer", row: 49 } }, 10, 40);
    expect(account.cues).toEqual([{ kind: "key-hint", row: 39 }]);
    expect(account.sign).toEqual({ kind: "pointer", row: 39 });
    expect(account.src).toBe("styled");
  });
});

// ── Packing ──────────────────────────────────────────────────────────────────

function screen(rows: number): string {
  return Array.from({ length: rows }, (_, i) => `\x1b[3${String(i % 8)}m│\x1b[0m row ${String(i)} of the screen with a word ${String(1000 + i)}`).join("\n");
}

describe("silhouetteVariants", () => {
  test("for each size, unpacking the packed string gives exactly the readable rows and the styles, and the hash matches", () => {
    const capture = blankSilhouette(rowsOf(screen(45)).slice(-40));
    const variants = silhouetteVariants(capture);
    expect(variants.map((v) => v.rows)).toEqual([...SILHOUETTE_SIZES]);
    for (const variant of variants) {
      const json = inflateRawSync(Buffer.from(variant.packed, "base64url")).toString("utf8");
      expect(createHash("sha256").update(json, "utf8").digest("hex").slice(0, 16)).toBe(variant.hash);
      const read = readSilhouetteBody(json);
      if (!read.ok) throw new Error(read.why);
      expect(read.body.rows.map(([text]) => text)).toEqual([...variant.text]);
      expect(read.body).toEqual(JSON.parse(JSON.stringify(silhouetteBody(capture, variant.rows))));
      // The styles of the readable rows, run by run, are the capture's own.
      const own = capture.rows.slice(-variant.rows);
      read.body.rows.forEach(([, runs], r) => {
        const pairs: Array<[unknown, number]> = [];
        for (let i = 0; i < runs.length; i += 2) pairs.push([read.body.styles[runs[i] ?? 0], runs[i + 1] ?? 0]);
        expect(pairs).toEqual((own[r]?.runs ?? []).map(([style, len]) => [capture.styles[style], len]));
      });
    }
  });

  test("a short screen packs once per size it has rows for", () => {
    expect(silhouetteVariants(blankSilhouette(rowsOf(screen(25)))).map((v) => [v.rows, v.total])).toEqual([
      [25, 25],
      [20, 25],
      [10, 25],
    ]);
  });

  test("a 40-row capture at 184 columns packs well under the link's room", () => {
    const wide = Array.from({ length: 40 }, (_, i) => `│ ${"word ".repeat(36)}${String(i)} │`).join("\n");
    const [largest] = silhouetteVariants(blankSilhouette(rowsOf(wide)));
    expect(largest?.packed.length ?? 0).toBeLessThan(2000);
  });
});

// ── The ring ─────────────────────────────────────────────────────────────────

const ANSWER: SilhouetteAnswer = { at: "refusal", cols: 1, variants: [], reader: readerAccount(NO_READER, 0, 0) };

describe("SilhouetteRing", () => {
  test("keeps 8 entries at most, the newest", () => {
    const ring = new SilhouetteRing();
    for (let i = 0; i < 12; i++) ring.push({ session: "s", paneId: "%1", generation: "g", requestId: `req-${String(i).padStart(6, "0")}`, answer: ANSWER });
    expect(ring.size).toBe(8);
    expect(ring.of("s", "%1", "g", ["req-000003"])).toBeNull();
    expect(ring.of("s", "%1", "g", ["req-000011"])).toBe(ANSWER);
  });

  test("an entry goes with its pane, and with a new generation of the pane", () => {
    const ring = new SilhouetteRing();
    ring.push({ session: "s", paneId: "%1", generation: "g1", requestId: "req-000001", answer: ANSWER });
    ring.push({ session: "s", paneId: "%2", generation: "g1", requestId: "req-000002", answer: ANSWER });
    expect(ring.of("s", "%1", "g2", ["req-000001"])).toBeNull();
    expect(ring.size).toBe(1);
    ring.keepOnly("s", new Set(["%3"]));
    expect(ring.size).toBe(0);
  });

  test("a pane of another session is not this one", () => {
    const ring = new SilhouetteRing();
    ring.push({ session: "a", paneId: "%1", generation: "g", requestId: "req-000001", answer: ANSWER });
    expect(ring.of("b", "%1", "g", ["req-000001"])).toBeNull();
  });
});

// ── No word of the screen leaves ─────────────────────────────────────────────

describe("a marker word on the screen", () => {
  test("reaches no capture, no reader line, no log line and no error", () => {
    const marker = "quokkamarker";
    const warn = spyOn(console, "warn");
    const log = spyOn(console, "log");
    try {
      const ansi = [`  ${marker} ${marker.toUpperCase()}`, `~/${marker}/x.ts https://${marker}.example/?q=${marker}`, `${marker}@mail.example`, `\x1b[1m${marker}\x1b[0m`].join("\n");
      const answer = silhouetteAnswer(rowsOf(ansi), { ...NO_READER, profile: { id: "claude", status: "verified", range: "2.1.0 - 2.1.*", version: "2.1.300" } }, "report");
      const everything = JSON.stringify(answer).toLowerCase();
      expect(everything).not.toContain(marker);
      expect(everything).not.toContain(marker.slice(0, 5));
      const logged = [...warn.mock.calls, ...log.mock.calls].flat().map(String).join("\n").toLowerCase();
      expect(logged).not.toContain(marker);
    } finally {
      warn.mockRestore();
      log.mockRestore();
    }
  });
});
