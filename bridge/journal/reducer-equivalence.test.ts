import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { KNOWN_HARNESS_NAMES } from "./registry.ts";
import { createLineFeeder, type RowReducer } from "./reduce.ts";
import { createClaudeReducer, parseClaudeTranscript } from "./claude.ts";
import { createCodexReducer, parseCodexTranscript } from "./codex.ts";
import { createGrokReducer, parseGrokTranscript } from "./grok.ts";
import { createHermesReducer, parseHermesTranscript } from "./hermes.ts";
import { createMuseReducer, parseMuseTranscript } from "./muse.ts";
import { createOpenclawReducer, parseOpenclawTranscript } from "./openclaw.ts";
import { createOpencodeReducer, parseOpencodeTranscript } from "./opencode.ts";
import { createPiReducer, parsePiTranscript } from "./pi.ts";
import { createKiroReducer, parseKiroTranscript } from "./kiro.ts";
import { createDshReducer, parseDshTranscript } from "./dsh.ts";
import { createMcodeReducer, parseMcodeTranscript } from "./mcode.ts";
import { agyJournal, createAgyReducer } from "./agy.ts";
import type { TranscriptEntry } from "./types.ts";

// ── THE GATE FOR THE ROW REDUCER ────────────────────────────────────────────────────────────────
//
// A reducer is only worth having if it gives the same answer as the whole-file parser it replaces.
// This file is that proof, per adapter, three ways:
//
//   1. `parse(wholeText)`, which is what every other test in this directory already drives.
//   2. A fresh reducer fed one complete row at a time.
//   3. A fresh reducer fed the SAME bytes in random chunk sizes, so a cut can land mid-row, inside a
//      JSON string, or between the two characters of an escaped `\n`.
//
// Case 3 is the one that matters, and it is the only thing that proves a real tail is safe: a tail
// reads whatever bytes are on disk at that moment, not whatever rows are finished. Case 1 and 2 agree
// by construction (`parseWith` cuts on `\n` exactly as `parse` did), so a failure there means a
// reducer kept state it should not have. A failure in 3 means the line boundary is wrong.
//
// The chunk sizes are drawn from a SEEDED generator, so a failure names the seed and repeats.

/** A tiny LCG. Seeded, because a flaky equivalence failure is worse than no test at all. */
function chunker(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state * 1_664_525 + 1_013_904_223) >>> 0;
    return state / 0x1_0000_0000;
  };
}

/** Split `text` into chunks of 1..max bytes, drawn from the seeded generator. */
function randomChunks(text: string, seed: number, max = 24): string[] {
  const next = chunker(seed);
  const out: string[] = [];
  let at = 0;
  while (at < text.length) {
    const size = 1 + Math.floor(next() * max);
    out.push(text.slice(at, at + size));
    at += size;
  }
  return out;
}

/** What a caller that follows a reducer ends up with. */
interface Followed {
  /** The entries themselves, which the reducer mutates in place. */
  readonly live: TranscriptEntry[];
  /** Copies, taken when an entry is added and taken again ONLY when `changed` names it. */
  readonly drawn: TranscriptEntry[];
  /** Every `changed` list that was not empty, in order. */
  readonly changes: string[][];
}

/**
 * Follow a reducer over `lines` the way a live screen does.
 *
 * `added` alone cannot show a change nobody reported: the entry is mutated in place, so a caller that
 * holds the object sees the new part either way. A copy sees it only when `changed` names the turn.
 */
function follow(reducer: RowReducer, lines: Iterable<string>): Followed {
  const live: TranscriptEntry[] = [];
  const drawn: TranscriptEntry[] = [];
  const changes: string[][] = [];
  for (const line of lines) {
    const { added, changed } = reducer.push(line);
    for (const uuid of changed) {
      // A turn emitted EARLIER (reduce.ts § Reduction), whose content really is different now.
      const at = live.findIndex((e) => e.uuid === uuid);
      expect(at, `changed names ${uuid}, which no earlier row added`).not.toBe(-1);
      expect(drawn[at], `changed names ${uuid}, which did not change`).not.toEqual(live[at]!);
      drawn[at] = structuredClone(live[at]!);
    }
    for (const e of added) {
      live.push(e);
      drawn.push(structuredClone(e));
    }
    // At THIS row, not only at the end: a later report of the same turn would hide a missed one.
    expect(drawn, `a turn changed and was not named, at ${line.slice(0, 200)}`).toEqual(live);
    if (changed.length > 0) changes.push([...changed]);
  }
  return { live, drawn, changes };
}

