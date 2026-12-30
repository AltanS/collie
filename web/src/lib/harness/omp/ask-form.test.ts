import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { parseAnsi } from "../../ansi";
import { lineText, splitLines, type StyledLine } from "../../blocks";
import { fixtureRows, idleFor, readScreen } from "../../../test/surface-corpus";
import { isFree } from "../../surface/surface";
import { withUnreadDialog } from "../index";
import { detectAskSelect } from "./ask";
import { askFormHasKeys, detectAskFormRegion } from "./ask-form";
import { ompAdapter } from "./index";
import { ompModalOnScreen } from "./modal";

// omp 19's Ask form (issue 866, omp/ask-form.ts). The six captures (omp 19.1.1 under the Nerd Font
// glyphs, 19.2.0 under the unicode ones, neutral text in the shape of the reporter's pane reads) pin what
// the reader takes off the screen, and that a form of several questions is answered one question at a time.
// The cards of a one-question form are pinned in ask-form-answer.test.ts, omp 19.9's in ask-form-1990.test.ts.

const PANES_DIR = join(import.meta.dirname, "..", "..", "..", "fixtures", "panes");
const load = (name: string): StyledLine[] => splitLines(parseAnsi(readFileSync(join(PANES_DIR, name), "utf8")));
const raw = (name: string): string => readFileSync(join(PANES_DIR, name), "utf8");
const fromRaw = (text: string): StyledLine[] => splitLines(parseAnsi(text));

const SINGLE = ["omp--v19-2-0-ask-single--w89.txt", "omp--v19-1-1-ask-single--w89.txt"];
const MULTI = ["omp--v19-2-0-ask-multi--w89.txt", "omp--v19-1-1-ask-multi--w89.txt"];
/** omp 19.0.0, the live lab (issue 866): the one-question forms, and a form of three questions. */
const LAB_SINGLE = [
  "omp--v19-0-0-ask-recommended--w120.txt",
  "omp--v19-0-0-ask-single--w120.txt",
  "omp--v19-0-0-ask-single--w80.txt",
  "omp--v19-0-0-ask-single-moved--w120.txt",
  "omp--v19-0-0-ask-single-third--w120.txt",
  // omp 19.1.1 (the live lab of 2026-11-30): with the model's `checked` default, and with none.
  "omp--v19-1-1-ask-default--w120.txt",
  "omp--v19-1-1-ask-default-moved--w120.txt",
  "omp--v19-1-1-ask-nodefault--w120.txt",
  "omp--v19-1-1-ask-nodefault-moved--w120.txt",
];
const LAB_MULTI = ["omp--v19-0-0-ask-multi--w120.txt"];
/** omp 19.9.0 (the live lab of 2026-12-30): every capture with an open list question (ask-form-1990.test.ts). */
const LAB_1990 = [
  "omp--v19-9-0-ask-single-footer--w114.txt",
  "omp--v19-9-0-ask-single-band--w114.txt",
  "omp--v19-9-0-ask-described-footer--w114.txt",
  "omp--v19-9-0-ask-described--w60.txt",
  "omp--v19-9-0-ask-long-footer--w114.txt",
  "omp--v19-9-0-ask-check--w114.txt",
  "omp--v19-9-0-ask-check-footer--w114.txt",
  "omp--v19-9-0-ask-check-ticked--w88.txt",
  "omp--v19-9-0-ask-several-footer--w114.txt",
  "omp--v19-9-0-ask-mix-first--w88.txt",
  "omp--v19-9-0-ask-mix-ticked--w88.txt",
  "omp--v19-9-0-ask-mix-second--w88.txt",
  "omp--v19-9-0-ask-mix-second-moved--w88.txt",
];
const COMPOSER = ["omp--v19-2-0-ask-multi-composer--w89.txt", "omp--v19-1-1-ask-multi-composer--w89.txt"];
const FOCUSED = [...SINGLE, ...MULTI];
const OPTIONS = ["Small: the quick path", "Large: the full set", "Other: type your own"];

/** The unread-dialog post-pass over the adapter's blocks, as the renderer and the guard run it. */
const cardsOf = (lines: StyledLine[]) => withUnreadDialog(ompAdapter, lines, ompAdapter.buildBlocks(lines));

