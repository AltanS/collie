import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { parseAnsi } from "../ansi";
import { lineText, splitLines, type StyledLine } from "../blocks";
import { cropRawColumns } from "../column-range";
import { buildBlocks } from "../harness";
import { findInputFrame } from "./frame";
import { requireProfile } from "./profile";
import { displayWidth } from "../text-width";
import { cutBuddy, cutSplit, readRows, splitColumn } from "./split";

// ADR 0199 point 4: one split-screen cut, for every harness, where a read becomes rows.

const PANES = join(import.meta.dirname, "..", "..", "fixtures", "panes");
const raw = (name: string): string => readFileSync(join(PANES, name), "utf8");
/** The split capture lives beside the corpus, not in it: the corpus sweeps want a label for every pane. */
const SPLIT = join(import.meta.dirname, "..", "..", "fixtures", "split");
const rowsOf = (text: string): StyledLine[] => splitLines(parseAnsi(text));
const texts = (rows: StyledLine[]): string[] => rows.map(lineText);

// pi 1.5 with pi-sidebar-tui: a dim `│` at cell 204 on all 65 rows, the session panel to its right.
// Scrubbed to the same widths: letters and digits above the box masked, names swapped.
const SIDEBAR = join(SPLIT, "pi--v15-sidebar-split.txt");

describe("the split-screen cut", () => {
  it("cuts the 65-row pi sidebar capture at cell 204, and the cut rows show the input box (rows 62 to 64)", () => {
    const rows = rowsOf(readFileSync(SIDEBAR, "utf8"));
    const idle = requireProfile("pi").idle;
    expect(findInputFrame(rows, idle)).toBeNull();
    expect(splitColumn(rows)).toBe(204);
    const frame = findInputFrame(readRows(readFileSync(SIDEBAR, "utf8")), idle);
    expect(frame).not.toBeNull();
    expect([frame!.top, frame!.bottom]).toEqual([62, 64]);
  });

  it("keeps exactly the cells the bridge's raw cut keeps for columns 0 to the cut", () => {
    const text = readFileSync(SIDEBAR, "utf8");
    const cut = cutSplit(rowsOf(text));
    expect(texts(cut.rows)).toEqual(texts(rowsOf(cropRawColumns(text, { start: 0, end: cut.column! }))));
  });

  it("measures the separator's column in display cells: a wide glyph left of it takes two", () => {
    const text = ["ab漢│ x", "abcd│ y", "    │ z"].join("\n");
    expect(splitColumn(rowsOf(text))).toBe(4);
    expect(texts(cutSplit(rowsOf(text)).rows)).toEqual(["ab漢", "abcd", "    "]);
  });

  it("reads a Herdr read the same: CRLF rows and a final line feed", () => {
    const text = ["left a  │ panel", "──────  │ 12:00:01", "> hi    │ ", ""].join("\r\n");
    expect(texts(readRows(text))).toEqual(["left a  ", "──────  ", "> hi    ", ""]);
  });

  it("cuts a cut read to itself", () => {
    const once = cutSplit(rowsOf(readFileSync(SIDEBAR, "utf8")));
    const twice = cutSplit(once.rows);
    expect(twice.column).toBeNull();
    expect(texts(twice.rows)).toEqual(texts(once.rows));
  });

  it("takes the leftmost separator column when two run down every row", () => {
    expect(splitColumn(rowsOf(["ab │ cd │ ef", "   │    │   ", "x  │ y  │ z"].join("\n")))).toBe(3);
  });

  it("does not cut when one row lacks the separator in that column", () => {
    expect(splitColumn(rowsOf(["text │ p", "more │ q", "a row wider than the rest", "end  │ r"].join("\n")))).toBeNull();
  });

  it("does not cut a box filling the pane: a border in column 0 on every row", () => {
    expect(splitColumn(rowsOf(["╭──────┬────╮", "│ a    │ b  │", "│ c    │ d  │", "╰──────┴────╯"].join("\n")))).toBeNull();
  });

  it("does not cut a box with a margin: every row blank left of the separator", () => {
    expect(splitColumn(rowsOf(["  │ box │", "  │ row │", "  │ end │"].join("\n")))).toBeNull();
  });

  it("does not cut a read of fewer than three rows", () => {
    expect(splitColumn(rowsOf("a │ b\nc │ d\n"))).toBeNull();
  });

  it("leaves a whole-screen read alone", () => {
    const rows = rowsOf(raw("claude--permission-bash.txt"));
    expect(splitColumn(rows)).toBeNull();
    expect(cutSplit(rows).rows).toBe(rows);
  });
});

