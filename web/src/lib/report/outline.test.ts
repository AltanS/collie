import { describe, expect, it } from "vitest";

import { readFileSync } from "node:fs";
import { join } from "node:path";

import { parseAnsi } from "../ansi";
import { lineText, splitLines } from "../blocks";
import { unreadDialogSignature } from "../harness/unread-dialog-model";
import { SCREEN_HASH } from "./screen";
import { dialogOutlineHash, dialogSkeleton, OUTLINE_CLASSES, OUTLINE_TAIL_ROWS, OUTLINE_WORDS, outlineRow, outlineWords, unreadDialogOutline } from "./outline";

// The outline hash of a dialog trouble signal (ping v4): a skeleton of row classes and listed interface
// words, never a row's text, hashed like the screen hash.

const FIXTURES = join(import.meta.dirname, "../../fixtures/panes");

/** A capture's rows as plain text, the way the unread-dialog card's signature holds them. */
function rowsOf(name: string): string[] {
  return splitLines(parseAnsi(readFileSync(join(FIXTURES, name), "utf8"))).map(lineText);
}

const TOKENS: ReadonlySet<string> = new Set<string>([...OUTLINE_CLASSES, ...OUTLINE_WORDS]);

/** Every space-separated token of a skeleton, which must all be class words or listed words. */
const tokensOf = (skeleton: readonly string[]): string[] => skeleton.flatMap((line) => line.split(" "));

/** Rows full of what a person or an agent writes: paths, an email, a sentence, a secret, digits. */
const PERSONAL = [
  "❯ please fix /home/someone/projects/acme-secret/src/main.ts and mail jane.doe@example.org",
  "  ⎿  $ rm -rf ~/Documents/tax-2026/receipts && echo sk-or-v1-your-key-here",
  "● The deploy to prod-db-7 failed at 03:14 because the token expired; I will retry.",
  "Do you want to proceed with Zürich_Bank_Statement_Q3.pdf?",
  "│ Which branch: feature/payroll-export-for-acme or hotfix/1234?",
  "❯ 1. Yes, delete /srv/backups/customer-list.csv",
  "  2. [x] Keep the photos of Anna's birthday",
  "  3. No, and tell Codex what to do differently: use password hunter2 (esc)",
  "  ↑/↓ Navigate · Enter to send mail to bob@corp.example · Esc to cancel · ctrl+e to explain",
  "────────────────────────────────────────────────────────────",
];

describe("the skeleton keeps no free text", () => {
  it("holds only class words and listed words for rows full of personal text", () => {
    const skeleton = dialogSkeleton(PERSONAL);
    expect(skeleton.length).toBeGreaterThan(0);
    for (const token of tokensOf(skeleton)) expect(TOKENS.has(token)).toBe(true);
  });

  it("holds no character run of any word that is not on the list", () => {
    const text = dialogSkeleton(PERSONAL).join("\n");
    const unlisted = PERSONAL.join(" ")
      .toLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .filter((word) => word.length >= 3 && !TOKENS.has(word));
    expect(unlisted.length).toBeGreaterThan(20);
    for (const word of unlisted) expect(text).not.toMatch(new RegExp(`(?<![a-z])${word}(?![a-z])`, "u"));
    // No digit, no path or address sign, no glyph: lower-case letters, spaces and line breaks only.
    expect(text).toMatch(/^[a-z \n]+$/u);
  });

  it("keeps listed words only on option, checkbox and key-hint rows, never on a prompt or a sentence", () => {
    expect(outlineRow("❯ yes cancel that and exit")).toEqual({ cls: "cursor", words: [] });
    expect(outlineRow("Do you want to allow this? yes or no, always")).toEqual({ cls: "text", words: [] });
    expect(outlineRow(" ❯ 1. Yes, and always allow access to /tmp/x")).toEqual({ cls: "option", words: [] });
    expect(outlineRow(" ❯ 1. Yes, allow always")).toEqual({ cls: "option", words: ["yes", "allow", "always"] });
    expect(outlineRow("Esc to cancel · Tab to amend · ctrl+e to explain")).toEqual({ cls: "keys", words: ["esc", "cancel", "tab"] });
  });

  it("keeps whole listed words only, in order, lower case, repeats included", () => {
    expect(outlineWords("YES, notes, nobody, no, Escape esc; ctrl+c ctrl+o no")).toEqual(["yes", "no", "esc", "no"]);
    // A token is cut at white space only: a path or an identifier is one token and never a listed word.
    expect(outlineWords("exit-codes.md no_tab_space /home/x/back/ skip.ts yes/no ctrl+enter")).toEqual([]);
    expect(outlineWords("2. Yes, and don’t ask again for: mkfifo fixture-fifo *")).toEqual(["yes"]);
  });

  it("never keeps the digits of a numbered option, only its class", () => {
    expect(outlineRow("  12. Confirm")).toEqual({ cls: "option", words: ["confirm"] });
    expect(outlineRow("  1. Skip the tests")).toEqual({ cls: "option", words: [] });
    expect(dialogSkeleton(["  1. Yes", "  2. No"])).toEqual(["option yes", "option no"]);
  });

  it("names each class from the closed set", () => {
    expect(outlineRow("   ").cls).toBe("blank");
    expect(outlineRow("╭──────────────╮").cls).toBe("rule");
    expect(outlineRow("│              │").cls).toBe("rule");
    expect(outlineRow("─── 1 / 2 · 100% ────────────────").cls).toBe("rule");
    expect(outlineRow("› 2d ago      Reply with OK").cls).toBe("cursor");
    expect(outlineRow("❯ 1. [ ] Cheese").cls).toBe("check");
    expect(outlineRow("☐ Fruit").cls).toBe("check");
    expect(outlineRow("Press enter to confirm or esc to cancel").cls).toBe("keys");
    expect(outlineRow("Enter your name").cls).toBe("text");
    expect(OUTLINE_CLASSES).toEqual(["blank", "rule", "option", "check", "cursor", "keys", "text"]);
  });
});

