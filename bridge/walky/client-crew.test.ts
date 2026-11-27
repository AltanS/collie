// A program's message across the crew (M109 spec 04, client path version 2): the lead's ClientSend and door, the
// real forward (bridge/crew/forward.ts), the member's real crew router and its real route for the message
// (bridge/server.ts `clientMessageFromLead`), the member's ClientSend and walky service, and the reply back into the
// lead's box. No TLS and no second process: the router is called in memory with the crew secret, as
// bridge/crew/client-forward.test.ts calls it. Neutral names only: the lead `desk`, the member `laptop`, the token
// `abcdefgh` named `build-bot`.

import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AuditLog, type AuditEntry } from "../audit.ts";
import { runAsClient } from "../client-mark.ts";
import { CREW, material, peerStore, T0 } from "../crew/fixtures.ts";
import { apiPathFor, crewRouteFor, forwardAuditAction, forwardKind, forwardToPeer, type ForwardAuditEntry, type ForwardTransport } from "../crew/forward.ts";
import type { CrewLink } from "../crew/peer-client.ts";
import type { PeerState } from "../crew/registry.ts";
import { createCrewRouter, CREW_PREFIX } from "../crew/router.ts";
import { serializeTrustStore, TrustStore, type TrustStoreIo } from "../crew/trust-store.ts";
import { idOf } from "../api/ids.ts";
import { clientMessageFromLead } from "../server.ts";
import { DEFAULT_MAX_UPLOAD_BYTES } from "../uploads.ts";
import { ClientBoxes } from "./client-box.ts";
import { clientCrewDoor, type ClientCrewLead } from "./client-crew.ts";
import { ClientSend, messageIdOf, type ClientAnswer } from "./client-send.ts";
import { checkCrewMessage } from "./crew.ts";
import { CLIENT_OFF, type SendResult, type WalkyHold, type WalkyHost, type WalkyPane } from "./deliver.ts";
import { pane } from "./deliver.rig.ts";
import { WalkyLog } from "./log.ts";
import { WalkyService } from "./service.ts";
import { spaceOf } from "./space.ts";
import { CLIENT_MARK } from "./types.ts";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

class Host implements WalkyHost {
  readonly sends: { pane: string; id: string; text: string }[] = [];
  readonly states = new Map<string, SendResult>();
  answer: SendResult = { outcome: "sent" };
  constructor(public list: WalkyPane[]) {}
  panes(): readonly WalkyPane[] {
    return this.list;
  }
  async send(target: WalkyPane, sendId: string, text: string, _hold?: WalkyHold): Promise<SendResult> {
    this.sends.push({ pane: target.paneId, id: sendId, text });
    this.states.set(sendId, this.answer);
    return this.answer;
  }
  sendState(sendId: string): SendResult | null {
    return this.states.get(sendId) ?? null;
  }
  cancelHeld(_session: string, _paneId: string, sendId: string): void {
    if (this.states.get(sendId)?.outcome === "held") this.states.set(sendId, { outcome: "cancelled" });
  }
}

const BOT = { id: "abcdefgh", name: "build-bot" };
const LINK: CrewLink = { memberId: "laptop", address: "laptop.example:8787" };
const REACHABLE: PeerState = { memberId: "laptop", health: "reachable", lastSeenAt: 1, reason: null, version: "1.31.0", conflict: null, preflight: null };
const MEMBER_MACHINE = "m-laptop";
const TEXT = "Please run the unit tests.";
const MEMBER_SPACE = spaceOf({ memberId: "laptop", spaceId: "w1", spaceLabel: "w1" });