const FIXTURES = join(import.meta.dirname, "..", "..", "fixtures");
const BUDDIES = readdirSync(SPLIT).filter((name) => name.includes("buddy"));
const RULE = "─".repeat(20);
const idle = requireProfile("claude").idle;
const screenOf = (...rows: string[]): StyledLine[] => rowsOf(["● reply", "", ...rows].join("\n"));

describe("a screen without a buddy", () => {
  it("comes back as the very same rows, whatever the box holds", () => {
    const tops = [RULE, `${"─".repeat(12)} name ──`, `${"─".repeat(9)} ↑ 3 more ─`];
    const drafts = [["❯"], ["❯ hi"], ["❯ full to its last c"], ["❯ a draft wider than its rules"], ["❯ two", "  rows"]];
    const footers = [[], ["  status"], ["  a status line much wider than the box above it"]];
    for (const top of tops) {
      for (const draft of drafts) {
        for (const footer of footers) {
          const rows = screenOf(top, ...draft, RULE, ...footer);
          expect(cutBuddy(rows)).toBe(rows);
        }
      }
    }
  });

  it("comes back as the very same rows, for every committed screen of every harness", () => {
    const names = readdirSync(FIXTURES, { recursive: true, encoding: "utf8" }).filter((name) => name.endsWith(".txt") && !name.includes("buddy"));
    const cut = names.filter((name) => {
      const { rows } = cutSplit(rowsOf(readFileSync(join(FIXTURES, name), "utf8")));
      return cutBuddy(rows) !== rows;
    });
    expect(names.length).toBeGreaterThan(1000);
    expect(cut).toEqual([]);
  });
});

