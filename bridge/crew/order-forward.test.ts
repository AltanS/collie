import { describe, expect, test } from "bun:test";

import type { JsonValue } from "../json.ts";
import { DEFAULT_MAX_UPLOAD_BYTES } from "../uploads.ts";
import { forwardAuditAction, forwardKind, forwardToPeer, type ForwardAuditEntry, type ForwardDeps, type ForwardTransport } from "./forward.ts";
import { parseOrder, type CrewLink, type PeerOutcome } from "./peer-client.ts";
import type { PeerState } from "./registry.ts";

// ADR 0202: a move toward a crew member. The member owns its multiplexer and its order store, so the lead forwards
// `POST /api/order?host=<member>` like a tab close. A member that has not announced `order` in its hello (an older
// Collie) is refused before any dial with `409 order.member_too_old`; one whose link has not answered a hello yet
// is "try again" (503), never "too old".

const LINK: CrewLink = { memberId: "laptop", address: "laptop.example:8787" };
const REACHABLE: PeerState = { memberId: "laptop", health: "reachable", lastSeenAt: 1, reason: null, version: "1.32.0", conflict: null, preflight: null };

function transportOf() {
  const routes: string[] = [];
  const transport: ForwardTransport = async (_link, route) => {
    routes.push(route);
    const answer = `{"ok":true,"receipt":{"requestId":"req-000001","outcome":"moved","via":"collie","order":["b","a"]}}`;
    const outcome: PeerOutcome<Response> = { ok: true, value: new Response(answer, { status: 200 }), status: 200, member: "laptop", receivedAt: 1, date: null };
    return outcome;
  };
  return { transport, routes };
}

async function move(member: Partial<ForwardDeps>) {
  const dial = transportOf();
  const audit: ForwardAuditEntry[] = [];
  const url = new URL("https://lead.example/api/order?host=laptop");
  const req = new Request(url, { method: "POST", body: JSON.stringify({ requestId: "req-000001", level: "space", id: "b", before: "a" }), headers: { "content-type": "application/json" } });
  const res = await forwardToPeer(req, url, { link: LINK, state: REACHABLE, maxUploadBytes: DEFAULT_MAX_UPLOAD_BYTES, transport: dial.transport, audit: (e) => audit.push(e), device: "phone", ...member });
  // SAFETY: `Response.json()` output IS a JsonValue by construction; the tests match its fields.
  return { res, json: (await res.json()) as JsonValue, dial, audit };
}

describe("a move toward a crew member", () => {
  test("is a write the lead forwards, audited as order.move", () => {
    expect(forwardKind("order", "POST")).toBe("write");
    expect(forwardAuditAction("order", "POST")).toBe("order.move");
  });

  test("a member that announced order takes it, and its receipt comes back as it is", async () => {
    const out = await move({ order: 1, helloAnswered: true });
    expect(out.res.status).toBe(200);
    expect(out.dial.routes).toEqual(["order"]);
    expect(out.json).toMatchObject({ ok: true, receipt: { outcome: "moved", order: ["b", "a"] } });
  });

  test("a member that announced none is order.member_too_old, 409, and nothing is dialled", async () => {
    for (const order of [null, undefined]) {
      const out = await move({ order, helloAnswered: true });
      expect(out.res.status).toBe(409);
      expect(out.json).toMatchObject({ ok: false, code: "order.member_too_old" });
      expect(out.dial.routes).toEqual([]);
      expect(out.audit).toEqual([{ action: "order.move", host: "laptop", outcome: "old_member", reason: "member_old", by: "lead" }]);
    }
  });

  test("a member whose link has not answered a hello yet is try again, 503, never too old", async () => {
    const out = await move({ order: null, helloAnswered: false });
    expect(out.res.status).toBe(503);
    expect(out.dial.routes).toEqual([]);
  });

  test("the hello's number is read only as a positive whole number", () => {
    expect(parseOrder({ order: 1 })).toBe(1);
    expect(parseOrder({ order: 0 })).toBeNull();
    expect(parseOrder({ order: "1" })).toBeNull();
    expect(parseOrder({})).toBeNull();
  });
});
