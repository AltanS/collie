import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { parseAnsi } from "../../ansi";
import { splitLines, type StyledLine } from "../../blocks";
import { requireProfile } from "../../surface/profile";
import { readScreen } from "../../../test/surface-corpus";
import { blockOwnsKeyboard } from "../dialog-contract";
import { claudeAdapter, claudeBuildBlocks } from "./index";

// The two survey questions on a narrow pane, as phones met them on 2026-12-22 and 12-23: every send was
// refused `unconfirmed` with `modal: "unreadable"`. At 69 columns Claude Code 2.1.353 wraps the transcript
// question's head; at 54 columns 2.1.332 cuts the row under the rating survey's keys to
// `new task? /clear to… · ✔ Update installed · resta…`. Both lift as their card over a live box.

const PANES = join(import.meta.dirname, "..", "..", "..", "fixtures", "panes");
const lines = (name: string): StyledLine[] => splitLines(parseAnsi(readFileSync(join(PANES, name), "utf8")));

const CASES = [
  {
    name: "claude--v2353-transcript-survey-wrapped-head--w69.txt",
    title: "Can Anthropic look at your session transcript to help us improve Claude Code? Learn more: https://code.claude.com/docs/en/data-usage#session-quality-surveys",
    actions: [
      { label: "Yes", keys: ["y"] },
      { label: "No", keys: ["n"] },
      { label: "Don't ask again", keys: ["d"] },
    ],
  },
  {
    name: "claude--v2332-survey-cut-gap-row--w54.txt",
    title: "How is Claude doing this session? (optional)",
    actions: [
      { label: "Bad", keys: ["1"] },
      { label: "Fine", keys: ["2"] },
      { label: "Good", keys: ["3"] },
      { label: "Dismiss", keys: ["0"] },
    ],
  },
];

describe("a survey question on a narrow pane", () => {
  for (const { name, title, actions } of CASES) {
    it(`lifts ${name} as its card over a live box`, () => {
      const blocks = claudeBuildBlocks(lines(name));
      const card = blocks.find((b) => b.kind === "menu");
      if (card?.kind !== "menu") throw new Error("no menu");
      expect(card.menu.title).toBe(title);
      expect(card.menu.actions).toEqual(actions);
      expect(card.menu.liveBox).toEqual({ draft: false });
      expect(claudeAdapter.composerReady?.(lines(name))).toBe(true);
      expect(blocks.some(blockOwnsKeyboard)).toBe(false);
    });

    it(`reads ${name} as no modal over an empty box`, () => {
      expect(readScreen(lines(name), "claude", requireProfile("claude").idle).surface).toMatchObject({ modal: "none", composer: "empty" });
    });
  }
});
