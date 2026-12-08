import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { lineText } from "../../blocks";
import { rowsOf, readScreen } from "../../../test/surface-corpus";
import { commandListNear, pointsAt, type CommandListRead } from "../../surface/command-list";
import { runningSign } from "../../surface/cues";
import { findInputFrame } from "../../surface/frame";
import { requireProfile } from "../../surface/profile";
import { isFree } from "../../surface/surface";

// agy 1.5.26, captured on 2026-12-08 in a scratch tmux server (tmux 3.7c, 120 by 40) with
// `tmux capture-pane -p -e`; the account address, its plan and the project folder are replaced at the
// same cell width. agy draws its slash-command list under the box, the footer
// `↑/↓ Navigate · enter Select · tab Complete` under the list, and under that its status row
// `esc to cancel   <mode> · <model> · <effort>`: the same row it draws while a turn runs, where Escape
// stops the turn. With the list open Escape closes the list, and no turn runs.

const IDLE = requireProfile("agy").idle;
const LIST = IDLE.volatile.below.commandList!;

const rowsOfFixture = (name: string) => rowsOf(readFileSync(join(import.meta.dirname, "fixtures", name), "utf8"));
const surfaceOf = (name: string) => readScreen(rowsOfFixture(name), "agy", IDLE).surface;
const listOf = (name: string): CommandListRead | null => {
  const rows = rowsOfFixture(name);
  const frame = findInputFrame(rows, IDLE)!;
  return commandListNear(rows.map(lineText), frame.top, frame.bottom, LIST, rows, frame.interior.prompt, frame.interior.text);
};

describe("agy 1.5.26: the status row under an open command list is the list's, not a turn", () => {
  it("`/compact` typed after two turns, its list open: a draft over an idle turn, the list pointing at /compact", () => {
    expect(surfaceOf("agy--v1526-slash-compact--w120.txt")).toMatchObject({ turn: "idle", modal: "none", composer: "draft" });
    expect(findInputFrame(rowsOfFixture("agy--v1526-slash-compact--w120.txt"), IDLE)!.interior.text).toBe("/compact");
    expect(listOf("agy--v1526-slash-compact--w120.txt")).toMatchObject({ pointed: "/compact", side: "under" });
  });

  it("the profile's `esc to cancel` row still stands under the list, and is read as a running row without the list", () => {
    const rows = rowsOfFixture("agy--v1526-slash-compact--w120.txt");
    const frame = findInputFrame(rows, IDLE)!;
    expect(rows.map(lineText).some((text) => /^esc to cancel\b/u.test(text))).toBe(true);
    expect(runningSign(rows, frame, IDLE.runningRows)).toBe(true);
    expect(runningSign(rows, frame, IDLE.runningRows, LIST)).toBe(false);
  });

  it("agy 1.3.5's `/model` list (agy--slash-exact.txt) reads the same way", () => {
    expect(readScreen(rowsOf(readFileSync(join(import.meta.dirname, "..", "..", "..", "fixtures", "panes", "agy--slash-exact.txt"), "utf8")), "agy", IDLE).surface).toMatchObject({ turn: "idle", composer: "draft" });
  });

  it("`/c` typed: the list points at /changelog, another command, and the screen stays unreadable", () => {
    const surface = surfaceOf("agy--v1526-slash-c--w120.txt");
    expect(surface.modal).toBe("unreadable");
    expect(isFree(surface)).toBe(false);
  });

  it("a real turn still reads running: the answer, the compaction and the turn that wakes over running subagents", () => {
    for (const name of ["agy--v1526-working--w120.txt", "agy--v1526-compacting--w120.txt", "agy--v1526-subagents-working--w120.txt"]) {
      const surface = surfaceOf(name);
      expect(surface.turn, name).toBe("running");
      expect(isFree(surface), name).toBe(false);
    }
  });

  it("the idle screens read free: fresh, after two turns, after the compaction, and over running subagents", () => {
    for (const name of ["agy--v1526-idle--w120.txt", "agy--v1526-convo-idle--w120.txt", "agy--v1526-compacted-idle--w120.txt", "agy--v1526-subagents-idle--w120.txt"]) {
      expect(isFree(surfaceOf(name)), name).toBe(true);
    }
  });
});

describe("agy 1.5.26: an alias in the command list (`/clear (new)` for a typed `/new`)", () => {
  it("the list's pointer rests on /clear, which carries the alias /new: Enter runs the typed command", () => {
    const read = listOf("agy--v1526-slash-new--w120.txt")!;
    expect(read).toMatchObject({ pointed: "/clear", pointedAlias: "/new" });
    expect(pointsAt(read, "/new", LIST)).toBe(true);
    expect(surfaceOf("agy--v1526-slash-new--w120.txt")).toMatchObject({ turn: "idle", modal: "none", composer: "draft" });
  });

  it("the alias stands for no other text, and not while an entry on screen is the typed text itself", () => {
    const read = listOf("agy--v1526-slash-new--w120.txt")!;
    expect(pointsAt(read, "/ne", LIST)).toBe(false);
    expect(pointsAt(read, "/news", LIST)).toBe(false);
    expect(pointsAt({ ...read, entries: [...read.entries, "/new"] }, "/new", LIST)).toBe(false);
  });

  it("an entry with no alias reads none", () => {
    expect(listOf("agy--v1526-slash-compact--w120.txt")!.pointedAlias).toBeUndefined();
  });
});
