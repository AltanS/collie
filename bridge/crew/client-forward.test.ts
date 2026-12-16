import { describe, expect, test } from "bun:test";

import { AuditLog, type AuditEntry } from "../audit.ts";
import type { ClientRecord } from "../client-mark.ts";
import { DEFAULT_MAX_UPLOAD_BYTES } from "../uploads.ts";
import { CREW, leadStore, material, member, peerStore, T0 } from "./fixtures.ts";
import {
  CLIENT_ROUTE_PREFIX,
  encodeLeadClient,
  forwardToPeer,
  LEAD_CLIENT_HEADER,
  parseLeadClient,
  type ForwardAuditEntry,
  type ForwardDeps,
  type ForwardTransport,
} from "./forward.ts";
import type { CrewLink, CrewParams, PeerOutcome } from "./peer-client.ts";
import type { PeerState } from "./registry.ts";
import { createCrewRouter, CREW_HELLO_PATH, CREW_PREFIX } from "./router.ts";
import { DIAL_HEADER, signDial, TIMESTAMP_HEADER } from "./signing.ts";
import type { CrewRequestInit } from "./transport.ts";
import { serializeTrustStore, TrustStore, type TrustStoreData, type TrustStoreIo } from "./trust-store.ts";

// THE CLIENT PATH (M109 spec 04b): a client token's write the lead's rights table allowed crosses the crew on
// `/crew/v1/client/<route>` with the lead's label, and a member that has not announced it is refused before
// any dial. The cross-machine cases (a real member types it, both audits, the id across the hop) are in
// integration/crew-harness.test.ts, "an owner token across the crew".

const LINK: CrewLink = { memberId: "laptop", address: "laptop.example:8787" };
const REACHABLE: PeerState = { memberId: "laptop", health: "reachable", lastSeenAt: 1, reason: null, version: "1.30.1", conflict: null, preflight: null };
const OWNER: ClientRecord = { kind: "owner", name: "desk-tui", id: "abcdefgh", claims: "collie-tui/0.0.16" };

function transportOf() {
  const calls: { route: string; params: CrewParams; init: CrewRequestInit }[] = [];
  const transport: ForwardTransport = async (_link, route, params, init) => {
    calls.push({ route, params, init });
    const outcome: PeerOutcome<Response> = { ok: true, value: new Response(`{"ok":true}`, { status: 200 }), status: 200, member: "laptop", receivedAt: 1, date: null };
    return outcome;
  };
  return { transport, calls };
}

function forward(req: Request, url: URL, deps: Partial<ForwardDeps> & { transport: ForwardTransport }) {
  return forwardToPeer(req, url, { link: LINK, state: REACHABLE, maxUploadBytes: DEFAULT_MAX_UPLOAD_BYTES, ...deps });
}

function post(path: string, body: string, headers: Record<string, string> = {}): [Request, URL] {
  const url = new URL(`https://lead.example${path}`);
  return [new Request(url, { method: "POST", body, headers }), url];
}

describe("the lead's label of a client", () => {
  test("a label reads back as it was written, and nothing else reads as one", () => {
    expect(parseLeadClient(encodeLeadClient(OWNER))).toEqual(OWNER);
    expect(parseLeadClient(encodeLeadClient({ name: "watcher", id: "zzzz2222" }))).toEqual({ name: "watcher", id: "zzzz2222" });
    for (const bad of [
      null,
      "",
      "name=desk-tui",
      "name=desk-tui; id=ABCDEFGH",
      "kind=device; name=desk-tui; id=abcdefgh",
      "name=desk-tui; id=abcdefgh; id=abcdefgh",
      "name=desk-tui; id=abcdefgh; level=control",
      "name=desk tui; id=abcdefgh",
      "name=desk-tui; id=abcdefgh; claims=a;b",
      `name=desk-tui; id=abcdefgh; claims=${"x".repeat(41)}`,
      "name=ct_abcdefgh_secret; id=abcdefgh; namedBy=lead",
    ]) {
      expect({ bad, read: parseLeadClient(bad) }).toEqual({ bad, read: null });
    }
  });
});

