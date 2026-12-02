import { describe, expect, test } from "bun:test";

import { bridgeConfigBody } from "../server.ts";
import { memberPaneSeen, PANE_SEEN_VERSION } from "../pane-seen.ts";
import { DEFAULT_MAX_UPLOAD_BYTES } from "../uploads.ts";
import { member } from "./fixtures.ts";
import { CrewLead } from "./lead.ts";
import { parsePaneSeen, type PeerOutcome } from "./peer-client.ts";
import { CrewRegistry } from "./registry.ts";

// ADR 0201: the lead keeps the seen route's number each member announced in its hello, and the config body
// publishes it per machine (the same rule as `launchPlace`, M110). A member that sends none has no seen route.

const NOW = 1_754_000_000_000;
const SNAPSHOT = { sessions: [{ name: "default", isPrimary: true, reachable: true, agents: 0, working: 0, blocked: 0 }], agents: [], shellPanes: [] };

type Hello = { readonly version: string | null; readonly paneSeen?: number };

function leadWith(hello: Hello) {
  const registry = new CrewRegistry({ sessions: { get: () => undefined }, self: "desk", members: () => [member({ memberId: "laptop" })] });
  return new CrewLead({
    log: () => {},
    registry,
    snapshot: () => Promise.resolve({ ok: true, value: SNAPSHOT, status: 200, member: null, receivedAt: NOW, date: null }),
    proxy: () => Promise.resolve({ ok: true, value: new Response(`{"ok":true}`, { status: 200 }), status: 200, member: "laptop", receivedAt: NOW, date: null }),
    hello: async (): Promise<PeerOutcome<Hello>> => ({ ok: true, value: hello, status: 200, member: "laptop", receivedAt: NOW, date: null }),
    self: { id: "desk", name: "the herd" },
    maxUploadBytes: DEFAULT_MAX_UPLOAD_BYTES,
    now: () => NOW,
  });
}

describe("the lead keeps each member's paneSeen", () => {
  test("from its hello, and a member that sends none has none", async () => {
    const named = leadWith({ version: "1.32.0", paneSeen: 1 });
    expect(named.paneSeenFor("laptop")).toBeNull();
    await named.sweep();
    await Bun.sleep(5);
    expect(named.paneSeenFor("laptop")).toBe(1);
    expect(named.paneSeenFor("nobody")).toBeNull();
    const silent = leadWith({ version: "1.31.0" });
    await silent.sweep();
    await Bun.sleep(5);
    expect(silent.paneSeenFor("laptop")).toBeNull();
  });
});

describe("a hello's paneSeen is read like a version", () => {
  test("only a positive whole number counts", () => {
    expect(parsePaneSeen({ paneSeen: 1 })).toBe(1);
    for (const value of [0, -1, 1.5, "1", null, true]) expect({ value, read: parsePaneSeen({ paneSeen: value }) }).toEqual({ value, read: null });
    expect(parsePaneSeen({})).toBeNull();
  });
});

describe("the config body publishes paneSeen", () => {
  test("appended last, omitted when absent", () => {
    const base = { push: true, vapidPublicKey: "BKey", build: "abc123", mode: "solo" } as const;
    expect("paneSeen" in bridgeConfigBody(base)).toBe(false);
    const body = bridgeConfigBody({ ...base, apiVersion: 3, launchPlace: 1, paneSeen: PANE_SEEN_VERSION });
    expect(body.paneSeen).toBe(1);
    expect(Object.keys(body).at(-1)).toBe("paneSeen");
  });

  test("a member's paneSeen is capped at the lead's own, and none stays none", () => {
    expect(memberPaneSeen(null)).toBeUndefined();
    expect(memberPaneSeen(1)).toBe(1);
    expect(memberPaneSeen(PANE_SEEN_VERSION + 3)).toBe(PANE_SEEN_VERSION);
  });
});
