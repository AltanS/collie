import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";

import { parseAnsi } from "../web/src/lib/ansi.ts";
import { splitLines } from "../web/src/lib/blocks.ts";
import { claudeBuildBlocks } from "../web/src/lib/harness/claude/index.ts";
import { verifyPromptBinding } from "./prompt-binding.ts";

// A select dialog Claude Code 2.1.348 draws over its live input box (web/src/lib/harness/claude/
// dialog-over-box.ts). The phone binds a tap to the dialog and the box under it; the statusline under
// the box is not in the region, so the bridge's tail window has to reach past it.

const PANES_DIR = join(import.meta.dir, "..", "web", "src", "fixtures", "panes");
const read = (name: string): string => readFileSync(join(PANES_DIR, name), "utf8");

function regionOf(screen: string): string {
  const menu = claudeBuildBlocks(splitLines(parseAnsi(screen))).find((b) => b.kind === "menu");
  if (menu?.kind !== "menu") throw new Error("no menu on the screen");
  return menu.menu.signature;
}

describe("a tap on the dialog over Claude's input box", () => {
  const open = read("claude--v2348-dialog-over-box-statusline--w119.txt");
  const moved = read("claude--v2348-dialog-over-box-statusline-moved--w119.txt");

  test("binds on the screen it was drawn from, four statusline rows under the box", () => {
    expect(verifyPromptBinding(open, regionOf(open))).toEqual({ ok: true });
  });

  test("is refused once the pointer has moved", () => {
    expect(verifyPromptBinding(moved, regionOf(open))).toEqual({ ok: false, reason: "not_found" });
  });

  test("is refused once output runs on under the box", () => {
    const more = open.replace(/\n*$/, "") + "\n" + ["one", "two", "three"].join("\n") + "\n";
    expect(verifyPromptBinding(more, regionOf(open))).toEqual({ ok: false, reason: "not_in_tail" });
  });
});
