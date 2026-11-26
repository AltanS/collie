import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { parseAnsi } from "../../ansi";
import { lineText, splitLines, type Block, type StyledLine } from "../../blocks";
import { liftDialog } from "../../surface/lift";
import { withUnreadDialog } from "../index";
import { promptsSameIdentity, type PromptModel } from "../prompt-model";
import { ASK_FORM_CAPTION, detectAskFormPromptRegion, detectAskReviewRegion } from "./ask-form";
import { ompAdapter } from "./index";

// The two cards of omp 19's one-question Ask form (issue 866, ADR 0151 rule 3h), on the captures of the
// live lab on omp 19.0.0 and the neutral 19.1.1 and 19.2.0 reads. The bridge's walk, read back and
// commit over them is pinned in bridge/surface/ask.omp-form.test.ts.

const PANES_DIR = join(import.meta.dirname, "..", "..", "..", "fixtures", "panes");
const raw = (name: string): string => readFileSync(join(PANES_DIR, name), "utf8");
const fromRaw = (text: string): StyledLine[] => splitLines(parseAnsi(text));
const load = (name: string): StyledLine[] => fromRaw(raw(name));
/** A capture as plain text, escapes off, so a row can be edited to another of the same width. */
const plain = (name: string): string => load(name).map(lineText).join("\n");
const cardsOf = (lines: StyledLine[]): Block[] => withUnreadDialog(ompAdapter, lines, ompAdapter.buildBlocks(lines));

function promptOf(name: string): PromptModel {
  const card = ompAdapter.buildBlocks(load(name)).at(-1)!;
  if (card.kind !== "prompt-select") throw new Error(`${name}: no card`);
  return card.prompt;
}

const plans = (m: PromptModel): [string, string[]][] => m.options.map((o) => [o.label, o.keys]);

describe("the question card", () => {
  it("a tap on option 3 sends Down, Down, Enter", () => {
    expect(plans(promptOf("omp--v19-0-0-ask-single--w120.txt"))).toEqual([
      ["Red", ["Enter"]],
      ["Green", ["Down", "Enter"]],
      ["Blue", ["Down", "Down", "Enter"]],
    ]);
    expect(plans(promptOf("omp--v19-0-0-ask-single--w80.txt")).at(-1)).toEqual(["Plum", ["Down", "Down", "Enter"]]);
  });

  it("the pointer on the recommended option: Up is used when N is above it", () => {
    expect(plans(promptOf("omp--v19-0-0-ask-recommended--w120.txt"))).toEqual([
      ["Red", ["Up", "Enter"]],
      ["Green", ["Enter"]],
      ["Blue", ["Down", "Enter"]],
    ]);
    expect(plans(promptOf("omp--v19-0-0-ask-single-third--w120.txt"))).toEqual([
      ["One", ["Up", "Up", "Enter"]],
      ["Two", ["Up", "Enter"]],
      ["Three", ["Enter"]],
    ]);
  });

  it("the Other row is not tappable", () => {
    for (const name of ["omp--v19-0-0-ask-single--w120.txt", "omp--v19-1-1-ask-single--w89.txt", "omp--v19-2-0-ask-single--w89.txt"]) {
      expect(promptOf(name).options.map((o) => o.label), name).not.toContain("Other: type your own");
    }
  });

  it("names itself by the box's title, and binds the box alone, without the statusline under it", () => {
    const m = promptOf("omp--v19-0-0-ask-single--w120.txt");
    expect(m.caption).toBe(ASK_FORM_CAPTION);
    expect(m.question).toBe("Pick a colour");
    expect(m.signature.split("\n")[0]).toMatch(/^╭─ Ask ─+╮$/u);
    expect(m.signature.split("\n").at(-1)).toMatch(/^╰─+╯$/u);
    expect(m.signature).not.toContain("17s");
    expect(m.askRegion).toBeUndefined();
  });

  it("one Down keeps the dialog's identity and moves the pointed row", () => {
    const a = promptOf("omp--v19-0-0-ask-single--w120.txt");
    const b = promptOf("omp--v19-0-0-ask-single-moved--w120.txt");
    expect(promptsSameIdentity(a, b)).toBe(true);
    expect(a.signature).not.toBe(b.signature);
    expect(plans(b)).toEqual([
      ["Red", ["Up", "Enter"]],
      ["Green", ["Enter"]],
      ["Blue", ["Down", "Enter"]],
    ]);
  });

  it("a ticking status line does not change the ask", () => {
    const before = raw("omp--v19-0-0-ask-single--w120.txt");
    const after = before.replace("❓ 17s", "❓ 18s");
    expect(after).not.toBe(before);
    const a = liftDialog(ompAdapter.buildBlocks(fromRaw(before)))!;
    const b = liftDialog(ompAdapter.buildBlocks(fromRaw(after)))!;
    expect(b.hash).toBe(a.hash);
    expect(b.region).toBe(a.region);
  });

  it("the form changed between the tap and the first key: another hash", () => {
    const a = liftDialog(ompAdapter.buildBlocks(load("omp--v19-0-0-ask-single--w120.txt")))!;
    const edited = raw("omp--v19-0-0-ask-single--w120.txt").replace("○\u001b[39m Blue", "○\u001b[39m Pink");
    const b = liftDialog(ompAdapter.buildBlocks(fromRaw(edited)))!;
    expect(b.labels).toEqual(["Red", "Green", "Pink"]);
    expect(b.hash).not.toBe(a.hash);
  });
});

