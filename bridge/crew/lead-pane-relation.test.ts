import { describe, expect, test } from "bun:test";

import { bridgeConfigBody } from "../server.ts";
import { PANE_RELATION_VERSION } from "../pane-relation.ts";
import { DEFAULT_MAX_UPLOAD_BYTES } from "../uploads.ts";
import { member } from "./fixtures.ts";
import { CrewLead } from "./lead.ts";
import { parsePaneRelation, type PeerOutcome } from "./peer-client.ts";
import { CrewRegistry } from "./registry.ts";

// ADR 0204: the lead keeps the relation contract's number each member announced in its hello, and the config
// body publishes it per machine (the same rule as `launchPlace` and `paneSeen`). A member that sends none is
// an older build, whose rows a client draws flat.

const NOW = 1_754_000_000_000;
const SNAPSHOT = { sessions: [{ name: "default", isPrimary: true, reachable: true, agents: 0, working: 0, blocked: 0 }], agents: [], shellPanes: [] };

type Hello = { readonly version: string | null; readonly paneRelation?: number };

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

describe("the lead keeps each member's paneRelation", () => {
  test("from its hello, and a member that sends none has none", async () => {
    const named = leadWith({ version: "1.32.0", paneRelation: 1 });
    expect(named.paneRelationFor("laptop")).toBeNull();
    await named.sweep();
    await Bun.sleep(5);
    expect(named.paneRelationFor("laptop")).toBe(1);
    const silent = leadWith({ version: "1.31.0" });
    await silent.sweep();
    await Bun.sleep(5);
    expect(silent.paneRelationFor("laptop")).toBeNull();
  });

  test("a hello's number is read like a version", () => {
    expect(parsePaneRelation({ paneRelation: 1 })).toBe(1);
    for (const value of [0, -1, 1.5, "1", null, true]) expect({ value, read: parsePaneRelation({ paneRelation: value }) }).toEqual({ value, read: null });
  });

  test("the config body publishes it last, and omits it when absent", () => {
    const base = { push: true, vapidPublicKey: "BKey", build: "abc123", mode: "solo" } as const;
    expect("paneRelation" in bridgeConfigBody(base)).toBe(false);
    const body = bridgeConfigBody({ ...base, apiVersion: 3, launchPlace: 1, paneSeen: 1, paneRelation: PANE_RELATION_VERSION });
    expect(body.paneRelation).toBe(PANE_RELATION_VERSION);
    expect(Object.keys(body).at(-1)).toBe("paneRelation");
  });
});
