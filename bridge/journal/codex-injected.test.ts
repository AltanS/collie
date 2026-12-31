import { describe, expect, test } from "bun:test";

import type { JsonObject } from "../json.ts";
import { parseCodexTranscript } from "./codex.ts";

// The first `user` row of a Codex session in a folder with an AGENTS.md, as codex-cli 0.180.0 wrote it
// (2026-12-29, a session of its own): the file's text and the environment, one block each, in one row.
// codex-cli 0.163.0 wrote the same first block (fixtures/codex-rewind).

const AGENTS = "# AGENTS.md instructions for /repo\n\n<INSTRUCTIONS>\n# Demo rules\n\nAlways answer in one short line.\n\n</INSTRUCTIONS>";
const ENVIRONMENT = "<environment_context>\n  <cwd>/repo</cwd>\n</environment_context>";

const message = (texts: string[], more: JsonObject = {}) =>
  JSON.stringify({
    timestamp: "2026-12-29T08:10:40.000Z",
    type: "response_item",
    payload: { type: "message", role: "user", content: texts.map((text) => ({ type: "input_text", text })), ...more },
  });
/** A row that names no kinds, and one that names a kind for each block, as Codex writes it. */
const row = (...texts: string[]) => message(texts);
const named = (kinds: string[], ...texts: string[]) => message(texts, { internal_chat_message_metadata_passthrough: { content_item_kinds: kinds } });

const said = (...rows: string[]) =>
  parseCodexTranscript(rows.join("\n")).flatMap((e) => e.parts.flatMap((p) => (p.kind === "text" ? [`${e.role}: ${p.text}`] : [])));

describe("the project instructions Codex sends as a user turn", () => {
  test("are never the person's first message", () => {
    expect(said(row(AGENTS, ENVIRONMENT), row("hello"))).toEqual(["user: hello"]);
    expect(said(row(AGENTS), row("hello"))).toEqual(["user: hello"]);
  });

  test("the kinds Codex names decide, whatever the text looks like", () => {
    expect(said(named(["agents_md.instructions", "environments.environment_context"], AGENTS, ENVIRONMENT), named(["user.text"], "hello"))).toEqual(["user: hello"]);
    // The person pasted the whole block, to ask about it later.
    expect(said(named(["user.text"], AGENTS))).toEqual([`user: ${AGENTS}`]);
    expect(said(named(["agents_md.instructions", "user.text"], AGENTS, "hello"))).toEqual([expect.stringMatching(/hello$/)]);
    expect(said(named(["agents_md.instructions"], AGENTS, "hello"))).toEqual([expect.stringMatching(/hello$/)]);
    expect(said(named(["agents_md.instructions"], "rules in words of another version"))).toEqual([]);
    expect(said(named(["unknown"], ENVIRONMENT))).toEqual([`user: ${ENVIRONMENT}`]);
  });

  test("a message about the file is still the person's", () => {
    const heading = "# AGENTS.md instructions are too long, cut them";
    for (const text of [heading, `${heading}\n\n<INSTRUCTIONS>\nBe short.\n</INSTRUCTIONS>`, `Why does this say so?\n\n${AGENTS}`, `${AGENTS}\n\nShorten this for me.`, `${AGENTS}\n\nWhich of the two is better?\n\n${AGENTS}`]) {
      expect(said(row(text))).toEqual([`user: ${text}`]);
    }
  });

  test("the environment is dropped as before, whatever its row holds after it, in a list or a plain string", () => {
    expect(said(row(ENVIRONMENT, "<another_block/>"))).toEqual([]);
    expect(said(JSON.stringify({ timestamp: "", type: "response_item", payload: { type: "message", role: "user", content: ENVIRONMENT } }))).toEqual([]);
  });

  test("words of the person's in the same row keep the row", () => {
    expect(said(row(AGENTS, "hello"))).toEqual([expect.stringMatching(/hello$/)]);
    expect(said(row(AGENTS, `${ENVIRONMENT}\n\nWhy is this set?`))).toEqual([expect.stringMatching(/Why is this set\?$/)]);
    expect(said(row(AGENTS, `${ENVIRONMENT}\n\nWhich one is used?\n\n${ENVIRONMENT}`))).toEqual([expect.stringMatching(/Which one is used\?/)]);
  });
});
