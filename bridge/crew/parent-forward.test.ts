import { describe, expect, test } from "bun:test";

import type { JsonValue } from "../json.ts";
import { DEFAULT_MAX_UPLOAD_BYTES } from "../uploads.ts";
import { apiPathFor, crewRouteFor, forwardAuditAction, forwardKind, forwardToPeer, type ForwardAuditEntry, type ForwardDeps, type ForwardTransport } from "./forward.ts";
import type { CrewLink, PeerOutcome } from "./peer-client.ts";
import type { PeerState } from "./registry.ts";

// ADR 0205: a person's parent choice toward a crew member. The member keeps the choice, so the lead forwards
// `POST /api/pane/<id>/parent?host=<member>` like a move. A member below `paneRelation: 2` (an older Collie) is
// refused before any dial with `409 relation.member_too_old`; one whose link has not answered a hello yet is "try
// again" (503). The member's own answer, a refusal included, comes back with its status and its code unchanged.

const LINK: CrewLink = { memberId: "laptop", address: "laptop.example:8787" };
const REACHABLE: PeerState = { memberId: "laptop", health: "reachable", lastSeenAt: 1, reason: null, version: "1.32.0", conflict: null, preflight: null };

function transportOf(status: number, answer: string) {
  const routes: string[] = [];
  const transport: ForwardTransport = async (_link, route) => {
    routes.push(route);
    const outcome: PeerOutcome<Response> = { ok: true, value: new Response(answer, { status, headers: { "content-type": "application/json" } }), status, member: "laptop", receivedAt: 1, date: null };
    return outcome;
  };
  return { transport, routes };
}

async function place(member: Partial<ForwardDeps>, dial = transportOf(200, `{"ok":true,"receipt":{"requestId":"req-000001","outcome":"set","stored":"under","relation":{"parent":{"paneId":"p1"},"source":"person"}}}`)) {
  const audit: ForwardAuditEntry[] = [];
  const url = new URL("https://lead.example/api/pane/p2/parent?host=laptop&session=work");
  const req = new Request(url, { method: "POST", body: JSON.stringify({ requestId: "req-000001", parent: "p1" }), headers: { "content-type": "application/json" } });
  const res = await forwardToPeer(req, url, { link: LINK, state: REACHABLE, maxUploadBytes: DEFAULT_MAX_UPLOAD_BYTES, transport: dial.transport, audit: (e) => audit.push(e), device: "phone", ...member });
  // SAFETY: `Response.json()` output IS a JsonValue by construction; the tests match its fields.
  return { res, json: (await res.json()) as JsonValue, dial, audit };
}

describe("a person's parent choice toward a crew member", () => {
  test("is a write on the crew route grammar, audited as pane.parent on both machines", () => {
    expect(crewRouteFor("/api/pane/p2/parent")).toBe("pane/p2/parent");
    expect(apiPathFor("pane/p2/parent", "POST")).toBe("/api/pane/p2/parent");
    expect(forwardKind("pane/p2/parent", "POST")).toBe("write");
    expect(forwardAuditAction("pane/p2/parent", "POST")).toBe("pane.parent");
  });

  test("a member at paneRelation 2 takes it, the session rides, and its receipt comes back as it is", async () => {
    const out = await place({ paneRelation: 2, helloAnswered: true });
    expect(out.res.status).toBe(200);
    expect(out.dial.routes).toEqual(["pane/p2/parent"]);
    expect(out.json).toMatchObject({ ok: true, receipt: { outcome: "set", relation: { source: "person" } } });
  });

  test("the member's refusal passes through with its own status and code", async () => {
    for (const [status, code] of [[409, "relation.cycle"], [404, "relation.unknown_parent"], [409, "relation.recorded"], [400, "relation.bad_body"]] as const) {
      const out = await place({ paneRelation: 2, helloAnswered: true }, transportOf(status, JSON.stringify({ ok: false, code, error: "the member's sentence" })));
      expect({ status: out.res.status, json: out.json }).toEqual({ status, json: { ok: false, code, error: "the member's sentence" } });
    }
  });

  test("a member below 2 is relation.member_too_old, 409, nothing is dialled, and the lead writes why", async () => {
    for (const paneRelation of [1, null, undefined]) {
      const out = await place({ paneRelation, helloAnswered: true });
      expect(out.res.status).toBe(409);
      expect(out.json).toMatchObject({ ok: false, code: "relation.member_too_old" });
      expect(out.dial.routes).toEqual([]);
      expect(out.audit).toEqual([{ action: "pane.parent", host: "laptop", outcome: "old_member", reason: "member_old", by: "lead", paneId: "p2", session: "work" }]);
    }
  });

  test("a member whose link has not answered a hello yet is try again, 503, never too old", async () => {
    const out = await place({ paneRelation: null, helloAnswered: false });
    expect(out.res.status).toBe(503);
    expect(out.dial.routes).toEqual([]);
  });
});
