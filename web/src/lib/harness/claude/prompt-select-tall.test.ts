// A permission dialog taller than the screen (field report 2026-11-25): its top edge is off the
// screen, and Claude prints an overflow row under the last option (`↑ 20 more lines`). The rows here
// are synthetic, with neutral text, in the shape the report gave: a `│`-guttered command cut at row 0,
// the `╌` rule, a warning, the question, two options, the overflow row and the one-row footer.

import { describe, expect, it } from "vitest";
import { parseAnsi } from "../../ansi";
import { splitLines } from "../../blocks";
import { liftAsk, liftDialog, readerBlocks } from "../../surface/lift";
import { detectPromptSelectRegion } from "./prompt-select";

const COMMAND = Array.from({ length: 12 }, (_, i) => ` │ echo "sample line ${String(i)}"`);
const WARNING = [" │ The shell may read this command differently", " │ than it was parsed."];
const FOOTER = " Esc to cancel · Tab to amend · ctrl+x ctrl+k twice to stop background agents";

/** The cut dialog, with `under` as the rows between the last option and the footer. */
function tall(under: string[]): string {
  return [...COMMAND, "╌".repeat(56), ...WARNING, "", " Do you want to proceed?", " ❯ 1. Yes", "   2. No", ...under, FOOTER].join("\n");
}

const modelOf = (screen: string) => detectPromptSelectRegion(splitLines(parseAnsi(screen)))!.model;

describe("a permission dialog taller than the screen", () => {
  it("the overflow row is not part of the last option's label", () => {
    for (const row of [" ↑ 20 more lines", " ↓ 3 more lines", " ↑ 1 more line", "   ↑20 more lines"]) {
      const model = modelOf(tall([row]));
      expect(model.options.map((o) => o.label), row).toEqual(["Yes", "No"]);
      expect(model.subjectCut).toBe(true);
      // The row stays in the dialog's own text: only the label leaves it out.
      expect(model.signature).toContain(row);
    }
    expect(modelOf(tall([" ↑ 20 more lines", ""])).options.map((o) => o.label)).toEqual(["Yes", "No"]);
  });

  it("a row that only looks similar stays in the label", () => {
    for (const row of [" ↑ more lines", " 20 more lines", " ↑ 20 more files", " see ↑ 20 more lines"]) {
      expect(modelOf(tall([row])).options.at(-1)!.label, row).toBe(`No ${row.trim()}`);
    }
  });

  it("the lifted ask has no region and carries the mark; a dialog with its edge carries none", () => {
    const screen = tall([" ↑ 20 more lines"]);
    const blocks = readerBlocks(splitLines(parseAnsi(screen)), "claude");
    expect(liftDialog(blocks)!.region).toBeNull();
    expect(liftAsk(blocks, 0)).toMatchObject({ kind: "permission", edge: "missing", options: [{ label: "Yes" }, { label: "No" }] });

    const framed = ["─".repeat(56), " Bash command", "", "   echo hello", "   Print a word", "", " Do you want to proceed?", " ❯ 1. Yes", "   2. No", "", FOOTER].join("\n");
    const ask = liftAsk(readerBlocks(splitLines(parseAnsi(framed)), "claude"), 0)!;
    expect(ask.kind).toBe("permission");
    expect("edge" in ask).toBe(false);
  });
});
