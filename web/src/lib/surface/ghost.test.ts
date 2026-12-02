import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { parseAnsi } from "../ansi";
import { splitLines, type StyledLine } from "../blocks";
import { findInputFrame, ghostSuggestion, plainRows } from "./frame";
import { requireProfile } from "./profile";

// The harness's own prompt suggestion in an empty box (ADR 0200), read from the frame the Surface
// already finds. The words come from real captures; a fixed hint is the harness talking about itself and
// is never a suggestion, on a styled read as well as on a plain one.

const PANES = join(import.meta.dirname, "..", "..", "fixtures", "panes");
const CLAUDE = requireProfile("claude").idle;

function rowsOf(name: string, edit: (text: string) => string = (text) => text): StyledLine[] {
  return splitLines(parseAnsi(edit(readFileSync(join(PANES, name), "utf8"))));
}

function ghostOf(name: string, edit?: (text: string) => string): string | null {
  return ghostSuggestion(findInputFrame(rowsOf(name, edit), CLAUDE), CLAUDE);
}

describe("ghostSuggestion", () => {
  it("reads the grey suggestion Claude Code draws in an empty box", () => {
    expect(ghostOf("claude--ghost-suggestion.txt")).toBe("fix it");
    expect(ghostOf("claude--done.txt")).toBe("cat hello.txt to verify");
  });

  it("reads a long suggestion whole, with the cursor cell on its first letter", () => {
    expect(ghostOf("claude--v2317-next-steps-suggestions-empty-box--w100.txt")).toBe(
      "Add unit tests for parse_csv_line covering quoted commas, doubled quotes, and empty fields.",
    );
  });

  it("reads none for a draft a person typed, for an empty box and for no box", () => {
    expect(ghostOf("claude--ghost-typed-over.txt")).toBeNull();
    expect(ghostOf("claude--v2301-idle-after-turn--w100.txt")).toBeNull();
    expect(ghostSuggestion(null, CLAUDE)).toBeNull();
  });

  it("reads none for a fixed hint of the profile, though it is faint too", () => {
    // `Try "…"` rotates through the empty box and is the harness's own hint (`idle.placeholders.patterns`).
    expect(ghostOf("claude--ghost-suggestion.txt", (text) => text.replace("fix it", 'Try "fix lint errors"'))).toBeNull();
    // A text the profile lists whole (`idle.placeholders.texts`).
    expect(ghostOf("claude--ghost-suggestion.txt", (text) => text.replace("fix it", "Press up to edit queued messages"))).toBeNull();
  });

  it("reads none on a read with no styling: only the fixed hints mark a placeholder there", () => {
    const rows = plainRows(
      splitLines(parseAnsi(readFileSync(join(PANES, "claude--ghost-suggestion.txt"), "utf8"))).map((line) => line.segments.map((s) => s.text).join("")),
    );
    const frame = findInputFrame(rows, CLAUDE);
    expect(frame?.interior.text).toBe("fix it");
    expect(ghostSuggestion(frame, CLAUDE)).toBeNull();
  });

  it("reads none for a profile that does not say its empty box may show a suggestion", () => {
    const omp = requireProfile("omp").idle;
    expect(omp.placeholders.anyText).not.toBe(true);
    expect(ghostSuggestion(findInputFrame(rowsOf("claude--ghost-suggestion.txt"), CLAUDE), omp)).toBeNull();
  });
  it("reads the faint suggested next message of a second profile that names the same data", () => {
    // mcode names `idle.placeholders.anyText` and a faint style, so its suggestion is a ghost the same way.
    // The capture is plain text (nothing in it can mark the style), so the sentence is set faint here.
    const mcode = requireProfile("mcode").idle;
    expect(mcode.placeholders.anyText).toBe(true);
    const sentence = "The folder holds two files: README.md, one line about the folder, and notes.txt.";
    const rows = rowsOf("mcode--v077-turn-suggestion-w200.txt", (text) => text.replace(`›  ${sentence}`, `›  \u001b[2m${sentence}\u001b[0m`));
    expect(ghostSuggestion(findInputFrame(rows, mcode), mcode)).toBe(sentence);
    // Without the faint style the same words are a typed draft.
    expect(ghostSuggestion(findInputFrame(rowsOf("mcode--v077-turn-suggestion-w200.txt"), mcode), mcode)).toBeNull();
  });
});
