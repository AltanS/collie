import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { parseAnsi } from "../../ansi";
import { splitLines, type Block, type StyledLine } from "../../blocks";
import { buildBlocks } from "../index";
import { claudeBuildBlocks } from "./index";

// The screens Claude Code 2.1.351 shows after "Yes" on its auto mode setup offer, read with the
// generic menu (menu.ts): each prints the keys of the row its pointer is on, and the card takes only
// those. Captured in one throwaway Herdr session, 94 columns and 89 rows (panes/README.md).

const PANES_DIR = join(import.meta.dirname, "..", "..", "..", "fixtures", "panes");
const lines = (name: string): StyledLine[] => splitLines(parseAnsi(readFileSync(join(PANES_DIR, name), "utf8")));

function menuOf(name: string) {
  const menus = claudeBuildBlocks(lines(name)).filter((b): b is Extract<Block, { kind: "menu" }> => b.kind === "menu");
  expect(menus).toHaveLength(1);
  return menus[0]!.menu;
}

describe("the auto mode setup form", () => {
  it("toggles the row under the pointer with the Space its footer prints", () => {
    const menu = menuOf("claude--v2351-auto-mode-setup-form--w94.txt");
    expect(menu.title).toBe("Teach auto mode about your environment?");
    expect(menu.actions).toEqual([
      { label: "Toggle", keys: ["Space"] },
      { label: "Cancel", keys: ["Escape"], cancel: true },
    ]);
    expect(menu.nav).toEqual({ upDown: true });
  });

  it("reads as another screen once the row is toggled, so a tap from before is refused", () => {
    const before = menuOf("claude--v2351-auto-mode-setup-form--w94.txt");
    const after = menuOf("claude--v2351-auto-mode-setup-form-toggled--w94.txt");
    expect(after.actions).toEqual(before.actions);
    expect(after.signature).not.toBe(before.signature);
  });
});

describe("the checklist of permissions.allow entries to remove", () => {
  it("toggles the row under the pointer with Space, and skips with Esc", () => {
    const menu = menuOf("claude--v2351-auto-mode-setup-pick--w94.txt");
    expect(menu.title).toBe("Pick which to remove");
    expect(menu.actions).toEqual([
      { label: "Toggle", keys: ["Space"] },
      { label: "Skip", keys: ["Escape"], cancel: true },
    ]);
  });

  it("reads as another screen once a row is ticked", () => {
    expect(menuOf("claude--v2351-auto-mode-setup-pick-toggled--w94.txt").signature).not.toBe(
      menuOf("claude--v2351-auto-mode-setup-pick--w94.txt").signature,
    );
  });
});

describe("the proposal review", () => {
  it("lifts as a menu when the whole proposal is on screen", () => {
    const menu = menuOf("claude--v2351-auto-mode-setup-review--w94.txt");
    expect(menu.title).toBe("Review proposed auto-mode setup");
    expect(menu.actions).toEqual([
      { label: "Confirm", keys: ["Enter"] },
      { label: "Cancel", keys: ["Escape"], cancel: true },
    ]);
  });

  it("offers only the way out when Claude cut the proposal's top off the pane", () => {
    // A short pane: Claude prints "↑ 19 more lines" and the title and the allow carve-outs scroll away. No menu
    // lifts today because the generic menu finds no top for the region, and that is the outcome ADR 0151 rule 7
    // asks for: a Confirm here would save rules the person cannot see. This case pins it, so a reader change that
    // starts lifting this screen goes red here. The unread-dialog card offers Esc.
    const blocks = buildBlocks(lines("claude--v2351-auto-mode-setup-review-cut--w54.txt"), { agent: "claude" });
    expect(blocks.some((b) => b.kind === "menu")).toBe(false);
    const card = blocks.find((b) => b.kind === "unread-dialog");
    expect(card?.kind === "unread-dialog" ? card.cancel?.key : undefined).toBe("Escape");
  });
});