describe("the same dialog, the same outline", () => {
  it("is the same with different free text in the question, the options and the transcript", () => {
    const one = ["● Ran the tests", "────────", " Bash command", "   rm -rf build", " Do you want to proceed?", " ❯ 1. Yes", "   2. Yes, and don't ask again for: rm -rf *", "   3. No", " Esc to cancel · Tab to amend"];
    const two = ["● Wrote /home/x/notes.md with the plan for Q3", "────────────────────────", " Bash command", "   curl https://example.org/a/very/long/path?q=1", "   Fetch the page and save it", " Do you want to proceed?", "   1. Yes", " ❯ 2. Yes, and don't ask again for: curl *", "   3. No", " Esc to cancel · Tab to amend"];
    expect(dialogOutlineHash(two)).toBe(dialogOutlineHash(one));
  });

  it("is the same for one Claude ask at width 50 and another at full width", () => {
    expect(dialogOutlineHash(rowsOf("claude--v2283-ask-long-question--w50.txt"))).toBe(dialogOutlineHash(rowsOf("claude--v2283-ask-two-line-question.txt")));
  });

  it("is the same for one Claude menu at widths 80 and 120, its key-hint footer wrapped or not", () => {
    expect(dialogOutlineHash(rowsOf("claude--menu-effort-slider--w80.txt"))).toBe(dialogOutlineHash(rowsOf("claude--menu-effort-slider--w120.txt")));
    expect(dialogSkeleton(["  ↑/↓ move · enter confirm", "  esc cancel"])).toEqual(["keys enter confirm esc cancel"]);
  });

  it("is the same when the cursor moves in a picker", () => {
    expect(dialogOutlineHash(rowsOf("codex--resume-picker-moved.txt"))).toBe(dialogOutlineHash(rowsOf("codex--resume-picker.txt")));
  });

  it("is taken over the signature's rows: the card and the fixture lookup agree", () => {
    for (const name of ["claude--permission-bash.txt", "codex--resume-picker.txt", "agy--permission-bash.txt"]) {
      const rows = rowsOf(name);
      expect(unreadDialogOutline({ signature: unreadDialogSignature(rows) })).toBe(dialogOutlineHash(rows));
    }
    expect(OUTLINE_TAIL_ROWS).toBe(12);
  });
});

describe("different dialogs, different outlines", () => {
  it("tells a Claude permission, a Claude ask, a Claude trust prompt, a Codex picker and a Codex approval apart", () => {
    const names = ["claude--permission-bash.txt", "claude--v2283-ask-two-line-question.txt", "claude--trust-prompt.txt", "codex--resume-picker.txt", "codex--approval-exec.txt", "agy--permission-bash.txt"];
    const outlines = names.map((name) => dialogOutlineHash(rowsOf(name)));
    for (const outline of outlines) expect(outline).toMatch(SCREEN_HASH);
    expect(new Set(outlines).size).toBe(names.length);
  });

  it("pins the skeletons the hashes stand for", () => {
    expect(dialogSkeleton(rowsOf("claude--permission-bash.txt"))).toEqual(["text", "rule", "text", "option yes", "option", "option no", "keys esc cancel tab"]);
    expect(dialogSkeleton(rowsOf("codex--resume-picker.txt"))).toEqual(["text", "cursor", "rule", "keys enter esc exit exit tab"]);
  });

  it("gives no outline for no rows", () => {
    expect(dialogOutlineHash([])).toBeNull();
    expect(dialogOutlineHash(["", "   "])).toBeNull();
    expect(unreadDialogOutline({ signature: "" })).toBeNull();
  });
});
