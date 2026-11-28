// The context digest of a Claude Code request leaves out the system-prompt paragraphs only a live login gets
// (cassette.ts `LIVE_ONLY_PARAGRAPHS`, listed by sha256): case 38 recorded on Sonnet held one, and its replay on
// the dummy login did not. The paragraph here is made up.
import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import { LIVE_ONLY_PARAGRAPHS, summarize, withoutLiveOnly } from "./cassette";

const EXTRA = "A made-up paragraph that only a live login would add to the prompt.";
const LIVE = new Set([createHash("sha256").update(EXTRA).digest("hex")]);
const block = (text: string) => [{ type: "text", text: "You are Claude Code." }, { type: "text", text, cache_control: { type: "ephemeral" } }];

const body = (lastBlock: string, tool = "Bash") =>
  JSON.stringify({
    model: "claude-sonnet-5-5",
    stream: true,
    system: block(lastBlock),
    tools: [{ name: tool, description: "Run a command.", input_schema: { type: "object" } }],
    messages: [{ role: "user", content: [{ type: "text", text: "Reply with NOTED." }] }],
  });

const context = (raw: string) => summarize("/v1/messages?beta=true", raw, [], "anthropic").context;

describe("the paragraphs of a live login", () => {
  it("lists each paragraph only as a sha256 in hex", () => {
    expect(LIVE_ONLY_PARAGRAPHS.size).toBeGreaterThan(0);
    for (const hash of LIVE_ONLY_PARAGRAPHS) expect(hash).toMatch(/^[0-9a-f]{64}$/u);
  });

  it("drops a listed paragraph at the end, in the middle and as the whole text, and keeps the rest as it was", () => {
    expect(withoutLiveOnly(block(`First.\n\n${EXTRA}`), LIVE)).toEqual(block("First."));
    expect(withoutLiveOnly(block(`First.\n\n${EXTRA}\n\nLast.`), LIVE)).toEqual(block("First.\n\nLast."));
    expect(withoutLiveOnly(`${EXTRA}`, LIVE)).toBe("");
    expect(withoutLiveOnly(null, LIVE)).toBeNull();
  });

  it("keeps a paragraph that differs from the listed one by a word, or that only contains it", () => {
    const changed = `First.\n\n${EXTRA.replace("made-up", "invented")}`;
    expect(withoutLiveOnly(block(changed), LIVE)).toEqual(block(changed));
    const inside = `First.\n\nBefore. ${EXTRA}`;
    expect(withoutLiveOnly(block(inside), LIVE)).toEqual(block(inside));
  });

  it("still changes the context with any other change to the system prompt or the tools", () => {
    const base = context(body("Guidance."));
    expect(base).toMatch(/^[0-9a-f]{16}$/u);
    expect(context(body("Other guidance."))).not.toBe(base);
    expect(context(body("Guidance.", "Write"))).not.toBe(base);
    expect(context(body(`Guidance.\n\n${EXTRA}`))).not.toBe(base);
  });
});
