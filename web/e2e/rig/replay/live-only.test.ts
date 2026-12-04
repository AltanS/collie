// The context digest of a Claude Code request leaves out the system-prompt paragraphs only a live login gets
// (cassette.ts `LIVE_ONLY_PARAGRAPHS`, listed by sha256): case 38 recorded on Sonnet held one, and its replay on
// the dummy login did not. The paragraph here is made up.
import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import { LIVE_ONLY_CONTEXTS, LIVE_ONLY_PARAGRAPHS, digestOf, matchContext, matchTurn, summarize, withoutLiveOnly, type Entry, type RequestSummary } from "./cassette";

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

// A context digest that only a live login gave, read as the replay's (cassette.ts `LIVE_ONLY_CONTEXTS`): case 38
// recorded live on 2.1.336 has `5f7fdad4d28cc59d` on every turn, and its replay on the dummy login sends
// `38798d7b5b3d3ee1`, on Herdr and on herdr-core alike.
describe("the context digests of a live login", () => {
  const RECORDED = "5f7fdad4d28cc59d";
  const REPLAY = "38798d7b5b3d3ee1";
  const summary = (digest: string, prompt = "Reply with NOTED."): RequestSummary => ({
    api: "anthropic",
    model: "claude-sonnet-5-5",
    stream: true,
    tools: ["Bash", "Read"],
    prompt,
    tail: [],
    context: digest,
  });
  const recorded = (digest: string): Entry => {
    const s = summary(digest);
    return { kind: "turn", machine: "lead", ordinal: 0, request: { ...s, path: "/v1/messages", digest: digestOf(s) }, response: { status: 200, contentType: "text/event-stream", events: [] } };
  };
  const matches = (entry: Entry, live: RequestSummary): boolean => "entry" in matchTurn([entry], "lead", live, new Set(), "claude.ask-remind");

  it("lists the 2.1.336 Sonnet pair, each as 16 hex", () => {
    expect(LIVE_ONLY_CONTEXTS.get(RECORDED)).toBe(REPLAY);
    for (const [from, to] of LIVE_ONLY_CONTEXTS) {
      expect(from).toMatch(/^[0-9a-f]{16}$/u);
      expect(to).toMatch(/^[0-9a-f]{16}$/u);
    }
  });

  it("reads a listed digest as the replay's and leaves any other as it is", () => {
    expect(matchContext(RECORDED)).toBe(REPLAY);
    expect(matchContext(REPLAY)).toBe(REPLAY);
    expect(matchContext("077467d9ba43349e")).toBe("077467d9ba43349e");
    expect(matchContext(undefined)).toBeUndefined();
  });

  it("matches a turn recorded with the live digest to a replay that sends the dummy login's digest", () => {
    expect(matches(recorded(RECORDED), summary(REPLAY))).toBe(true);
    expect(matches(recorded(REPLAY), summary(REPLAY))).toBe(true);
  });

  it("still refuses another context, or the same context with another prompt", () => {
    expect(matches(recorded(RECORDED), summary("077467d9ba43349e"))).toBe(false);
    expect(matches(recorded("0123456789abcdef"), summary(REPLAY))).toBe(false);
    expect(matches(recorded(RECORDED), summary(REPLAY, "Reply with DONE."))).toBe(false);
  });
});
