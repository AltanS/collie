import { describe, expect, it } from "vitest";

import { parseAnsi } from "../../ansi";
import { splitLines } from "../../blocks";
import { withUnreadDialog } from "../index";
import { hasInputBox, inputBoxTail, namesAModalKey } from "./chrome";
import { claudeAdapter } from "./index";

// The footer row of a narrow pane can end in " …": the "…" took the place of the separator after a whole
// hint. The screen has the shape Claude Code 2.1.358 drew at 61 columns while a subagent ran (read
// through Herdr, 2027-01-01), as plain text and with made-up words in the agent row. The other clips
// of the same row are in chrome.test.ts.
describe("a status hint whose separator the clip replaced", () => {
  it("keeps the input box of a working 61-column pane and draws no card", () => {
    const rows = [
      "✻ Misting… (4m 9s · ↓ 8.7k tokens)",
      "",
      "─".repeat(61),
      "❯",
      "─".repeat(61),
      "  ⏵⏵ auto mode on (shift+tab to cycle) · esc to interrupt …",
      "",
      "  ● main",
      "  ◯ general-purpose  Reading the logs …  3m 23s · ↓ 141.0k tokens",
    ];
    const lines = splitLines(parseAnsi(rows.join("\n")));
    expect(hasInputBox(lines)).toBe(true);
    expect(inputBoxTail(lines)).toBe("statusline");
    expect(withUnreadDialog(claudeAdapter, lines, claudeAdapter.buildBlocks(lines)).map((b) => b.kind)).toEqual(["raw"]);
  });

  it.each([
    "⏵⏵ auto mode on · esc to interrupt …",
    "⏵⏵ auto mode on · esc to interrupt …  /rc",
    "⏵⏵ auto mode on · 2 shells · ↓ to manage …",
    "⏵⏵ auto mode on · ↓ to view …",
    "⏵⏵ auto mode on · Enter to view tasks …",
    // Cut inside the hint, right after "to": read as a status hint before, and still.
    "⏵⏵ auto mode on · esc to …",
    "⏵⏵ auto mode on · ↓ to …",
  ])("does not take %j for a modal footer", (row) => {
    expect(namesAModalKey(row)).toBe(false);
  });

  it.each([
    "Enter to select · Esc to cancel …",
    "esc to interrupt …   Esc to cancel",
    // The tasks panel's footer, clipped before "· Esc to close".
    "↑/↓ to select · Enter to view …",
  ])("still takes %j for a modal footer", (row) => {
    expect(namesAModalKey(row)).toBe(true);
  });
});
