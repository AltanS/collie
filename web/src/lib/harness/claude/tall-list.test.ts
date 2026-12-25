// The `/changelog` version picker of Claude Code 2.1.357 fills its pane (2026-12-23). On a pane of 71 rows its
// `\u2594` edge stands 68 rows over the footer. The rows below are rebuilt in the shape of that capture.

import { describe, expect, it } from "vitest";

import { parseAnsi } from "../../ansi";
import { splitLines, type StyledLine } from "../../blocks";
import { detectMenu } from "./menu";

const WIDTH = 100;
const EDGE = "\u2594".repeat(WIDTH);
const lines = (rows: readonly string[]): StyledLine[] => splitLines(parseAnsi(rows.join("\n")));

/** The picker with `count` versions, the pointer on the second. */
function picker(count: number, top: readonly string[] = [EDGE]): string[] {
  const versions = Array.from({ length: count }, (_, i) => `  ${i === 1 ? "\u276f" : " "} 2.1.${String(357 - i)}   ${String(i + 1)} fixes`);
  return ["\u25cf Done.", "", ...top, "  Changelog", "", "  \u2315 type to search", "", ...versions, "    \u2193 408 more", "", "  \u2191/\u2193 to navigate \u00b7 enter to view \u00b7 esc to close"];
}

describe("a Claude Code list as tall as its pane", () => {
  it.each([10, 59, 90])("the picker with %i versions names its keys", (count) => {
    const model = detectMenu(lines(picker(count)));
    expect(model?.title).toBe("Changelog");
    expect(model?.nav.upDown).toBe(true);
    expect(model?.actions).toEqual([
      { label: "View", keys: ["Enter"] },
      { label: "Close", keys: ["Escape"], cancel: true },
    ]);
  });

  it("one version open over a tall empty screen has its way back", () => {
    const rows = [EDGE, "  Changelog", "", "  2.1.356", "", "    Fixes", "  \u276f \u25cf Bug fixes", ...Array.from({ length: 64 }, () => ""), "  esc to go back"];
    expect(detectMenu(lines(rows))?.actions).toEqual([{ label: "Go back", keys: ["Escape"], cancel: true }]);
  });

  it("with no edge, or an edge narrower than a row under it, a tall list is still no menu", () => {
    expect(detectMenu(lines(picker(90, [])))).toBeNull();
    expect(detectMenu(lines(picker(90, ["\u2594".repeat(12)])))).toBeNull();
  });

  it("a box border far over the footer ends the search: an edge above it opens something else", () => {
    const rows = picker(70, []);
    expect(detectMenu(lines([EDGE, "  Old dialog", "\u2500".repeat(WIDTH), ...rows]))).toBeNull();
  });
});
