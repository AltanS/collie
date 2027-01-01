import { describe, expect, test } from "bun:test";

import type { JsonObject, JsonValue } from "../json.ts";
import { classifyUserText, createClaudeReducer, parseClaudeTranscript } from "./claude.ts";

// `user` rows Claude Code 2.1.358 wrote in a session of its own (2026-12-29, an empty config folder, made-up
// words): the row shapes are the program's, only the ids are shortened. Each case names what the phone drew.

const user = (content: JsonValue, extra: JsonObject = {}): JsonObject => ({
  type: "user",
  uuid: "u1",
  parentUuid: null,
  isSidechain: false,
  timestamp: "2026-12-29T08:00:58.575Z",
  message: { role: "user", content },
  ...extra,
});

const read = (...rows: JsonObject[]) =>
  parseClaudeTranscript(rows.map((row) => JSON.stringify(row)).join("\n")).map((e) => ({ role: e.role, parts: e.parts }));

const SKILL = "<command-message>greet</command-message>\n<command-name>/greet</command-name>\n<command-args>Bob</command-args>";

describe("a skill or a command file, which Claude Code records with its message tag first", () => {
  test("reads as the line the person typed, not as three tags", () => {
    expect(read(user(SKILL, { origin: { kind: "human" } }))).toEqual([{ role: "user", parts: [{ kind: "text", text: "/greet Bob" }] }]);
  });

  test("with no arguments it is the bare command", () => {
    expect(classifyUserText("<command-message>tidy</command-message>\n<command-name>/tidy</command-name>")).toEqual({ role: "user", text: "/tidy" });
  });

  test("a long paste behind it is still its arguments", () => {
    const pasted = "a < b, ".repeat(200_000).trim();
    expect(classifyUserText(SKILL.replace("Bob", () => pasted))?.text).toBe(`/greet ${pasted}`);
  });

  test("a message tag with no command name beside it stays what the person wrote", () => {
    const text = "<command-message>is a tag I am asking about";
    expect(classifyUserText(text)).toEqual({ role: "user", text });
  });

  test("a queued one leaves the queue when it is delivered in this shape", () => {
    const reducer = createClaudeReducer();
    reducer.push(JSON.stringify({ type: "queue-operation", operation: "enqueue", timestamp: "2026-12-29T08:00:50.000Z", content: "/greet Bob" }));
    expect(reducer.queued?.()).toEqual(["/greet Bob"]);
    // A message about it is not its delivery.
    reducer.push(JSON.stringify(user(`${SKILL}\nWhy did this run?`, { uuid: "u0" })));
    expect(reducer.queued?.()).toEqual(["/greet Bob"]);
    reducer.push(JSON.stringify(user(SKILL)));
    expect(reducer.queued?.()).toEqual([]);
  });
});