/** The complete rows a line feeder gives back for the same bytes arriving as torn chunks. */
function* tornLines(text: string, seed: number): Generator<string> {
  const feeder = createLineFeeder();
  for (const chunk of randomChunks(text, seed)) yield* feeder.push(chunk);
  // A reader at the end of its input flushes; a reader tailing a live file does not (see LineFeeder).
  yield* feeder.flush();
}

/**
 * The three readings agree, on what was added AND on what was changed. Called per adapter with that
 * adapter's own corpus.
 *
 * `toEqual` over the whole entry list is deliberate: a reducer that dropped a tool result, attached
 * it to the wrong call, or lost a part's enrichment would still produce the right NUMBER of turns.
 * The whole-file parser reports no changes, so `changed` is held by the copies in {@link follow}.
 */
function expectEquivalent(make: () => RowReducer, parse: (text: string) => TranscriptEntry[], text: string): void {
  const whole = parse(text);
  expect(whole.length).toBeGreaterThan(0); // a corpus that parses to nothing proves nothing
  const byRow = follow(make(), text.split("\n"));
  expect(byRow.live).toEqual(whole);
  expect(byRow.drawn).toEqual(whole);
  for (const seed of [1, 7, 4_242, 98_765, 0xc0_ffee]) {
    const byChunks = follow(make(), tornLines(text, seed));
    expect(byChunks.drawn, `seed ${seed}`).toEqual(whole);
    expect(byChunks.changes, `seed ${seed}`).toEqual(byRow.changes);
  }
}

/**
 * The adapters this file covers, one name per line.
 *
 * Checked against the registry below rather than kept as a comment, so an eighth adapter cannot land
 * without a section here: the reducer is the seam a live tail reads through, and an adapter with no
 * equivalence proof is an adapter whose tail nobody has checked.
 */
const COVERED = [
  "agy",
  "claude",
  "codex",
  "opencode",
  "pi",
  "grok",
  "hermes",
  "kiro",
  "muse",
  "openclaw",
  "dsh-tui",
  "mcode",
] as const;

test("every harness the registry knows has an equivalence section here", () => {
  expect([...KNOWN_HARNESS_NAMES].toSorted()).toEqual([...COVERED].toSorted());
});

test("AGY whole, row and torn-chunk reads agree", () => {
  const text = [
    JSON.stringify({ step_index: 0, type: "USER_INPUT", content: "Inspect the repo", created_at: "2026-10-22T10:00:00.000Z" }),
    JSON.stringify({
      step_index: 1,
      type: "PLANNER_RESPONSE",
      thinking: "Check README first.",
      truncated_fields: ["thinking"],
      content: "I will check the files.",
      tool_calls: [
        { name: "read_file", args: { Path: '"/repo/README.md"', StartLine: "1", EndLine: "25" } },
        { name: "run_command", args: { CommandLine: '"git status"', toolSummary: '"Git status check"' } },
      ],
      created_at: "2026-10-22T10:00:02.000Z",
    }),
    JSON.stringify({ step_index: 2, type: "GENERIC", content: "# Repo", created_at: "2026-10-22T10:00:04.000Z" }),
    ...RUBBISH,
  ].join("\n");
  expectEquivalent(createAgyReducer, agyJournal([]).parse, text);
});

// Rubbish every corpus below ends with, because a tail read produces all of it: a blank row, a
// scalar, a bare null, an object of the wrong shape, and a half-written final row with no newline.
const RUBBISH = ["", "12", "null", '"a string"', '{"type":"summary"}', '{"type":"user","mess'];

/**
 * Any JSON document — what a row of an agent's on-disk log actually is, before the adapter parses it.
 * The same local type every other test file in this directory declares, for the same reason: object
 * values admit `undefined` because `JSON.stringify` drops such a key, which is how a corpus below
 * says "this field is absent".
 */
type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue | undefined };

