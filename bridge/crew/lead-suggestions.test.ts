import { describe, expect, test } from "bun:test";

import { bridgeConfigBody, memberSuggestions } from "../server.ts";
import { SUGGESTIONS_VERSION } from "../suggestions.ts";
import { DEFAULT_MAX_UPLOAD_BYTES } from "../uploads.ts";
import { member } from "./fixtures.ts";
import type { ForwardTransport } from "./forward.ts";
import { CrewLead } from "./lead.ts";
import { parseSuggestionsVersion, type PeerOutcome } from "./peer-client.ts";
import { CrewRegistry } from "./registry.ts";

// ADR 0200: the lead keeps the suggested-prompts number each member announced in its hello, and the
// config body publishes it per machine, as `launchPlace` is (lead-launch-place.test.ts).

const NOW = 1_754_000_000_000;
const SNAPSHOT = { sessions: [{ name: "default", isPrimary: true, reachable: true, agents: 0, working: 0, blocked: 0 }], agents: [], shellPanes: [] };

type Hello = { readonly version: string | null; readonly suggestions?: number };

function leadWith(hello: Hello) {
  const registry = new CrewRegistry({ sessions: { get: () => undefined }, self: "desk", members: () => [member({ memberId: "laptop" })] });
  const proxy: ForwardTransport = () => Promise.resolve({ ok: true, value: new Response("{}", { status: 200 }), status: 200, member: "laptop", receivedAt: NOW, date: null });
  return new CrewLead({
    log: () => {},
    registry,
    snapshot: () => Promise.resolve({ ok: true, value: SNAPSHOT, status: 200, member: null, receivedAt: NOW, date: null }),
    proxy,
    hello: (): Promise<PeerOutcome<Hello>> => Promise.resolve({ ok: true, value: hello, status: 200, member: "laptop", receivedAt: NOW, date: null }),
    self: { id: "desk", name: "the herd" },
    maxUploadBytes: DEFAULT_MAX_UPLOAD_BYTES,
    now: () => NOW,
  });
}

async function swept(lead: CrewLead): Promise<void> {
  await lead.sweep();
  await Bun.sleep(5);
}

describe("the lead keeps each member's suggestions number", () => {
  test("from its hello, and a member that sends none has none", async () => {
    const named = leadWith({ version: "1.32.0", suggestions: 1 });
    expect(named.suggestionsFor("laptop")).toBeNull();
    await swept(named);
    expect(named.suggestionsFor("laptop")).toBe(1);
    expect(named.suggestionsFor("nobody")).toBeNull();
    const silent = leadWith({ version: "1.31.0" });
    await swept(silent);
    expect(silent.suggestionsFor("laptop")).toBeNull();
  });
});

describe("the hello's number is read closed", () => {
  test("only a positive whole number counts", () => {
    expect(parseSuggestionsVersion({ suggestions: 1 })).toBe(1);
    for (const value of [0, -1, 1.5, "1", null, true, [1], {}]) expect(parseSuggestionsVersion({ suggestions: value })).toBeNull();
    expect(parseSuggestionsVersion({})).toBeNull();
    expect(parseSuggestionsVersion("hello")).toBeNull();
  });
});

describe("the config body publishes suggestions", () => {
  test("appended, and omitted when absent", () => {
    const base = { push: true, vapidPublicKey: "BKey", build: "abc123", mode: "solo" } as const;
    expect("suggestions" in bridgeConfigBody(base)).toBe(false);
    const body = bridgeConfigBody({ ...base, apiVersion: 3, suggestions: SUGGESTIONS_VERSION });
    expect(body.suggestions).toBe(1);
    expect(Object.keys(body).at(-1)).toBe("suggestions");
  });

  test("a member's number is capped at the lead's own, and none stays none", () => {
    expect(memberSuggestions(null)).toBeUndefined();
    expect(memberSuggestions(1)).toBe(1);
    expect(memberSuggestions(SUGGESTIONS_VERSION + 3)).toBe(SUGGESTIONS_VERSION);
  });
});
