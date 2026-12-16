// Claude Code light-theme empty-box hint (issue 937): on Claude Code 2.1.348 with `"theme": "light"`
// (or `"auto"` resolving to light), the empty-box hint wears `rgb(95,95,95)` with no faint attribute
// (`ESC[2m`), so the faint test alone took it for a draft. Naming `rgb(95,95,95)` in
// `idle.placeholders.fg` reads the hint and light-theme ghost suggestions as empty on a pure read,
// while leaving real typed drafts and mixed rows as drafts.

import { describe, expect, it } from "vitest";
import { parseAnsi } from "../ansi";
import { splitLines, type StyledLine } from "../blocks";
import { fixtureRows, idleFor, readScreen, SURFACE_FIXTURES_DIR } from "../../test/surface-corpus";
import { findInputFrame, ghostSuggestion, type FrameRow, type FrameRun } from "./frame";
import { requireProfile } from "./profile";

const CLAUDE_PROFILE = requireProfile("claude");
const CLAUDE = CLAUDE_PROFILE.idle;
const ESC = String.fromCodePoint(0x1b);
const RULE = "─".repeat(80);
const RULE_FG = "rgb(138,138,138)";
const LIGHT_HINT_FG = "rgb(95,95,95)";
const LIGHT_FOOTER_FG = "rgb(102,102,102)";

function lightScreen(promptLine: string, extraInterior: readonly string[] = []): StyledLine[] {
  const rule = `${ESC}[0m${ESC}[38;2;138;138;138m${RULE}${ESC}[0m`;
  const footer = `  ${ESC}[0m${ESC}[38;2;102;102;102m⏸ manual mode on · ? for shortcuts${ESC}[0m`;
  return splitLines(parseAnsi([rule, promptLine, ...extraInterior, rule, footer].join("\n")));
}

function styledBox(...interior: FrameRow[]): FrameRow[] {
  return [
    { segments: [{ text: RULE, fg: RULE_FG }] },
    ...interior,
    { segments: [{ text: RULE, fg: RULE_FG }] },
    { segments: [{ text: "  ⏸ manual mode on · ? for shortcuts", fg: LIGHT_FOOTER_FG }] },
  ];
}

function promptRow(...runs: FrameRun[]): FrameRow {
  return { segments: [{ text: "❯\u00a0" }, ...runs] };
}

describe("Claude Code light-theme placeholder profile data (issue 937)", () => {
  it("lists rgb(95,95,95) in idle.placeholders.fg, keeps sgr 2, and leaves anyStyle off", () => {
    expect(CLAUDE.placeholders.sgr).toBe(2);
    expect(CLAUDE.placeholders.fg).toContain(LIGHT_HINT_FG);
    expect(CLAUDE.placeholders.anyText).toBe(true);
    expect(CLAUDE.placeholders.anyStyle).toBeUndefined();
  });
});

describe("Claude Code 2.1.348 light-theme fixtures (issue 937)", () => {
  const read = (name: string) => readScreen(fixtureRows(name, SURFACE_FIXTURES_DIR), "claude", idleFor("claude"));

  it("reads the light-theme empty-box hint in rgb(95,95,95) (no SGR 2) as composer empty and placeholder", () => {
    const screen = read("claude--v2-1-348-light-idle--w100.txt");
    expect(screen.surface).toMatchObject({ turn: "idle", modal: "none", composer: "empty" });
    expect(screen.frame).not.toBeNull();
    expect(screen.frame?.placeholder).toBe(true);
    expect(screen.frame?.interior.text).toBe('Try "refactor <filepath>"');
    expect(screen.frame?.anchorsHit).toContain("placeholder-fg");
    expect(screen.frame?.anchorsHit).not.toContain("placeholder-sgr");
    expect(screen.frame?.anchorsHit).not.toContain("placeholder-text");
    // Fixed `Try "..."` hints are not surfaced as a ghost suggestion.
    expect(ghostSuggestion(screen.frame, CLAUDE)).toBeNull();
  });

  it("reads a real typed draft in the light-theme fixture as composer draft", () => {
    const screen = read("claude--v2-1-348-light-draft--w100.txt");
    expect(screen.surface).toMatchObject({ turn: "idle", modal: "none", composer: "draft" });
    expect(screen.frame?.placeholder).toBe(false);
    expect(screen.frame?.interior.text).toBe("fix the failing tests");
  });
});

