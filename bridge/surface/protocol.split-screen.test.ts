// A split screen (ADR 0199 point 4, PR 760): pi 1.5 with the pi-sidebar-tui panel at its right draws a
// separator in one column on every row. Collie read the panel's text into every row and found no input
// box, so every send there took the manual Send or was refused. The Send Protocol now reads the rows
// cut at the separator, as every reader does; the mirror a person sees keeps the panel.

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { rig, still, useScratchDir } from "./protocol.rig.ts";

useScratchDir();

const SIDEBAR = readFileSync(join(import.meta.dir, "..", "..", "web", "src", "fixtures", "split", "pi--v15-sidebar-split.txt"), "utf8");
const BUDDY = readFileSync(join(import.meta.dir, "..", "..", "web", "src", "fixtures", "split", "claude--v21358-buddy-beside-box.txt"), "utf8");

describe("a split screen", () => {
  test("the pi sidebar capture reads its input box: the read is no `no-match`", async () => {
    const pane = still(SIDEBAR);
    const { protocol } = rig({ pane, harness: "pi", version: null });
    const prepared = await protocol.handle({ id: "split-prepare-1", text: "", mode: "prepare" }, { session: "main", paneId: "%1", harness: "pi" });
    expect(prepared.surface?.reason).not.toBe("no-match");
    expect(prepared.surface?.composer).not.toBe("unknown");
    expect(pane.calls).toEqual([]);
  });
});

// Issue 1001: Claude Code's buddy (`/buddy`) stands right of the input box, on its rows.
describe("art beside the box", () => {
  test("the Claude buddy capture reads its input box: the read is no `no-match`", async () => {
    const pane = still(BUDDY);
    const { protocol } = rig({ pane, harness: "claude", version: "2.1.358" });
    const prepared = await protocol.handle({ id: "buddy-prepare-1", text: "", mode: "prepare" }, { session: "main", paneId: "%1", harness: "claude" });
    expect(prepared.surface?.reason).not.toBe("no-match");
    expect(prepared.surface?.composer).not.toBe("unknown");
    expect(pane.calls).toEqual([]);
  });
});