describe("the lead's forward of a client token's write", () => {
  test("a member without the capability gives owner.member_too_old and nothing acted", async () => {
    const dial = transportOf();
    const audit: ForwardAuditEntry[] = [];
    const [req, url] = post("/api/pane/w1%3Ap1/keys?host=laptop", `{"id":"k-00000001","keys":["Enter"]}`);
    const res = await forward(req, url, { transport: dial.transport, client: OWNER, clientForward: false, audit: (e) => audit.push(e) });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ ok: false, code: "owner.member_too_old" });
    expect(res.headers.get("x-collie-member-version")).toBe("1.30.1");
    expect(dial.calls).toEqual([]);
    expect(audit).toEqual([{ action: "keys", host: "laptop", outcome: "old_member", reason: "member_old", by: "lead", paneId: "w1:p1" }]);
  });

  test("an announced member gets the write on the client path with the label, and a read stays on the plain path", async () => {
    const dial = transportOf();
    const [req, url] = post("/api/pane/w1%3Ap1/keys?host=laptop", `{"id":"k-00000002","keys":["Enter"]}`);
    expect((await forward(req, url, { transport: dial.transport, client: OWNER, clientForward: true })).status).toBe(200);
    expect(dial.calls[0]?.route).toBe(`${CLIENT_ROUTE_PREFIX}pane/w1%3Ap1/keys`);
    expect(new Headers(dial.calls[0]?.init.headers).get(LEAD_CLIENT_HEADER)).toBe(encodeLeadClient(OWNER));
    const readUrl = new URL("https://lead.example/api/pane/w1%3Ap1?host=laptop");
    expect((await forward(new Request(readUrl), readUrl, { transport: dial.transport, client: OWNER, clientForward: true })).status).toBe(200);
    expect(dial.calls[1]?.route).toBe("pane/w1%3Ap1");
    expect(new Headers(dial.calls[1]?.init.headers).get(LEAD_CLIENT_HEADER)).toBeNull();
  });

  test("a phone's own label header never crosses, and a phone's write stays on the plain path", async () => {
    const dial = transportOf();
    const [req, url] = post("/api/pane/w1%3Ap1/keys?host=laptop", `{"keys":["Enter"]}`, { [LEAD_CLIENT_HEADER]: encodeLeadClient(OWNER) });
    expect((await forward(req, url, { transport: dial.transport, device: "phone", clientForward: true })).status).toBe(200);
    expect(dial.calls[0]?.route).toBe("pane/w1%3Ap1/keys");
    expect(new Headers(dial.calls[0]?.init.headers).get(LEAD_CLIENT_HEADER)).toBeNull();
  });

  test("an owner token's upload takes the client path with multipart content-type preserved, and refuses an old member (#938)", async () => {
    const boundary = "----CollieTestBoundary";
    const multipart = `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="a.txt"\r\nContent-Type: text/plain\r\n\r\nhello\r\n--${boundary}--\r\n`;
    const contentType = `multipart/form-data; boundary=${boundary}`;
    const dial = transportOf();
    const [req, url] = post("/api/pane/w1%3Ap1/upload?host=laptop", multipart, { "content-type": contentType });
    const ok = await forward(req, url, { transport: dial.transport, device: "token:desk-tui", client: OWNER, clientForward: true });
    expect(ok.status).toBe(200);
    expect(dial.calls[0]?.route).toBe(`${CLIENT_ROUTE_PREFIX}pane/w1%3Ap1/upload`);
    const sentHeaders = new Headers(dial.calls[0]?.init.headers);
    expect(sentHeaders.get(LEAD_CLIENT_HEADER)).toBe(encodeLeadClient(OWNER));
    expect(sentHeaders.get("content-type")).toBe(contentType);
    expect(sentHeaders.get("x-crew-device")).toBe("token:desk-tui");

    const oldDial = transportOf();
    const audit: ForwardAuditEntry[] = [];
    const [oldReq, oldUrl] = post("/api/pane/w1%3Ap1/upload?host=laptop", multipart, { "content-type": contentType });
    const oldRes = await forward(oldReq, oldUrl, { transport: oldDial.transport, client: OWNER, clientForward: false, audit: (e) => audit.push(e) });
    expect(oldRes.status).toBe(409);
    expect(await oldRes.json()).toMatchObject({ ok: false, code: "owner.member_too_old" });
    expect(oldDial.calls).toEqual([]);
    expect(audit).toEqual([{ action: "upload", host: "laptop", outcome: "old_member", reason: "member_old", by: "lead", paneId: "w1:p1" }]);
  });

  test("an owner token's Changes reads stay on the plain path and are lead-masked, and claude-commands stays local-only (#938)", async () => {
    const maskedAnswers: string[] = [];
    const dial = transportOf();
    for (const [path, expectedRoute] of [
      ["/api/pane/w1%3Ap1/changes?host=laptop", "pane/w1%3Ap1/changes"],
      ["/api/workspace/w1/changes?host=laptop", "workspace/w1/changes"],
    ] as const) {
      const url = new URL(`https://lead.example${path}`);
      const res = await forward(new Request(url), url, {
        transport: dial.transport,
        device: "token:desk-tui",
        client: OWNER,
        clientForward: true,
        mask: (kind, body) => {
          maskedAnswers.push(kind);
          return body.replace("true", "true");
        },
      });
      expect(res.status).toBe(200);
      const last = dial.calls.at(-1)!;
      expect(last.route).toBe(expectedRoute);
      expect(new Headers(last.init.headers).get(LEAD_CLIENT_HEADER)).toBeNull();
    }
    expect(maskedAnswers).toEqual(["changes", "changes"]);

    // claude-commands is local-only and never forwarded over the crew link.
    const cmdUrl = new URL("https://lead.example/api/pane/w1%3Ap1/claude-commands?host=laptop");
    const cmdRes = await forward(new Request(cmdUrl), cmdUrl, { transport: dial.transport, client: OWNER, clientForward: true });
    expect(cmdRes.status).toBe(501);
    expect(await cmdRes.json()).toMatchObject({ ok: false, code: "route_not_federated" });
  });
});

