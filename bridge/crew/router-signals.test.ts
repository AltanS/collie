import { describe, expect, test } from "bun:test";

import { AuditLog } from "../audit.ts";
import { linkHostOf, memberPorts, withoutLeadUnsafeSignals } from "../pane-signals-wire.ts";
import type { AgentView, SnapshotResponse } from "../types.ts";
import { parsePeerSnapshot } from "./merge.ts";
import { LEAD_READS_HEADER, leadReadsHeader } from "./lead-reads.ts";
import { CREW, peerStore, T0 } from "./fixtures.ts";
import { createCrewRouter, CREW_SNAPSHOT_PATH, type SnapshotSource } from "./router.ts";
import { serializeTrustStore, TrustStore, type TrustStoreIo } from "./trust-store.ts";

// A MEMBER SENDS A COPY MARK AND A PORT LINK ONLY TO A LEAD THAT READS THE PANE SIGNALS (ADR 0206). A lead from
// before the feature copies a member's unknown pane fields through and strips nothing for its client tokens, so
// it would hand its read and owner tokens the `clipboard` mark and its phone the member's own `url`. The member
// knows the lead by its `X-Crew-Lead-Reads` numbers; no `paneSignals` there gets neither field.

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
  agent: "shell",
  status: "unknown",
  cwd: "/home/you",
  focused: false,
  kind: "shell",
  ...over,
});

function memberBody(): SnapshotResponse {
  return {
    bridge: "connected",
    agents: [],
    shellPanes: [
      pane("w1:p1", {
        paneProgress: { state: "set", value: 40 },
        lastBellAt: 5,
        ports: [{ port: 3000, url: "http://member.example.ts.net:3000" }, { port: 8080 }],
        clipboard: { id: "abc", bytes: 3, at: 5 },
      }),
    ],
    workspaces: [],
    tabs: [],
    sessions: [{ name: "default", isPrimary: true, reachable: true, agents: 0, working: 0, blocked: 0 }],
    ts: T0,
  };
}

describe("the member's crew snapshot for a lead that does or does not read the pane signals", () => {
  test("an old lead (no header, or no paneSignals in it) gets no clipboard and no url; progress, the bell and the port numbers stay", async () => {
    for (const reads of [null, "paneRelation=2", "paneSignals=0", "paneSignals=x"]) {
      const snap = await snapshotFor(memberBody(), reads);
      const row = snap.shellPanes[0]!;
      expect(JSON.stringify(snap), String(reads)).not.toContain("clipboard");
      expect(JSON.stringify(snap), String(reads)).not.toContain("url");
      expect(row.ports).toEqual([{ port: 3000 }, { port: 8080 }]);
      expect(row.paneProgress).toEqual({ state: "set", value: 40 });
      expect(row.lastBellAt).toBe(5);
    }
  });

  test("this build's lead states paneSignals and gets the body as it is", async () => {
    expect(leadReadsHeader()).toContain("paneSignals=1");
    const body = memberBody();
    expect(await snapshotFor(body, leadReadsHeader())).toEqual(body);
  });

  test("a body with neither field is passed through as the same rows", () => {
    const body = { agents: [pane("a")], shellPanes: [] };
    expect(withoutLeadUnsafeSignals(body).agents[0]).toBe(body.agents[0]);
  });
});

describe("the lead keeps no link text a member wrote", () => {
  test("the link host is the one the lead dials, as a DNS name; an IP literal, loopback or garbage gives none", () => {
    expect(linkHostOf("laptop.example:8787")).toBe("laptop.example");
    expect(linkHostOf("https://Laptop.tail.ts.net:8788/")).toBe("laptop.tail.ts.net");
    expect(linkHostOf("laptop:8788")).toBe("laptop");
    expect(linkHostOf("127.0.0.1:8787")).toBeNull();
    expect(linkHostOf("100.101.2.3:8787")).toBeNull();
    expect(linkHostOf("[fd7a::1]:8787")).toBeNull();
    expect(linkHostOf("localhost:8787")).toBeNull();
    expect(linkHostOf("evil host:1")).toBeNull();
  });

  test("a port gets the lead's own link only when the member's link names the host the lead dials", () => {
    const rows = [
      // The same name the lead dials.
      { port: 3000, url: "http://box.example-tailnet.test:3000" },
      // A proxy name on another machine: no link.
      { port: 3001, url: "http://proxy.example-tailnet.test:3001" },
      // An IP literal: no link.
      { port: 3002, url: "http://100.101.2.3:3002" },
      // Garbage, another scheme, another port, a path: no link.
      { port: 3003, url: "javascript:alert(1)" },
      { port: 3004, url: "http://box.example-tailnet.test:9999" },
      { port: 3005, url: "http://box.example-tailnet.test:3005/x" },
      { port: 3006, url: "http://localhost:3006" },
      { port: 3007 },
    ];
    expect(memberPorts(rows, "box.example-tailnet.test")).toEqual([
      { port: 3000, url: "http://box.example-tailnet.test:3000" },
      { port: 3001 },
      { port: 3002 },
      { port: 3003 },
      { port: 3004 },
      { port: 3005 },
      { port: 3006 },
      { port: 3007 },
    ]);
    expect(memberPorts(rows, null)?.every((row) => row.url === undefined)).toBe(true);
  });

  test("a short dial name links to the member's full name whose first label it is, and to nothing else", () => {
    expect(memberPorts([{ port: 3000, url: "http://box.example-tailnet.test:3000" }], "box")).toEqual([{ port: 3000, url: "http://box:3000" }]);
    expect(memberPorts([{ port: 3000, url: "http://boxer.example-tailnet.test:3000" }], "box")).toEqual([{ port: 3000 }]);
    // A dial name with a dot is no short name: the member's name must equal it.
    expect(memberPorts([{ port: 3000, url: "http://box.example-tailnet.test:3000" }], "box.example")).toEqual([{ port: 3000 }]);
  });

  test("the merge builds the link from the dialled host, refuses a proxy's, and never keeps the member's text", () => {
    const parsed = parsePeerSnapshot(
      {
        sessions: [],
        agents: [],
        shellPanes: [pane("w1:p1", { ports: [{ port: 3000, url: "http://BOX.example-tailnet.test:3000/" }, { port: 4000, url: "http://attacker.example:4000" }] })],
      },
      "box.example-tailnet.test",
    )!;
    expect(parsed.shellPanes[0]!.ports).toEqual([{ port: 3000, url: "http://box.example-tailnet.test:3000" }, { port: 4000 }]);
    expect(JSON.stringify(parsed)).not.toContain("attacker");
    expect(JSON.stringify(parsed)).not.toContain("BOX");
  });
});
