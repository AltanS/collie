// Claude Code 2.1.357 lists a command with its other name after it (2026-12-23): a typed `/release-notes` shows
// `/changelog (release-notes)` over the box. Enter there runs the one command both names stand for.

import { describe, expect, it } from "vitest";

import { parseAnsi } from "../ansi";
import { splitLines } from "../blocks";
import { pointsAt } from "./command-list";
import { ownCommandList } from "./cues";
import { findInputFrame, rowText } from "./frame";
import { requireProfile } from "./profile";

const IDLE = requireProfile("claude").idle;
const LIST = IDLE.volatile.below.commandList!;
const RULE = "\u2500".repeat(80);

function listOver(typed: string, entries: readonly string[]) {
  const rows = splitLines(parseAnsi(["\u25cf Done.", "", ...entries, RULE, `\u276f\u00a0${typed}`, RULE, "  \u23f5\u23f5 bypass permissions on (shift+tab to cycle)"].join("\n")));
  const frame = findInputFrame(rows, IDLE);
  if (frame === null) throw new Error("no box");
  return ownCommandList(rows.map(rowText), frame, IDLE, rows);
}

describe("Claude Code's command list: a command with two names", () => {
  it("reads the other name, and Enter runs what was typed", () => {
    const read = listOver("/release-notes", ["  \u276f /changelog (release-notes)          View release notes"]);
    expect(read).toMatchObject({ pointed: "/changelog", pointedAlias: "/release-notes" });
    expect(pointsAt(read!, "/release-notes", LIST)).toBe(true);
    expect(pointsAt(read!, "/changelog", LIST)).toBe(true);
    expect(pointsAt(read!, "/release", LIST)).toBe(false);
  });

  it("not while the typed name is a command of its own on the list", () => {
    const read = listOver("/release-notes", ["  \u276f /changelog (release-notes)          View release notes", "    /release-notes                       A skill of the project"]);
    expect(read).toBeNull();
  });

  it("a description in round brackets is no other name", () => {
    const read = listOver("/notes", ["  \u276f /notes                               (user) Write notes"]);
    expect(read).toMatchObject({ pointed: "/notes" });
    expect(read!.pointedAlias).toBeUndefined();
  });

  it("a word in brackets with the description right after it is no other name", () => {
    const read = listOver("/user", ["  \u276f /notes (user) Write notes"]);
    expect(read).toBeNull();
  });

  it("a name with nothing after it, as a narrow pane cuts the row", () => {
    const read = listOver("/release-notes", ["  \u276f /changelog (release-notes)"]);
    expect(pointsAt(read!, "/release-notes", LIST)).toBe(true);
  });
});
