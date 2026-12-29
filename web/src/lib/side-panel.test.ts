import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { parseAnsi } from "./ansi";
import { lineText, splitLines, type StyledLine } from "./blocks";
import { shownRows } from "./harness/prompt-model";
import { cutSidePanel, cutSidePanelText, uncutRows } from "./side-panel";
import { readRows } from "./surface/split";
import { displayWidth } from "./text-width";

const PAINT = "\x1b[48;2;63;5;53m";
const OFF = "\x1b[0m";
const COLUMN = 60;
const FULL = 100;
const pad = (text: string, to: number) => text + " ".repeat(Math.max(0, to - displayWidth(lineText(rows(text)[0]!))));
/** One row of the conversation with the panel painted to its right, as Claude Code draws it. */
const beside = (text: string, panel = "", column = COLUMN) =>
  `${pad(text, column)}\x1b[2m${PAINT}│${OFF}${PAINT}${pad(panel, FULL - column - 1)}${OFF}`;
/** The same with no line at the panel's edge. */
const plain = (text: string) => `${pad(text, COLUMN)}${PAINT}${pad("  12 code", FULL - COLUMN)}${OFF}`;
const said = (count: number) => Array.from({ length: count }, (_, i) => `row ${i}`);
const texts = (lines: StyledLine[]): string[] => lines.map(lineText);

function rows(raw: string): StyledLine[] {
  return splitLines(parseAnsi(raw));
}

const RULE = "─".repeat(FULL);
const SCREEN = [
  beside("● Yes, the work is done: the fixes are live and committed", "\x1b[1m▌ Quiet status lines"),
  beside("  here, and nothing of mine still runs.", "an unchanged line"),
  beside(""),
  beside("  Second \x1b[32mparagraph\x1b[0m."),
  RULE,
  "❯ push it",
  RULE,
].join("\n");

describe("cutSidePanel", () => {
  it("cuts the painted column off the rows it covers and leaves the rows below whole", () => {
    const cut = cutSidePanel(rows(SCREEN));
    expect(texts(cut)).toEqual([
      "● Yes, the work is done: the fixes are live and committed",
      "  here, and nothing of mine still runs.",
      "",
      "  Second paragraph.",
      RULE,
      "❯ push it",
      RULE,
    ]);
    expect(cut.map((line) => line.cutAt)).toEqual([60, 60, 60, 60, undefined, undefined, undefined]);
    // Cut rows are cut once, and Wrap off gets the panel back.
    expect(cutSidePanel(cut)).toBe(cut);
    expect(texts(uncutRows(cut))).toEqual(texts(rows(SCREEN)));
  });

  it("still finds the column when one row's emoji shifts it by a cell", () => {
    const raw = [...["a", "b", "c", "d"].map((t) => beside(t)), `${pad("  ❤️ x", COLUMN + 1)}${PAINT}│   ${OFF}`].join("\n");
    expect(texts(cutSidePanel(rows(raw)))).toEqual(["a", "b", "c", "d", "  ❤️ x"]);
  });

  // Each boundary from both sides: the rows a panel needs, and how far right it has to start.
  it.each([
    ["four rows with a line at the edge", said(4).map((t) => beside(t)), true],
    ["three rows with a line at the edge", [...said(3).map((t) => beside(t)), "row 3"], false],
    ["eight rows with no line", said(8).map(plain), true],
    ["seven rows with no line", said(7).map(plain), false],
    ["a panel from column 40 on", said(4).map((t) => beside(t, "", 40)), true],
    ["a panel from column 39 on", said(4).map((t) => beside(t, "", 39)), false],
    ["an unpainted table", said(6).map(() => `${" ".repeat(50)}│ a │ b │`), false],
    ["a row painted from end to end", said(8).map((t) => `${PAINT}${pad(t, FULL)}${OFF}`), false],
    ["a painted box that stops short of the pane's edge", [...said(8).map((t) => `${pad(t, 50)}${PAINT}│ boxed ${OFF}`), "─".repeat(FULL)], false],
    ["an empty screen", [""], false],
  ])("%s", (_name, raw, isPanel) => {
    const lines = rows(raw.join("\n"));
    const cut = cutSidePanel(lines);
    if (isPanel) expect(texts(cut)).toEqual(said(raw.length));
    else expect(cut === lines).toBe(true);
  });

  it("measures the pane's edge below any wider row kept above the panel", () => {
    const cut = cutSidePanel(rows(["x".repeat(FULL + 40), ...said(4).map((t) => beside(t))].join("\n")));
    expect(texts(cut)).toEqual(["x".repeat(FULL + 40), ...said(4)]);
  });

  it("cuts the panel beside a painted message too", () => {
    const message = `\x1b[48;2;20;20;60m${pad("❯ mine", COLUMN)}${OFF}${PAINT}${pad(" 13", FULL - COLUMN)}${OFF}`;
    const cut = cutSidePanel(rows([...said(8).map(plain), message].join("\n")));
    expect(texts(cut).map((text) => text.trimEnd())).toEqual([...said(8), "❯ mine"]);
  });

  it("keeps the panel's words from every reader of a pane", () => {
    const read = texts(readRows(SCREEN)).join("\n");
    expect(read).toContain("Second paragraph.");
    expect(read).not.toContain("Quiet status");
  });

  it("cuts the raw text at the same place, and keeps its colours", () => {
    const cut = cutSidePanelText(SCREEN);
    expect(texts(rows(cut)).map((text) => text.trimEnd())).toEqual(texts(cutSidePanel(rows(SCREEN))));
    expect(cut).toContain("\x1b[32mparagraph");
    expect(cutSidePanelText(RULE)).toBe(RULE);
  });

  // What keeps every dialog's hash as it was: a screen with no panel is handed back untouched.
  it("finds none in the recorded panes, but for the one with Pi's own panel", () => {
    const dir = join(__dirname, "..", "fixtures", "panes");
    const names = readdirSync(dir).filter((name) => name.endsWith(".txt"));
    expect(names.length).toBeGreaterThan(0);
    const touched = names.filter((name) => {
      const lines = rows(readFileSync(join(dir, name), "utf8"));
      return cutSidePanel(lines) !== lines;
    });
    expect(touched).toEqual(["pi--v150-gentle-review-consent-fullscreen--w198.txt"]);
  }, 60_000);
});

describe("shownRows", () => {
  it("shortens a row that is only a rule, and no run inside a row with other text", () => {
    expect(shownRows(`  ${"─".repeat(30)}  `)).toBe(shownRows(`  ${"─".repeat(90)}`));
    expect(shownRows(`echo '${"─".repeat(20)}'`)).not.toBe(shownRows(`echo '${"─".repeat(30)}'`));
    expect(shownRows("─".repeat(30))).not.toBe("─");
  });
});
