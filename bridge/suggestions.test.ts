import { describe, expect, test } from "bun:test";

import { cleanSuggestions, cleanSuggestionText, isSuggestionSource, settleSuggestions, SUGGESTION_MAX_CHARS, SUGGESTIONS_VERSION, tagSuggestions } from "./suggestions.ts";
import type { AgentStatus, Suggestion } from "./types.ts";

// The one cleaner and the one gate of the agent's suggested prompts (ADR 0200). Escape bytes are built
// from their code point so the source holds no raw control character.
const ESC = String.fromCodePoint(0x1b);

describe("cleanSuggestionText", () => {
  test("a plain line stays as it is", () => {
    expect(cleanSuggestionText("run the tests")).toBe("run the tests");
  });

  test("strips escapes, control and format characters, and collapses whitespace", () => {
    expect(cleanSuggestionText(`${ESC}[31mrun${ESC}[0m the\ntests\u0007`)).toBe("run the tests");
    expect(cleanSuggestionText("  fix​ the\t\tbuild‮  ")).toBe("fix the build");
  });

  test("a value that says nothing after cleaning is nothing", () => {
    expect(cleanSuggestionText("")).toBeUndefined();
    expect(cleanSuggestionText("   ")).toBeUndefined();
    expect(cleanSuggestionText(`${ESC}[0m​`)).toBeUndefined();
  });

  test("an absent value is nothing", () => {
    expect(cleanSuggestionText(undefined)).toBeUndefined();
    expect(cleanSuggestionText(null)).toBeUndefined();
  });

  test("a very long line is cut at the cap in graphemes, an emoji counted as one", () => {
    const cut = cleanSuggestionText("🐕".repeat(500));
    expect([...cut!].length).toBe(SUGGESTION_MAX_CHARS);
    expect(cleanSuggestionText("a".repeat(500))).toHaveLength(SUGGESTION_MAX_CHARS);
  });

  test("a raw value past the raw cap is not read at all", () => {
    expect(cleanSuggestionText("a".repeat(9000))).toBeUndefined();
  });
});

describe("cleanSuggestions: a list cleaned", () => {
  test("keeps the order and cleans each text", () => {
    expect(cleanSuggestions([{ text: "a\u0007b", source: "tag" }, { text: " c ", source: "ghost" }])).toEqual([
      { text: "a b", source: "tag" },
      { text: "c", source: "ghost" },
    ]);
  });

  test("an entry that says nothing is dropped", () => {
    expect(cleanSuggestions([{ text: "  ", source: "tag" }, { text: "ok", source: "tag" }])).toEqual([{ text: "ok", source: "tag" }]);
  });

  test("at most three stay, and the same text counts once, with the first source", () => {
    const four = ["a", "b", "c", "d"].map((text): Suggestion => ({ text, source: "tag" }));
    expect(cleanSuggestions(four).map((s) => s.text)).toEqual(["a", "b", "c"]);
    expect(cleanSuggestions([{ text: "a", source: "tag" }, { text: "a", source: "ghost" }])).toEqual([{ text: "a", source: "tag" }]);
  });
});

describe("isSuggestionSource", () => {
  test("names the two sources of the wire and no other", () => {
    expect(isSuggestionSource("tag")).toBe(true);
    expect(isSuggestionSource("ghost")).toBe(true);
    expect(isSuggestionSource("voice")).toBe(false);
    expect(isSuggestionSource("")).toBe(false);
  });
});

describe("settleSuggestions: the gate and the merge", () => {
  const tags: Suggestion[] = tagSuggestions(["run the tests", "rewrite it"]);

  test("a list is shown only while the agent is idle or done", () => {
    const shown = (status: AgentStatus) => settleSuggestions({ status, tags }).length > 0;
    expect(shown("idle")).toBe(true);
    expect(shown("done")).toBe(true);
    expect(shown("working")).toBe(false);
    expect(shown("blocked")).toBe(false);
    expect(shown("unknown")).toBe(false);
  });

  test("the ghost goes after the tags, once, and never past three", () => {
    expect(settleSuggestions({ status: "idle", tags, ghost: "fix it" })).toEqual([...tags, { text: "fix it", source: "ghost" }]);
    expect(settleSuggestions({ status: "idle", tags, ghost: "run the tests" })).toEqual(tags);
    const three = tagSuggestions(["a", "b", "c"]);
    expect(settleSuggestions({ status: "idle", tags: three, ghost: "d" })).toEqual(three);
  });

  test("a ghost alone is a list of one, and a ghost that says nothing adds nothing", () => {
    expect(settleSuggestions({ status: "done", tags: [], ghost: "fix it" })).toEqual([{ text: "fix it", source: "ghost" }]);
    expect(settleSuggestions({ status: "done", tags: [], ghost: "   " })).toEqual([]);
    expect(settleSuggestions({ status: "done", tags: [], ghost: null })).toEqual([]);
  });

  test("the ghost is cleaned like a tag", () => {
    expect(settleSuggestions({ status: "idle", tags: [], ghost: `${ESC}[2mfix\nit` })).toEqual([{ text: "fix it", source: "ghost" }]);
  });

  test("a working agent shows no ghost of its last turn", () => {
    expect(settleSuggestions({ status: "working", tags: [], ghost: "fix it" })).toEqual([]);
  });
});

test("the contract number is 1", () => {
  expect(SUGGESTIONS_VERSION).toBe(1);
});