describe("Claude Code light-theme hints, cursor cells, suggestions and drafts (issue 937)", () => {
  it("reads Try hints in rgb(95,95,95) with ASCII space, NBSP, leading space inside fg, and reverse-video cursor on the first letter", () => {
    const variants = [
      `❯ ${ESC}[0m${ESC}[38;2;95;95;95mTry "refactor <filepath>"${ESC}[0m`,
      `❯\u00a0${ESC}[0m${ESC}[38;2;95;95;95mTry "refactor <filepath>"${ESC}[0m`,
      `❯ ${ESC}[0m${ESC}[38;2;95;95;95m Try "refactor <filepath>" ${ESC}[0m`,
      `❯\u00a0${ESC}[0m${ESC}[7mT${ESC}[0m${ESC}[38;2;95;95;95mry "refactor <filepath>"${ESC}[0m`,
      `❯\u00a0${ESC}[0m${ESC}[7m${ESC}[38;2;95;95;95mT${ESC}[0m${ESC}[38;2;95;95;95mry "refactor <filepath>"${ESC}[0m`,
    ];
    for (const line of variants) {
      const screen = readScreen(lightScreen(line), "claude", CLAUDE);
      expect(screen.surface, line).toMatchObject({ turn: "idle", modal: "none", composer: "empty" });
      expect(screen.frame?.placeholder, line).toBe(true);
      expect(screen.frame?.interior.text, line).toBe('Try "refactor <filepath>"');
      expect(screen.frame?.anchorsHit, line).toContain("placeholder-fg");
    }
  });

  it("reads an arbitrary light-theme ghost suggestion in rgb(95,95,95) as empty and lifts it with ghostSuggestion", () => {
    const single = readScreen(lightScreen(`❯\u00a0${ESC}[0m${ESC}[38;2;95;95;95mcat hello.txt to verify${ESC}[0m`), "claude", CLAUDE);
    expect(single.surface).toMatchObject({ turn: "idle", modal: "none", composer: "empty" });
    expect(single.frame?.placeholder).toBe(true);
    expect(ghostSuggestion(single.frame, CLAUDE)).toBe("cat hello.txt to verify");

    const withCaret = readScreen(
      lightScreen(`❯\u00a0${ESC}[0m${ESC}[7mA${ESC}[0m${ESC}[38;2;95;95;95mdd unit tests for parse_csv_line${ESC}[0m`),
      "claude",
      CLAUDE,
    );
    expect(withCaret.surface).toMatchObject({ turn: "idle", modal: "none", composer: "empty" });
    expect(withCaret.frame?.placeholder).toBe(true);
    expect(ghostSuggestion(withCaret.frame, CLAUDE)).toBe("Add unit tests for parse_csv_line");

    const wrapped = readScreen(
      lightScreen(`❯\u00a0${ESC}[0m${ESC}[38;2;95;95;95mAdd unit tests for parse_csv_line${ESC}[0m`, [
        `  ${ESC}[0m${ESC}[38;2;95;95;95mcovering quoted commas and empty fields.${ESC}[0m`,
      ]),
      "claude",
      CLAUDE,
    );
    expect(wrapped.surface).toMatchObject({ turn: "idle", modal: "none", composer: "empty" });
    expect(wrapped.frame?.placeholder).toBe(true);
    expect(ghostSuggestion(wrapped.frame, CLAUDE)).toBe("Add unit tests for parse_csv_line covering quoted commas and empty fields.");
  });

  it("keeps real typed drafts in default fg or black rgb(0,0,0) as composer draft, even when shaped like Try", () => {
    const drafts = [
      `❯\u00a0${ESC}[0mplease run the tests`,
      `❯\u00a0${ESC}[0m${ESC}[38;2;0;0;0mplease run the tests${ESC}[0m`,
      `❯\u00a0${ESC}[0mTry "refactor <filepath>"`,
      `❯\u00a0${ESC}[0m${ESC}[38;2;0;0;0mTry "refactor <filepath>"${ESC}[0m`,
      `❯\u00a0${ESC}[0m${ESC}[7mT${ESC}[0m`,
    ];
    for (const line of drafts) {
      const screen = readScreen(lightScreen(line), "claude", CLAUDE);
      expect(screen.surface, line).toMatchObject({ turn: "idle", modal: "none", composer: "draft" });
      expect(screen.frame?.placeholder, line).toBe(false);
    }
  });

  it("keeps mixed hint and typed text as composer draft", () => {
    const typedBefore = findInputFrame(styledBox(promptRow({ text: "add", fg: "rgb(0,0,0)" }, { text: " unit tests", fg: LIGHT_HINT_FG })), CLAUDE)!;
    expect(typedBefore.placeholder).toBe(false);

    const typedAfter = findInputFrame(styledBox(promptRow({ text: 'Try "fix"', fg: LIGHT_HINT_FG }, { text: " now" })), CLAUDE)!;
    expect(typedAfter.placeholder).toBe(false);

    const typedContinuation = findInputFrame(
      styledBox(promptRow({ text: "Add unit tests", fg: LIGHT_HINT_FG }), { segments: [{ text: "  then run them", fg: "rgb(0,0,0)" }] }),
      CLAUDE,
    )!;
    expect(typedContinuation.placeholder).toBe(false);

    const caretThenTyped = findInputFrame(styledBox(promptRow({ text: "T", inverse: true }, { text: 'ry "fix"', fg: "rgb(0,0,0)" })), CLAUDE)!;
    expect(caretThenTyped.placeholder).toBe(false);
  });
});
