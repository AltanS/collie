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
import { besideBox, cutBeside, cutSplit, readRows, splitColumn } from "./split";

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

// Claude Code 2.1.358 with its buddy (`/buddy`) right of the input box: the shape of the screen in issue 1001,
// every letter masked by the app's report.
const BUDDY = join(SPLIT, "claude--v21358-buddy-beside-box.txt");

describe("the cut beside the box", () => {
  const idle = requireProfile("claude").idle;
  const RULE = "─".repeat(20);
  const box = (top: string, prompt: string, bottom: string, ...below: string[]): StyledLine[] => rowsOf(["● reply", "", top, prompt, bottom, ...below].join("\n"));

  it("finds the box under the buddy, and the buddy is no part of its text", () => {
    const text = readFileSync(BUDDY, "utf8");
    expect(findInputFrame(rowsOf(text), idle)).toBeNull();
    const frame = findInputFrame(readRows(text), idle);
    expect(frame).not.toBeNull();
    expect(frame!.interior.text).not.toMatch(/[\\<(]/u);
    // The transcript above the box is not touched, the bubble beside it included.
    const top = frame!.top;
    expect(texts(readRows(text)).slice(0, top)).toEqual(texts(rowsOf(text)).slice(0, top));
  });

  it("reads the same rows whatever the buddy's next picture is", () => {
    const text = readFileSync(BUDDY, "utf8");
    const moved = text.replace(".---.", " .-. ").replace("###", "#=#");
    expect(moved).not.toBe(text);
    expect(texts(readRows(moved))).toEqual(texts(readRows(text)));
  });

  it("cuts when the art stands on one row of the box only", () => {
    for (const art of [0, 1, 2]) {
      const rows = [RULE, `❯${" ".repeat(19)}`, RULE].map((row, i) => (i === art ? `${row}   <o)` : row));
      expect(besideBox(box(rows[0]!, rows[1]!, rows[2]!))).toEqual({ top: 2, bottom: 4, column: 20 });
    }
  });

  it("cuts beside a top rule that carries a label", () => {
    const top = `${"─".repeat(12)} name ──`;
    const rows = cutBeside(box(`${top}   .-.`, "❯ hi", `${RULE}   (_)`));
    expect(texts(rows).slice(2)).toEqual([top, "❯ hi", RULE]);
  });

  it("measures the rule's end in display cells: a wide label takes two each", () => {
    const top = `${"─".repeat(12)} 漢字 ──`;
    expect(displayWidth(top)).toBe(20);
    expect(besideBox(box(`${top}   .-.`, "❯ 漢字", `${RULE}   (_)`))).toEqual({ top: 2, bottom: 4, column: 20 });
  });

  it("cuts a status line at the box, and keeps one that runs on past it whole", () => {
    const wide = "  a status wider than the box";
    const rows = cutBeside(box(`${RULE}   .-.`, "❯", `${RULE}   (_)`, "  short                `-´", wide));
    expect(texts(rows).slice(5)).toEqual(["  short             ", wide]);
  });

  it("does not cut when the draft runs on past its rules, or the rules end in different columns", () => {
    expect(besideBox(box(RULE, "❯ a draft wider than its rules", RULE))).toBeNull();
    expect(besideBox(box(RULE, "❯ a draft wider  than it", RULE))).toBeNull();
    expect(besideBox(box(`${RULE}─   .-.`, "❯", `${RULE}   (_)`))).toBeNull();
  });

  // Claude Code gives a buddy the 12 columns from the box's end on. A narrow one leaves a gap there, a wide one none.
  it("cuts whatever columns the art takes, on whichever rows of the box", () => {
    const missed: string[] = [];
    for (let start = 0; start < 12; start++) {
      for (let end = start + 1; end <= 12; end++) {
        for (let on = 1; on < 8; on++) {
          // On the prompt row alone, art with no space before it could be the draft's own text.
          if (on === 2 && start < 2) continue;
          const art = " ".repeat(start) + "(".repeat(end - start);
          const [top, prompt, bottom] = [RULE, `❯ hi${" ".repeat(16)}`, RULE].map((row, i) => ((on >> i) & 1 ? row + art : row));
          const cut = texts(cutBeside(box(top!, prompt!, bottom!))).slice(2).map((text) => text.trimEnd());
          if (cut.join("|") !== [RULE, "❯ hi", RULE].join("|")) missed.push(`columns ${start}-${end}, rows ${on}`);
        }
      }
    }
    expect(missed).toEqual([]);
  });

  it("cuts beside a prompt row that is full to its last cell", () => {
    const full = "❯ full to its last c";
    expect(displayWidth(full)).toBe(20);
    expect(texts(cutBeside(box(`${RULE}.-~~~~~~~~-.`, `${full}(  o    o  )`, `${RULE}<__________>`))).slice(2)).toEqual([RULE, full, RULE]);
  });

  it("does not cut beside a panel, which is wider than a buddy", () => {
    expect(besideBox(box(RULE, "❯ hi", `${RULE}${"x".repeat(13)}`))).not.toBeNull();
    expect(besideBox(box(RULE, "❯ hi", `${RULE}${"x".repeat(14)}`))).toBeNull();
    expect(besideBox(box(RULE, `❯ hi${" ".repeat(16)}  MEMORY  work`, RULE))).toBeNull();
    // The panel's rows beside the box can be short: a row under the box tells its width.
    expect(besideBox(box(`${RULE}todo`, "❯ hi", RULE, `  status${" ".repeat(12)}   MEMORY  work-1`))).toBeNull();
  });

  it("does not take a label in the bottom rule for art", () => {
    expect(besideBox(box(RULE, "❯ hi", `${"─".repeat(12)} name ──`))).toBeNull();
    expect(besideBox(box(RULE, "❯ hi", `${"─".repeat(12)} name`))).toBeNull();
  });

  it("cuts beside a box scrolled past its prompt row", () => {
    const top = `${"─".repeat(9)} ↑ 3 more ─`;
    expect(displayWidth(top)).toBe(20);
    expect(besideBox(box(`${top}   .-.`, "  the draft's tail", `${RULE}   (_)`))).toEqual({ top: 2, bottom: 4, column: 20 });
  });

  it("does not cut a dialog between two rules with a panel beside it", () => {
    for (const name of ["confirm", "confirm-moved", "choice", "choice-moved"]) {
      expect(besideBox(rowsOf(raw(`pi--v150-gentle-rail-${name}--w198.txt`)))).toBeNull();
    }
  });

  it("leaves a box with nothing beside it alone, and cuts a cut read to itself", () => {
    const plain = box(RULE, "❯ hi", RULE, "  status");
    expect(cutBeside(plain)).toBe(plain);
    const once = readRows(readFileSync(BUDDY, "utf8"));
    expect(cutBeside(once)).toBe(once);
  });
});

// Most screens have no buddy, so the cut must not touch them; and a buddy must not change what a screen reads as.
describe("every committed screen, without a buddy and with one", () => {
  const FIXTURES = join(import.meta.dirname, "..", "..", "fixtures");
  const screens = readdirSync(FIXTURES, { recursive: true, encoding: "utf8" })
    .filter((name) => name.endsWith(".txt") && join(FIXTURES, name) !== BUDDY)
    .map((name) => ({ name, rows: cutSplit(rowsOf(readFileSync(join(FIXTURES, name), "utf8"))).rows }));

  it("without a buddy: no harness's screen is cut", () => {
    expect(screens.length).toBeGreaterThan(1000);
    expect(screens.filter(({ rows }) => cutBeside(rows) !== rows).map(({ name }) => name)).toEqual([]);
  });

  it("with a buddy: every Claude prompt reads as the same box it is without one", () => {
    const idle = requireProfile("claude").idle;
    // A narrow buddy, and one that fills its 12 columns from the box's end on.
    const BUDDIES = [["   .---.", "   (o o)", "  (###\\___/"], ["_.-~~~~~~-._", "(  o    o  )", "<__________>"]];
    let drawn = 0;
    const changed: string[] = [];
    for (const { name, rows } of screens) {
      if (!/(?:^|[\\/])claude--/u.test(name)) continue;
      const plain = texts(rows).map((text) => text.trimEnd());
      const before = findInputFrame(rowsOf(plain.join("\n")), idle);
      // A prompt box: the glyph under its top rule, and rules of one width (some edited captures have two).
      if (before === null || !plain[before.top + 1]!.startsWith("❯")) continue;
      const width = displayWidth(plain[before.top]!);
      if (displayWidth(plain[before.bottom]!) !== width) continue;
      drawn++;
      for (const art of BUDDIES) {
        const beside = plain.map((text, i) => (i < before.top || i > before.bottom ? text : text + " ".repeat(width - displayWidth(text)) + art[(i - before.top) % art.length]!));
        const after = findInputFrame(cutBeside(rowsOf(beside.join("\n"))), idle);
        const same = after !== null && after.top === before.top && after.bottom === before.bottom && after.interior.text.trimEnd() === before.interior.text.trimEnd();
        if (!same) changed.push(`${name}: ${art[0]!.trim()}`);
      }
    }
    expect(drawn).toBeGreaterThan(100);
    expect(changed).toEqual([]);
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
