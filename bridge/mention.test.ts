import { describe, expect, test } from "bun:test";

import { member } from "./crew/fixtures.ts";
import type { ForwardTransport } from "./crew/forward.ts";
import { CrewLead } from "./crew/lead.ts";
import { parsePeerSnapshot } from "./crew/merge.ts";
import { parseMentionVersion, type PeerOutcome } from "./crew/peer-client.ts";
import { CrewRegistry } from "./crew/registry.ts";
import type { JsonObject } from "./json.ts";
import { localSnapshotView } from "./local-key.ts";
import { MENTION_VERSION, memberMention, mentionWire } from "./mention.ts";
import { bridgeConfigBody, memberMentionVersion } from "./server.ts";
import { DEFAULT_MAX_UPLOAD_BYTES } from "./uploads.ts";
import { parseJsonObject } from "../web/src/lib/json.ts";
import { loadProfiles } from "../web/src/lib/surface/profile.ts";

// ADR 0203: a pane's file mention at the seams it crosses. The profile's form becomes the pane field, the lead reads
// a member's field again, the `see` view never carries it, and `/api/config` and the crew hello publish its number
// with the per-host rule of `launchPlace`.

function body(agents: readonly JsonObject[]): JsonObject {
  return { sessions: [{ name: "default", isPrimary: true }], agents: [...agents], shellPanes: [] };
}

function memberPane(extra: JsonObject): JsonObject {
  return { paneId: "t1", status: "idle", workspaceNumber: 1, workspaceId: "s", workspaceLabel: "s", tabId: "x", agent: "omp", cwd: "/", focused: false, ...extra };
}

describe("the pane field", () => {
  test("carries the form of omp's block and never its proof, its list sign or its end rule", () => {
    const block = loadProfiles().get("omp")!.mention!;
    expect(mentionWire(block)).toEqual({ lead: "@", quote: null });
    // ADR 0208: Codex writes a plain path; `opens` (its list sign) stays in the bridge.
    expect(mentionWire(loadProfiles().get("codex")!.mention!)).toEqual({ lead: "", quote: "double" });
  });
});

describe("the lead reads a member's mention again", () => {
  test("a lead of the profile's shape and a known quote are kept", () => {
    expect(parsePeerSnapshot(body([memberPane({ mention: { lead: "@", quote: null } })]))?.agents[0]?.mention).toEqual({ lead: "@", quote: null });
    expect(parsePeerSnapshot(body([memberPane({ mention: { lead: "@file:", quote: "double", extra: 1 } })]))?.agents[0]?.mention).toEqual({ lead: "@file:", quote: "double" });
    // ADR 0208: a plain path (Codex) has no lead at all.
    expect(parsePeerSnapshot(body([memberPane({ mention: { lead: "", quote: "double" } })]))?.agents[0]?.mention).toEqual({ lead: "", quote: "double" });
    // Eight code points outside the basic plane are sixteen UTF-16 units, and still one short sign.
    const eight = "\u{1F4CE}".repeat(8);
    expect(memberMention({ lead: eight, quote: null })).toEqual({ lead: eight, quote: null });
  });

  test("any other shape is dropped, as an older member sends none", () => {
    for (const mention of ["@", null, [], { lead: "" }, { lead: "@ x", quote: null }, { lead: "@\u001b", quote: null }, { lead: '@"', quote: null }, { lead: "@abcdefghi", quote: null }, { lead: "\u{1F4CE}".repeat(9), quote: null }, { lead: "@\u2028", quote: null }, { lead: "@\u2029", quote: null }, { lead: "@", quote: "single" }, { lead: "@" }, { lead: 1, quote: null }]) {
      const pane = parsePeerSnapshot(body([memberPane({ mention })]))?.agents[0];
      expect(pane, JSON.stringify(mention)).toBeDefined();
      expect(pane && "mention" in pane, JSON.stringify(mention)).toBe(false);
    }
    expect(memberMention(undefined)).toBeUndefined();
    expect(memberMention({ lead: "@", quote: "double" })).toEqual({ lead: "@", quote: "double" });
  });
});

describe("the see view", () => {
  test("never carries the field", () => {
    const wire = parseJsonObject(JSON.stringify(body([memberPane({ mention: { lead: "@", quote: null } })])));
    if (wire === undefined) throw new Error("no body");
    expect(JSON.stringify(wire)).toContain("mention");
    expect(JSON.stringify(localSnapshotView(wire))).not.toContain("mention");
  });
});

const NOW = 1_754_000_000_000;
const SNAPSHOT = { sessions: [{ name: "default", isPrimary: true, reachable: true, agents: 0, working: 0, blocked: 0 }], agents: [], shellPanes: [] };
type Hello = { readonly version: string | null; readonly mention?: number };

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

describe("the capability number", () => {
  test("the lead keeps each member's number from its hello, and a member that sends none has none", async () => {
    const named = leadWith({ version: "1.32.0", mention: 1 });
    expect(named.mentionFor("laptop")).toBeNull();
    await named.sweep();
    await Bun.sleep(5);
    expect(named.mentionFor("laptop")).toBe(1);
    const silent = leadWith({ version: "1.31.0" });
    await silent.sweep();
    await Bun.sleep(5);
    expect(silent.mentionFor("laptop")).toBeNull();
  });

  test("the hello's number is read closed: only a positive whole number counts", () => {
    expect(parseMentionVersion({ mention: 1 })).toBe(1);
    for (const value of [0, -1, 1.5, "1", null, true, [1], {}]) expect(parseMentionVersion({ mention: value })).toBeNull();
    expect(parseMentionVersion({})).toBeNull();
  });

  test("the config body appends it, omits it when absent, and caps a member's at the lead's own", () => {
    const base = { push: true, vapidPublicKey: "BKey", build: "abc123", mode: "solo" } as const;
    expect("mention" in bridgeConfigBody(base)).toBe(false);
    const config = bridgeConfigBody({ ...base, apiVersion: 3, suggestions: 1, mention: MENTION_VERSION });
    expect(config.mention).toBe(1);
    expect(Object.keys(config).at(-1)).toBe("mention");
    expect(memberMentionVersion(null)).toBeUndefined();
    expect(memberMentionVersion(1)).toBe(1);
    expect(memberMentionVersion(MENTION_VERSION + 3)).toBe(MENTION_VERSION);
  });
});
