import { describe, expect, test } from "bun:test";

import type { ClientRecord } from "../client-mark.ts";
import { LAUNCH_PLACE_VERSION } from "../launch-place.ts";
import { declareCapabilities, type MuxCapability } from "../mux/capabilities.ts";
import type { JsonObject } from "../json.ts";
import type { MuxConfig } from "../types.ts";
import { DEFAULT_MAX_UPLOAD_BYTES } from "../uploads.ts";
import { CLIENT_ROUTE_PREFIX, forwardToPeer, type ForwardAuditEntry, type ForwardDeps, type ForwardTransport } from "./forward.ts";
import { parseLaunchPlace, type CrewLink, type CrewParams, type PeerOutcome } from "./peer-client.ts";
import type { PeerState } from "./registry.ts";
import type { CrewRequestInit } from "./transport.ts";

// M110 spec 03 and round 2: a launch with `place` toward a crew member. The lead judges it before any dial, in
// one order: the body (400 `launch.bad_place`), its `requestId` (400 `no_request_id`), a member that has not
// answered a hello yet (503, try again), the member's grammar (409 `launch.member_too_old`), the member's split
// (409 `launch.place_unsupported`). Each case runs on the phone's path and on the owner's client path, and
// every refusal asserts that no request left the lead.

const LINK: CrewLink = { memberId: "laptop", address: "laptop.example:8787" };
const REACHABLE: PeerState = { memberId: "laptop", health: "reachable", lastSeenAt: 1, reason: null, version: "1.31.0", conflict: null, preflight: null };
const OWNER: ClientRecord = { kind: "owner", name: "desk-tui", id: "abcdefgh", claims: "collie-tui/0.0.16" };

function block(supports: readonly MuxCapability[]): MuxConfig {
  const declared = declareCapabilities({ supports, topologyLatency: { kind: "push" } });
  return { name: "tmux", capabilities: { ...declared.supports }, unsupportedKeys: [], notes: {} };
}

const SPLITS = block(["createSpace", "createTab", "splitPane"]);
const NO_SPLIT = block(["createSpace", "createTab"]);
/** A block from a build that predates the capability: the key is not there at all. */
const PRE_SPLIT: MuxConfig = (() => {
  const { splitPane: _absent, ...older } = SPLITS.capabilities;
  // SAFETY: the point of the fixture is a block whose `splitPane` key is missing, which `parseMuxReport` keeps
  // from an older member; the nominal type names every capability this build knows.
  return { ...SPLITS, capabilities: older as MuxConfig["capabilities"] };
})();

function transportOf() {
  const calls: { route: string; params: CrewParams; init: CrewRequestInit; body: string }[] = [];
  const transport: ForwardTransport = async (_link, route, params, init) => {
    const body = init.body === undefined || init.body === null ? "" : await new Response(init.body).text();
    calls.push({ route, params, init, body });
    const answer = `{"ok":true,"pane":{"paneId":"%7","workspaceId":"$1","workspaceLabel":"s1","tabId":"@1","cwd":"/srv"}}`;
    const outcome: PeerOutcome<Response> = { ok: true, value: new Response(answer, { status: 200 }), status: 200, member: "laptop", receivedAt: 1, date: null };
    return outcome;
  };
  return { transport, calls };
}

interface Path {
  readonly name: string;
  readonly deps: Partial<ForwardDeps>;
  readonly route: string;
}

/** The phone's path (a paired device) and the owner's client path; the owner's member takes the client path. */
const PATHS: readonly Path[] = [
  { name: "the phone's path", deps: { device: "phone" }, route: "launch" },
  { name: "the owner's client path", deps: { client: OWNER, clientForward: true }, route: `${CLIENT_ROUTE_PREFIX}launch` },
];

async function launch(path: Path, body: JsonObject, member: Partial<ForwardDeps>, asIs = false) {
  const dial = transportOf();
  const audit: ForwardAuditEntry[] = [];
  const url = new URL("https://lead.example/api/launch?host=laptop");
  // A start with `place` names a request id; a test about something else gets one.
  const sent = asIs || !("place" in body) || "requestId" in body ? body : { ...body, requestId: "0b9e6a1c-3f2d-4c5e-8a7b-0000000000ff" };
  const text = JSON.stringify(sent);
  const req = new Request(url, { method: "POST", body: text, headers: { "content-type": "application/json" } });
  const res = await forwardToPeer(req, url, {
    link: LINK,
    state: REACHABLE,
    maxUploadBytes: DEFAULT_MAX_UPLOAD_BYTES,
    transport: dial.transport,
    audit: (entry) => audit.push(entry),
    ...path.deps,
    ...member,
  });
  return { res, json: await res.json(), dial, audit, text };
}

