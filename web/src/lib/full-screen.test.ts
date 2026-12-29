import { describe, expect, it } from "vitest";

import { isFullScreen } from "./full-screen";

describe("isFullScreen", () => {
  it.each([
    ["a shell pane whose bridge says so", { kind: "shell", fullScreen: true }, true],
    ["a shell pane whose bridge cannot tell", { kind: "shell" }, false],
    ["an agent pane on the alternate screen", { kind: "agent", fullScreen: true }, false],
    ["a pane that is not in the snapshot yet", undefined, false],
  ] as const)("%s", (_label, pane, expected) => {
    expect(isFullScreen(pane)).toBe(expected);
  });
});
