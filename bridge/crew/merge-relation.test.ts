import { describe, expect, test } from "bun:test";

import type { JsonValue } from "../json.ts";
import type { PaneWire, SnapshotResponse } from "../types.ts";
import { mergeSnapshot, parsePeerSnapshot } from "./merge.ts";

// A member sends its raw relation claims; the lead judges them again by its own rule and resolves the
// whole crew once (ADR 0204). A member's own verdict (`relation`, `quietWhenDone`) is never believed.

const NOW = 1_754_000_000_000;

function pane(over: Partial<PaneWire> & { paneId: string }): PaneWire {
  return {
    workspaceId: "w1",
    workspaceLabel: "collie",
    workspaceNumber: 1,
    tabId: "w1:t1",
    agent: "claude",
    status: "idle",
    cwd: "/home/you",
    focused: false,
    kind: "agent",
    ...over,
  };
}

function peerBody(agents: readonly PaneWire[]): JsonValue {
  // SAFETY: a PaneWire list is plain JSON data.
  return JSON.parse(JSON.stringify({ sessions: [{ name: "default", isPrimary: true, reachable: true, agents: 1, working: 0, blocked: 0 }], agents, shellPanes: [] })) as JsonValue;
}

function local(agents: readonly PaneWire[]): SnapshotResponse {
  return { bridge: "connected", agents: [...agents], shellPanes: [], workspaces: [], tabs: [], sessions: [], notifications: { snoozedUntil: null }, ts: NOW };
}

function merge(lead: readonly PaneWire[], member: readonly PaneWire[]): SnapshotResponse {
  const body = parsePeerSnapshot(peerBody(member));
  return mergeSnapshot(local(lead), {
    self: { id: "lead", name: "lead" },
    peers: [{ name: "box", body, session: "default", state: { memberId: "box", health: "reachable", lastSeenAt: NOW, reason: null, version: null, conflict: null, preflight: null } }],
    selfSession: "main",
    now: NOW,
  });
}

describe("the lead resolves a crew's relations (ADR 0204)", () => {
  test("a member's own verdict is dropped and judged again from its claim", () => {
    const body = parsePeerSnapshot(
      peerBody([
        pane({ paneId: "t1" }),
        // A member says t2 is quiet under t9; its claim names t1. The lead believes the claim.
        pane({ paneId: "t2", relationClaim: { muxParent: "t1", ageMs: 5 }, relation: { parent: { paneId: "t9" }, source: "tag" }, quietWhenDone: true }),
        // A verdict with no claim behind it is no relation at all.
        pane({ paneId: "t3", relation: { parent: { paneId: "t1" }, source: "mux" }, quietWhenDone: true }),
      ]),
    );
    const byId = new Map(body?.agents.map((p) => [p.paneId, p]));
    expect(byId.get("t2")?.relation).toEqual({ parent: { paneId: "t1" }, source: "mux" });
    expect(byId.get("t2")?.quietWhenDone).toBe(true);
    expect(byId.get("t3")?.relation).toBeUndefined();
    expect(byId.get("t3")?.quietWhenDone).toBeUndefined();
  });

  test("a member's claim is read again by the lead's own grammar", () => {
    const body = parsePeerSnapshot(peerBody([pane({ paneId: "t2", relationClaim: { tag: { id: "bad id", role: "x" }, ageMs: 1 } })]));
    expect(body?.agents[0]?.relationClaim).toBeUndefined();
  });

  test("a tag on a member finds its parent on the lead, and the parent names its host and session", () => {
    const merged = merge(
      [pane({ paneId: "w1:p1", relationClaim: { tag: { id: "orchestrator" }, ageMs: 100 } })],
      [pane({ paneId: "w1:p1", relationClaim: { tag: { id: "worker-1", parent: "orchestrator", role: "worker" }, ageMs: 10 } })],
    );
    const child = merged.agents.find((p) => p.host === "box");
    expect(child?.relation).toEqual({ parent: { paneId: "w1:p1", host: "lead", session: "main" }, source: "tag", role: "worker" });
    expect(child?.quietWhenDone).toBeUndefined();
  });

  test("a lead child of a member parent names the member's session, which the member's row does not carry", () => {
    const merged = merge(
      [pane({ paneId: "w1:p2", relationClaim: { tag: { id: "kid", parent: "planner" }, ageMs: 1 } })],
      [pane({ paneId: "w1:p1", relationClaim: { tag: { id: "planner" }, ageMs: 100 } })],
    );
    expect(merged.agents.find((p) => p.host === "box")?.session).toBeUndefined();
    expect(merged.agents.find((p) => p.host === "lead")?.relation?.parent).toEqual({ paneId: "w1:p1", host: "box", session: "default" });
  });

  test("with no known session for the parent's machine, the reference names its host alone", () => {
    const body = parsePeerSnapshot(peerBody([pane({ paneId: "w1:p1", relationClaim: { tag: { id: "w", parent: "o" }, ageMs: 1 } })]));
    const merged = mergeSnapshot(local([pane({ paneId: "w1:p1", relationClaim: { tag: { id: "o" }, ageMs: 9 } })]), {
      self: { id: "lead", name: "lead" },
      peers: [{ name: "box", body, state: { memberId: "box", health: "reachable", lastSeenAt: NOW, reason: null, version: null, conflict: null, preflight: null } }],
      now: NOW,
    });
    expect(merged.agents.find((p) => p.host === "box")?.relation?.parent).toEqual({ paneId: "w1:p1", host: "lead" });
  });

  test("a member that sends no claim (an older build) draws flat", () => {
    const merged = merge([pane({ paneId: "w1:p1", relationClaim: { tag: { id: "o" }, ageMs: 1 } })], [pane({ paneId: "w1:p2" })]);
    for (const p of merged.agents) expect(p.relation).toBeUndefined();
  });
});