describe("a single-question omp 19 form", () => {
  it.each(SINGLE)("%s: reads its question, its options and its marked row", (name) => {
    const region = detectAskFormRegion(load(name));
    expect(region).not.toBeNull();
    expect(region!.focused).toBe(true);
    expect(region!.form.answered).toBeNull();
    expect(region!.form.folded).toEqual([]);
    expect(region!.form.question).toBe("Target platform");
    expect(region!.form.options).toEqual([
      { label: OPTIONS[0], selected: true, pointed: true },
      { label: OPTIONS[1], selected: false, pointed: false },
      { label: OPTIONS[2], selected: false, pointed: false },
    ]);
    expect(lineText(load(name)[region!.startLine]!)).toMatch(/^╭─ Ask ─+╮$/);
  });

  // The pointer and the mark are two facts: the agent's default carries `◉`, the arrows move `❯`. The
  // rows are edited in the raw capture, escapes kept, in each preset's own glyphs.
  it("tells the pointed row from the marked one", () => {
    const presets = [
      { name: SINGLE[0]!, pointer: "❯", on: "◉", off: "○" },
      { name: SINGLE[1]!, pointer: "\u{F054}", on: "\u{F192}", off: "\u{F10C}" },
    ];
    for (const { name, pointer, on, off } of presets) {
      const rows = raw(name).split("\n");
      const at = (label: string) => rows.findIndex((row) => row.includes(label));
      const small = at(OPTIONS[0]!);
      const large = at(OPTIONS[1]!);
      // Only the mark moves: Large is chosen, the pointer stays on Small.
      const marked = [...rows];
      marked[small] = rows[small]!.replace(on, off);
      marked[large] = rows[large]!.replace(off, on);
      expect(detectAskFormRegion(fromRaw(marked.join("\n")))?.form.options.map((o) => [o.selected, o.pointed]), name).toEqual([
        [false, true],
        [true, false],
        [false, false],
      ]);
      // Then the pointer moves too: `❯ ` takes the two columns in front of Large's radio.
      const both = [...marked];
      both[small] = marked[small]!.replace(`${pointer} `, "  ");
      both[large] = marked[large]!.replace("│\u001b[0m   ", `│\u001b[0m ${pointer} `);
      expect(detectAskFormRegion(fromRaw(both.join("\n")))?.form.options.map((o) => [o.selected, o.pointed]), name).toEqual([
        [false, false],
        [true, true],
        [false, false],
      ]);
      // Two marks on one radio question are no shape of it.
      const twice = [...rows];
      twice[large] = rows[large]!.replace(off, on);
      expect(detectAskFormRegion(fromRaw(twice.join("\n"))), name).toBeNull();
    }
  });

  it.each(SINGLE)("%s: is the question card, its options but `Other`", (name) => {
    const blocks = ompAdapter.buildBlocks(load(name));
    const card = blocks.at(-1)!;
    expect(card.kind).toBe("prompt-select");
    expect(card.kind === "prompt-select" && card.prompt.options.map((o) => [o.label, o.keys])).toEqual([
      [OPTIONS[0], ["Enter"]],
      [OPTIONS[1], ["Down", "Enter"]],
    ]);
  });
});

describe("a form of several questions is answered one question at a time", () => {
  it.each([
    [MULTI[0]!, "Ask · 2 of 3 answered", OPTIONS.slice(0, -1)],
    [MULTI[1]!, "Ask · 2 of 3 answered", OPTIONS.slice(0, -1)],
    [LAB_MULTI[0]!, "Ask · 0 of 3 answered", ["Red", "Green", "Blue"]],
  ])("%s: the open question is the card, its options but `Other`", (name, caption, labels) => {
    const lines = load(name);
    expect(detectAskSelect(lines)).toBeNull();
    expect(ompAdapter.composerReady!(lines)).toBe(false);
    expect(ompAdapter.composerPrompt!(lines)).toBeNull();
    expect(ompModalOnScreen(lines)).toBe(true);
    const card = cardsOf(lines).at(-1)!;
    if (card.kind !== "prompt-select") throw new Error(`${name}: ${card.kind}`);
    expect(card.prompt.caption).toBe(caption);
    expect(card.prompt.options.map((o) => o.label)).toEqual(labels);
    // Its Enter opens the next question, so no option says what the collapsed box will name.
    expect(card.prompt.options.map((o) => o.echo)).toEqual(labels.map(() => undefined));
  });
});

describe("a form of several questions", () => {
  it.each(MULTI)("%s: reads the open question and the folded ones", (name) => {
    const region = detectAskFormRegion(load(name));
    expect(region?.focused).toBe(true);
    expect(region?.form.answered).toEqual({ done: 2, total: 3 });
    expect(region?.form.question).toBe("Target platform");
    expect(region?.form.options.map((o) => o.label)).toEqual(OPTIONS);
    expect(region?.form.folded).toEqual([
      { label: "Languages", answered: true },
      { label: "Comment line", answered: false },
    ]);
  });

  it("declines a title whose count does not match the questions drawn", () => {
    const text = raw(MULTI[0]!).replace("2 of 3 answered", "2 of 4 answered");
    expect(detectAskFormRegion(fromRaw(text))).toBeNull();
  });
});

