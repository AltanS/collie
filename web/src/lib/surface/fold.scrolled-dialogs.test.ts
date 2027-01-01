import { describe, expect, it } from "vitest";

import { fixtureRows, loadLabels } from "../../test/surface-corpus";
import { parseAnsi } from "../ansi";
import { splitLines, type StyledLine } from "../blocks";
import { inputFrameOf, surfaceOfScreen } from "./fold";
import { findInputFrame, pastPrompt, rowText } from "./frame";
import { requireProfile } from "./profile";

// THE RULE A SCROLLED BOX MAY NEVER BREAK: what stood on the screen before the typing frees no screen that a dialog
// came up on since. A box past its prompt row is known by its edges alone, which a transcript can hold too, so every
// Claude Code dialog in the corpus is put over such a box, under it and between its edges, below a wrapped prompt's
// echo and with drafts of several lengths.

const IDLE = requireProfile("claude").idle;
const styled = (lines: readonly string[]): StyledLine[] => splitLines(parseAnsi(lines.join("\n")));
const ECHO = styled(["❯ I am working on the release notes for the new", "  desktop app. Please just say ready now."]);
const ANSWER = styled(["", "● Ready.", ""]);
const EDGE = styled([`─── ↑ 5 more ${"─".repeat(47)}`]);
const BOTTOM = styled(["─".repeat(60)]);
const PLAIN = styled(["  and the last words of the draft"]);
// Four rows: a gap that long ends the run of rows a dialog is looked for in.
const DRAFTS = [PLAIN, styled(["  1. Update the docs", "  2. Run the tests"]), styled(["  the first words in view,", "  more of the same draft,", "  1. Update the docs", "  2. Run the tests"])];
const FOOTS = [styled(["  ⏵⏵ bypass permissions on (shift+tab to cycle)"]), styled(["  Opus · 12% context", "  ⏵⏵ bypass permissions on (shift+tab to cycle)"])];
/** Right under the echo's rows too: a dialog drawn there looks like more of the echo. */
const ABOVE = [ECHO, [...ECHO, ...ANSWER]];
/** What stood over the box on the free screen the typing began on, with rows that have scrolled away since. */
const STOOD = ["● An earlier answer.", "", ...[...ECHO, ...ANSWER].map((row) => rowText(row).trimEnd())];

const read = (rows: StyledLine[], stood?: readonly string[]) => surfaceOfScreen({ seq: 0, source: "screen", at: 0, revision: 1, rows, ask: null }, IDLE, stood);
const free = (rows: StyledLine[], stood?: readonly string[]): boolean => inputFrameOf(rows, IDLE, stood) !== null && read(rows, stood).surface.modal === "none";
const scrolledBox = (rows: StyledLine[]): boolean => {
  const found = findInputFrame(rows, IDLE);
  return found !== null && pastPrompt(found);
};

const blank = (row: StyledLine): boolean => rowText(row).trim() === "";
/** The dialog's own rows: the capture's last rows, from three starts down, since a dialog may be cut at its top. */
function cuts(rows: StyledLine[]): StyledLine[][] {
  let end = rows.length;
  while (end > 0 && blank(rows[end - 1]!)) end--;
  return [4, 7, 14].filter((n) => n <= end).map((n) => rows.slice(end - n, end));
}

const dialogs = Object.entries(loadLabels().fixtures)
  .filter(([name, label]) => name.startsWith("claude") && label.state === "dialog")
  .flatMap(([name]) => cuts(fixtureRows(name)).map((rows) => ({ name: `${name} ${String(rows.length)}`, rows })))
  .filter(({ rows }) => read(rows).surface.modal !== "none");

