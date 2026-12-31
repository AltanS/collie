import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { parseAnsi } from "../../ansi";
import { lineText, splitLines, type Block, type StyledLine } from "../../blocks";
import { answerEchoOf } from "../../surface/lift";
import { withUnreadDialog } from "../index";
import type { MultiSelectModel } from "../multi-select-model";
import { ompAdapter } from "./index";

// omp 19.9.0's Ask form (issue 866), on the captures of the live lab of 2026-12-30 (ASK_NOTES.md "omp
// 19.9.0"): the footer rows an extension adds under the composer, wrapped labels, checkbox questions,
// forms of several questions and their review page. The writes are pinned in multi-select-action.test.ts.

const PANES_DIR = join(import.meta.dirname, "..", "..", "..", "fixtures", "panes");
const fromRaw = (text: string): StyledLine[] => splitLines(parseAnsi(text));
const load = (name: string): StyledLine[] => fromRaw(readFileSync(join(PANES_DIR, `omp--v19-9-0-ask-${name}.txt`), "utf8"));
/** A capture as plain rows, escapes off, so a row can be edited to another of the same width. */
const plainRows = (name: string): string[] => load(name).map(lineText);
const cardOf = (lines: StyledLine[]): Block => withUnreadDialog(ompAdapter, lines, ompAdapter.buildBlocks(lines)).at(-1)!;

function promptOf(lines: StyledLine[]) {
  const card = cardOf(lines);
  if (card.kind !== "prompt-select") throw new Error(`no question card: ${card.kind}`);
  return card.prompt;
}

function multiOf<P extends MultiSelectModel["phase"]>(lines: StyledLine[], phase: P): Extract<MultiSelectModel, { phase: P }> {
  const card = cardOf(lines);
  if (card.kind !== "multi-select" || card.multi.phase !== phase) throw new Error(`no ${phase} card: ${card.kind}`);
  // SAFETY: the phase was compared above; TypeScript does not narrow a union by a generic discriminant.
  return card.multi as Extract<MultiSelectModel, { phase: P }>;
}

const WATERING = [
  "Drip line: slow and saves water, needs a filter and a timer on the tap",
  "Sprinkler: quick to set up but wets the leaves and invites blight",
  "Watering can: no setup at all, takes twenty minutes every morning",
];
const CROPS = ["Tomatoes", "Basil", "Peppers", "Beans"];
const BEDS = ["Tomatoes", "Basil", "Peppers"];
const DRIP = "When should the drip line run on the days that have no rain at all in the forecast for the whole valley, so the tank is full again by the next evening?";
const MORNING = "Morning: before the sun reaches the beds, so less water is lost and the leaves dry off before noon";

describe("omp 19.9.0: the question card", () => {
  it.each([
    ["single-footer--w114", "Ask", "Which bed first?", BEDS, 0],
    ["single-band--w114", "Ask", "Which bed first?", BEDS, 0],
    ["described-footer--w114", "Ask", "How should we water?", WATERING, 0],
    ["described--w60", "Ask", "How should we water?", WATERING, 0],
    ["long-footer--w114", "Ask", "Which seed variety?", Array.from({ length: 22 }, (_, i) => `Seed variety number ${i + 1}`), 0],
    ["several-footer--w114", "Ask · 0 of 2 answered", "Which bed first?", BEDS, 0],
    ["mix-second--w88", "Ask · 1 of 2 answered", DRIP, [MORNING, "Evening"], 0],
    ["mix-second-moved--w88", "Ask · 1 of 2 answered", DRIP, [MORNING, "Evening"], 1],
  ])("%s: every option but `Other`, each a walk and Enter", (name, caption, question, labels, pointed) => {
    const prompt = promptOf(load(name));
    expect(prompt.caption).toBe(caption);
    expect(prompt.question).toBe(question);
    expect(prompt.options.map((o) => o.label)).toEqual(labels);
    // A wrapped label is one step of the walk, however many rows it takes.
    expect(prompt.options.map((o) => o.keys)).toEqual(
      labels.map((_, i) => [...Array.from({ length: Math.abs(i - pointed) }, () => (i > pointed ? "Down" : "Up")), "Enter"]),
    );
    // Only a form of one question submits on that Enter, so only its options name the answer to expect.
    expect(prompt.options.map((o) => o.echo)).toEqual(labels.map((label) => (caption === "Ask" ? label : undefined)));
  });
});

