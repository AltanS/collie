import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { parseAnsi } from "../../ansi";
import { lineText, splitLines, type StyledLine } from "../../blocks";
import { answerEchoOf, liftDialog } from "../../surface/lift";
import type { PromptModel } from "../prompt-model";
import { askFormHasKeys, detectAskFormEcho, detectAskFormPromptRegion, detectAskFormRegion, detectAskReviewRegion } from "./ask-form";
import { ompAdapter } from "./index";

// omp 19.1.1's Ask form (issue 866), on the captures of a live lab on omp 19.1.1 (2026-11-30,
// ASK_NOTES.md "omp 19.1.1"). The keys are the same as on 19.0.0 but one: on a form of one field, Enter on
// an option submits it, and the box collapses to `✔ <label>` with no review page. The review page is still
// reached with Down past `Other`, and Up from it returns to `Other`. The bridge's settle over these is
// pinned in bridge/surface/ask.omp-form-1911.test.ts.

const PANES_DIR = join(import.meta.dirname, "..", "..", "..", "fixtures", "panes");
const fromRaw = (text: string): StyledLine[] => splitLines(parseAnsi(text));
const load = (name: string): StyledLine[] => fromRaw(readFileSync(join(PANES_DIR, name), "utf8"));
/** A capture as plain text, escapes off, so a row can be edited to another of the same width. */
const plain = (name: string): string => load(name).map(lineText).join("\n");

function promptOf(name: string): PromptModel {
  const card = ompAdapter.buildBlocks(load(name)).at(-1)!;
  if (card.kind !== "prompt-select") throw new Error(`${name}: no card`);
  return card.prompt;
}

const plans = (m: PromptModel): [string, string[], string | undefined][] => m.options.map((o) => [o.label, o.keys, o.echo]);

describe("omp 19.1.1: the question card", () => {
  it("with the model's default: `◉` and the pointer on Red, every option a walk and Enter", () => {
    const form = detectAskFormRegion(load("omp--v19-1-1-ask-default--w120.txt"))!;
    expect(form.focused).toBe(true);
    expect(form.form.options.map((o) => [o.label, o.selected, o.pointed])).toEqual([
      ["Red", true, true],
      ["Green", false, false],
      ["Blue", false, false],
      ["Other: type your own", false, false],
    ]);
    // Each option says the answer its Enter leaves in the collapsed box: its own label.
    expect(plans(promptOf("omp--v19-1-1-ask-default--w120.txt"))).toEqual([
      ["Red", ["Enter"], "Red"],
      ["Green", ["Down", "Enter"], "Green"],
      ["Blue", ["Down", "Down", "Enter"], "Blue"],
    ]);
    // One Down later: the pointer on Green, `◉` still on Red.
    expect(plans(promptOf("omp--v19-1-1-ask-default-moved--w120.txt"))).toEqual([
      ["Red", ["Up", "Enter"], "Red"],
      ["Green", ["Enter"], "Green"],
      ["Blue", ["Down", "Enter"], "Blue"],
    ]);
  });

  it("with no default: no `◉`, the same card", () => {
    const form = detectAskFormRegion(load("omp--v19-1-1-ask-nodefault--w120.txt"))!;
    expect(form.form.options.some((o) => o.selected)).toBe(false);
    expect(plans(promptOf("omp--v19-1-1-ask-nodefault--w120.txt")).map(([label, keys]) => [label, keys])).toEqual([
      ["Red", ["Enter"]],
      ["Green", ["Down", "Enter"]],
      ["Blue", ["Down", "Down", "Enter"]],
    ]);
    expect(promptOf("omp--v19-1-1-ask-nodefault-moved--w120.txt").options.find((o) => o.keys.length === 1)?.label).toBe("Green");
  });

  it("the two earlier answers above the no-default form are not the form", () => {
    const lines = load("omp--v19-1-1-ask-nodefault--w120.txt");
    expect(lines.map(lineText).filter((row) => row.includes("✔ ")).length).toBe(2);
    expect(detectAskFormEcho(lines)).toBeNull();
  });
});