describe("a dialog that came up near a scrolled box since the typing began", () => {
  // The bar is the same dialog alone with a plain draft, read with no memory of an earlier screen.
  it.each([
    ["over the box", (above: StyledLine[], dialog: StyledLine[], draft: StyledLine[], foot: StyledLine[]) => [...above, ...dialog, ...EDGE, ...draft, ...BOTTOM, ...foot]],
    ["under the box", (above: StyledLine[], dialog: StyledLine[], draft: StyledLine[]) => [...above, ...EDGE, ...draft, ...BOTTOM, ...dialog]],
  ] as const)("%s keeps the screen from free", (_place, draw) => {
    const wrong: string[] = [];
    let met = 0;
    // Each dialog takes the next foot, draft and rows above, so the corpus meets every mix of them.
    dialogs.forEach(({ name, rows }, i) => {
      const foot = FOOTS[i % FOOTS.length]!;
      const screen = draw(ABOVE[Math.floor(i / 2) % ABOVE.length]!, rows, DRAFTS[i % DRAFTS.length]!, foot);
      if (!scrolledBox(screen) || free(draw([], rows, PLAIN, foot))) return;
      met++;
      if (free(screen, STOOD)) wrong.push(name);
    });
    expect(wrong).toEqual([]);
    expect(met).toBeGreaterThan(100);
  });

  it("between its edges is a dialog by any sign but bare numbered rows, which the typed text may hold", () => {
    const wrong: string[] = [];
    let met = 0;
    for (const { name, rows } of dialogs) {
      const cues = read(rows).cues?.cues ?? [];
      if (cues.every((cue) => cue.kind === "numbered-list")) continue;
      const screen = [...ECHO, ...ANSWER, ...EDGE, ...rows, ...BOTTOM, ...FOOTS[0]!];
      if (!scrolledBox(screen)) continue;
      met++;
      if (free(screen, STOOD)) wrong.push(name);
    }
    expect(wrong).toEqual([]);
    expect(met).toBeGreaterThan(50);
  });
});

describe("a dialog whose rows also stand in the transcript", () => {
  const LIST = styled(["❯ Allow", "  Deny"]);
  const box = [...EDGE, ...PLAIN, ...BOTTOM, ...FOOTS[0]!];
  const stood = ["❯ Allow", "", "● Which one do you mean?", ""];

  it("is new when it comes up below them, and when it takes their place", () => {
    expect(free([...styled(stood.slice(0, 3)), ...styled([""]), ...LIST, ...styled([""]), ...box], stood)).toBe(false);
    expect(free([...styled(["● Which one do you mean?", ""]), ...LIST, ...styled([""]), ...box], stood)).toBe(false);
    expect(free([...LIST, ...styled([""]), ...box], stood)).toBe(false);
  });
});

describe("a full screen, whose first row does not scroll with the rest (Claude Code 2.1.358, 53 columns)", () => {
  const stood = ["", "✻ Cogitated for 0s · done 10:07", "", "❯ /greet Bob", "", "⏺ Fine.", "", "✻ Worked for 0s · done 10:07", "", "❯ 1. Update the docs", "  2. Run the tests", "", "⏺ Fine.", "", "✻ Crunched for 0s · done 10:07", ""];
  const box = [...EDGE, ...PLAIN, ...BOTTOM, ...FOOTS[0]!];
  const left = ["", ...stood.slice(6)];

  it("holds nothing new after the scroll: a sent message that is a list is no dialog", () => {
    expect(free([...styled(left), ...box])).toBe(false);
    expect(free([...styled(left), ...box], stood)).toBe(true);
    // The row was text before the box grew, and blank after.
    expect(free([...styled(left), ...box], ["  the end of an older message", ...stood.slice(1)])).toBe(true);
  });

  it("holds a dialog that begins on that row, though its next row reads like an old one", () => {
    expect(free([...styled(["❯ Allow", "  Deny", ""]), ...box], ["", "● You may", "  Deny", "", "● Fine.", ""])).toBe(false);
    expect(free([...styled(["❯ Allow", "  Deny", "  Enter to confirm · Esc to cancel", ...left.slice(1)]), ...box], stood)).toBe(false);
  });

  it("holds a new list under the old rows", () => {
    expect(free([...styled([...left, "❯ 1. Update the docs", "  2. Run the tests", ""]), ...box], stood)).toBe(false);
  });
});

describe("a scrolled box with nothing new around it", () => {
  const screens = DRAFTS.flatMap((draft) => FOOTS.map((foot) => ECHO.concat(ANSWER, EDGE, draft, BOTTOM, foot)));

  it("is the box, below the echo that stood there and with a list in the draft", () => {
    for (const screen of screens) expect(free(screen, STOOD)).toBe(true);
  });

  it("is read as before by a caller that knows no earlier screen", () => {
    for (const screen of screens) expect(free(screen)).toBe(false);
  });
});
