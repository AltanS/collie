import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { fixtureRows, loadLabels } from "../../test/surface-corpus";
import { parseAnsi } from "../ansi";
import { splitLines, type StyledLine } from "../blocks";
import { typedIdle } from "./cues";
import { findInputFrame, rowText } from "./frame";
import { parseProfile, requireProfile } from "./profile";

// A box found by the typed text ({@link typedIdle}). The worst message is a dialog's own words, so each Codex dialog
// in the corpus, whole and cut at its top, is asked for with every text it could hold as a box: from each of its
// pointed rows down to each row under it, after every row that closes a real box in the corpus.

const IDLE = requireProfile("codex").idle;
const POINTED = /^[›»] /u;
const captures = Object.entries(loadLabels().fixtures).filter(([name]) => name.startsWith("codex"));
const EDGES = new Set(
  captures.flatMap(([name, label]) => {
    const rows = fixtureRows(name);
    const box = label.state === "dialog" ? null : findInputFrame(rows, IDLE);
    return box === null ? [] : [rowText(rows[box.bottom]!).trimEnd()];
  }),
);

function* textsOf(rows: readonly StyledLine[], from: number): Generator<string> {
  let text = rowText(rows[from]!).replace(POINTED, "");
  yield text;
  for (const row of rows.slice(from + 1)) yield (text += `\n${rowText(row)}`);
}

describe("a Codex box found by the text Collie typed", () => {
  it("is never a dialog, even when the text is the dialog's own words", () => {
    const wrong: string[] = [];
    let alike = 0;
    for (const [name, label] of captures) {
      if (label.state !== "dialog") continue;
      const rows = fixtureRows(name);
      rows.forEach((row, from) => {
        if (!POINTED.test(rowText(row))) return;
        // The cut keeps one row over the options: a box needs a blank row there.
        for (const cut of [rows, [{ segments: [] }, ...rows.slice(from)]]) {
          const texts = cut.map((shown) => rowText(shown).trimEnd());
          const last = texts.findLast((text) => text !== "") ?? "";
          // An edge the screen does not show refuses whichever it is, so one of those stands for all.
          const edges = ["  a status row \u00b7 of another screen", ...texts.filter((text) => EDGES.has(text))];
          for (const text of textsOf(cut, cut === rows ? from : 1)) {
            for (const edge of edges) if (typedIdle(cut, IDLE, text, edge) !== null) wrong.push(`${name}: ${JSON.stringify(text)}`);
            // With its own last row as the edge the dialog does pass: the edge is what refuses it.
            if (typedIdle(cut, IDLE, text, last) !== null) alike++;
          }
        }
      });
    }
    expect(wrong).toEqual([]);
    expect(EDGES.size).toBeGreaterThan(5);
    expect(alike).toBeGreaterThan(10);
  });

  it("is the box when it holds a numbered draft over the same status row, and not when a word of it is another", () => {
    const rows = fixtureRows("codex--v0156-draft-blank-line.txt");
    const edge = rowText(rows[findInputFrame(rows, IDLE)!.bottom]!).trimEnd();
    const numbered = rows.map((row) => (rowText(row).startsWith("› ") ? splitLines(parseAnsi(rowText(row).replace("› ", "› 1. ")))[0]! : row));
    expect(findInputFrame(numbered, IDLE)).toBeNull();
    const text = "1. first paragraph\n\nsecond paragraph after a blank line";
    expect(typedIdle(numbered, IDLE, text, edge)).not.toBeNull();
    expect(typedIdle(numbered, IDLE, text.replace("second", "next"), edge)).toBeNull();
    expect(typedIdle(numbered, IDLE, text, "  enter continue · esc quit")).toBeNull();
  });
});

it("a profile whose typed prompt names no draft is refused: the compare would miss the prompt row", () => {
  const profile = readFileSync(join(import.meta.dirname, "profiles", "codex.json"), "utf8");
  expect(() => parseProfile(JSON.parse(profile))).not.toThrow();
  expect(() => parseProfile(JSON.parse(profile.replace(/("typedPrompt": )"[^"]*"/u, '$1"^[›»] .*$"')))).toThrow(/draft/u);
});