describe("claude: a reducer reads a torn stream the way the parser reads a whole file", () => {
  const row = (o: Record<string, JsonValue>) => JSON.stringify(o);
  const text = [
    row({ type: "user", uuid: "u1", timestamp: "2026-07-25T06:22:21.253Z", message: { role: "user", content: "hello" } }),
    // An escaped newline inside a string value, which is the only way a row can carry one: the chunk
    // splitter must never mistake the two characters `\` `n` for the byte 0x0A.
    row({
      type: "user",
      uuid: "u2",
      timestamp: "2026-07-25T06:22:22.000Z",
      message: { role: "user", content: "line one\nline two\ttabbed" },
    }),
    row({
      type: "assistant",
      uuid: "a1",
      timestamp: "2026-07-25T06:22:24.093Z",
      message: {
        role: "assistant",
        content: [
          { type: "thinking", thinking: "I will read it." },
          { type: "text", text: "Reading the file." },
          { type: "tool_use", id: "t1", name: "Read", input: { file_path: "/src/a.ts" } },
        ],
      },
    }),
    // THE ROW THIS WHOLE DESIGN IS ABOUT: it folds a result into a turn emitted two rows ago, and
    // carries the `toolUseResult` that says what the call actually did.
    row({
      type: "user",
      uuid: "u3",
      timestamp: "2026-07-25T06:22:25.000Z",
      message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: "const a = 1" }] },
      toolUseResult: { type: "text", file: { numLines: 1 } },
    }),
    // An orphan result, whose call fell outside the window.
    row({
      type: "user",
      uuid: "u4",
      timestamp: "2026-07-25T06:22:26.000Z",
      message: { role: "user", content: [{ type: "tool_result", tool_use_id: "gone", content: "orphan output" }] },
    }),
    ...RUBBISH,
  ].join("\n");

  test("the three readings agree", () => {
    expectEquivalent(() => createClaudeReducer(), parseClaudeTranscript, text);
  });

  test("a result names the turn it changed, and never one it just added", () => {
    const reducer = createClaudeReducer();
    const rows = text.split("\n");
    const seen = rows.map((line) => reducer.push(line));
    // The assistant turn `a1` went out on its own row with no result yet.
    const call = seen.find((r) => r.added[0]?.uuid === "a1");
    expect(call?.changed).toEqual([]);
    // Two rows later the result lands, adds no turn of its own, and names `a1`.
    const fold = seen[3];
    expect(fold?.added).toEqual([]);
    expect(fold?.changed).toEqual(["a1"]);
    // The orphan is the other way round: a turn of its own, and nothing changed.
    expect(seen[4]?.added).toHaveLength(1);
    expect(seen[4]?.changed).toEqual([]);
  });

  test("the folded result is on the call, in the turn the caller already holds", () => {
    const reducer = createClaudeReducer();
    const held: TranscriptEntry[] = [];
    for (const line of text.split("\n")) for (const e of reducer.push(line).added) held.push(e);
    const tool = held.find((e) => e.uuid === "a1")?.parts.find((p) => p.kind === "tool");
    expect(tool?.kind === "tool" && tool.result?.text).toBe("const a = 1");
  });
});

describe("kiro: a reducer reads a torn stream the way the parser reads a whole file", () => {
  const fixture = readFileSync(join(import.meta.dir, "fixtures", "kiro", "messages.jsonl"), "utf8");
  const extra = [
    { id: "unicode", payload: { type: "assistant", operationType: "Say", content: "First line.\nSecond line: café 日本語." } },
    { id: "late-call", payload: { type: "tool_call", toolCallId: "late", toolName: "read_file", args: { path: "/example/sample.txt" }, status: "completed" } },
    { id: "late-result", payload: { type: "tool_result", toolCallId: "late", content: "first\nsecond", success: true } },
  ].map((entry) => JSON.stringify({ ...entry, timestamp: "2026-10-01T12:00:01.000Z" }));
  const text = fixture + [...extra, ...RUBBISH].join("\n");

  test("whole history, complete rows and arbitrary chunks agree", () => {
    // Given: saved-session rows include late tool output and Unicode.
    // When: the same bytes arrive whole, by row or across arbitrary chunk boundaries.
    // Then: each reading produces the same client-visible entries and tool updates.
    expectEquivalent(createKiroReducer, parseKiroTranscript, text);
  });
});

