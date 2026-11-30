// Code Mode's REPL results in the queue: Claude Code enqueues each `<event kind="repl-…">` and the Poll
// tool takes it the moment it is queued, with a contentless `dequeue`, wherever it stands. Row shapes as
// claude.test.ts builds them; the order of the rows as Claude Code 2.1.332 wrote them (2026-11-30). The
// queue is the card of ADR 0122.

import { describe, expect, test } from "bun:test";
import type { JsonValue } from "../json.ts";
import { createClaudeReducer } from "./claude.ts";

const queueOp = (operation: string, content?: string, extra: Record<string, JsonValue> = {}): string =>
  JSON.stringify({ type: "queue-operation", operation, timestamp: "2026-11-30T08:22:53.847Z", sessionId: "s-1", content, ...extra } satisfies Record<string, JsonValue | undefined>);

const polled = (): string =>
  JSON.stringify({ type: "attachment", uuid: "a-1", timestamp: "2026-11-30T08:22:53.849Z", attachment: { type: "poll_events", deliveredVia: "poll_tool", envelopes: [], kinds: [] } });

const human = (uuid: string, text: string): string =>
  JSON.stringify({ type: "user", uuid, timestamp: "2026-11-30T08:22:54.000Z", promptSource: "queued", message: { role: "user", content: text } });

const EVENT = '<event kind="repl-eval" at="2026-11-30T08:22:53.846Z" eval="185" ms="260" status="settled">\n<result>42</result>\n</event>';
const NOTE = "<task-notification>\n<task-id>b1</task-id>\n</task-notification>";

function reduce(lines: readonly string[]) {
  const reducer = createClaudeReducer();
  for (const line of lines) reducer.push(line);
  return reducer;
}

describe("createClaudeReducer: Code Mode events in the queue", () => {
  test("a polled event is no waiting message, and the note in front of it still leaves by its remove", () => {
    const lines = [queueOp("enqueue", NOTE), queueOp("enqueue", EVENT), queueOp("dequeue"), polled()];
    expect(reduce(lines).queued()).toEqual([]);
    expect(reduce([...lines, queueOp("remove", NOTE, { reason: "absorbed_mid_turn" })]).queueMark!().texts).toEqual([]);
  });

  test("the person's words in front stay waiting until their own dequeue", () => {
    const lines = [queueOp("enqueue", "and the tests too"), queueOp("enqueue", EVENT), queueOp("dequeue"), polled()];
    expect(reduce(lines).queued()).toEqual(["and the tests too"]);
    expect(reduce([...lines, queueOp("dequeue")]).queued()).toEqual([]);
  });

  test("an event's moves are plumbing", () => {
    const mark = reduce([queueOp("enqueue", EVENT), queueOp("dequeue")]).queueMark!();
    expect(mark.texts).toEqual([]);
    expect(mark.recent.map((move) => move.kind)).toEqual(["plumbing", "plumbing"]);
  });

  test("words that only begin like the tag are the person's", () => {
    expect(reduce([queueOp("enqueue", "<eventually> rename it")]).queued()).toEqual(["<eventually> rename it"]);
  });

  test("a dequeue right after an event that took the person's words instead shows them one row longer, no more", () => {
    // Never seen: the dequeue took the words, and their turn is the row after it, not a poll.
    const lines = [queueOp("enqueue", "and the tests too"), queueOp("enqueue", EVENT), queueOp("dequeue")];
    expect(reduce(lines).queued()).toEqual(["and the tests too"]);
    expect(reduce([...lines, human("u-1", "and the tests too")]).queued()).toEqual([]);
  });
});