const PANE: JsonObject = { kind: "pane", anchorPaneId: "%1", direction: "right" };
const PLACES: readonly (readonly [string, JsonObject])[] = [
  ["space", { kind: "space" }],
  ["tab beside a pane", { kind: "tab", anchorPaneId: "%1" }],
  ["pane", PANE],
];

for (const path of PATHS) {
  describe(`a launch with place on ${path.name}`, () => {
    for (const [name, place] of PLACES) {
      test(`a member with no launchPlace: ${name} is refused before the dial, with the lead's audit line`, async () => {
        const { res, json, dial, audit } = await launch(path, { shell: true, place, requestId: "0b9e6a1c-3f2d-4c5e-8a7b-000000000001" }, { launchPlace: null, memberMux: SPLITS });
        expect(res.status).toBe(409);
        expect(json).toEqual({
          ok: false,
          code: "launch.member_too_old",
          error: "that machine runs an older Collie that cannot place a start; update it and try again",
          detail: { needs: 1, has: 0 },
        });
        expect(JSON.stringify(json)).not.toContain("laptop");
        expect(res.headers.get("x-collie-reason")).toBe("member_old");
        expect(res.headers.get("x-collie-member-version")).toBe("1.31.0");
        expect(dial.calls).toEqual([]);
        expect(audit).toEqual([{ action: "launch", host: "laptop", outcome: "old_member", reason: "member_old", by: "lead" }]);
      });
    }

    test("a caller that does not know the member's grammar reads it as none", async () => {
      const { res, dial } = await launch(path, { shell: true, place: PANE }, { memberMux: SPLITS });
      expect(res.status).toBe(409);
      expect(dial.calls).toEqual([]);
    });

    test("a member with launchPlace 1 and no splitPane: a pane is refused before the dial, a tab is forwarded", async () => {
      const pane = await launch(path, { shell: true, place: PANE }, { launchPlace: 1, memberMux: NO_SPLIT });
      expect(pane.res.status).toBe(409);
      expect(pane.json).toEqual({ ok: false, code: "launch.place_unsupported", error: expect.any(String), detail: { reason: "no_capability", capability: "splitPane" } });
      expect(pane.res.headers.get("x-collie-reason")).toBe("no_capability");
      expect(pane.dial.calls).toEqual([]);
      expect(pane.audit).toEqual([{ action: "launch", host: "laptop", outcome: "refused", reason: "no_capability", by: "lead" }]);
      const tab = await launch(path, { shell: true, place: { kind: "tab", anchorPaneId: "%1" } }, { launchPlace: 1, memberMux: NO_SPLIT });
      expect(tab.res.status).toBe(200);
      expect(tab.dial.calls).toHaveLength(1);
    });

    test("split is read fail closed: no block, or a block without the key, refuses a pane", async () => {
      for (const memberMux of [null, undefined, PRE_SPLIT]) {
        const { res, dial } = await launch(path, { shell: true, place: PANE }, { launchPlace: 1, memberMux });
        expect({ memberMux: memberMux?.name ?? String(memberMux), status: res.status, calls: dial.calls.length }).toEqual({ memberMux: memberMux?.name ?? String(memberMux), status: 409, calls: 0 });
      }
    });

    test("a member with both: forwarded verbatim, and the member's new pane comes back", async () => {
      const body = { command: "htop", place: { ...PANE, direction: "down" }, requestId: "0b9e6a1c-3f2d-4c5e-8a7b-000000000002" };
      const { res, json, dial, text, audit } = await launch(path, body, { launchPlace: LAUNCH_PLACE_VERSION, memberMux: SPLITS });
      expect(res.status).toBe(200);
      expect(dial.calls).toHaveLength(1);
      expect(dial.calls[0]?.route).toBe(path.route);
      expect(dial.calls[0]?.body).toBe(text);
      expect(json).toMatchObject({ ok: true, pane: { paneId: "%7", tabId: "@1" } });
      expect(audit.every((entry) => entry.reason === undefined)).toBe(true);
    });

    test("a malformed place toward an old member is 400, not 409, and nothing leaves", async () => {
      const { res, json, dial, audit } = await launch(path, { shell: true, place: { kind: "pane", anchorPaneId: "%1", direction: "left" } }, { launchPlace: null, memberMux: null });
      expect(res.status).toBe(400);
      expect(json).toMatchObject({ ok: false, code: "launch.bad_place", detail: { problem: "unknown_direction" } });
      expect(res.headers.get("x-collie-reason")).toBe("bad_body");
      expect(dial.calls).toEqual([]);
      expect(audit).toEqual([{ action: "launch", host: "laptop", outcome: "refused", reason: "bad_body", by: "lead" }]);
    });

    test("a start with place and no requestId is 400 no_request_id, before the member's grammar is read", async () => {
      const { res, json, dial, audit } = await launch(path, { shell: true, place: PANE }, { launchPlace: null, memberMux: null }, true);
      expect(res.status).toBe(400);
      expect(json).toMatchObject({ ok: false, code: "launch.bad_place", detail: { problem: "no_request_id" } });
      expect(dial.calls).toEqual([]);
      expect(audit).toEqual([{ action: "launch", host: "laptop", outcome: "refused", reason: "bad_body", by: "lead" }]);
    });

    test("no hello yet on the current link is the lead's 503 try again, never too old, and nothing leaves", async () => {
      for (const place of [PANE, { kind: "space" }]) {
        const { res, json, dial, audit } = await launch(path, { shell: true, place }, { launchPlace: null, memberMux: null, helloAnswered: false });
        expect(res.status).toBe(503);
        expect(json).toMatchObject({ code: "host_unreachable" });
        expect(res.headers.get("x-collie-reason")).toBe("member_unreachable");
        expect(dial.calls).toEqual([]);
        expect(audit).toEqual([{ action: "launch", host: "laptop", outcome: "refused", reason: "member_unreachable", by: "lead" }]);
      }
      // A malformed body is still the body's 400: a fact about the request comes first.
      const bad = await launch(path, { shell: true, place: { kind: "nope" } }, { helloAnswered: false });
      expect(bad.res.status).toBe(400);
      // Once the hello is in, the old member is told apart.
      const old = await launch(path, { shell: true, place: PANE }, { launchPlace: null, helloAnswered: true });
      expect(old.json).toMatchObject({ code: "launch.member_too_old" });
    });

    test("a body with no place toward an old member is forwarded exactly as today", async () => {
      const body = { command: "htop", paneId: "%1" };
      const { res, dial, text } = await launch(path, body, { launchPlace: null, memberMux: null });
      expect(res.status).toBe(200);
      expect(dial.calls).toHaveLength(1);
      expect(dial.calls[0]?.body).toBe(text);
    });
  });
}

