import { describe, expect, test } from "bun:test";

import { SCREEN_NAME_READERS } from "./harness-name-sources.ts";

// The input box's bottom edge: the name is read off a whole frame (top edge, prompt row, bottom edge).
const BOTTOM = "─".repeat(32);
const box = (top: string): string => [top, "❯", BOTTOM].join("\n");

describe("Claude Code's screen name", () => {
  const read = SCREEN_NAME_READERS.get("claude");

  test("a /rename name in the input box is the person's name", () => {
    expect(read?.(box("──── release train ──"))).toBe("release train");
  });

  test("the name a /branch paints there proves no name", () => {
    // Given: Claude Code 2.1.345 drew a branch's own name, the start of the first prompt, into the box.
    const top = "──── the dialog stays open after the approval, please look at the open panes and (Branch) ─";
    // When / Then: it is not a name a person chose.
    expect(read?.(box(top))).toBeNull();
    expect(read?.(box("──── release train (Branch 3) ──"))).toBeNull();
  });

  test("a screen with no input box still says nothing", () => {
    expect(read?.("just output\nno box here")).toBeUndefined();
  });
});
