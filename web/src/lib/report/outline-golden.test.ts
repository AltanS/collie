import { describe, expect, it } from "vitest";

import { readFileSync } from "node:fs";
import { join } from "node:path";

import { parseAnsi } from "../ansi";
import { lineText, splitLines } from "../blocks";
import { dialogOutlineHash, dialogSkeleton, labelWords, OUTLINE_CLASSES, OUTLINE_FORMAT, OUTLINE_WORDS, outlineRow, outlineWords } from "./outline";

// The outline is a wire value: a bridge of one build and a lookup of another must agree on it. These
// cases pin the exact skeleton and hash of fixtures of three agents, so a change to the rules, or to
// what outline.ts borrows from screen.ts and unread-dialog-model.ts (normalizeRow, the key tokens, the
// row cap, the tail), fails here. The fix is a new OUTLINE_FORMAT version, then new golden values.

const FIXTURES = join(import.meta.dirname, "../../fixtures/panes");

/** A capture's rows as plain text, the way the unread-dialog card's signature holds them. */
function rowsOf(name: string): string[] {
  return splitLines(parseAnsi(readFileSync(join(FIXTURES, name), "utf8"))).map(lineText);
}

const TOKENS: ReadonlySet<string> = new Set<string>([...OUTLINE_CLASSES, ...OUTLINE_WORDS]);
const WORDS: ReadonlySet<string> = new Set<string>(OUTLINE_WORDS);

const GOLDEN: readonly { name: string; skeleton: string[]; hash: string }[] = [
  { name: "claude--permission-bash.txt", hash: "969403ff", skeleton: ["text", "rule", "text", "option yes", "option", "option no", "keys esc cancel tab"] },
  { name: "claude--v2283-ask-two-line-question.txt", hash: "7bf090e9", skeleton: ["text", "option", "option", "option", "option", "rule", "option", "keys enter select esc cancel"] },
  { name: "claude--trust-prompt.txt", hash: "deca5bfe", skeleton: ["text", "cursor", "rule", "text", "option", "option no exit", "keys enter confirm esc cancel"] },
  { name: "codex--approval-exec.txt", hash: "854a58f3", skeleton: ["text", "cursor", "option", "option", "option", "keys enter confirm esc cancel"] },
  { name: "codex--resume-picker.txt", hash: "55f9a4db", skeleton: ["text", "cursor", "rule", "keys enter esc exit exit tab"] },
  { name: "codex--trust-prompt.txt", hash: "fb6997ea", skeleton: ["cursor", "cursor", "option yes continue", "option"] },
  { name: "agy--permission-bash.txt", hash: "a47c307e", skeleton: ["text", "rule", "text", "option yes", "option", "option", "option no"] },
  { name: "agy--plan-approval.txt", hash: "13062478", skeleton: ["rule", "cursor", "rule", "text", "option", "option", "option cancel", "option", "keys enter select esc skip esc cancel"] },
];

describe("the outline is pinned", () => {
  it("names its version, the tail and the row cap in its first hashed line", () => {
    expect(OUTLINE_FORMAT).toBe("outline/2 tail=12 row=160");
  });

  for (const { name, skeleton, hash } of GOLDEN) {
    it(`gives ${name} its golden skeleton and hash`, () => {
      const rows = rowsOf(name);
      expect(dialogSkeleton(rows)).toEqual(skeleton);
      expect(dialogOutlineHash(rows)).toBe(hash);
    });
  }
});

/** A text wrapped at white space to a width, the way an agent wraps its footer in a narrow pane. */
function wrap(text: string, width: number): string[] {
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(" ")) {
    if (line !== "" && Array.from(`${line} ${word}`).length > width) {
      lines.push(line);
      line = word;
      continue;
    }
    line = line === "" ? word : `${line} ${word}`;
  }
  lines.push(line);
  return lines;
}

/** A dialog's body rows and its key-hint footer row. */
interface Dialog {
  readonly body: string[];
  readonly footer: string;
}

/**
 * A fixture's last body rows and its key-hint footer. The body is cut short so that the wrapped
 * footer's extra rows stay inside the outline's 12-row window and push no body row out of it.
 */
function bodyAndFooter(name: string): Dialog {
  const rows = rowsOf(name).filter((row) => row.trim() !== "");
  return { body: rows.slice(-8, -1), footer: rows.at(-1)!.trim() };
}

describe("a wrapped key-hint footer is one footer", () => {
  it("gives one outline for one dialog's footer at 40, 60 and 120 columns", () => {
    const { body, footer } = bodyAndFooter("claude--wizard-preview-q1.txt");
    expect(wrap(footer, 40).length).toBeGreaterThanOrEqual(3);
    expect(wrap(footer, 60).length).toBe(2);
    expect(wrap(footer, 120).length).toBe(1);
    const outlines = [40, 60, 120].map((width) => dialogOutlineHash([...body, ...wrap(footer, width)]));
    expect(new Set(outlines).size).toBe(1);
    expect(dialogSkeleton([...body, ...wrap(footer, 40)]).at(-1)).toBe("keys enter select tab esc cancel");
  });

  it("gives one outline for a permission footer wrapped at 20, 40 and 120 columns", () => {
    const { body, footer } = bodyAndFooter("claude--permission-bash.txt");
    expect(wrap(footer, 20).length).toBe(3);
    const outlines = [20, 40, 120].map((width) => dialogOutlineHash([...body, ...wrap(footer, width)]));
    expect(new Set(outlines).size).toBe(1);
  });

  it("folds a lone key below an option into the option, as in its wide label", () => {
    expect(dialogOutlineHash(rowsOf("codex--v0156-approval-exec-wrapped-50.txt"))).toBe(dialogOutlineHash(rowsOf("codex--v0156-approval-exec-wrapped.txt")));
  });
});

