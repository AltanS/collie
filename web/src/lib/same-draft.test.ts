import { describe, expect, it } from "vitest";
import { continuesTakenOver, isSameDraft } from "./same-draft";

const NOTE = "Here is a note:\n\n> Heads up\n> * one\n> * two";
const READ = "Here is a note:  > Heads up > * one > * two";
/** The same rows with a word the box wrapped in two. */
const SEAM = "Here is a note:  > Heads up > * o ne > * two";

describe("same draft", () => {
  it("the box's joined rows and the phone's lines are one text", () => {
    expect(isSameDraft(NOTE, { draftText: READ }, null)).toBe(true);
    expect(isSameDraft(`${NOTE}!`, { draftText: READ }, null)).toBe(false);
    expect(isSameDraft("one", { draftText: READ }, null)).toBe(false);
  });
  it("a space inside a word counts, unless the text is the one Take over copied", () => {
    expect(isSameDraft("nowhere", { draftText: "now here" }, null)).toBe(false);
    expect(isSameDraft(NOTE, { draftText: SEAM }, null)).toBe(false);
    expect(isSameDraft(NOTE, { draftText: SEAM }, NOTE)).toBe(true);
    expect(isSameDraft(NOTE, { draftText: SEAM }, "another copy")).toBe(false);
  });
  it("a shell line in the box is not the message its command reads as, taken over or typed", () => {
    expect(isSameDraft("ls -1 src", { draftText: "! ls -1 src" }, null)).toBe(false);
    expect(isSameDraft("ls -1 src", { draftText: "! ls -1 src" }, "ls -1 src")).toBe(false);
  });
  it("a cut, empty or missing read proves nothing, whatever was taken over", () => {
    expect(isSameDraft(NOTE, { draftText: READ, draftCut: true }, NOTE)).toBe(false);
    expect(isSameDraft("", { draftText: " " }, "")).toBe(false);
    expect(isSameDraft(NOTE, {}, NOTE)).toBe(false);
  });
  it("only a text that goes on from what was taken over continues it", () => {
    expect(continuesTakenOver(`${NOTE}\nplease do it`, { draftText: READ }, NOTE)).toBe(true);
    expect(continuesTakenOver("please do it", { draftText: READ }, NOTE)).toBe(false);
    expect(continuesTakenOver("I think so", { draftText: "I" }, null)).toBe(false);
    expect(continuesTakenOver(`${NOTE} more`, { draftText: "other words" }, NOTE)).toBe(false);
  });
});