function rig(version: number) {
  const root = mkdtempSync(join(tmpdir(), "client-crew-"));
  roots.push(root);
  const state = { clock: 1_786_000_000_000 };
  const now = () => state.clock;
  const sleep = async (ms: number) => {
    state.clock += ms;
  };
  // The member's waits take real time, so a held message stays held until a test changes it.
  const slow = async (ms: number) => {
    await new Promise((resolve) => setTimeout(resolve, 1));
    state.clock += Math.min(ms, 1);
  };
  const live = new Set([BOT.id]);

  // ── The lead, `desk`: the token, its box, no panes of its own here.
  const leadBoxes = new ClientBoxes(join(root, "lead", "walky"), (id) => live.has(id), now);
  const leadHost = new Host([]);
  const leadWalky = new WalkyService({ log: new WalkyLog(join(root, "lead", "walky"), now), host: leadHost, memberId: "desk", enabled: () => true, machine: "desk", keyPem: () => null, clients: leadBoxes, now, sleep });

  // ── The member, `laptop`: one agent pane and one shell pane, no tokens of its own.
  const memberHost = new Host([pane("w1:p2", { space: MEMBER_SPACE }), pane("w1:p9", { instance: "dddd", agent: false, space: MEMBER_SPACE })]);
  const memberBoxes = new ClientBoxes(join(root, "member", "walky"), () => false, now);
  const memberLines: AuditEntry[] = [];
  // SAFETY: the appender only ever sees formatAuditLine's own output.
  const memberAudit = new AuditLog((line) => void memberLines.push(JSON.parse(line) as AuditEntry), { now: () => T0 });
  // The member's agent replies by the walky crew seam to the lead: checked as the lead's `fromMember` checks it.
  const memberWalky = new WalkyService({
    log: new WalkyLog(join(root, "member", "walky"), now),
    host: memberHost,
    memberId: "laptop",
    enabled: () => true,
    machine: "laptop",
    keyPem: () => material("laptop").keyPem,
    clients: memberBoxes,
    now,
    sleep: slow,
    routeRemote: async (message) => {
      const problem = checkCrewMessage(message);
      if (problem !== null) throw new Error(`the seam refused: ${String(problem.status)}`);
      return leadWalky.receive(message, "origin", false, "laptop");
    },
  });
  const memberSend = new ClientSend({
    sessions: { machine: () => MEMBER_MACHINE, panes: () => memberHost.list.map((one) => ({ muxSession: one.session, paneId: one.paneId })), instanceOf: (session, paneId) => memberHost.list.find((one) => one.session === session && one.paneId === paneId)?.instance ?? null },
    memberId: () => "laptop",
    walky: memberWalky,
    enabled: () => true,
    boxes: memberBoxes,
    inline: () => false,
    audit: (action, detail) => memberAudit.record({ action, detail }),
    now,
    sleep: slow,
  });

  // ── The member's real crew router, with the dispatch's route for the message as server.ts runs it.
  let contents: string | null = serializeTrustStore(peerStore());
  const io: TrustStoreIo = { read: async () => contents, write: async (_p, d) => void (contents = d) };
  const routed: string[] = [];
  const router = createCrewRouter({
    store: new TrustStore("/unused", io),
    // SAFETY: the appender only ever sees formatAuditLine's own output.
    audit: new AuditLog((line) => void memberLines.push(JSON.parse(line) as AuditEntry), { now: () => T0 }),
    transportPinned: true,
    now: () => T0,
    dispatch: async (req, url, from, client) => {
      routed.push(url.pathname);
      const run = async (): Promise<Response> => (await clientMessageFromLead(req, url.pathname, from, client, memberSend)) ?? new Response("not found", { status: 404 });
      return client === undefined ? run() : runAsClient({ ...client, namedBy: "lead" }, run);
    },
  });

  // ── The link: every dial counted, then handed to the member's router with the crew secret.
  const dials: string[] = [];
  const transport: ForwardTransport = async (_link, route, params, init) => {
    dials.push(route);
    const url = new URL(`https://peer.example${CREW_PREFIX}${route}`);
    for (const [key, value] of Object.entries(params)) for (const one of [value].flat()) url.searchParams.append(key, one);
    const headers = new Headers(init.headers);
    headers.set("authorization", `Bearer ${CREW.secret}`);
    headers.set("x-crew-protocol", "2");
    const body = init.body === undefined || init.body === null ? undefined : await new Response(init.body).arrayBuffer();
    const res = (await router(new Request(url, { method: init.method ?? "GET", headers, body }), url)) ?? new Response("not found", { status: 404 });
    return { ok: true, value: res, status: res.status, member: "laptop", receivedAt: 1, date: null };
  };
  const leadForwards: ForwardAuditEntry[] = [];
  const crewLead: ClientCrewLead = {
    resolve: (host) => (host.kind === "member" && host.id === "laptop" ? { kind: "peer", link: LINK, state: REACHABLE } : undefined),
    takesClientMessage: () => version >= 2,
    forward: (req, url, resolved, opts) => {
      return forwardToPeer(req, url, { link: resolved.link, state: resolved.state, transport, maxUploadBytes: DEFAULT_MAX_UPLOAD_BYTES, clientForward: version >= 1, clientMessage: version >= 2, client: opts.client ?? null, audit: opts.audit });
    },
  };
  const leadAudit: { action: string; detail: unknown }[] = [];
  const door = clientCrewDoor(crewLead, (entry) => leadForwards.push(entry));
  const leadSend = new ClientSend({
    sessions: { machine: () => "m-desk", panes: () => [], instanceOf: () => null },
    memberId: () => "desk",
    walky: leadWalky,
    enabled: () => true,
    boxes: leadBoxes,
    inline: () => false,
    audit: (action, detail) => leadAudit.push({ action, detail }),
    now,
    sleep,
    ...door,
  });
  return { state, live, leadBoxes, leadSend, leadAudit, leadForwards, memberHost, memberWalky, memberLines, dials, routed };
}

