import { describe, expect, test } from "bun:test";
import { snowless } from "./protocol.ts";
import { rig, useScratchDir } from "./protocol.rig.ts";

useScratchDir();

describe("Claude Code's falling snow above the box (2.1.354)", () => {
  test("a command goes on the first tap while the flakes move between reads", async () => {
    const { pane, send } = rig();
    let reads = 0;
    // Still rows between the snow and the box, so the flakes fall above the band that may always change.
    const under = Array.from({ length: 12 }, (_, i) => ` a still row ${"abcdefghijkl"[i]!}`);
    // No two reads show the same flakes: a frame that came back would match by luck.
    pane.beforeRead = () => {
      const sent = pane.transcript.filter((row) => row.startsWith("> "));
      const gap = " ".repeat(++reads);
      pane.transcript = [` ▐▛███▛█   Claude Code v2.1.354${gap}⠄ ✻`, `${gap}⠈⢀  *   /snow to turn off`, ...under, ...sent];
    };
    const answer = await send("/model", { mode: "command" });
    expect(answer.receipt?.outcome).toBe("sent");
    expect(pane.transcript.at(-1)).toBe("> /model");
  });

  test("two frames of the snow read as the same rows", () => {
    expect(snowless(" ▐▛███▛█   Claude Code v2.1.354     ⠄ ⠄   ✻")).toBe(" ▐▛███▛█   Claude Code v2.1.354");
    expect(snowless("   ⠈⢀ ⠠      *            /snow to turn off")).toBe("");
  });

  test("the text of a row stays, and so does a mark that is part of a word", () => {
    expect(snowless("  a*b  glob/*.ts ⠋ Working")).toBe("  a*b  glob/*.ts ⠋ Working");
    expect(snowless("* Delete 3 files?")).toBe("  Delete 3 files?");
  });
});