describe("the owner's path to a member without the client path", () => {
  test("a malformed place is still the body's 400; a good one is the client path's own refusal", async () => {
    const path: Path = { name: "owner, old member", deps: { client: OWNER, clientForward: false }, route: "" };
    const bad = await launch(path, { shell: true, place: { kind: "nope" } }, { launchPlace: null });
    expect(bad.res.status).toBe(400);
    const good = await launch(path, { shell: true, place: PANE }, { launchPlace: null });
    expect(good.res.status).toBe(409);
    expect(good.dial.calls).toEqual([]);
  });
});

describe("the hello field", () => {
  test("only a positive whole number is a grammar; anything else is none", () => {
    expect(parseLaunchPlace({ launchPlace: 1 })).toBe(1);
    for (const value of [0, -1, 1.5, "1", null, true]) expect({ value, read: parseLaunchPlace({ launchPlace: value }) }).toEqual({ value, read: null });
    expect(parseLaunchPlace({})).toBeNull();
  });
});

describe("the lead and the member answer one status per code", () => {
  test("the lead's refusals take the status the member's table gives the same code", async () => {
    const { launchStatus } = await import("../error-codes.ts");
    const path = PATHS[0];
    if (path === undefined) throw new Error("a path");
    const cases: readonly (readonly [JsonObject, Partial<ForwardDeps>, "launch.bad_place" | "launch.member_too_old" | "launch.place_unsupported"])[] = [
      [{ shell: true, place: { kind: "nope" } }, { launchPlace: 1, memberMux: SPLITS }, "launch.bad_place"],
      [{ shell: true, place: PANE }, { launchPlace: null, memberMux: SPLITS }, "launch.member_too_old"],
      [{ shell: true, place: PANE }, { launchPlace: 1, memberMux: NO_SPLIT }, "launch.place_unsupported"],
    ];
    for (const [body, member, code] of cases) {
      const { res, json } = await launch(path, body, member);
      expect({ code: json.code, status: res.status }).toEqual({ code, status: launchStatus(code) });
    }
  });
});