describe("the rows an extension adds under the composer", () => {
  /** The capture's rows with the ones from the composer's last row on replaced. */
  const under = (name: string, edit: (tail: string[], above: string[]) => string[]): StyledLine[] => {
    const rows = plainRows(name);
    const at = rows.findLastIndex((row) => row.startsWith("╰─") && !row.trimEnd().endsWith("╯"));
    return fromRaw(edit(rows.slice(at), rows.slice(0, at)).join("\n"));
  };
  it.each<[string, string, (tail: string[], above: string[]) => string[], boolean]>([
    ["two rows, as captured", "single-footer--w114", (tail, above) => [...above, ...tail], true],
    ["one row", "single-footer--w114", (tail, above) => [...above, ...tail.slice(0, 2)], true],
    ["none", "single-footer--w114", (tail, above) => [...above, tail[0]!], true],
    ["three rows", "single-footer--w114", (tail, above) => [...above, ...tail, tail[1]!], false],
    ["a row that is no status line", "single-footer--w114", (tail, above) => [...above, ...tail, "Done: the beds are planned"], false],
    ["indented rows under a blank statusline, as captured", "single-band--w114", (tail, above) => [...above, ...tail], true],
    ["a blank statusline and no row", "single-band--w114", (tail, above) => [...above, tail[0]!], false],
  ])("%s", (_, name, edit, card) => {
    expect(ompAdapter.buildBlocks(under(name, edit)).at(-1)!.kind).toBe(card ? "prompt-select" : "raw");
  });

  it("a blank statusline and no row gets the unread card: the form still holds the keys", () => {
    const lines = under("single-band--w114", (tail, above) => [...above, tail[0]!]);
    expect(ompAdapter.composerReady!(lines)).toBe(false);
    expect(cardOf(lines).kind).toBe("unread-dialog");
  });
});

describe("omp 19.9.0: the checkbox card", () => {
  it.each([
    ["check--w114", [], 1, null],
    ["check-footer--w114", [], 1, null],
    ["check-ticked--w88", [2], 2, null],
    ["mix-first--w88", [], 1, false],
    ["mix-ticked--w88", [2], 2, true],
  ])("%s: its options, ticks and pointer", (name, ticked, pointerRow, stepAnswered) => {
    const multi = multiOf(load(name), "checkbox");
    expect(multi.question).toBe("Which crops this spring?");
    expect(multi.options.map((o) => [o.n, o.label, o.checked])).toEqual(CROPS.map((label, i) => [i + 1, label, ticked.includes(i + 1)]));
    expect(multi.pointerRow).toBe(pointerRow);
    expect(multi.toggle).toBe("walk");
    expect(multi.escape).toBeNull();
    // Enter with nothing ticked ticks the pointed row: a sole question waits for a tick, and a form of several goes on with Right.
    if (stepAnswered === null) {
      expect([multi.steps, multi.advanceLabel, multi.advanceKeys, multi.advanceNeedsTick]).toEqual([null, "Submit", ["Enter"], true]);
    } else {
      expect([multi.advanceLabel, multi.advanceKeys, multi.advanceNeedsTick]).toEqual(["Next", ["Right"], undefined]);
      expect(multi.steps).toEqual([
        { label: "Which crops this spring?", answered: stepAnswered, current: true },
        { label: DRIP, answered: false, current: false },
      ]);
    }
  });
});