describe("codex: a reducer reads a torn stream the way the parser reads a whole file", () => {
  const item = (payload: Record<string, JsonValue>, ts = "2026-07-29T10:00:00.000Z") =>
    JSON.stringify({ timestamp: ts, type: "response_item", payload });
  const say = (role: "user" | "assistant", text: string) =>
    item({ type: "message", role, content: [{ type: role === "user" ? "input_text" : "output_text", text }] });
  const text = [
    JSON.stringify({ timestamp: "2026-07-29T10:00:00.000Z", type: "session_meta", payload: { id: "s", cwd: "/repo" } }),
    say("user", "fix the types"),
    // Two IDENTICAL rows, which is what `codexCursor`'s occurrence map exists for: the second must
    // get its own uuid or a caller cannot tell the two turns apart. A reducer that lost that state
    // between rows would give them the same name, and the equivalence check is what proves it did not.
    say("assistant", "Looking."),
    say("assistant", "Looking."),
    say("assistant", "line one\nline two"),
    item({ type: "function_call", name: "shell", arguments: JSON.stringify({ command: ["bash", "-lc", "ls"] }), call_id: "call_1" }),
    item({ type: "function_call_output", call_id: "call_1", output: JSON.stringify({ output: "total 0\n", metadata: { exit_code: 0 } }) }),
    // An output whose call fell outside the window.
    item({ type: "function_call_output", call_id: "gone", output: JSON.stringify({ output: "orphan", metadata: {} }) }),
    JSON.stringify({ timestamp: "2026-07-29T10:00:01.000Z", type: "event_msg", payload: { type: "agent_message", message: "dropped" } }),
    ...RUBBISH,
  ].join("\n");

  test("the three readings agree", () => {
    expectEquivalent(() => createCodexReducer(), parseCodexTranscript, text);
  });

  test("two identical rows keep two uuids, which is the carried state working", () => {
    const uuids = parseCodexTranscript(text).map((e) => e.uuid);
    expect(new Set(uuids).size).toBe(uuids.length);
  });
});

describe("grok: a reducer reads a torn stream the way the parser reads a whole file", () => {
  const text = [
    JSON.stringify({ type: "system", content: "You are Grok" }),
    JSON.stringify({ type: "user", content: [{ type: "text", text: "<user_query>run the suite</user_query>" }], prompt_index: 1 }),
    JSON.stringify({ type: "assistant", content: "one\ntwo" }),
    JSON.stringify({ type: "assistant", content: "", tool_calls: [{ id: "c1", name: "bash", arguments: '{"command":"bun test"}' }] }),
    JSON.stringify({ type: "tool_result", tool_call_id: "c1", content: "exit status 1" }),
    JSON.stringify({ type: "tool_result", tool_call_id: "gone", content: "orphan" }),
    ...RUBBISH,
  ].join("\n");

  test("the three readings agree", () => {
    expectEquivalent(() => createGrokReducer(), parseGrokTranscript, text);
  });
});

describe("pi: a reducer reads a torn stream the way the parser reads a whole file", () => {
  const row = (id: string, message: Record<string, JsonValue>) =>
    JSON.stringify({ type: "message", id, parentId: "p0", timestamp: "2026-07-29T10:00:00.000Z", message });
  const text = [
    JSON.stringify({ type: "session", version: 3, id: "019f1827-bf99-7927-9684-76318de905b5", cwd: "/repo" }),
    row("m1", { role: "user", content: [{ type: "text", text: "read it" }] }),
    row("m2", { role: "assistant", content: [{ type: "text", text: "one\ntwo" }] }),
    row("m3", { role: "assistant", content: [{ type: "toolCall", id: "call_1", name: "read", arguments: { path: "/x" } }] }),
    row("m4", { role: "toolResult", toolCallId: "call_1", toolName: "read", content: [{ type: "text", text: "file contents" }] }),
    row("m5", { role: "toolResult", toolCallId: "gone", toolName: "read", content: [{ type: "text", text: "orphan" }] }),
    ...RUBBISH,
  ].join("\n");

  test("the three readings agree", () => {
    expectEquivalent(() => createPiReducer(), parsePiTranscript, text);
  });
});

