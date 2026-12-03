import { describe, expect, test } from "bun:test";

import type { JsonValue } from "../json.ts";
import type { PaneWire, SnapshotResponse } from "../types.ts";
import { mergeSnapshot, parsePeerSnapshot } from "./merge.ts";

// A member's person claim on the lead (ADR 0205): read again by the lead's own rule, judged over the whole crew, and
// never joined across machines; a malformed one is dropped alone and the member's other sources still count.

const NOW = 1_754_000_000_000;

function pane(over: Partial<PaneWire> & { paneId: string }): PaneWire {
  return { workspaceId: "w1", workspaceLabel: "collie", workspaceNumber: 1, tabId: "w1:t1", agent: "claude", status: "idle", cwd: "/home/you", focused: false, kind: "agent", ...over };
}

function peerBody(agents: readonly unknown[]): JsonValue {
  // SAFETY: the rows are plain JSON data.
  return JSON.parse(JSON.stringify({ sessions: [{ name: "default", isPrimary: true, reachable: true, agents: 1, working: 0, blocked: 0 }], agents, shellPanes: [] })) as JsonValue;
}

function merge(lead: readonly PaneWire[], member: readonly unknown[]): SnapshotResponse {
  const body = parsePeerSnapshot(peerBody(member));
  const local: SnapshotResponse = { bridge: "connected", agents: [...lead], shellPanes: [], workspaces: [], tabs: [], sessions: [], notifications: { snoozedUntil: null }, ts: NOW };
  return mergeSnapshot(local, {
    self: { id: "lead", name: "lead" },
    peers: [{ name: "box", body, session: "default", state: { memberId: "box", health: "reachable", lastSeenAt: NOW, reason: null, version: null, conflict: null, preflight: null } }],
    selfSession: "main",
    now: NOW,
  });
}

describe("the lead and a member's person claim (ADR 0205)", () => {
  test("joins the member's own row of the same space, as person, never quiet", () => {
    const out = merge([], [pane({ paneId: "t1" }), pane({ paneId: "t2", relationClaim: { person: { parent: "t1" }, ageMs: 2 } })]);
    const child = out.agents.find((p) => p.paneId === "t2");
    expect(child?.relation).toEqual({ parent: { paneId: "t1" }, source: "person" });
    expect(child?.quietWhenDone).toBeUndefined();
  });

  test("never joins the lead's row with the same pane id: a person's parent is on its own machine", () => {
    const out = merge([pane({ paneId: "t1" })], [pane({ paneId: "t2", relationClaim: { person: { parent: "t1" }, ageMs: 2 } })]);
    expect(out.agents.find((p) => p.paneId === "t2" && p.host === "box")?.relation).toBeUndefined();
  });

  test("a malformed person is dropped alone: the member's tag still counts", () => {
    const out = merge([pane({ paneId: "t9", relationClaim: { tag: { id: "boss" }, ageMs: 50 } })], [
      pane({ paneId: "t2", relationClaim: { tag: { id: "kid", parent: "boss" }, ageMs: 2 } }),
      { ...pane({ paneId: "t3" }), relationClaim: { person: { parent: "t\u0000", extra: true }, tag: { id: "k3", parent: "boss" }, ageMs: 2 } },
    ]);
    expect(out.agents.find((p) => p.paneId === "t3")?.relation).toMatchObject({ parent: { paneId: "t9" }, source: "tag" });
    expect(out.agents.find((p) => p.paneId === "t2")?.relation).toMatchObject({ parent: { paneId: "t9" }, source: "tag" });
  });
});