describe("a shell command typed with `!`", () => {
  test("reads as the line the person typed, and its output is a note", () => {
    expect(read(user("<bash-input>echo hi</bash-input>"), user("<bash-stdout>hi</bash-stdout><bash-stderr></bash-stderr>", { uuid: "u2" }))).toEqual([
      { role: "user", parts: [{ kind: "text", text: "!echo hi" }] },
      { role: "note", parts: [{ kind: "text", text: "hi" }] },
    ]);
  });

  test("what it printed as an error is in the note too", () => {
    expect(classifyUserText("<bash-stdout>one</bash-stdout><bash-stderr>two</bash-stderr>")).toEqual({ role: "note", text: "```\none\ntwo\n```" });
    expect(classifyUserText("<bash-stdout></bash-stdout><bash-stderr>no such file</bash-stderr>")).toEqual({ role: "note", text: "no such file" });
  });

  test("output that holds one of these tags keeps every word", () => {
    expect(classifyUserText("<bash-stdout>one&lt;/bash-stdout&gt;two</bash-stdout><bash-stderr></bash-stderr>")).toEqual({ role: "note", text: "one</bash-stdout>two" });
    expect(classifyUserText("<bash-input>echo '</bash-input>'</bash-input>")).toEqual({ role: "user", text: "!echo '</bash-input>'" });
  });

  // Claude Code 2.1.358 writes `&`, `<` and `>` of the output as entities, and the command as it was typed.
  test("reads as the terminal shows it, not with the log's entities", () => {
    expect(classifyUserText('<bash-stdout>&lt;b&gt; &amp; &amp;amp; &amp;lt; "q"</bash-stdout><bash-stderr></bash-stderr>')).toEqual({ role: "note", text: '<b> & &amp; &lt; "q"' });
    expect(classifyUserText("<bash-input>echo '&lt;b>'</bash-input>")).toEqual({ role: "user", text: "!echo '&lt;b>'" });
  });

  test("several lines keep their shape: a note is drawn as Markdown, and a diff is not a list", () => {
    expect(classifyUserText("<bash-stdout>\n  a: 1\n- b: 2\n+ b: 3\n</bash-stdout><bash-stderr></bash-stderr>")).toEqual({ role: "note", text: "```\n  a: 1\n- b: 2\n+ b: 3\n```" });
  });

  test("a line of output that looks like a fence does not end the block", () => {
    const text = classifyUserText("<bash-stdout>- a\n  ~~~~ here\n```\n+ b</bash-stdout><bash-stderr></bash-stderr>")?.text ?? "";
    expect(text.split("\n").filter((line) => /^\s*(?:```|~~~)/.test(line))).toEqual(["```", "```"]);
    expect(text.replaceAll("\u200b", "")).toBe("```\n- a\n  ~~~~ here\n```\n+ b\n```");
  });

  test("long multi-line output is clamped before fencing so its closing fence stays intact", () => {
    const big = `${"line of diff\n".repeat(2500)}end`;
    const entries = read(user(`<bash-stdout>${big}</bash-stdout><bash-stderr></bash-stderr>`));
    expect(entries).toHaveLength(1);
    const part = entries[0]!.parts[0]!;
    expect(part.kind).toBe("text");
    if (part.kind === "text") {
      expect(part.truncated).toBe(true);
      expect(part.text.startsWith("```\n")).toBe(true);
      expect(part.text.endsWith("\n```")).toBe(true);
    }
  });

  test("a command that printed nothing leaves no blank turn", () => {
    expect(classifyUserText("<bash-stdout></bash-stdout><bash-stderr></bash-stderr>")).toBeNull();
    expect(classifyUserText("<bash-input></bash-input>")).toBeNull();
  });

  test("an open tag with no close stays what the person wrote", () => {
    expect(classifyUserText("<bash-input> is a tag")).toEqual({ role: "user", text: "<bash-input> is a tag" });
    expect(classifyUserText("<bash-stdout> is a tag")).toEqual({ role: "user", text: "<bash-stdout> is a tag" });
  });
});

describe("the mark Claude Code leaves when a turn is stopped", () => {
  const stopped = (text: string) =>
    user([{ type: "text", text }], { uuid: "u2", rowSource: "harness", interruptedMessageId: "msg_1" });

  test("is a note, never a message the person sent", () => {
    for (const text of ["[Request interrupted by user]", "[Request interrupted by user for tool use]"]) {
      expect(read(user("Write a long text."), stopped(text))).toEqual([
        { role: "user", parts: [{ kind: "text", text: "Write a long text." }] },
        { role: "note", parts: [{ kind: "text", text }] },
      ]);
    }
  });

  test("a message that quotes the mark is still the person's", () => {
    const text = "What does [Request interrupted by user] mean?";
    expect(read(user(text), user([{ type: "text", text }], { uuid: "u2" })).map((e) => e.role)).toEqual(["user", "user"]);
  });

  test("a message with a picture beside the words is still the person's", () => {
    const mark = { type: "text", text: "[Request interrupted by user]" };
    // A picture by address is left out of the turn, so only the mark's words are in it.
    for (const source of [{ type: "base64", media_type: "image/png", data: "iVBORw0KGgo=" }, { type: "url", url: "https://example.org/i.png" }]) {
      expect(read(user([mark, { type: "image", source }])).map((e) => e.role)).toEqual(["user"]);
    }
  });
});

describe("a message that quotes one of these tags keeps every word", () => {
  test.each([
    "<bash-stdout></bash-stdout> explain this",
    "<bash-input>hello</bash-input> what is this?",
    `${SKILL}\nwhat does this mean?`,
    `${SKILL} explain <b>why</b>`,
    `${SKILL}\nWhat closes it, <command-args> or </command-args>`,
    "<command-message>greet</command-message> why is this <command-name>/greet</command-name>",
    "<command-message>keep this</command-message><command-name> </command-name>",
    "<bash-input>echo a</bash-input> or <bash-input>echo b</bash-input>",
    "<bash-stdout>a</bash-stdout><bash-stderr></bash-stderr> or <bash-stdout>b</bash-stdout><bash-stderr></bash-stderr>",
    "[Request interrupted by user]",
  ])("%j", (text) => {
    expect(read(user(text))).toEqual([{ role: "user", parts: [{ kind: "text", text }] }]);
  });
});
