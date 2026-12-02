import { describe, expect, test } from "bun:test";

import type { PaneWire, SnapshotResponse } from "../types.ts";
import { member, neverProxy } from "./fixtures.ts";
import { NARROW_PLAN, snapshotPlan, type PeerSnapshotWire } from "./merge.ts";
import { CrewLead } from "./lead.ts";
import type { PeerOutcome } from "./peer-client.ts";
import { CrewRegistry } from "./registry.ts";
import { DEFAULT_MAX_UPLOAD_BYTES } from "../uploads.ts";

// A parent on another machine is addressed in full in every answer that carries the child (ADR 0204,
// `PaneRelationParent`). The `/api/snapshot` route answers `crewLead.merge(body, snapshotPlan(host, view))`,
// so each plan below is one shape of that route: the lead's own answer, one scoped with `?host=<member>`,
// widened or not. Only the scoped host's rows carry `session`; the other machine's rows carry none, and
// the parent's session must still be named.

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

const LEAD_SESSIONS = [{ name: "main", isPrimary: true, reachable: true, agents: 1, working: 0, blocked: 0 }];

/** The lead's own body: one orchestrator in its primary session `main`; tagged with it when widened. */
function localBody(widened = false): SnapshotResponse {
  const orchestrator = pane({ paneId: "w1:p1", relationClaim: { tag: { id: "orchestrator" }, ageMs: 9000 } });
  return {
    bridge: "connected",
    agents: [widened ? { ...orchestrator, session: "main" } : orchestrator],
    shellPanes: [],
    workspaces: [],
    tabs: [],
    sessions: LEAD_SESSIONS,
    ts: NOW,
  };
}

/** A member with two sessions, answering the sweep's widened ask: a worker of the lead's orchestrator in each. */
function memberBody(primary = "work"): PeerSnapshotWire {
  return {
    sessions: [
      { name: primary, isPrimary: true, reachable: true, agents: 2, working: 0, blocked: 0 },
      { name: "side", isPrimary: false, reachable: true, agents: 1, working: 0, blocked: 0 },
    ],
    agents: [
      pane({ paneId: "w1:p1", session: primary, relationClaim: { tag: { id: "worker-1", parent: "orchestrator", role: "worker" }, ageMs: 100 } }),
      // A child of the worker by the multiplexer's own record: same machine, same session.
      pane({ paneId: "w1:p2", session: primary, relationClaim: { muxParent: "w1:p1", ageMs: 50 } }),
      pane({ paneId: "w1:p3", session: "side", relationClaim: { tag: { id: "worker-2", parent: "orchestrator" }, ageMs: 10 } }),
    ],
    shellPanes: [],
  };
}

async function leadOver(answer: PeerSnapshotWire): Promise<CrewLead> {
  const members = [member({ memberId: "laptop" })];
  const l = new CrewLead({
    log: () => {},
    registry: new CrewRegistry({ sessions: { get: () => undefined }, self: "desk", members: () => members }),
    snapshot: async (): Promise<PeerOutcome<unknown>> => ({ ok: true, value: answer, status: 200, member: null, receivedAt: NOW, date: null }),
    proxy: neverProxy,
    self: { id: "desk", name: "the herd" },
    maxUploadBytes: DEFAULT_MAX_UPLOAD_BYTES,
    now: () => NOW,
  });
  await l.sweep();
  return l;
}

function rowOf(body: SnapshotResponse, host: string, paneId: string, session?: string): PaneWire | undefined {
  return body.agents.find((p) => p.host === host && p.paneId === paneId && (session === undefined || p.session === session));
}

describe("a parent on another machine names its host and session in every answer (ADR 0204)", () => {
  test("the lead's own answer: no row carries a session, the member's child still names the lead's", async () => {
    const lead = await leadOver(memberBody());
    const merged = lead.merge(localBody(), NARROW_PLAN);
    expect(rowOf(merged, "laptop", "w1:p1")?.session).toBeUndefined();
    expect(rowOf(merged, "laptop", "w1:p1")?.relation).toEqual({ parent: { paneId: "w1:p1", host: "desk", session: "main" }, source: "tag", role: "worker" });
  });

  test("scoped to the member and widened: the child carries its session, the lead's parent row none, the reference both", async () => {
    const lead = await leadOver(memberBody());
    const merged = lead.merge(localBody(), snapshotPlan("laptop", { session: undefined, widen: true }));
    expect(rowOf(merged, "desk", "w1:p1")?.session).toBeUndefined();
    expect(rowOf(merged, "laptop", "w1:p1", "work")?.relation?.parent).toEqual({ paneId: "w1:p1", host: "desk", session: "main" });
    expect(rowOf(merged, "laptop", "w1:p3", "side")?.relation?.parent).toEqual({ paneId: "w1:p1", host: "desk", session: "main" });
  });

  test("scoped to the member's other session: the reference is the same", async () => {
    const lead = await leadOver(memberBody());
    const merged = lead.merge(localBody(), snapshotPlan("laptop", { session: "side", widen: false }));
    expect(rowOf(merged, "laptop", "w1:p3")?.relation?.parent).toEqual({ paneId: "w1:p1", host: "desk", session: "main" });
  });

  test("the lead widened and the member narrow: a lead child of a member parent names the member's session", async () => {
    const lead = await leadOver({
      sessions: [{ name: "work", isPrimary: true, reachable: true, agents: 1, working: 0, blocked: 0 }],
      agents: [pane({ paneId: "w1:p1", session: "work", relationClaim: { tag: { id: "remote-planner" }, ageMs: 9000 } })],
      shellPanes: [],
    });
    const local = localBody(true);
    local.agents.push(pane({ paneId: "w1:p2", session: "main", relationClaim: { tag: { id: "k", parent: "remote-planner" }, ageMs: 5 } }));
    const merged = lead.merge(local, snapshotPlan(null, { session: undefined, widen: true }));
    expect(rowOf(merged, "laptop", "w1:p1")?.session).toBeUndefined();
    expect(rowOf(merged, "desk", "w1:p2")?.relation?.parent).toEqual({ paneId: "w1:p1", host: "laptop", session: "work" });
  });

  test("the same session name on both machines is still named: the rule is the host, not the name", async () => {
    const lead = await leadOver(memberBody("main"));
    const merged = lead.merge(localBody(), snapshotPlan("laptop", { session: undefined, widen: true }));
    expect(rowOf(merged, "laptop", "w1:p1", "main")?.relation?.parent).toEqual({ paneId: "w1:p1", host: "desk", session: "main" });
  });

  test("on the child's own machine the old rule holds: a field only where it differs", async () => {
    const lead = await leadOver(memberBody());
    const narrow = lead.merge(localBody(), NARROW_PLAN);
    expect(rowOf(narrow, "laptop", "w1:p2")?.relation).toEqual({ parent: { paneId: "w1:p1" }, source: "mux" });
    const wide = lead.merge(localBody(), snapshotPlan("laptop", { session: undefined, widen: true }));
    expect(rowOf(wide, "laptop", "w1:p2", "work")?.relation).toEqual({ parent: { paneId: "w1:p1" }, source: "mux" });
  });
});
