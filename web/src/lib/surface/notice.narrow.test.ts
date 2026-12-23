import { describe, expect, it } from "vitest";

import { findInputFrame, plainRows, rowText } from "./frame";
import { readAboveNotice } from "./notice";
import { requireProfile } from "./profile";

// A narrow pane: Claude Code word-wraps a notice's head onto the rows under it, and cuts a gap row's
// items short with "…" (Ink's wrap: "truncate"). The reader joins a wrapped head back only where the
// box's width forced the break, and skips a cut gap item only when what is left is the start of an
// item the profile names.

const IDLE = requireProfile("claude").idle;

/** A screen `width` columns wide: a done row, the rows over the box, the box, a statusline. */
function screen(width: number, over: readonly string[]) {
  const rule = "─".repeat(width);
  return plainRows(["● done", "", ...over, rule, "❯ ", rule, "  model · ctx 3%"]);
}

function noticeOf(rows: ReturnType<typeof plainRows>) {
  const frame = findInputFrame(rows, IDLE);
  expect(frame).not.toBeNull();
  return readAboveNotice(rows.map(rowText), frame!.top, IDLE.notices ?? [], IDLE.noticeGaps ?? [], IDLE.noticeGapItems ?? []);
}

const LETTERS = "  y: Yes    n: No     d: Don't ask again";
const SURVEY = ["⏺ How is Claude doing this session? (optional)", "  1: Bad    2: Fine   3: Good   0: Dismiss"];

/** The keys of the rating survey over a box `width` wide, with `gap` between its keys and the box. */
function surveyKeysOver(width: number, gap: string): string[] | undefined {
  return noticeOf(screen(width, [...SURVEY, gap]))?.keys.map((k) => k.key);
}

describe("readAboveNotice on a narrow pane", () => {
  it("joins the transcript question's head back when the width broke it", () => {
    const notice = noticeOf(
      screen(60, [
        "● Can Anthropic look at your session transcript to help us",
        "  improve Claude Code?",
        "  Learn more:",
        "  https://code.claude.com/docs/en/data-usage#session-quality-surveys",
        LETTERS,
      ]),
    );
    expect(notice?.text).toBe(
      "Can Anthropic look at your session transcript to help us improve Claude Code? Learn more: https://code.claude.com/docs/en/data-usage#session-quality-surveys",
    );
    expect(notice?.keys.map((k) => k.key)).toEqual(["y", "n", "d"]);
  });

  it("does not join a head the text broke where the row had room: an agent quoting the question", () => {
    expect(
      noticeOf(
        screen(120, [
          "● Can Anthropic look at your session transcript to help us",
          "  improve Claude Code?",
          LETTERS,
        ]),
      ),
    ).toBeNull();
  });

  it("reads the question at 46 columns, its link broken over two rows", () => {
    const notice = noticeOf(
      screen(46, [
        "● Can Anthropic look at your session",
        "  transcript to help us improve Claude Code?",
        "  Learn more:",
        "  https://code.claude.com/docs/en/data-usag",
        "  e#session-quality-surveys",
        "  y: Yes    n: No",
        "  d: Don't ask again",
      ]),
    );
    expect(notice?.keys.map((k) => k.key)).toEqual(["y", "n", "d"]);
    expect(notice?.text.startsWith("Can Anthropic look at your session transcript to help us improve Claude Code? Learn more:")).toBe(true);
  });

  it("does not join more than three rows into a head", () => {
    expect(
      noticeOf(
        screen(20, [
          "● Can Anthropic",
          "  look at your",
          "  session transcript",
          "  to help us improve",
          "  Claude Code?",
          LETTERS,
        ]),
      ),
    ).toBeNull();
  });

  it("skips a gap row whose items the width cut short after their stems", () => {
    expect(surveyKeysOver(54, "  new task? /clear to… · ✔ Update installed · resta…")).toEqual(["1", "2", "3", "0"]);
    expect(surveyKeysOver(54, "                        new task? /clear to save 12…")).toEqual(["1", "2", "3", "0"]);
    expect(surveyKeysOver(54, "                        ✔ Update installed · /resta…")).toEqual(["1", "2", "3", "0"]);
    expect(surveyKeysOver(54, "                        new task? /clear…")).toEqual(["1", "2", "3", "0"]);
  });

  it("skips the native updater's own wording, printed whole", () => {
    expect(surveyKeysOver(120, "       new task? /clear to save 48.3k tokens · ✔ Update installed · restart to apply")).toEqual(["1", "2", "3", "0"]);
  });

  it("reads no notice over a cut row that is not the start of a named item", () => {
    for (const gap of [
      "  ◎ /loop active (9m) · Enter to se…",
      "  ✔ Update installed · 1: Yes…",
      "  ✔ Update installed · run the bu…",
      "  new task? /clear to save tokens…",
      "  new tas…",
      "  …",
      "  new task? /clear to… · ✔ Update installed · resta… · new task? /clear… · new task? /c…",
      "  new task? /clear to… · new task? /clear to… · new task? /clear to… · new task? /clear to…",
      "  new task? /clear to…x",
    ]) {
      expect(surveyKeysOver(54, gap), gap).toBeUndefined();
    }
  });

  it("does not join a third row the text broke where the second row had room", () => {
    expect(
      noticeOf(
        screen(60, [
          "● Can Anthropic look at your session transcript to help us",
          "  improve",
          "  Claude Code?",
          LETTERS,
        ]),
      ),
    ).toBeNull();
  });

  // Constructed after Ink's word wrap at 40 and 35 columns (a long link breaks at the row's end), NOT captured.
  it("reads the transcript question at 40 columns: a head over three rows, the link over two", () => {
    const notice = noticeOf(
      screen(40, [
        "● Can Anthropic look at your session",
        "  transcript to help us improve Claude",
        "  Code?",
        "  Learn more:",
        "  https://code.claude.com/docs/en/data-",
        "  usage#session-quality-surveys",
        "  y: Yes    n: No",
        "  d: Don't ask again",
        "  new task? /clear to… · ✔ Update…",
      ]),
    );
    expect(notice?.keys.map((k) => k.key)).toEqual(["y", "n", "d"]);
  });

  it("reads the rating survey at 35 columns, its head and its keys wrapped, over a row cut to its stems", () => {
    const notice = noticeOf(
      screen(35, [
        "⏺ How is Claude doing this",
        "  session? (optional)",
        "  1: Bad    2: Fine   3: Good",
        "  0: Dismiss",
        "  new task?… · ✔ Update…",
      ]),
    );
    expect(notice?.text).toBe("How is Claude doing this session? (optional)");
    expect(notice?.keys.map((k) => k.key)).toEqual(["1", "2", "3", "0"]);
  });
});
