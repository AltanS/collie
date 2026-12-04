import { describe, expect, test } from "bun:test";

import { AuditLog } from "../audit.ts";
import type { AgentView, SnapshotResponse } from "../types.ts";
import { LEAD_READS_HEADER, leadReadsHeader, parseLeadReads } from "./lead-reads.ts";
import { CREW, peerStore, T0 } from "./fixtures.ts";
import { createCrewRouter, CREW_SNAPSHOT_PATH, type SnapshotSource } from "./router.ts";
import { serializeTrustStore, TrustStore, type TrustStoreIo } from "./trust-store.ts";

// A MEMBER SENDS ITS RAW RELATION CLAIMS ONLY TO A LEAD THAT READS THEM (ADR 0204). An older lead passes a
// member's pane fields through untouched, so the raw claim (tag ids, `ageMs`, a role) and the member's own
// `relation` and `quietWhenDone` would reach its phone and a read token unmasked. The member knows the
// lead by the capability numbers its sweep states (`X-Crew-Lead-Reads`); no header, or garbage, gets the
// rows with no trace of the feature.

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

async function snapshotFor(body: SnapshotResponse, reads: string | null): Promise<SnapshotResponse> {
  const handler = router(body);
  const headers: Record<string, string> = reads === null ? { ...authed } : { ...authed, [LEAD_READS_HEADER]: reads };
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

describe("the member's crew snapshot and the lead's capability numbers", () => {
  test("an old lead (no header) gets rows with no claim, no relation and no quiet mark; the rest stays", async () => {
    const snap = await snapshotFor(memberBody(), null);
    expect(traces(snap)).toEqual([]);
    expect(JSON.stringify(snap)).not.toContain("lead-a");
    expect(JSON.stringify(snap)).not.toContain("planner");
    expect(snap.agents.map((p) => p.paneId)).toEqual(["w1:p1", "w1:p2"]);
    expect(snap.agents[1]?.unpaned).toBe(true);
    expect(snap.agents[1]?.status).toBe("done");
  });

  test("a lead whose header says paneRelation=1 gets the body as it is, a dev build too (no release header)", async () => {
    for (const reads of ["paneRelation=1", "paneRelation=2", "suggestions=1, paneRelation=1, future9=3"]) {
      const body = memberBody();
      expect(await snapshotFor(body, reads)).toEqual(body);
    }
  });

  test("a garbage header, or one without paneRelation, reads as absent: stripped", async () => {
    for (const reads of ["", "paneRelation=", "paneRelation=1,suggestions=1", "paneRelation = 1", "paneRelation=one", "paneRelation=0", "suggestions=1", "paneRelation=1, paneRelation=1"]) {
      expect(traces(await snapshotFor(memberBody(), reads))).toEqual([]);
    }
  });

  test("the parse reads pair by pair: a bad pair is skipped alone, a name twice is absent, pairs past 64 are ignored", () => {
    expect(parseLeadReads(null)).toBeNull();
    expect(parseLeadReads("paneRelation=1")).toEqual(new Map([["paneRelation", 1]]));
    expect(parseLeadReads("a=1, b2=30")).toEqual(new Map([["a", 1], ["b2", 30]]));
    expect(parseLeadReads("a=1, =2")).toEqual(new Map([["a", 1]]));
    expect(parseLeadReads("paneRelation=1, a=12345")).toEqual(new Map([["paneRelation", 1]]));
    expect(parseLeadReads(`paneRelation=1, ${"n".repeat(33)}=1`)).toEqual(new Map([["paneRelation", 1]]));
    expect(parseLeadReads("1a=1, paneRelation=1")).toEqual(new Map([["paneRelation", 1]]));
    expect(parseLeadReads("a=12345")).toBeNull();
    expect(parseLeadReads("1a=1")).toBeNull();
    expect(parseLeadReads("")).toBeNull();
    expect(parseLeadReads("paneRelation=1, paneRelation=1, a=2")).toEqual(new Map([["a", 2]]));
    expect(parseLeadReads("a=1, a=2, a=3")).toBeNull();
    const many = Array.from({ length: 70 }, (_, i) => `n${i}=1`);
    const read = parseLeadReads(["paneRelation=1", ...many].join(", "));
    expect(read?.get("paneRelation")).toBe(1);
    expect(read?.size).toBe(64);
    expect(read?.has("n63")).toBe(false);
    expect(read?.has("n62")).toBe(true);
    expect(parseLeadReads([...many, "paneRelation=1"].join(", "))?.has("paneRelation")).toBe(false);
    // ADR 0205: the lead states the contract's number, 2; a member keeps its fields from `paneRelation >= 1` on, as before.
    expect(leadReadsHeader()).toBe("paneRelation=2, paneSignals=1");
  });
});
