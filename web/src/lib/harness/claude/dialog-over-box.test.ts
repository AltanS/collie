import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { parseAnsi } from "../../ansi";
import { splitLines, type StyledLine } from "../../blocks";
import { buildBlocks } from "../index";
import { claudeAdapter, claudeBuildBlocks } from "./index";

// A select dialog Claude Code draws ABOVE its input box while the box stays on screen: the
// "Teach auto mode about your environment?" prompt of Claude Code 2.1.348, in auto mode. The keys go
// to the dialog, not to the box (lab, 2.1.348: a typed letter does not reach the box, Down moves the
// pointer, Esc answers "Not now").

const PANES_DIR = join(import.meta.dirname, "..", "..", "..", "fixtures", "panes");
const raw = (name: string): string => readFileSync(join(PANES_DIR, name), "utf8");
const lines = (text: string): StyledLine[] => splitLines(parseAnsi(text));
const menusOf = (text: string) => claudeBuildBlocks(lines(text)).filter((b) => b.kind === "menu");
const ready = (text: string): boolean => claudeAdapter.composerReady!(lines(text));

/** The dialog over the box at 57 columns, the mode row alone under the box. */
const PLAIN = raw("claude--v2348-dialog-over-box--w57.txt");
/** The same at 119 columns, under a four-row statusline and the mode row: five rows under the box. */
const STATUSLINE = raw("claude--v2348-dialog-over-box-statusline--w119.txt");

/** The screen with one row replaced, found by a phrase it holds. */
function withRow(text: string, phrase: string, row: (old: string) => string): string {
  const rows = text.split("\n");
  const at = rows.findIndex((r) => r.includes(phrase));
  if (at === -1) throw new Error("no row holds " + phrase);
  rows[at] = row(rows[at]!);
  return rows.join("\n");
}

describe("a select dialog drawn over Claude's input box", () => {
  it("lifts as a menu of the keys its footer prints, with a statusline under the box", () => {
    const menus = menusOf(STATUSLINE);
    expect(menus).toHaveLength(1);
    const menu = menus[0]!;
    if (menu.kind !== "menu") throw new Error("not a menu");
    expect(menu.menu.title).toBe("Teach auto mode about your environment?");
    expect(menu.menu.actions).toEqual([
      { label: "Confirm", keys: ["Enter"] },
      { label: "Cancel", keys: ["Escape"], cancel: true },
    ]);
    expect(menu.menu.nav).toEqual({ upDown: true });
  });

  it("lifts the plain capture at 57 columns, the reference for the cases below", () => {
    expect(menusOf(PLAIN)).toHaveLength(1);
  });

  it("binds a tap from the dialog's top edge down through the box's bottom edge, the statusline left out", () => {
    const menu = menusOf(STATUSLINE)[0];
    if (menu?.kind !== "menu") throw new Error("no menu");
    const rows = menu.menu.signature.split("\n");
    expect(rows[0]).toBe("─".repeat(119));
    expect(rows.at(-3)).toBe("─".repeat(119));
    expect(rows.at(-2)!.trimEnd()).toBe("❯");
    expect(rows.at(-1)).toBe("─".repeat(119));
    expect(menu.menu.signature).not.toContain("status line row four");
  });
});

describe("the composer while a dialog is over the box", () => {
  it("is not ready: the keys go to the dialog, so a typed reply would answer it", () => {
    expect(ready(STATUSLINE)).toBe(false);
    expect(ready(PLAIN)).toBe(false);
  });

  it("is not ready with six rows under the box either, where no card lifts", () => {
    const taller = STATUSLINE.replace("status line row four", "status line row four\n  status line row five");
    expect(taller).not.toBe(STATUSLINE);
    expect(menusOf(taller)).toHaveLength(0);
    expect(ready(taller)).toBe(false);
  });

  it("is not ready under a dialog of the same shape with another title, where no card lifts (ADR 0151 rule 1)", () => {
    const other = PLAIN.replace("Teach auto mode about your environment?", "Pick something else entirely?");
    expect(other).not.toBe(PLAIN);
    expect(menusOf(other)).toHaveLength(0);
    expect(ready(other)).toBe(false);
  });
});

describe("what lifts no card over the box", () => {
  it("a footer with a blank row between it and the box", () => {
    const rows = PLAIN.split("\n");
    rows.splice(rows.findIndex((r) => r.includes("enter to confirm")) + 1, 0, "");
    expect(menusOf(rows.join("\n"))).toHaveLength(0);
  });

  it("a region whose top edge is indented, as a rule in the transcript is", () => {
    const rows = PLAIN.split("\n");
    rows[rows.findIndex((r) => r.includes("Teach auto mode about your environment?")) - 1] = "  " + "─".repeat(55);
    expect(menusOf(rows.join("\n"))).toHaveLength(0);
  });

  it("a region whose top edge is narrower than the box", () => {
    const rows = PLAIN.split("\n");
    rows[rows.findIndex((r) => r.includes("Teach auto mode about your environment?")) - 1] = "─".repeat(40);
    expect(menusOf(rows.join("\n"))).toHaveLength(0);
  });

  it("a region with no pointed numbered option", () => {
    expect(menusOf(withRow(PLAIN, "Yes", (row) => row.replace("❯", " ")))).toHaveLength(0);
  });

  it("a footer that names no Esc, so the dialog would have no way out", () => {
    expect(PLAIN).toContain("esc to cancel");
    expect(menusOf(PLAIN.replace("esc to cancel", "tab to amend"))).toHaveLength(0);
  });

  it("a footer that names no Enter, so a tap could not answer the dialog", () => {
    expect(PLAIN).toContain("enter to confirm");
    expect(menusOf(PLAIN.replace("enter to confirm", "s to skip"))).toHaveLength(0);
  });

  it("six rows or more under the box, where the bridge could not bind a tap", () => {
    const more = STATUSLINE.replace(/\n*$/, "") + "\n● Wrote the file\n  ⎿  done\n";
    expect(menusOf(more)).toHaveLength(0);
  });
});

describe("a dialog over the box with too many rows under the box for a card", () => {
  // Claude Code 2.1.351 with a five-row statusline and the mode row: six rows under the box, past the bridge's
  // window, so no card lifts. The dialog still holds the keys, so the phone offers its way out instead of nothing.
  const SIX_UNDER = raw("claude--v2351-dialog-over-box-six-rows-under--w94.txt");

  it("lifts no card, keeps the composer off, and gets the unread-dialog card with Esc", () => {
    expect(menusOf(SIX_UNDER)).toHaveLength(0);
    expect(ready(SIX_UNDER)).toBe(false);
    expect(claudeAdapter.modalOnScreen!(lines(SIX_UNDER))).toBe(true);
    const card = buildBlocks(lines(SIX_UNDER), { agent: "claude" }).find((b) => b.kind === "unread-dialog");
    expect(card?.kind === "unread-dialog" ? card.cancel?.key : undefined).toBe("Escape");
  });
});