describe("the review card", () => {
  it("the review card appears only with a check mark, one label and the pointer on Submit", () => {
    for (const [name, rows] of [
      ["omp--v19-0-0-ask-review--w120.txt", "✓ Pick a colour\nRed   ✓ Green   Blue"],
      ["omp--v19-0-0-ask-review--w80.txt", "✓ Pick a fruit\nApple   ✓ Pear   Plum"],
      ["omp--v19-0-0-ask-review-third--w120.txt", "✓ Pick a number\nOne   Two   ✓ Three"],
    ] as const) {
      const m = promptOf(name);
      expect(m.question, name).toBe(rows);
      expect(m.caption).toBe(ASK_FORM_CAPTION);
      expect(plans(m), name).toEqual([["Submit", ["Enter"]]]);
    }
    // The page as text, escapes off, then each required fact broken in turn: no card.
    const page = plain("omp--v19-0-0-ask-review--w120.txt");
    expect(detectAskFormPromptRegion(fromRaw(page))?.model.options.map((o) => o.label)).toEqual(["Submit"]);
    const broken: [string, string][] = [
      ["✓ Pick a colour", "○ Pick a colour"], // the question not marked
      ["Red   ✓ Green   Blue", "✓ Red   ✓ Green"], // two answers marked
      ["Red   ✓ Green   Blue", "Red   Green   Blue  "], // a marked question with no answer marked
      ["❯ Submit", "  Submit"], // the pointer is not on Submit
      ["❯ Submit", "❯ Sub   "], // a row the reader does not know
    ];
    for (const [from, to] of broken) {
      const edited = page.replace(from, to);
      expect(edited, to).not.toBe(page);
      expect(detectAskFormPromptRegion(fromRaw(edited)), to).toBeNull();
    }
  });

  it("a review page with the empty mark never gets Enter", () => {
    const lines = load("omp--v19-0-0-ask-review-empty--w120.txt");
    expect(detectAskReviewRegion(lines)?.chosen).toBeNull();
    expect(detectAskFormPromptRegion(lines)).toBeNull();
    expect(ompAdapter.composerReady!(lines)).toBe(false);
    const cards = cardsOf(lines);
    expect(cards.map((b) => b.kind)).toEqual(["unread-dialog"]);
    expect(cards[0]!.kind === "unread-dialog" && cards[0]!.cancel.key).toBe("Escape");
  });

  it("a review page with another label is another ask", () => {
    const page = plain("omp--v19-0-0-ask-review-third--w120.txt");
    const a = liftDialog(ompAdapter.buildBlocks(fromRaw(page)))!;
    const b = liftDialog(ompAdapter.buildBlocks(fromRaw(page.replace("One   Two   ✓ Three", "One   ✓ Two   Three"))))!;
    expect(b.labels).toEqual(["Submit"]);
    expect(b.hash).not.toBe(a.hash);
  });

  it("the box collapsed to its answer is no card, and the composer has the keys", () => {
    const lines = load("omp--v19-0-0-ask-answered--w80.txt");
    expect(detectAskFormPromptRegion(lines)).toBeNull();
    expect(ompAdapter.composerReady!(lines)).toBe(true);
  });
});

describe("what keeps today's reading", () => {
  it("a multi-question form keeps the cannot-read card", () => {
    for (const name of ["omp--v19-0-0-ask-multi--w120.txt", "omp--v19-1-1-ask-multi--w89.txt", "omp--v19-2-0-ask-multi--w89.txt"]) {
      const lines = load(name);
      expect(detectAskFormPromptRegion(lines), name).toBeNull();
      expect(cardsOf(lines).map((b) => b.kind), name).toEqual(["unread-dialog"]);
    }
  });

  it("omp 18's dialogs are unchanged", () => {
    const older = readdirSync(PANES_DIR).filter((f) => f.startsWith("omp--") && !f.startsWith("omp--v19-") && f.endsWith(".txt"));
    expect(older.length).toBeGreaterThan(100);
    for (const name of older) {
      const lines = load(name);
      expect(detectAskFormPromptRegion(lines), name).toBeNull();
      expect(detectAskReviewRegion(lines), name).toBeNull();
      for (const block of ompAdapter.buildBlocks(lines)) {
        if (block.kind === "prompt-select") expect(block.prompt.caption, name).not.toBe(ASK_FORM_CAPTION);
      }
    }
  });
});
