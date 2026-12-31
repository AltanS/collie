import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { parseAnsi } from "../../ansi";
import { lineText, splitLines, type StyledLine } from "../../blocks";
import { findInputFrame } from "../../surface/frame";
import { screenRows } from "../../surface/lift";
import { requireProfile } from "../../surface/profile";
import { cutSplit, readRows } from "../../surface/split";
import { displayWidth } from "../../text-width";
import { registeredAgents } from "../registry";
import { cutBuddy } from "./buddy";

const rowsOf = (text: string): StyledLine[] => splitLines(parseAnsi(text));
const texts = (rows: StyledLine[]): string[] => rows.map(lineText);
const FIXTURES = join(import.meta.dirname, "..", "..", "..", "fixtures");
const BUDDY = join(FIXTURES, "buddy");
const BUDDIES = readdirSync(BUDDY);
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
    const names = readdirSync(FIXTURES, { recursive: true, encoding: "utf8" }).filter((name) => name.endsWith(".txt") && !name.startsWith("buddy"));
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
    const text = readFileSync(join(BUDDY, name), "utf8");
    expect(findInputFrame(rowsOf(text), idle)).toBeNull();
    const rows = screenRows(text, "claude");
    const frame = findInputFrame(rows, idle);
    expect(frame).not.toBeNull();
    expect(frame!.interior.text).toMatch(/^[\sa]*$/u);
    expect(texts(rows).slice(0, frame!.top)).toEqual(texts(rowsOf(text)).slice(0, frame!.top));
  });

  it("reads the same rows for every buddy", () => {
    const [first, ...others] = BUDDIES.map((name) => texts(screenRows(readFileSync(join(BUDDY, name), "utf8"), "claude")).slice(-6).map((row) => row.trimEnd()));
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
      const plain = texts(cutSplit(rowsOf(readFileSync(join(FIXTURES, "panes", name), "utf8"))).rows).map((row) => row.trimEnd());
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
    const once = screenRows(readFileSync(join(BUDDY, BUDDIES[0]!), "utf8"), "claude");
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

describe("another agent", () => {
  it("never has the buddy cut", () => {
    const text = readFileSync(join(BUDDY, BUDDIES[0]!), "utf8");
    for (const agent of [undefined, ...registeredAgents().filter((name) => name !== "claude")]) {
      expect(texts(screenRows(text, agent))).toEqual(texts(readRows(text)));
    }
  });
});