describe("a key-hint row is mostly keys", () => {
  it("reads a sentence with key words as text", () => {
    expect(outlineRow("press enter or esc when the build of the service finishes").cls).toBe("text");
    expect(outlineRow("Tip: Press Ctrl+R to search your prompt history and reuse a past message").cls).toBe("text");
    expect(outlineRow("Read 1 file (ctrl+o to expand)").cls).toBe("text");
    expect(outlineRow("press enter to continue").cls).toBe("text");
  });

  it("still reads the key-hint rows agents draw", () => {
    expect(outlineRow("Enter to select · ↑/↓ to navigate · Esc to cancel")).toEqual({ cls: "keys", words: ["enter", "select", "esc", "cancel"] });
    expect(outlineRow("↑↓ navigate enter select escape/ctrl+c cancel")).toEqual({ cls: "keys", words: ["enter", "select", "cancel"] });
    expect(outlineRow("Press enter to confirm or esc to cancel")).toEqual({ cls: "keys", words: ["enter", "confirm", "esc", "cancel"] });
  });
});

/** mulberry32: a small seeded generator, so the fuzz case is the same on every run. */
function generator(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** One generated row, and its label when it is an option or a checkbox. */
interface FuzzRow {
  readonly text: string;
  readonly label: string[] | null;
}

/** Free words, paths and identifiers, many of them built around listed words. */
const UNLISTED = [
  "the", "tests", "deploy", "payroll", "notes", "nobody", "escape", "exiting", "trusted", "cancelled",
  "exit-codes.md", "no_tab_space", "/home/x/back/", "skip.ts", "yes/no", "ctrl+e", "continued", "allow-list",
  "src/confirm.ts", "approve_all", "v2.3.1", "42", "sk-or-v1-your-key-here", "jane.doe@example.org", "Zürich", "don't",
];

describe("fuzz: free text never reaches the skeleton", () => {
  const random = generator(0xc011e);
  const pick = <T>(list: readonly T[]): T => list[Math.floor(random() * list.length)]!;
  /** A label of 1 to 6 tokens, listed or not. */
  const label = (): string[] => Array.from({ length: 1 + Math.floor(random() * 6) }, () => (random() < 0.5 ? pick(OUTLINE_WORDS) : pick(UNLISTED)));
  const casing = (token: string): string => (random() < 0.3 ? token.toUpperCase() : random() < 0.5 ? `${token[0]!.toUpperCase()}${token.slice(1)}` : token);
  const punct = (token: string): string => `${random() < 0.2 ? "(" : ""}${casing(token)}${pick(["", "", ",", ".", ":", ")"])}`;
  const row = (): FuzzRow => {
    const words = label();
    const prose = words.map(punct).join(" ");
    switch (Math.floor(random() * 7)) {
      case 0:
        return { text: `${pick(["", " ❯ ", "  ", "› "])}${1 + Math.floor(random() * 12)}. ${prose}`, label: words };
      case 1:
        return { text: `${pick(["[ ] ", "[x] ", "☐ ", "◉ "])}${prose}`, label: words };
      case 2:
        return { text: `${pick(["esc", "⏎", "↑/↓", "ctrl+g", "Enter"])} ${pick(["to", "·"])} ${prose} · ${pick(["Esc to cancel", "tab to amend"])}`, label: null };
      case 3:
        return { text: "────────────────────", label: null };
      case 4:
        return { text: `❯ ${prose}`, label: null };
      default:
        return { text: `${pick(["", "● ", "  ⎿ "])}${prose}`, label: null };
    }
  };

  it("keeps only class words and listed words, and no word of a label that is not all listed", () => {
    let unlistedLabels = 0;
    for (let round = 0; round < 400; round += 1) {
      const rows = Array.from({ length: 1 + Math.floor(random() * 14) }, row);
      for (const token of dialogSkeleton(rows.map((r) => r.text)).flatMap((line) => line.split(" "))) expect(TOKENS.has(token)).toBe(true);
      for (const { text, label: words } of rows) {
        if (words === null || words.every((word) => WORDS.has(word))) continue;
        unlistedLabels += 1;
        expect(outlineRow(text).words).toEqual([]);
      }
    }
    expect(unlistedLabels).toBeGreaterThan(100);
  });

  it("never turns a path or an identifier into a listed word", () => {
    for (const token of UNLISTED) {
      expect(outlineWords(token)).toEqual([]);
      expect(labelWords(`Yes ${token}`)).toEqual([]);
    }
    expect(labelWords("Yes, allow always")).toEqual(["yes", "allow", "always"]);
    expect(labelWords("No — exit")).toEqual(["no", "exit"]);
  });
});
