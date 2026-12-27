import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { parseAnsi } from "../../ansi";
import { splitLines, type StyledLine } from "../../blocks";
import { liftAsk, readerBlocks } from "../../surface/lift";
import { stripSgr } from "../../surface/plain";
import { detectPromptSelectRegion } from "./prompt-select";

// Claude Code 2.1.339 draws a pick-one AskUserQuestion as the ask form: `Ask · <header>` is the first
// row under the dialog's top rule (markers.ts, ASK_FORM_HEADER). Herdr paints `Ask` bold, so the edge
// was found there; herdr-core's plain read has no bold, and the title-by-shape rule did not know the
// row, so the ask had no edge and the phone put the "taller than the screen" keys card in place of the
// question card (the 1.32.1 core browser leg, case 17). Both fixtures are real captures of the same
// moment of that case, one per multiplexer.

const PANES_DIR = join(import.meta.dirname, "..", "..", "..", "fixtures", "panes");
const HERDR = "claude--v2-1-339-select-one--w120.txt";
const CORE = "claude--v2-1-339-core-select-one--w200.txt";

const raw = (name: string): string => readFileSync(join(PANES_DIR, name), "utf8");
const linesOf = (text: string): StyledLine[] => splitLines(parseAnsi(text));

describe("the ask form of a pick-one question (Claude Code 2.1.339)", () => {
  for (const name of [HERDR, CORE]) {
    it(`${name}: the dialog has its edge, so the ask can be answered from the phone`, () => {
      const region = detectPromptSelectRegion(linesOf(raw(name)))!;
      expect(region).not.toBeNull();
      expect(region.model.family).toBe("select");
      expect(region.model.question).toBe("Which fruit do you like?");
      expect(region.model.askRegion).toMatch(/^─+\n {2}Ask · Fruit\n\n {2}Which fruit do you like\?\n/);
      const ask = liftAsk(readerBlocks(linesOf(raw(name)), "claude"), 1)!;
      expect(ask.kind).toBe("question");
      expect(ask.options.map((o) => o.label)).toEqual(["Apple", "Banana", "Cherry"]);
      expect(ask.edge).toBeUndefined();
    });
  }

  it("the Herdr capture read with no styling lifts the same ask as with it", () => {
    const styled = liftAsk(readerBlocks(linesOf(raw(HERDR)), "claude"), 1)!;
    const plain = liftAsk(readerBlocks(linesOf(stripSgr(raw(HERDR))), "claude"), 1)!;
    expect(plain).toEqual(styled);
  });

  it("2.1.358 with the pointer on a typed answer: still the question, the typed row no option, a digit alone answers", () => {
    const region = detectPromptSelectRegion(linesOf(raw("claude--v2358-ask-single-field--w428.txt")))!;
    expect(region.model.family).toBe("select");
    expect(region.model.question).toBe("Which fruit? Pick the one you like best.");
    expect(region.model.options.map((o) => [o.label, o.keys])).toEqual([["Apple", ["1"]], ["Pear", ["2"]]]);
  });

  // The rule stays narrow: under a stray rule, only the ask form's own short row opens a dialog on a plain read.
  const plainDialog = (title: string): StyledLine[] =>
    linesOf(["● Some earlier output", "─".repeat(40), `  ${title}`, "", "  Which fruit do you like?", "  ❯ 1. Apple", "    2. Banana", "", "  ↑/↓ to navigate · Enter to select · Esc to cancel"].join("\n"));

  it("a plain read takes `Ask · <header>` as the edge, with no body row under it", () => {
    for (const title of ["Ask · Fruit", "Ask · Deploy target"]) {
      expect(detectPromptSelectRegion(plainDialog(title))!.model.askRegion, title).not.toBeNull();
    }
  });

  it("a plain read does not take prose that opens like it, or a long row, as the edge", () => {
    for (const title of ["Ask about the fruit", "Ask: which fruit", "Ask · then keep going with a long prose sentence here", "ask · fruit"]) {
      expect(detectPromptSelectRegion(plainDialog(title))!.model.askRegion, title).toBeNull();
    }
  });

  it("a styled read keeps the bold test: an `Ask · Fruit` row that is not bold, among painted rows, is not an edge", () => {
    const texts = ["\u001b[31m● Some earlier output\u001b[0m", "─".repeat(40), "  Ask · Fruit", "", "  Which fruit do you like?", "  ❯ 1. Apple", "    2. Banana", "", "  ↑/↓ to navigate · Enter to select · Esc to cancel"];
    expect(detectPromptSelectRegion(linesOf(texts.join("\n")))!.model.askRegion).toBeNull();
  });
});