const session = idOf(MEMBER_MACHINE, "w1:p2", "aaaa");
const toMember = (requestId: string, text = TEXT) => ({ client: BOT, session, host: "laptop", text, subject: "tests", requestId });

function expectOk(answer: ClientAnswer) {
  if (!answer.ok) throw new Error(`refused: ${answer.code} ${answer.reason ?? ""}`);
  return answer.body;
}

describe("a program's message across the crew", () => {
  test("a message to a member's session goes by the client path and the member's audit names the lead and the client", async () => {
    const r = rig(2);
    const body = expectOk(await r.leadSend.send(toMember("req-00000001")));
    const id = messageIdOf(BOT.id, "req-00000001");
    expect(body).toMatchObject({ ok: true, id, session, state: "delivered", form: "nudge" });
    // One dial, on the client path, and the member's route ran it.
    expect(r.dials).toEqual(["client/pane/w1%3Ap2/message"]);
    expect(r.routed).toEqual(["/api/pane/w1%3Ap2/message"]);
    // The member typed the client's form, never the operator's: the header names the program from the lead's label.
    expect(r.memberHost.sends).toHaveLength(1);
    expect(r.memberHost.sends[0]!.text.startsWith(`[walky-talky ${id}] from client "build-bot"`)).toBe(true);
    expect(r.memberHost.sends[0]!.text).toContain(CLIENT_MARK);
    expect(r.memberWalky.status(id).receipts[0]).toMatchObject({ state: "delivered" });
    expect(r.memberWalky.status(id).message?.kind).toBe("client");
    expect(r.memberWalky.status(id).message?.from).toMatchObject({ memberId: "desk", address: "desk/client~abcdefgh", label: "build-bot", harness: null });
    // The member's audit line names the lead and the client as the lead named it, and holds no text.
    const line = r.memberLines.find((one) => one.action === "client.message");
    expect(line?.client).toEqual({ name: "build-bot", id: "abcdefgh", namedBy: "lead" });
    expect(line?.detail).toMatchObject({ id, session, state: "delivered", chars: [...TEXT].length, lead: "desk" });
    // The lead wrote its own line with the member, and its box has the record of the message for that pane.
    expect(r.leadAudit).toEqual([{ action: "client.message", detail: { id, session, state: "delivered", chars: [...TEXT].length, subjectChars: 5, host: "laptop" } }]);
    expect(r.leadBoxes.matches(BOT.id, id, "laptop/w1:p2")).toBe(true);
    for (const text of [JSON.stringify(r.memberLines), JSON.stringify(r.leadAudit), JSON.stringify(r.leadForwards)]) expect(text).not.toContain("unit tests");
  });

  test("the agent's reply comes back by the walky seam into the sender's box on the lead", async () => {
    const r = rig(2);
    const id = String(expectOk(await r.leadSend.send(toMember("req-00000002"))).id);
    const agent = r.memberHost.list[0]!;
    const sent = await r.memberWalky.send({ id: "wt_bbbbbbbbbbb2", to: null, body: "Three tests fail.", replyTo: id }, { kind: "agent", pane: agent });
    expect(sent.ok && sent.receipts[0]?.state).toBe("delivered");
    const read = r.leadBoxes.read(BOT.id, 0);
    expect(read.replies.map((one) => ({ id: one.id, replyTo: one.replyTo, body: one.body }))).toEqual([{ id: "wt_bbbbbbbbbbb2", replyTo: id, body: "Three tests fail." }]);
    // An agent of the member that was not written to cannot reach the box: the record names another pane.
    r.memberHost.list.push(pane("w1:p3", { instance: "bbbb", space: MEMBER_SPACE }));
    const other = await r.memberWalky.send({ id: "wt_bbbbbbbbbbb3", to: "desk/client~abcdefgh", body: "Hello.", replyTo: null }, { kind: "agent", pane: r.memberHost.list[2]! });
    expect(other.ok && other.receipts[0]?.state).toBe("refused");
    expect(r.leadBoxes.read(BOT.id, 0).replies).toHaveLength(1);
  });

  test("a version-1 member gets send.member_too_old and no dial", async () => {
    const r = rig(1);
    expect(await r.leadSend.send(toMember("req-00000003"))).toMatchObject({ ok: false, status: 409, code: "send.member_too_old" });
    expect(r.dials).toEqual([]);
    expect(r.memberHost.sends).toEqual([]);
    // The forward's own wall stands behind the lead's check: a v1 member is refused there before the dial too (a
    // dial would throw, and the answer would be `send.member_unreachable`).
    const door = clientCrewDoor({ resolve: () => ({ kind: "peer", link: LINK, state: REACHABLE }), takesClientMessage: () => true, forward: (req, url, resolved, opts) => forwardToPeer(req, url, { link: resolved.link, state: resolved.state, transport: async () => { throw new Error("dialled"); }, maxUploadBytes: DEFAULT_MAX_UPLOAD_BYTES, clientForward: true, clientMessage: false, client: opts.client ?? null }) }, undefined);
    expect(await door.toMember({ member: "laptop", session, paneId: "w1:p2", id: messageIdOf(BOT.id, "req-00000004"), text: TEXT, subject: null, client: BOT })).toMatchObject({ ok: false, code: "send.member_too_old" });
  });

  test("the member refuses a program's message on the plain path, and for an owner's label", async () => {
    const r = rig(2);
    const plain = await clientMessageFromLead(new Request("https://peer.example/api/pane/w1%3Ap2/message", { method: "POST", body: "{}" }), "/api/pane/w1%3Ap2/message", "desk", undefined, undefined);
    expect(plain?.status).toBe(404);
    const send = r.leadSend;
    for (const client of [undefined, { kind: "owner" as const, name: "desk-tui", id: "abcdefgh" }]) {
      const res = await clientMessageFromLead(new Request("https://peer.example/api/pane/w1%3Ap2/message", { method: "POST", body: JSON.stringify({ id: "wt_aaaaaaaaaaa1", session, text: TEXT }) }), "/api/pane/w1%3Ap2/message", "desk", client, send);
      expect(res?.status).toBe(403);
    }
    expect(r.memberHost.sends).toEqual([]);
  });

  test("the member checks the session, the pane and the kind of pane as for its own client", async () => {
    const r = rig(2);
    // A shell pane gets nothing typed.
    const shell = idOf(MEMBER_MACHINE, "w1:p9", "dddd");
    expect(await r.leadSend.send({ ...toMember("req-00000005"), session: shell })).toMatchObject({ ok: false, code: "send.not_an_agent" });
    // An unknown session.
    expect(await r.leadSend.send({ ...toMember("req-00000006"), session: idOf(MEMBER_MACHINE, "w1:p7", "eeee") })).toMatchObject({ ok: false, code: "api.session_unknown" });
    expect(r.memberHost.sends).toEqual([]);
  });

  test("after token off a message held on a member is taken back, and nothing is typed later", async () => {
    const r = rig(2);
    r.memberHost.answer = { outcome: "held", reason: "turn" };
    const body = expectOk(await r.leadSend.send(toMember("req-00000007")));
    expect(body.state).toBe("accepted");
    expect(r.leadSend.watchedRemote()).toBe(1);
    // No dial while the token works.
    expect(await r.leadSend.sweepRemote()).toBe(0);
    const dialsBefore = r.dials.length;
    expect(dialsBefore).toBe(1);
    // The token goes off: one dial tells the member, and the member's next check takes the message back.
    r.live.delete(BOT.id);
    expect(await r.leadSend.sweepRemote()).toBe(1);
    expect(r.dials).toHaveLength(2);
    expect(r.leadSend.watchedRemote()).toBe(0);
    // A second look dials nobody.
    expect(await r.leadSend.sweepRemote()).toBe(0);
    expect(r.dials).toHaveLength(2);
    const id = String(body.id);
    for (let n = 0; n < 50 && r.memberWalky.status(id).receipts[0]?.state === "accepted"; n += 1) await new Promise((resolve) => setTimeout(resolve, 5));
    expect(r.memberWalky.status(id).receipts[0]).toMatchObject({ state: "refused", reason: CLIENT_OFF });
    // The member's take-back line names the lead and the client, and no text.
    expect(r.memberLines.find((one) => one.action === "client.off")).toMatchObject({ client: { name: "build-bot", id: "abcdefgh", namedBy: "lead" }, detail: { lead: "desk" } });
  });

  test("the crew route mirrors server.ts's route for it, is a write, and carries only a program's message", async () => {
    const server = readFileSync(join(import.meta.dir, "..", "server.ts"), "utf8");
    expect(server.match(/^const CLIENT_MESSAGE_ROUTE = (.+);$/m)?.[1]).toBe("/^\\/api\\/pane\\/([^/]+)\\/message$/u");
    expect(crewRouteFor("/api/pane/x/message", "POST")).toBe("pane/x/message");
    expect(crewRouteFor("/api/pane/x/message/y", "POST")).toBeNull();
    expect(apiPathFor("pane/x/message")).toBe("/api/pane/x/message");
    expect(forwardKind("pane/x/message", "POST")).toBe("write");
    expect(forwardAuditAction("pane/x/message", "POST")).toBe("client.message");
    // A phone's or an owner's request on that route is refused before any dial.
    for (const client of [null, { kind: "owner" as const, name: "desk-tui", id: "abcdefgh" }]) {
      const url = new URL("https://lead.example/api/pane/w1%3Ap2/message?host=laptop");
      const res = await forwardToPeer(new Request(url, { method: "POST", body: "{}" }), url, { link: LINK, state: REACHABLE, maxUploadBytes: DEFAULT_MAX_UPLOAD_BYTES, clientForward: true, clientMessage: true, client, transport: async () => { throw new Error("dialled"); } });
      expect(res.status).toBe(403);
    }
  });
});
