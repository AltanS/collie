// Claude Code 2.1.33x writes a progress line it prints to the person (`● … · summary`) as a `thinking`
// block on a row with `thinkingDisplay: "updates"`. The part keeps its kind, so every reader that asks
// for prose (the reply on screen, a push's words, a pin) is unchanged, and carries `update` so Chat can
// draw it as speech. Row shape as Claude Code 2.1.331 wrote it (2026-12-03).

import { describe, expect, test } from "bun:test";
import type { JsonValue } from "../json.ts";
import { parseClaudeTranscript } from "./claude.ts";

const row = (thinking: string, extra: Record<string, JsonValue> = {}): string =>
  JSON.stringify({
    type: "assistant",
    uuid: "a-1",
    timestamp: "2026-12-03T04:08:08.861Z",
    message: { role: "assistant", model: "claude-opus-5-5", content: [{ type: "thinking", thinking, signature: "sig" }] },
    ...extra,
  });

const partsOf = (line: string) => parseClaudeTranscript(line).flatMap((entry) => entry.parts);

describe("parseClaudeTranscript: a thinking block Claude Code prints as a progress line", () => {
  test("a row with thinkingDisplay updates marks its thinking as an update", () => {
    expect(partsOf(row("P2 is done; waiting on P1.", { thinkingDisplay: "updates" }))).toEqual([
      { kind: "thinking", text: "P2 is done; waiting on P1.", update: true },
    ]);
  });

  test("a row without the field, or with another value, stays plain thinking", () => {
    expect(partsOf(row("weighing it up"))).toEqual([{ kind: "thinking", text: "weighing it up" }]);
    expect(partsOf(row("weighing it up", { thinkingDisplay: "omitted" }))).toEqual([{ kind: "thinking", text: "weighing it up" }]);
  });

  test("an empty block is still no part", () => {
    expect(partsOf(row("", { thinkingDisplay: "updates" }))).toEqual([]);
  });
});