describe("opencode: a reducer reads a torn stream the way the parser reads a whole file", () => {
  const line = (id: string, data: JsonValue, parts: JsonValue[], ts = 1_785_743_162_994) =>
    JSON.stringify({ id, ts, data, parts: parts.map((d, i) => ({ id: `prt_${id}_${i}`, data: d })) });
  const text = [
    line("msg_a", { role: "user", time: { created: 1 }, agent: "build" }, [{ type: "text", text: "hi", time: { start: 1, end: 2 } }]),
    line("msg_b", { role: "assistant", time: { created: 2 }, path: { cwd: "/repo", root: "/" } }, [
      { type: "reasoning", text: "thinking", time: { start: 1, end: 2 }, metadata: {} },
      { type: "text", text: "one\ntwo", time: { start: 1, end: 2 } },
      // A tool part carries its own result INSIDE the composed line, which is why this adapter folds
      // nothing across rows (see the comment at `createOpencodeReducer`).
      { type: "tool", tool: "bash", callID: "call_1", state: { status: "completed", input: { command: "ls" }, output: "total 0" } },
    ]),
    ...RUBBISH,
  ].join("\n");

  test("the three readings agree", () => {
    expectEquivalent(() => createOpencodeReducer(), parseOpencodeTranscript, text);
  });
});

describe("muse: a reducer reads a torn stream the way the parser reads a whole file", () => {
  const row = (id: string, payloadType: string, payload: Record<string, JsonValue>) =>
    JSON.stringify({ schema_version: 1, id, recorded_at: 1790904354495081, payload_type: payloadType, payload });
  const text = [
    row("row-1", "runtime.user_intent.accepted", {
      model_messages: [{ role: "user", content: [{ kind: "text", text: "run it" }] }],
    }),
    row("row-2", "runtime.session", {
      kind: "run",
      run_id: "run-1",
      event: { kind: "assistant_message_committed", message_id: "m1", text: "one\ntwo" },
    }),
    row("row-3", "runtime.session", {
      kind: "run",
      run_id: "run-1",
      event: {
        kind: "assistant_tool_calls_committed",
        message_id: "m1",
        tool_calls: [{ id: "fc_0", call_id: "call_1", name: "bash", args: '{"command":"ls"}' }],
      },
    }),
    row("row-4", "runtime.session", {
      kind: "run",
      run_id: "run-1",
      event: {
        kind: "tool_result_batch_committed",
        message_id: "m1",
        results: [{ tool_call_id: "call_1", tool_call_index: 0, text: "total 0" }],
      },
    }),
    row("row-5", "runtime.session", {
      kind: "run",
      run_id: "run-1",
      event: {
        kind: "tool_result_batch_committed",
        message_id: "m1",
        results: [{ tool_call_id: "gone", tool_call_index: 0, text: "orphan" }],
      },
    }),
    ...RUBBISH,
  ].join("\n");

  test("the three readings agree", () => {
    expectEquivalent(() => createMuseReducer(), parseMuseTranscript, text);
  });
});

describe("hermes: a reducer reads a torn stream the way the parser reads a whole file", () => {
  const text = [
    JSON.stringify({ id: 1, role: "user", content: "show history", timestamp: 1 }),
    JSON.stringify({ id: 2, role: "assistant", content: "one\ntwo", reasoning: "read-only", timestamp: 2 }),
    JSON.stringify({
      id: 3,
      role: "assistant",
      content: "Running it.",
      tool_calls: JSON.stringify([{ id: "call-1", function: { name: "bash", arguments: '{"command":"pwd"}' } }]),
      timestamp: 3,
    }),
    JSON.stringify({ id: 4, role: "tool", tool_call_id: "call-1", tool_name: "bash", content: "/home/you", timestamp: 4 }),
    ...RUBBISH,
  ].join("\n");

  test("the three readings agree", () => {
    expectEquivalent(() => createHermesReducer(), parseHermesTranscript, text);
  });
});

describe("openclaw: a reducer reads a torn stream the way the parser reads a whole file", () => {
  // The 2026.10.2 re-capture's branch, which carries every shape the normaliser rewrites: string user
  // turns, a meta `tool_call` renamed to `ask_user`, its nested-tool row, and the unwrapped result.
  // SAFETY: the fixture is this suite's own file, written in exactly this shape by the lab's extractor.
  const fixture = JSON.parse(
    readFileSync(join(import.meta.dir, "fixtures", "openclaw", "session-2026.10.2.json"), "utf8"),
  ) as { rows: { active: number | null; row: JsonValue }[] };
  const text = [
    ...fixture.rows
      .filter((r) => r.active !== null)
      .toSorted((a, b) => (a.active ?? 0) - (b.active ?? 0))
      .map((r) => JSON.stringify(r.row)),
    ...RUBBISH,
  ].join("\n");

  test("the three readings agree", () => {
    expectEquivalent(() => createOpenclawReducer(), parseOpenclawTranscript, text);
  });
});

