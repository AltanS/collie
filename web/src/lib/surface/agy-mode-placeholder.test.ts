// agy 1.6.1 mode hints: `herdr pane read --format ansi` paints the empty-box hint with indexed
// ANSI colour 8 (`ESC[38;5;8m`, parsed as `var(--ansi-8)`) and no faint attribute (`ESC[2m`).
// Naming all four mode hints/prefixes and `var(--ansi-8)` in `idle.placeholders` reads idle mode
// hints (full, narrow-truncated, styled or plain) as empty while keeping real typed drafts as drafts.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseAnsi } from "../ansi";
import { splitLines, type StyledLine } from "../blocks";
import { fixtureRows, idleFor, readScreen, SURFACE_FIXTURES_DIR } from "../../test/surface-corpus";
import { asJsonObject, parseJsonObject } from "../json";
import { findInputFrame, type FrameRow, type FrameRun } from "./frame";
import { parseProfile, requireProfile } from "./profile";

const AGY_JSON_PATH = join(import.meta.dirname, "profiles", "agy.json");
const AGY_PROFILE = requireProfile("agy");
const AGY = AGY_PROFILE.idle;
const ESC = String.fromCodePoint(0x1b);
const RULE = "─".repeat(120);
const RULE_FG = "var(--ansi-8)";

function agyScreen(promptLine: string, styled = true): StyledLine[] {
  const rule = styled ? `${ESC}[0m${ESC}[38;5;8m${RULE}${ESC}[0m` : RULE;
  const footer = styled
    ? `${ESC}[0m${ESC}[2m? for shortcuts${ESC}[0m  ${ESC}[0m${ESC}[38;5;2maccept-edits${ESC}[0m ${ESC}[0m${ESC}[2m·${ESC}[0m ${ESC}[0m${ESC}[2mOrchestrator (Neon)${ESC}[0m`
    : "? for shortcuts  accept-edits · Orchestrator (Neon)";
  return splitLines(parseAnsi([rule, promptLine, rule, footer].join("\n")));
}

function styledBox(...interior: FrameRow[]): FrameRow[] {
  return [
    { segments: [{ text: RULE, fg: RULE_FG }] },
    ...interior,
    { segments: [{ text: RULE, fg: RULE_FG }] },
    { segments: [{ text: "? for shortcuts  accept-edits · Orchestrator (Neon)" }] },
  ];
}

function promptRow(...runs: FrameRun[]): FrameRow {
  return { segments: [{ text: "> ", fg: "var(--ansi-12)" }, ...runs] };
}

describe("agy mode placeholder profile data", () => {
  it("lists var(--ansi-8) in idle.placeholders.fg, keeps sgr 2, and covers all mode hints", () => {
    expect(AGY.placeholders.sgr).toBe(2);
    expect(AGY.placeholders.fg).toContain("var(--ansi-8)");
    expect(AGY.placeholders.texts).toContain("Accept-edits mode: file edits auto-approved (shift+tab to cycle)");
    expect(AGY.placeholders.texts).toContain("Plan mode: research & plan only (shift+tab to cycle)");
    expect(AGY.placeholders.texts).toContain("Best-of-N mode: parallel arms, /model to pick models (shift+tab to cycle)");
    expect(AGY.placeholders.prefixes).toContain("Accept-edits mode: file edits auto-approved");
    expect(AGY.placeholders.prefixes).toContain("Plan mode: research & plan only");
    expect(AGY.placeholders.prefixes).toContain("Best-of-N mode: parallel arms, /model to pick models");
  });

  it("accepts var(--ansi-0) through var(--ansi-15) in colourList", () => {
    const validAnsi = Array.from({ length: 16 }, (_, i) => `var(--ansi-${String(i)})`);
    const parsed = parseJsonObject(readFileSync(AGY_JSON_PATH, "utf8"));
    if (parsed === undefined) throw new Error("expected agy.json to be a JSON object");
    const idle = asJsonObject(parsed.idle);
    if (idle === undefined) throw new Error("expected agy.json idle to be a JSON object");
    const placeholders = asJsonObject(idle.placeholders);
    if (placeholders === undefined) throw new Error("expected agy.json idle.placeholders to be a JSON object");
    expect(
      parseProfile({
        ...parsed,
        idle: {
          ...idle,
          placeholders: {
            ...placeholders,
            fg: validAnsi,
          },
        },
      }).idle.placeholders.fg,
    ).toEqual(validAnsi);
  });
});