describe("omp 19.1.1: Enter on an option submits a one-field form", () => {
  it.each(["omp--v19-1-1-ask-answered--w120.txt", "omp--v19-1-1-ask-nodefault-answered--w120.txt"])("%s: the collapsed box is no card and holds no keys", (name) => {
    const lines = load(name);
    expect(detectAskFormPromptRegion(lines)).toBeNull();
    expect(liftDialog(ompAdapter.buildBlocks(lines))).toBeNull();
    expect(askFormHasKeys(lines)).toBe(false);
  });

  it("the echo is the newest collapsed box, under the earlier answers", () => {
    expect(detectAskFormEcho(load("omp--v19-1-1-ask-answered--w120.txt"))).toBe("Green");
    // Three collapsed boxes: `✔ Green`, `✔ Red`, then the newest `✔ Green`.
    expect(detectAskFormEcho(load("omp--v19-1-1-ask-nodefault-answered--w120.txt"))).toBe("Green");
    const edited = plain("omp--v19-1-1-ask-nodefault-answered--w120.txt");
    const at = edited.lastIndexOf("✔ Green");
    expect(detectAskFormEcho(fromRaw(`${edited.slice(0, at)}✔ Blue ${edited.slice(at + "✔ Green".length)}`))).toBe("Blue");
    // The bridge reads it through the registry.
    expect(answerEchoOf(load("omp--v19-1-1-ask-answered--w120.txt"), "omp")).toBe("Green");
    expect(answerEchoOf(load("omp--v19-1-1-ask-answered--w120.txt"), "codex")).toBeNull();
  });

  it("omp 19.0.0's collapsed box after Submit reads the same way", () => {
    expect(detectAskFormEcho(load("omp--v19-0-0-ask-answered--w80.txt"))).toBe("Pear");
  });

  it("`(no answer)` is an echo of no answer", () => {
    const text = plain("omp--v19-1-1-ask-answered--w120.txt").replace("│  ✔ Green      ", "│    (no answer)");
    expect(text).toContain("│    (no answer)");
    expect(detectAskFormEcho(fromRaw(text))).toBe("");
  });

  it("a live form or review page under an earlier answer is no echo", () => {
    for (const name of ["omp--v19-1-1-ask-review--w120.txt", "omp--v19-1-1-ask-review-up--w120.txt", "omp--v19-0-0-ask-recommended--w120.txt", "omp--v19-1-1-ask-default--w120.txt"]) {
      expect(detectAskFormEcho(load(name)), name).toBeNull();
    }
  });

  it("declines a row it cannot read whole", () => {
    const text = plain("omp--v19-1-1-ask-answered--w120.txt");
    const row = text.split("\n").find((r) => r.includes("✔ Green"))!;
    // A label that runs to the box's last column may be cut there.
    const full = `│  ✔ ${"G".repeat(row.length - 6)} │`.slice(0, row.length - 1) + "│";
    expect(full.length).toBe(row.length);
    expect(detectAskFormEcho(fromRaw(text.replace(row, full)))).toBeNull();
    // The same row cut with omp's `…` says so itself: read as it shows, `…` kept.
    const cut = `│  ✔ ${"G".repeat(row.length - 7)}…│`;
    expect(cut.length).toBe(row.length);
    expect(detectAskFormEcho(fromRaw(text.replace(row, cut)))).toBe(`${"G".repeat(row.length - 7)}…`);
    expect(detectAskFormEcho(fromRaw(text.replace("✔ Green ", "✔ Gree… ")))).toBe("Gree…");
    // A wrapped answer: a second row under `✔`.
    const blank = `│${" ".repeat(row.length - 2)}│`;
    const wrapped = `│    more${" ".repeat(row.length - 10)}│`;
    expect(detectAskFormEcho(fromRaw(text.replace(row, `${row}\n${wrapped}`)))).toBeNull();
    // A blank row in the box, or a heading in the box's own place, is no shape of it.
    expect(detectAskFormEcho(fromRaw(text.replace(row, `${blank}\n${row}`)))).toBeNull();
    expect(detectAskFormEcho(fromRaw(text.replace("╭─── ? Ask ─", "╭─── ? Ask?─")))).toBeNull();
  });
});

describe("omp 19.1.1: the review page", () => {
  it("Down past `Other` opens it with the default marked: the review card, its Submit echoes the mark", () => {
    const lines = load("omp--v19-1-1-ask-review--w120.txt");
    const review = detectAskReviewRegion(lines)!;
    expect(review.rows).toEqual(["✓ Which colour?", "✓ Red   Green   Blue"]);
    expect(review.chosen).toBe("Red");
    expect(review.focused).toBe(true);
    expect(plans(detectAskFormPromptRegion(lines)!.model)).toEqual([["Submit", ["Enter"], "Red"]]);
  });

  it("Up from it returns to the question with the pointer on `Other`: no card, and no echo", () => {
    const lines = load("omp--v19-1-1-ask-review-up--w120.txt");
    expect(lines.map(lineText).some((row) => row.startsWith("│ ❯ ○ Other:  type your own"))).toBe(true);
    expect(detectAskFormPromptRegion(lines)).toBeNull();
    expect(liftDialog(ompAdapter.buildBlocks(lines))).toBeNull();
    expect(detectAskFormEcho(lines)).toBeNull();
  });
});