describe("the composer after Ctrl+C is not the form", () => {
  it.each(COMPOSER)("%s: the form is read, without the keys, and the composer keeps them", (name) => {
    const lines = load(name);
    const region = detectAskFormRegion(lines);
    expect(region?.focused).toBe(false);
    expect(region?.form.options.every((o) => !o.pointed)).toBe(true);
    expect(askFormHasKeys(lines)).toBe(false);
    expect(ompModalOnScreen(lines)).toBe(false);
    expect(ompAdapter.composerReady!(lines)).toBe(true);
    expect(cardsOf(lines).map((b) => b.kind)).toEqual(["raw"]);
  });
});

describe("a form that is not whole is no form", () => {
  const lines = load(SINGLE[0]!);
  const texts = lines.map(lineText);
  const top = texts.findIndex((t) => t.startsWith("╭─ Ask ─"));
  const bottom = texts.findIndex((t, i) => i > top && /^╰─+╯/.test(t));

  it("the pane's right edge cuts the box", () => {
    for (const width of [88, 80, 40]) {
      const cut = fromRaw(texts.map((t) => [...t].slice(0, width).join("")).join("\n"));
      expect(detectAskFormRegion(cut), `${width}`).toBeNull();
      expect(askFormHasKeys(cut)).toBe(false);
    }
  });

  it("the form is taller than the pane: its title scrolled off the top", () => {
    for (const from of [top + 1, top + 2]) expect(detectAskFormRegion(lines.slice(from)), `${from}`).toBeNull();
  });

  it("the pane's bottom edge cuts the box", () => {
    expect(detectAskFormRegion(lines.slice(0, bottom))).toBeNull();
    expect(detectAskFormRegion(lines.slice(0, bottom + 1))).toBeNull();
  });

  it("the form scrolled up into the transcript, under new output", () => {
    const under = [...texts.slice(0, bottom + 1), "", " a reply row printed after the form", ...texts.slice(bottom + 1)];
    expect(detectAskFormRegion(fromRaw(under.join("\n")))).toBeNull();
  });

  it("omp's working row is not under it", () => {
    const working = texts.findIndex((t, i) => i > bottom && t.trim() !== "");
    expect(detectAskFormRegion(fromRaw(texts.filter((_, i) => i !== working).join("\n")))).toBeNull();
  });

  it("a row of the box is not one of its shapes", () => {
    const edits: [string, string][] = [
      ["Other: type your own", "Other (type your own)"],
      ["  Submit", "❯ Submit"],
      ["○ Large: the full set", "◉ Large: the full set"],
      ["  ○ Large", "❯ ○ Large"],
    ];
    for (const [from, to] of edits) {
      const edited = texts.map((t, i) => (i > top && i < bottom ? t.replace(from, to.padEnd(from.length)) : t));
      expect(detectAskFormRegion(fromRaw(edited.join("\n"))), to).toBeNull();
    }
  });

  // The Surface is the bridge's own read; none of these may read free there.
  it("the Surface never reads any of them free", () => {
    for (const name of [...FOCUSED, ...COMPOSER]) {
      expect(isFree(readScreen(fixtureRows(name), "omp", idleFor("omp")).surface), name).toBe(false);
    }
  });
});

describe("only omp 19's form reads as one", () => {
  it("no other pane fixture, omp's older Ask dialogs included, is read as the form", () => {
    const all = readdirSync(PANES_DIR).filter((f) => f.endsWith(".txt"));
    const found = all.filter((name) => detectAskFormRegion(load(name)) !== null).toSorted();
    expect(found).toEqual([...FOCUSED, ...COMPOSER, ...LAB_SINGLE, ...LAB_MULTI, ...LAB_1990].toSorted());
  });

  it("omp 18's single-select Ask still reads as before", () => {
    const model = detectAskSelect(load("omp--v18-10-ask-single.txt"));
    expect(model?.options.map((option) => [option.label, option.keys])).toEqual([
      ["Red", ["Enter"]],
      ["Blue", ["Down", "Enter"]],
      ["Other (type your own)", ["Down", "Down", "Enter"]],
      ["Cancel", ["Escape"]],
    ]);
    expect(ompAdapter.buildBlocks(load("omp--v18-4-ask-single.txt")).map((b) => b.kind)).toContain("prompt-select");
  });
});