describe("agy 1.6.1 accept-edits fixtures", () => {
  const read = (name: string) => readScreen(fixtureRows(name, SURFACE_FIXTURES_DIR), "agy", idleFor("agy"));

  it("reads the accept-edits empty-box hint in var(--ansi-8) (no SGR 2) as composer empty and placeholder", () => {
    const screen = read("agy--v1-6-1-accept-edits-idle--w120.txt");
    expect(screen.surface).toMatchObject({ turn: "idle", modal: "none", composer: "empty" });
    expect(screen.frame).not.toBeNull();
    expect(screen.frame?.placeholder).toBe(true);
    expect(screen.frame?.interior.text).toBe("Accept-edits mode: file edits auto-approved (shift+tab to cycle)");
    expect(screen.frame?.anchorsHit).toContain("placeholder-fg");
    expect(screen.frame?.anchorsHit).toContain("placeholder-text");
    expect(screen.frame?.anchorsHit).not.toContain("placeholder-sgr");
  });

  it("reads a real typed draft in default fg as composer draft", () => {
    const screen = read("agy--v1-6-1-accept-edits-draft--w120.txt");
    expect(screen.surface).toMatchObject({ turn: "idle", modal: "none", composer: "draft" });
    expect(screen.frame?.placeholder).toBe(false);
    expect(screen.frame?.interior.text).toBe("fix the failing tests");
  });
});

describe("agy mode hints across styles and truncations", () => {
  const hints = [
    "Accept-edits mode: file edits auto-approved (shift+tab to cycle)",
    "Accept-edits mode: file edits auto-approved (shift+tab to...",
    "Plan mode: research & plan only (shift+tab to cycle)",
    "Best-of-N mode: parallel arms, /model to pick models (shift+tab to cycle)",
  ];

  it("reads mode hints styled with 38;5;8 or 90 as composer empty", () => {
    for (const hint of hints) {
      for (const sgr of ["38;5;8", "90"]) {
        const line = `${ESC}[0m${ESC}[38;5;12m>${ESC}[0m ${ESC}[0m${ESC}[${sgr}m${hint}${ESC}[0m`;
        const screen = readScreen(agyScreen(line, true), "agy", AGY);
        expect(screen.surface, `${sgr}: ${hint}`).toMatchObject({ turn: "idle", modal: "none", composer: "empty" });
        expect(screen.frame?.placeholder, `${sgr}: ${hint}`).toBe(true);
        expect(screen.frame?.anchorsHit, `${sgr}: ${hint}`).toContain("placeholder-fg");
      }
    }
  });

  it("reads narrow-truncated and full mode hints on plain unstyled reads as composer empty", () => {
    for (const hint of hints) {
      const screen = readScreen(agyScreen(`> ${hint}`, false), "agy", AGY);
      expect(screen.surface, hint).toMatchObject({ turn: "idle", modal: "none", composer: "empty" });
      expect(screen.frame?.placeholder, hint).toBe(true);
      expect(screen.frame?.anchorsHit, hint).toContain("placeholder-text");
    }
  });

  // agy 1.6.4 on a 40-column pane cuts the hint short of every listed prefix, so only the colour marks it.
  it("reads a hint cut shorter than any prefix as composer empty by its colour alone", () => {
    const screen = readScreen(agyScreen(`${ESC}[94m>${ESC}[39m ${ESC}[90mAccept-edits mode: file edits auto...${ESC}[39m`, true), "agy", AGY);
    expect(screen.surface).toMatchObject({ turn: "idle", modal: "none", composer: "empty" });
    expect(screen.frame?.anchorsHit).toContain("placeholder-fg");
    expect(screen.frame?.anchorsHit).not.toContain("placeholder-text");
  });

  // The bytes agy 1.6.4 wrote over a PTY for a folded paste: the token has no colour of its own, so it
  // must never read as the colour-8 hint and leave the box "empty" over an unsent paste.
  it("reads a folded paste token in the default fg as composer draft, never as the hint", () => {
    for (const token of ["[Pasted text #1 +5 lines]", "[Pasted text #1 +60 lines]", "[Pasted text #1 3000 chars]"]) {
      const screen = readScreen(agyScreen(`${ESC}[94m>${ESC}[39m ${token}`, true), "agy", AGY);
      expect(screen.surface, token).toMatchObject({ turn: "idle", modal: "none", composer: "draft" });
      expect(screen.frame?.placeholder, token).toBe(false);
      expect(screen.frame?.interior.text, token).toBe(token);
    }
  });

  it("keeps real typed drafts in default fg or mixed runs as composer draft", () => {
    const plainDraft = readScreen(agyScreen(`${ESC}[0m${ESC}[38;5;12m>${ESC}[0m fix the failing tests`, true), "agy", AGY);
    expect(plainDraft.surface).toMatchObject({ turn: "idle", modal: "none", composer: "draft" });
    expect(plainDraft.frame?.placeholder).toBe(false);

    const mixed = findInputFrame(
      styledBox(promptRow({ text: "Accept-edits mode:", fg: "var(--ansi-8)" }, { text: " my draft" })),
      AGY,
    )!;
    expect(mixed.placeholder).toBe(false);
  });
});
