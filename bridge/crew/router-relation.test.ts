import { describe, expect, test } from "bun:test";

import { AuditLog } from "../audit.ts";
import { leadReadsRelations, RELATION_LEAD_MINIMUM } from "../pane-relation.ts";
import type { AgentView, SnapshotResponse } from "../types.ts";
import { LEAD_RELEASE_HEADER } from "./follow.ts";
import { CREW, peerStore, T0 } from "./fixtures.ts";
import { createCrewRouter, CREW_SNAPSHOT_PATH, type SnapshotSource } from "./router.ts";
import { serializeTrustStore, TrustStore, type TrustStoreIo } from "./trust-store.ts";

// A MEMBER SENDS ITS RAW RELATION CLAIMS ONLY TO A LEAD THAT READS THEM (ADR 0204). An older lead passes a
// member's pane fields through untouched, so the raw claim (tag ids, `ageMs`, a role) and the member's own
// `relation` and `quietWhenDone` would reach its phone and a read token unmasked. The member knows the
// lead by the release its sweep states (`X-Crew-Lead-Release`); no release, or an older one, gets the rows
// with no trace of the feature.

const authed = { authorization: `Bearer ${CREW.secret}`, "x-crew-protocol": "2" };

function router(body: SnapshotResponse) {
  let contents: string | null = serializeTrustStore(peerStore());
  const io: TrustStoreIo = {
    read: async () => contents,
    write: async (_p, d) => {
      contents = d;
    },
  };
  const store = new TrustStore("/unused", io);
  const audit = new AuditLog(() => undefined, { now: () => T0 });
  const source: SnapshotSource = () => body;
  return createCrewRouter({ store, audit, transportPinned: true, snapshot: source });
}

async function snapshotFor(body: SnapshotResponse, leadRelease: string | null): Promise<SnapshotResponse> {
  const handler = router(body);
  const headers: Record<string, string> = leadRelease === null ? { ...authed } : { ...authed, [LEAD_RELEASE_HEADER]: leadRelease };
  const url = new URL(`https://peer.example${CREW_SNAPSHOT_PATH}`);
  const res = await handler(new Request(url, { headers }), url);
  expect(res?.status).toBe(200);
  // SAFETY: the route answers the source's body as JSON, minus fields; the test reads it back as that shape.
  return (await res!.json()) as SnapshotResponse;
}

const pane = (paneId: string, over: Partial<AgentView> = {}): AgentView => ({
  paneId,
  workspaceId: "w1",
  workspaceLabel: "collie",
  workspaceNumber: 1,
  tabId: "w1:t1",
  agent: "claude",
  status: "done",
  cwd: "/home/you",
  focused: false,
  kind: "agent",
  ...over,
});

/** A member's own view: a parent and a child the multiplexer recorded, a tag claim with a role, and a shell. */
function memberBody(): SnapshotResponse {
  return {
    bridge: "connected",
    agents: [
      pane("w1:p1", { relationClaim: { ageMs: 9000, tag: { id: "lead-a", role: "planner" } } }),
      pane("w1:p2", {
        relationClaim: { ageMs: 4000, muxParent: "w1:p1", tag: { id: "kid-b", parent: "lead-a", role: "worker" } },
        relation: { parent: { paneId: "w1:p1" }, source: "mux", role: "worker" },
        quietWhenDone: true,
        unpaned: true,
      }),
    ],
    shellPanes: [pane("w1:p3", { kind: "shell", relationClaim: { ageMs: 1000, muxParent: "w1:p1" }, relation: { parent: { paneId: "w1:p1" }, source: "mux" } })],
    workspaces: [],
    tabs: [],
    sessions: [{ name: "default", isPrimary: true, reachable: true, agents: 2, working: 0, blocked: 0 }],
    ts: T0,
  };
}

const RELATION_KEYS = ["relationClaim", "relation", "quietWhenDone"] as const;
const traces = (snap: SnapshotResponse): string[] =>
  [...snap.agents, ...snap.shellPanes].flatMap((p) => RELATION_KEYS.filter((k) => k in p).map((k) => `${p.paneId}:${k}`));

describe("the member's crew snapshot and the lead's release", () => {
  test("an old lead (1.31.0) gets rows with no claim, no relation and no quiet mark; the rest stays", async () => {
    const snap = await snapshotFor(memberBody(), "1.31.0");
    expect(traces(snap)).toEqual([]);
    expect(JSON.stringify(snap)).not.toContain("lead-a");
    expect(JSON.stringify(snap)).not.toContain("planner");
    expect(snap.agents.map((p) => p.paneId)).toEqual(["w1:p1", "w1:p2"]);
    expect(snap.agents[1]?.unpaned).toBe(true);
    expect(snap.agents[1]?.status).toBe("done");
  });

  test("a lead that states no release (a dev build, or one mid-update) is treated as an old one", async () => {
    expect(traces(await snapshotFor(memberBody(), null))).toEqual([]);
    expect(traces(await snapshotFor(memberBody(), "1.31.0-edge.2"))).toEqual([]);
    expect(traces(await snapshotFor(memberBody(), "not a release"))).toEqual([]);
  });

  test("a new lead gets the member's body as it is, claims and its own resolution included", async () => {
    for (const release of [RELATION_LEAD_MINIMUM, "1.32.0", "1.33.1"]) {
      const body = memberBody();
      expect(await snapshotFor(body, release)).toEqual(body);
    }
  });

  test("the release rule: at or above the minimum, a strict or Edge release, never garbage", () => {
    expect(leadReadsRelations(null)).toBe(false);
    expect(leadReadsRelations("1.31.9")).toBe(false);
    expect(leadReadsRelations("1.32.0-edge.0")).toBe(false);
    expect(leadReadsRelations(RELATION_LEAD_MINIMUM)).toBe(true);
    expect(leadReadsRelations(" 1.32.0 ")).toBe(true);
    expect(leadReadsRelations("2.0.0")).toBe(true);
    expect(leadReadsRelations("v1.32.0")).toBe(false);
  });
});