describe("the member's router on the client path", () => {
  function peerRouter(data: TrustStoreData = peerStore(), transportPinned = true) {
    let contents: string | null = serializeTrustStore(data);
    const io: TrustStoreIo = { read: async () => contents, write: async (_p, d) => void (contents = d) };
    const lines: AuditEntry[] = [];
    const seen: { path: string; from: string; client: ClientRecord | undefined }[] = [];
    const handler = createCrewRouter({
      store: new TrustStore("/unused", io),
      // SAFETY: the appender only ever sees formatAuditLine's own output.
      audit: new AuditLog((l) => void lines.push(JSON.parse(l) as AuditEntry), { now: () => T0 }),
      transportPinned,
      now: () => T0,
      dispatch: async (_req, url, from, client) => {
        seen.push({ path: url.pathname, from, client });
        return new Response(`{"ok":true}`, { status: 200 });
      },
    });
    const call = (path: string, init: RequestInit): Promise<Response | null> => {
      const url = new URL(`https://peer.example${path}`);
      return handler(new Request(url, init), url);
    };
    return { call, seen };
  }
  const authed = { authorization: `Bearer ${CREW.secret}`, "x-crew-protocol": "2" };
  const keys = `${CREW_PREFIX}client/pane/w1:p1/keys`;

  test("the lead's client path reaches the route with the label; the plain path never carries one", async () => {
    const { call, seen } = peerRouter();
    const label = encodeLeadClient(OWNER);
    expect((await call(keys, { method: "POST", headers: { ...authed, [LEAD_CLIENT_HEADER]: label } }))?.status).toBe(200);
    expect((await call(`${CREW_PREFIX}client/pane/w1:p1/upload`, { method: "POST", headers: { ...authed, [LEAD_CLIENT_HEADER]: label } }))?.status).toBe(200);
    expect((await call(`${CREW_PREFIX}pane/w1:p1/keys`, { method: "POST", headers: { ...authed, [LEAD_CLIENT_HEADER]: label } }))?.status).toBe(200);
    expect(seen).toEqual([
      { path: "/api/pane/w1:p1/keys", from: "desk", client: OWNER },
      { path: "/api/pane/w1:p1/upload", from: "desk", client: OWNER },
      { path: "/api/pane/w1:p1/keys", from: "desk", client: undefined },
    ]);
  });

  test("a client path with no label or a bad one is refused before any route runs", async () => {
    const { call, seen } = peerRouter();
    const headers: Record<string, string>[] = [{}, { [LEAD_CLIENT_HEADER]: "name=desk-tui" }];
    for (const header of headers) {
      expect((await call(keys, { method: "POST", headers: { ...authed, ...header } }))?.status).toBe(400);
    }
    expect(seen).toEqual([]);
  });

  test("a client path without the crew secret is the uniform 401, and nothing runs", async () => {
    const { call, seen } = peerRouter();
    const res = await call(keys, { method: "POST", headers: { authorization: "Bearer not-the-secret", "x-crew-protocol": "2", [LEAD_CLIENT_HEADER]: encodeLeadClient(OWNER) } });
    expect(res?.status).toBe(401);
    expect(seen).toEqual([]);
  });

  // Only a member's own lead may take the client path. On a LEAD, admission admits no member there: its listener
  // pins nothing (index.ts `transportPinned`, transport.ts `peerListenerTls` is null off a peer), a signature is
  // read on SIGNABLE_PATHS only, and a dial attestation names only this machine's lead or deputy (`resolveDial`).
  // The router's own lead check (403) stands behind that. Member to member is proved over real TLS in
  // integration/crew-harness.test.ts.
  test("a member's dial to its lead on the client path is refused and nothing acts", async () => {
    const onLead = leadStore({ peers: [member({ memberId: "laptop" })] });
    const headers = {
      ...authed,
      [LEAD_CLIENT_HEADER]: encodeLeadClient(OWNER),
      [DIAL_HEADER]: signDial(material("laptop").keyPem, { method: "POST", path: keys, timestamp: T0, to: "desk" }),
      [TIMESTAMP_HEADER]: String(T0),
    };
    for (const pinned of [false, true]) {
      const { call, seen } = peerRouter(onLead, pinned);
      expect({ pinned, status: (await call(keys, { method: "POST", headers }))?.status }).toEqual({ pinned, status: 401 });
      expect(seen).toEqual([]);
    }
  });

  test("a member announces the client path in its hello", async () => {
    const { call } = peerRouter();
    const hello = await call(CREW_HELLO_PATH, { headers: authed });
    expect(await hello?.json()).toMatchObject({ clientForward: 2 });
  });
});