describe("a screen with a buddy", () => {
  it.each(BUDDIES)("finds the box in %s, with no art in its text", (name) => {
    const text = readFileSync(join(SPLIT, name), "utf8");
    expect(findInputFrame(rowsOf(text), idle)).toBeNull();
    const rows = readRows(text);
    const frame = findInputFrame(rows, idle);
    expect(frame).not.toBeNull();
    expect(frame!.interior.text).toMatch(/^[\sa]*$/u);
    expect(texts(rows).slice(0, frame!.top)).toEqual(texts(rowsOf(text)).slice(0, frame!.top));
  });

  it("reads the same rows for every buddy", () => {
    const [first, ...others] = BUDDIES.map((name) => texts(readRows(readFileSync(join(SPLIT, name), "utf8"))).slice(-6).map((row) => row.trimEnd()));
    expect(others.length).toBeGreaterThan(2);
    for (const other of others) expect(other).toEqual(first);
  });

  it("cuts art of any width, at any place in the buddy's columns", () => {
    for (let start = 0; start < 12; start++) {
      for (let end = start + 1; end <= 12; end++) {
        const art = " ".repeat(start) + "(".repeat(end - start);
        for (const [top, prompt, bottom] of [[art, art, art], ["", art, art], ["", "", art], [art, "", ""]]) {
          const rows = cutBuddy(screenOf(RULE + top, "❯ hi".padEnd(20) + prompt, RULE + bottom));
          expect(texts(rows).slice(2).map((row) => row.trimEnd())).toEqual([RULE, "❯ hi", RULE]);
        }
      }
    }
  });

  it.each([
    ["a labelled top rule", `${"─".repeat(12)} name ──`, "❯ hi"],
    ["a wide label", `${"─".repeat(12)} 漢字 ──`, "❯ 漢字"],
    ["a scrolled draft", `${"─".repeat(9)} ↑ 3 more ─`, "  tail"],
    ["a prompt row full to its last cell", RULE, "❯ full to its last c"],
  ])("cuts beside %s", (_, top, prompt) => {
    const padded = prompt + " ".repeat(20 - displayWidth(prompt));
    const rows = cutBuddy(screenOf(`${top}.-~~~~~~~~-.`, `${padded}(  o    o  )`, `${RULE}<__________>`));
    expect(texts(rows).slice(2)).toEqual([top, padded, RULE]);
  });

  it("reads every committed Claude prompt as the box it is without one", () => {
    const changed: string[] = [];
    let drawn = 0;
    for (const name of readdirSync(join(FIXTURES, "panes")).filter((file) => file.startsWith("claude--"))) {
      const plain = texts(cutSplit(rowsOf(raw(name))).rows).map((row) => row.trimEnd());
      const before = findInputFrame(rowsOf(plain.join("\n")), idle);
      if (before === null || !plain[before.top + 1]!.startsWith("❯")) continue;
      const width = displayWidth(plain[before.top]!);
      if (displayWidth(plain[before.bottom]!) !== width) continue;
      drawn++;
      const beside = plain.map((row, i) => (i < before.top || i > before.bottom ? row : `${row}${" ".repeat(width - displayWidth(row))}<__________>`));
      const after = findInputFrame(cutBuddy(rowsOf(beside.join("\n"))), idle);
      const same = after?.top === before.top && after.bottom === before.bottom && after.interior.text.trimEnd() === before.interior.text.trimEnd();
      if (!same) changed.push(name);
    }
    expect(drawn).toBeGreaterThan(100);
    expect(changed).toEqual([]);
  });

  it("cuts a cut read to itself", () => {
    const once = readRows(readFileSync(join(SPLIT, BUDDIES[0]!), "utf8"));
    expect(cutBuddy(once)).toBe(once);
  });
});

describe("what is no buddy", () => {
  it.each([
    ["a panel beside the box", [`${RULE}${"x".repeat(14)}`, "❯ hi", RULE]],
    ["a panel whose width shows under the box", [`${RULE}todo`, "❯ hi", RULE, `  status${" ".repeat(12)}   MEMORY  work-1`]],
    ["rules that end in different columns", [`${RULE}─   .-.`, "❯", `${RULE}   (_)`]],
    ["a label in the bottom rule", [RULE, "❯ hi", `${"─".repeat(12)} name ──`]],
    ["a dialog, which indents its rows", [`${RULE}   .-.`, "  1. Yes", `${RULE}   (_)`]],
  ])("does not cut %s", (_, rows) => {
    const lines = screenOf(...rows);
    expect(cutBuddy(lines)).toBe(lines);
  });
});

describe("the mirror a person sees stays whole", () => {
  const PANEL = "│ panel 12:00:0";

  /** The capture with a separator and a ticking panel painted right of column `width`. */
  function besidePanel(text: string, width: number, second: number): string {
    return text
      .split(/\r?\n/)
      .map((row) => `${row}\u001b[0m${" ".repeat(Math.max(0, width - displayWidth(lineText(rowsOf(row)[0] ?? { segments: [] }))))}${PANEL}${second}`)
      .join("\n");
  }

  it("the readers cut the panel off, and the phone's blocks keep it", () => {
    const text = raw("claude--permission-bash.txt");
    const width = Math.max(...texts(rowsOf(text)).map(displayWidth)) + 1;
    const screen = besidePanel(text, width, 1);
    expect(texts(readRows(screen)).some((row) => row.includes("panel"))).toBe(false);
    const blocks = buildBlocks(rowsOf(screen), { agent: "claude" });
    expect(JSON.stringify(blocks)).toContain("panel 12:00:01");
  });
});