describe("the line feeder", () => {
  test("holds a fragment until the row is complete", () => {
    const feeder = createLineFeeder();
    expect(feeder.push('{"a":1}\n{"b":')).toEqual(['{"a":1}']);
    expect(feeder.push("2}")).toEqual([]);
    expect(feeder.push("\n")).toEqual(['{"b":2}']);
    expect(feeder.flush()).toEqual([]);
  });

  test("gives up its fragment only on flush, which is what a whole-file read does", () => {
    const feeder = createLineFeeder();
    expect(feeder.push('{"a":1}\n{"b":2}')).toEqual(['{"a":1}']);
    expect(feeder.flush()).toEqual(['{"b":2}']);
    expect(feeder.flush()).toEqual([]);
  });

  test("passes a run of empty rows through rather than swallowing them", () => {
    // `text.split("\n")` yields an empty string per blank row, and the reducers skip them. A feeder
    // that dropped them would still agree, but only by luck: nothing here may decide what a row means.
    expect(createLineFeeder().push("a\n\n\nb\n")).toEqual(["a", "", "", "b"]);
  });
});

describe("dsh-tui: a reducer reads a torn stream the way the parser reads a whole file", () => {
  const fixture = readFileSync(join(import.meta.dir, "fixtures", "dsh", "session.v4.jsonl"), "utf8");
  const extra = [
    { type: "assistant/message", seq: 900, time: 1790000100000, data: { message: { role: "assistant", id: "unicode", content: [{ type: "text", text: "First line.\nSecond line: café 日本語." }, { type: "tool-call", id: "late", name: "read", arguments: JSON.stringify({ path: "/example/sample.txt" }) }] } } },
    { type: "tool/result", seq: 901, time: 1790000100500, data: { message: { role: "tool", id: "late-result", toolCallId: "late", content: [{ type: "text", text: "first\nsecond" }], isError: false } } },
  ].map((row) => JSON.stringify(row));
  const text = fixture + [...extra, ...RUBBISH].join("\n");

  test("whole history, complete rows and arbitrary chunks agree", () => {
    expectEquivalent(createDshReducer, parseDshTranscript, text);
  });
});

describe("mcode: a reducer reads a torn stream the way the parser reads a whole file", () => {
  const row = (message: Record<string, JsonValue>, messageId: string) =>
    JSON.stringify({ message_id: messageId, turn_id: "turn-1", message });
  // mcode wraps the operator's words in injected plumbing and marks the spoken part with
  // `canonicalTextRange`, so the corpus carries a range that really lands inside the text.
  const spoken = "why is this not chat?";
  const plumbing = `<system-reminder>\nskills\n</system-reminder>\n\n${spoken}`;
  const start = plumbing.indexOf(spoken);
  const text = [
    row(
      {
        role: "user",
        content: [{ type: "text", text: plumbing }],
        canonicalTextRange: { startOffset: start, endOffset: start + spoken.length },
      },
      "msg-user-1",
    ),
    row(
      {
        role: "assistant",
        timestamp: 1793749975159,
        content: [
          { type: "thinking", thinking: "Run ls." },
          // The escaped newline is the only way a row carries one: the splitter must never take the
          // two characters `\` `n` for the byte 0x0A.
          { type: "text", text: "First line.\nSecond line: café 日本語." },
          { type: "toolCall", id: "call_1", name: "shell_command", arguments: { command: "ls" } },
        ],
      },
      "msg-asst-1",
    ),
    row(
      {
        role: "toolResult",
        toolCallId: "call_1",
        toolName: "shell_command",
        content: [{ type: "text", text: "file.ts\nREADME.md" }],
        isError: false,
        timestamp: 1793750003315,
      },
      "msg-tool-1",
    ),
    // A result whose call is not in this stream stands alone, which is the one branch that adds an
    // entry instead of folding one.
    row(
      { role: "toolResult", toolCallId: "gone", toolName: "shell_command", content: [{ type: "text", text: "orphan" }] },
      "msg-tool-2",
    ),
    ...RUBBISH,
  ].join("\n");

  test("whole history, complete rows and arbitrary chunks agree", () => {
    expectEquivalent(createMcodeReducer, parseMcodeTranscript, text);
  });
});

