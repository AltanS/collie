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

// Claude Code 2.1.34x writes the recap it prints when the person comes back to an idle session (`※ recap: …`) as a
// `system` row of subtype `away_summary`. Row shape as 2.1.340 wrote it (2026-12-10).
const recapRow = (content: JsonValue, extra: Record<string, JsonValue> = {}): string =>
  JSON.stringify({
    type: "system",
    subtype: "away_summary",
    content,
    uuid: "r-1",
    timestamp: "2026-12-10T15:36:21.821Z",
    isMeta: false,
    isSidechain: false,
    ...extra,
  });

describe("parseClaudeTranscript: the recap Claude Code writes when the person comes back", () => {
  test("an away_summary row is an assistant turn with one recap text, without the terminal's own hint", () => {
    expect(parseClaudeTranscript(recapRow("Tests are green on the branch. Next: your word on the tag. (turn off recaps in /config)"))).toEqual([
      {
        uuid: "r-1",
        ts: "2026-12-10T15:36:21.821Z",
        role: "assistant",
        parts: [{ kind: "text", text: "Tests are green on the branch. Next: your word on the tag.", recap: true }],
      },
    ]);
  });

  test("a recap with no hint keeps its whole text", () => {
    expect(partsOf(recapRow("Next, I need your answer."))).toEqual([{ kind: "text", text: "Next, I need your answer.", recap: true }]);
  });

  test("an empty recap, one with no text, and a subagent's recap are no turn", () => {
    expect(parseClaudeTranscript(recapRow("  (turn off recaps in /config)"))).toEqual([]);
    expect(parseClaudeTranscript(recapRow(null))).toEqual([]);
    expect(parseClaudeTranscript(recapRow("Side work done.", { isSidechain: true }))).toEqual([]);
  });

  test("other system rows stay dropped", () => {
    expect(parseClaudeTranscript(JSON.stringify({ type: "system", subtype: "turn_duration", durationMs: 5, uuid: "s-1" }))).toEqual([]);
  });
});