describe("omp 19.9.0: the review page", () => {
  it.each([
    ["check-review--w88", [["Which crops this spring?", "Tomatoes, Basil"]], false, undefined],
    ["several-review--w88", [["Which bed first?", "Tomatoes"], ["When?", "Evening"]], false, ["Left"]],
    ["several-review-empty--w88", [["Which bed first?", "(no answer)"], ["When?", "(no answer)"]], true, ["Left"]],
    ["mix-review--w62", [["Which crops this spring?", "Basil"], [DRIP, "Morning: before the…"]], false, ["Left"]],
    ["mix-review-incomplete--w88", [["Which crops this spring?", "Basil"], [DRIP, "(no answer)"]], true, ["Left"]],
  ])("%s: names every answer before Submit", (name, answers, incomplete, backKeys) => {
    const multi = multiOf(load(name), "review");
    expect(multi.answers?.map((a) => [a.question, a.answer])).toEqual(answers);
    expect(multi.incomplete).toBe(incomplete);
    expect([multi.submitKeys, multi.cancelKeys, multi.backKeys]).toEqual([["Enter"], ["Escape"], backKeys]);
  });

  it("a folded row that leaves choices out keeps omp's own count of them", () => {
    const rows = plainRows("several-review--w88").map((row) => row.replace("✓ Tomatoes   Basil   Peppers", "✓ Tomatoes   ✓ Basil   +4   "));
    expect(multiOf(fromRaw(rows.join("\n")), "review").answers?.[0]).toEqual({ question: "Which bed first?", answer: "Tomatoes, Basil, +4" });
  });
});

describe("a form no card answers says so", () => {
  it.each(["text--w114", "text-footer--w114", "deck--w114", "deck-footer--w114", "check-other--w88", "check-review-empty--w88"])(
    "%s: the cannot-read card with Escape, and the composer does not have the keys",
    (name) => {
      const lines = load(name);
      const card = cardOf(lines);
      expect(card.kind).toBe("unread-dialog");
      expect(card.kind === "unread-dialog" && card.cancel.key).toBe("Escape");
      expect(ompAdapter.composerReady!(lines)).toBe(false);
    },
  );

  it.each([
    ["mix-first--w88", "☐ Other: type your own", "☑ Other: type your own"], // an answer typed at the desk
    ["mix-first--w88", "0 of 2 answered", "0 of 3 answered"], // a question the box does not draw
    ["mix-first--w88", "  ☐ Basil", "  ○ Basil"], // two kinds of option in one question
    ["mix-first--w88", "  ☐ Basil", "❯ ☐ Basil"], // two pointers
    ["check--w114", "─ Ask ─────────", "─ Ask · 1 of 2 "], // a deck's title over a question
    ["several-review--w88", "2 of 2 answered", "1 of 2 answered"], // the count and the marks differ
    ["several-review--w88", "❯ Submit", "❯ Sub   "], // a row the reader does not know
  ])("%s with `%s` as `%s`", (name, from, to) => {
    const rows = plainRows(name);
    const at = rows.findLastIndex((row) => row.includes(from));
    expect(at).toBeGreaterThan(-1);
    expect(cardOf(fromRaw(rows.join("\n"))).kind).toBe("multi-select");
    rows[at] = rows[at]!.replace(from, to);
    expect(cardOf(fromRaw(rows.join("\n"))).kind).toBe("unread-dialog");
  });

  it("several-composer--w88: the composer has the keys, so there is no card", () => {
    expect(cardOf(load("several-composer--w88")).kind).toBe("raw");
    expect(ompAdapter.composerReady!(load("several-composer--w88"))).toBe(true);
  });
});

describe("the collapsed box", () => {
  it.each([
    ["check-answered--w88", "Tomatoes, Basil"],
    ["mix-answered--w88", null], // two questions, and an answer that wraps
  ])("%s names %s", (name, answer) => {
    expect(answerEchoOf(load(name), "omp")).toBe(answer);
  });
});