describe("claude: subagent returns read the same torn or whole", () => {
  const row = (o: Record<string, JsonValue>) => JSON.stringify(o);
  const agent = "af52a45b4a25847ac";
  const notification = (result: string, status = "completed") =>
    `<task-notification>\n<task-id>${agent}</task-id>\n<tool-use-id>toolu_sub</tool-use-id>\n<status>${status}</status>\n<summary>Agent "Lab" finished</summary>\n<result>${result}</result>\n</task-notification>`;
  const pointer = `This agent's report was delivered to you as a message from "${agent}" (its SubagentHandback call). Read it there; it is not repeated here.`;
  const text = [
    row({ type: "assistant", uuid: "a1", timestamp: "2026-12-23T09:00:00.000Z", message: { role: "assistant", content: [{ type: "tool_use", id: "toolu_sub", name: "Agent", input: { description: "Lab" } }] } }),
    row({ type: "user", uuid: "u1", timestamp: "2026-12-23T09:00:01.000Z", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_sub", content: "" }] }, toolUseResult: { isAsync: true, status: "async_launched", agentId: agent } }),
    // A report a notification carries: a note, and the card.
    row({ type: "user", uuid: "u2", timestamp: "2026-12-23T09:00:02.000Z", message: { role: "user", content: notification("LAB-R1") } }),
    // A hand-back taken mid-turn, then the pointer that follows it: one note, the card on the hand-back.
    row({ type: "attachment", uuid: "t1", timestamp: "2026-12-23T09:00:03.000Z", attachment: { type: "queued_command", prompt: `<agent-message from="${agent}">\nLAB-R2\n</agent-message>`, commandMode: "prompt", origin: { kind: "peer", from: agent, handback: true, handbackReportText: "LAB-R2" }, delivery_id: "d1" } }),
    row({ type: "user", uuid: "u3", timestamp: "2026-12-23T09:00:04.000Z", reportPointer: { note: pointer, flagged: false }, message: { role: "user", content: notification(pointer) } }),
    ...RUBBISH,
  ].join("\n");

  const waiting = "This agent has not reported yet: it is waiting on its own background work and will deliver its report through SubagentHandback when that finishes.";
  const launch = text.split("\n").slice(0, 2);
  const queued = (operation: string, content: string) => row({ type: "queue-operation", operation, content });
  const delivered = (uuid: string, content: string) => row({ type: "user", uuid, timestamp: "2026-12-23T09:00:05.000Z", message: { role: "user", content } });
  const handback = text.split("\n")[3]!;
  const flagged = handback.replace('"handback":true', '"handback":true,"flagged":true,"handbackNote":"SECURITY WARNING: lab"');
  const failed = notification(pointer, "failed");
  // How a pointer settles the card, in each order it can meet its hand-back.
  const POINTER_CASES = {
    "a delivered pointer with no hand-back": [delivered("p1", notification(pointer))],
    "a failed pointer with no hand-back": [delivered("p1", failed)],
    "a hand-back, then a failed pointer": [handback, delivered("p1", failed)],
    "a flagged hand-back, then its pointer": [flagged, delivered("p1", notification(pointer))],
    "a failed pointer queued before its hand-back and delivered after it": [queued("enqueue", failed), handback, queued("remove", failed), delivered("p1", failed)],
    "a waiting pointer, then the hand-back and its pointer": [delivered("p1", notification(waiting)), handback, delivered("p2", notification(pointer))],
  } satisfies Record<string, string[]>;

  test("the three readings agree", () => {
    expectEquivalent(() => createClaudeReducer(), parseClaudeTranscript, text);
  });

  for (const [name, rows] of Object.entries(POINTER_CASES)) {
    test(`the three readings agree: ${name}`, () => {
      expectEquivalent(() => createClaudeReducer(), parseClaudeTranscript, [...launch, ...rows, ...RUBBISH].join("\n"));
    });
  }
});
