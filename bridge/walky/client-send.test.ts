// A program's message and its mailbox (M109 spec 04): bridge/walky/client-send.ts over a real walky service.
// Neutral text only: the token `abcdefgh`, named `build-bot`, writes to the sessions `w1:p2`, `w1:p3` and `w1:p4`.

import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { JsonObject } from "../json.ts";
import { HttpWaitLedger } from "../api/http-events.ts";
import { ClientSend, CLIENT_PAIR_LIMIT, CLIENT_SEND_LIMIT, CLIENT_WINDOW_MS, messageIdOf, type ClientAnswer } from "./client-send.ts";
import { idOf } from "../api/ids.ts";
import { ClientBoxes } from "./client-box.ts";
import type { SendResult, WalkyHold, WalkyHost, WalkyPane } from "./deliver.ts";
import { pane } from "./deliver.rig.ts";
import { WalkyLog } from "./log.ts";
import { WalkyService } from "./service.ts";
import { CLIENT_MARK } from "./types.ts";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

class Host implements WalkyHost {
  readonly sends: { pane: string; id: string; text: string; hold: WalkyHold | undefined }[] = [];
  readonly states = new Map<string, SendResult>();
  answer: SendResult = { outcome: "sent" };
  constructor(public list: WalkyPane[]) {}
  panes(): readonly WalkyPane[] {
    return this.list;
  }
  async send(target: WalkyPane, sendId: string, text: string, hold?: WalkyHold): Promise<SendResult> {
    this.sends.push({ pane: target.paneId, id: sendId, text, hold });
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
const MACHINE = "m1";

function rig(opts: { inline?: boolean; panes?: WalkyPane[] } = {}) {
  const root = mkdtempSync(join(tmpdir(), "client-send-"));
  roots.push(root);
  const state = { clock: 1_786_000_000_000, walky: true };
  const live = new Set([BOT.id]);
  const host = new Host(opts.panes ?? [pane("w1:p2"), pane("w1:p3", { instance: "bbbb" }), pane("w1:p4", { instance: "cccc" }), pane("w1:p9", { instance: "dddd", agent: false })]);
  const boxes = new ClientBoxes(join(root, "walky"), (id) => live.has(id), () => state.clock);
  const deps = (log: WalkyLog) => ({
    log,
    host,
    memberId: null,
    enabled: () => state.walky,
    machine: "desk",
    keyPem: () => null,
    clients: boxes,
    now: () => state.clock,
    sleep: async (ms: number) => {
      state.clock += ms;
    },
  });
  const log = new WalkyLog(join(root, "walky"), () => state.clock);
  const walky = new WalkyService(deps(log));
  const audit: { action: string; detail: unknown }[] = [];
  const make = (service: WalkyService) =>
    new ClientSend({
      sessions: { machine: () => MACHINE, panes: () => host.list.map((one) => ({ muxSession: one.session, paneId: one.paneId })), instanceOf: (session, paneId) => host.list.find((one) => one.session === session && one.paneId === paneId)?.instance ?? null },
      memberId: () => null,
      walky: service,
      enabled: () => state.walky,
      boxes,
      inline: () => opts.inline === true,
      audit: (action, detail) => audit.push({ action, detail }),
      now: () => state.clock,
      sleep: async (ms) => {
        state.clock += ms;
      },
    });
  const send = make(walky);
  // A restart: a new walky service over the same log folder, and a new ClientSend with no memory.
  const restart = () => make(new WalkyService(deps(new WalkyLog(join(root, "walky"), () => state.clock))));
  return { root, host, boxes, walky, send, restart, audit, state, live };
}

const session = (paneId: string, instance = "aaaa") => idOf(MACHINE, paneId, instance);
const at = (paneId: string, instance: string, text: string, requestId: string, subject?: string) => ({ client: BOT, session: session(paneId, instance), host: null, text, subject, requestId });

function expectOk(answer: ClientAnswer): JsonObject {
  if (!answer.ok) throw new Error(`refused: ${answer.code}`);
  return answer.body;
}

describe("message.send", () => {
  test("a send types the client's nudge into the one session and answers its first outcome", async () => {
    const r = rig();
    const body = expectOk(await r.send.send(at("w1:p2", "aaaa", "Please run the unit tests.", "req-00000001", "tests")));
    expect(body).toMatchObject({ ok: true, id: messageIdOf(BOT.id, "req-00000001"), session: session("w1:p2"), state: "delivered", form: "nudge" });
    expect(r.host.sends).toHaveLength(1);
    expect(r.host.sends[0]!.text.startsWith(`[walky-talky ${String(body.id)}] from client "build-bot"`)).toBe(true);
    expect(r.host.sends[0]!.text).toContain(CLIENT_MARK);
    // The record is written: a reply from that pane may enter the box.
    expect(r.boxes.matches(BOT.id, String(body.id), "local/w1:p2")).toBe(true);
  });

  test("the 31st message in ten minutes is refused, also across request ids", async () => {
    const r = rig();
    const panes: readonly (readonly [string, string])[] = [
      ["w1:p2", "aaaa"],
      ["w1:p3", "bbbb"],
      ["w1:p4", "cccc"],
    ];
    for (let n = 0; n < CLIENT_SEND_LIMIT; n += 1) {
      const [paneId, instance] = panes[n % 3]!;
      expect(expectOk(await r.send.send(at(paneId, instance, `message ${String(n)}`, `req-${String(n).padStart(8, "0")}`))).state).toBe("delivered");
    }
    const over = await r.send.send(at("w1:p2", "aaaa", "one more", "req-99999999"));
    expect(over).toMatchObject({ ok: false, status: 429, code: "send.rate_limit", retryAfterSeconds: 60 });
    expect(r.host.sends).toHaveLength(CLIENT_SEND_LIMIT);
    // The refusal cost nothing and kept nothing: the same request id goes once the window has passed.
    r.state.clock += CLIENT_WINDOW_MS;
    expect(expectOk(await r.send.send(at("w1:p2", "aaaa", "one more", "req-99999999"))).state).toBe("delivered");
  });

  test("one session takes at most 12 messages from one token in ten minutes", async () => {
    const r = rig();
    for (let n = 0; n < CLIENT_PAIR_LIMIT; n += 1) expectOk(await r.send.send(at("w1:p2", "aaaa", `m${String(n)}`, `pair-${String(n).padStart(8, "0")}`)));
    expect(await r.send.send(at("w1:p2", "aaaa", "m-over", "pair-99999999"))).toMatchObject({ ok: false, code: "send.rate_limit" });
    // Another session still has room.
    expect(expectOk(await r.send.send(at("w1:p3", "bbbb", "elsewhere", "pair-88888888"))).state).toBe("delivered");
  });

  test("the same request id replays and types once", async () => {
    const r = rig();
    const first = expectOk(await r.send.send(at("w1:p2", "aaaa", "Build the docs.", "same-req-01")));
    const again = expectOk(await r.send.send(at("w1:p2", "aaaa", "Build the docs.", "same-req-01")));
    expect(again).toEqual(first);
    expect(r.host.sends).toHaveLength(1);
    // Two asks at once are one send too.
    const [a, b] = await Promise.all([r.send.send(at("w1:p3", "bbbb", "Lint it.", "same-req-02")), r.send.send(at("w1:p3", "bbbb", "Lint it.", "same-req-02"))]);
    expect(a).toEqual(b);
    expect(r.host.sends).toHaveLength(2);
    // Another payload under the same id is refused, and types nothing.
    expect(await r.send.send(at("w1:p2", "aaaa", "Something else.", "same-req-01"))).toMatchObject({ ok: false, status: 409, code: "send.id_reused" });
    expect(r.host.sends).toHaveLength(2);
    // After a restart the memory is gone, but the id is derived: the walky log answers, and nothing is typed again.
    const later = r.restart();
    expect(expectOk(await later.send(at("w1:p2", "aaaa", "Build the docs.", "same-req-01"))).id).toBe(first.id);
    expect(r.host.sends).toHaveLength(2);
    // And another payload under it after the restart is still refused, by the walky log.
    expect(await later.send(at("w1:p2", "aaaa", "Something else.", "same-req-01"))).toMatchObject({ ok: false, code: "send.id_reused" });
    expect(r.host.sends).toHaveLength(2);
  });

  test("the inline form is used only with no socket, over 1,000 characters is refused", async () => {
    const nudge = rig();
    const long = "x".repeat(1001);
    expect(expectOk(await nudge.send.send(at("w1:p2", "aaaa", long, "long-req-01"))).form).toBe("nudge");
    expect(nudge.host.sends[0]!.text.includes("xxxx")).toBe(false);
    const inline = rig({ inline: true });
    expect(await inline.send.send(at("w1:p2", "aaaa", long, "long-req-01"))).toMatchObject({ ok: false, status: 413, code: "send.too_long_inline" });
    expect(inline.host.sends).toEqual([]);
    const body = expectOk(await inline.send.send(at("w1:p2", "aaaa", "Short and whole.", "short-req-1")));
    expect(body.form).toBe("inline");
    const typed = inline.host.sends[0]!.text.split("\n");
    expect(typed[0]).toBe(`[walky-talky ${String(body.id)}] from client "build-bot"${CLIENT_MARK}`);
    expect(typed).toContain("Short and whole.");
    expect(typed.at(-1)).toBe(`[/walky-talky ${String(body.id)}]`);
  });

  test("a session whose agent died (its pane a shell again, as the bridge lists it) is refused not_an_agent before the Send Protocol (2026-12-04)", async () => {
    const r = rig({ panes: [pane("w1:p5", { instance: "eeee" })] });
    // The bridge lists a pane whose agent died among its shell panes: no agent, no harness (bridge/index.ts walkyRawPanes).
    r.host.list[0] = { ...r.host.list[0]!, agent: false, harness: null };
    expect(await r.send.send(at("w1:p5", "eeee", "echo hi", "dead-req-01"))).toMatchObject({ ok: false, status: 409, code: "send.not_an_agent" });
    expect(r.host.sends).toEqual([]);
  });

  test("a session that is no agent, unknown, replaced, or a machine with WalkyTalky off is refused before anything is typed", async () => {
    const r = rig();
    expect(await r.send.send(at("w1:p9", "dddd", "hi", "shell-req-1"))).toMatchObject({ ok: false, status: 409, code: "send.not_an_agent" });
    expect(await r.send.send(at("w1:p7", "aaaa", "hi", "gone-req-01"))).toMatchObject({ ok: false, status: 404, code: "api.session_unknown" });
    expect(await r.send.send(at("w1:p2", "zzzz", "hi", "repl-req-01"))).toMatchObject({ ok: false, status: 409, code: "api.session_replaced" });
    expect(await r.send.send({ ...at("w1:p2", "aaaa", "hi", "other-req-1"), session: idOf("m2", "w1:p2", "aaaa") })).toMatchObject({ ok: false, code: "api.session_unknown" });
    r.state.walky = false;
    expect(await r.send.send(at("w1:p2", "aaaa", "hi", "off-req-001"))).toMatchObject({ ok: false, status: 503, code: "send.walky_off" });
    for (const bad of [
      { text: "", requestId: "bad-req-001" },
      { text: "x".repeat(4001), requestId: "bad-req-002" },
      { text: "hi", requestId: "short" },
      { text: 7, requestId: "bad-req-003" },
      { text: "hi", requestId: "bad-req-004", subject: 3 },
    ]) {
      expect(await r.send.send({ client: BOT, session: session("w1:p2"), host: null, ...bad })).toMatchObject({ ok: false, status: 400, code: "send.bad_body" });
    }
    expect(r.host.sends).toEqual([]);
  });

  test("a session whose WalkyTalky is off refuses a client with the reason", async () => {
    const r = rig({ panes: [pane("w1:p2", { off: true })] });
    expect(expectOk(await r.send.send(at("w1:p2", "aaaa", "hi", "off-pane-01")))).toMatchObject({ state: "refused", reason: "walky talky off" });
    expect(r.host.sends).toEqual([]);
  });

  test("a held message answers accepted with what holds it", async () => {
    const r = rig();
    r.host.answer = { outcome: "held", reason: "turn_running" };
    const body = expectOk(await r.send.send(at("w1:p2", "aaaa", "hi", "held-req-01")));
    expect(body).toMatchObject({ state: "accepted", reason: "turn running" });
  });
});

describe("message.inbox", () => {
  test("the inbox reads the token's own box with a cursor, and its waits count in the token's four", async () => {
    const r = rig();
    const sent = expectOk(await r.send.send(at("w1:p2", "aaaa", "Count the failing tests.", "inbox-req-1")));
    await r.walky.send({ id: "wt_ccccccccccc1", to: null, body: "Three fail.", replyTo: String(sent.id) }, { kind: "agent", pane: r.host.list[0]! });
    const ledger = new HttpWaitLedger();
    const ask = (after: string | null, wait: string | null, signal = new AbortController().signal) => r.send.inbox({ client: BOT, after, wait, limit: null, signal, claimWait: () => ledger.claim(`token:${BOT.id}`) });
    const read = expectOk(await ask(null, null));
    expect(read).toMatchObject({ ok: true, cursor: "1", timedOut: false, items: [{ kind: "reply", id: "wt_ccccccccccc1", replyTo: sent.id, session: session("w1:p2"), text: "Three fail.", cursor: "1" }] });
    expect(expectOk(await ask("1", null)).items).toEqual([]);
    // Four waits at once fill the token's slots; a fifth is refused.
    const stop = new AbortController();
    const waits = [0, 1, 2, 3].map(() => ask("1", "20", stop.signal));
    expect(await ask("1", "20")).toMatchObject({ ok: false, status: 429, code: "inbox.too_many_waits" });
    stop.abort();
    for (const one of await Promise.all(waits)) expect(expectOk(one).timedOut).toBe(true);
    expect(ledger.held(`token:${BOT.id}`)).toBe(0);
    for (const bad of [
      ["x", null],
      [null, "26"],
      [null, "-1"],
    ] as const)
      expect(await ask(bad[0], bad[1])).toMatchObject({ ok: false, status: 400, code: "inbox.bad_query" });
  });
});

describe("no text outside the box", () => {
  test("no audit line, event or log holds the body", async () => {
    const r = rig();
    const said: string[] = [];
    const keep = { log: console.log, warn: console.warn, error: console.error, info: console.info };
    console.log = (...args: unknown[]) => void said.push(args.map(String).join(" "));
    console.warn = console.log;
    console.error = console.log;
    console.info = console.log;
    try {
      const sent = expectOk(await r.send.send(at("w1:p2", "aaaa", "BODY-MARK secret plan", "body-req-01", "SUBJECT-MARK")));
      r.host.answer = { outcome: "held", reason: "turn_running" };
      await r.send.send(at("w1:p3", "bbbb", "BODY-MARK held", "body-req-02"));
      r.live.delete(BOT.id);
      await r.walky.deliverer.settled();
      r.live.add(BOT.id);
      await r.walky.send({ id: "wt_ccccccccccc1", to: null, body: "REPLY-MARK answer", replyTo: String(sent.id) }, { kind: "agent", pane: r.host.list[0]! });
      await r.send.inbox({ client: BOT, after: null, wait: null, limit: null, signal: new AbortController().signal, claimWait: () => () => undefined });
      await r.send.send(at("w1:p2", "aaaa", "BODY-MARK x".repeat(500), "body-req-03"));
    } finally {
      Object.assign(console, keep);
    }
    const lines = [...said, ...r.audit.map((entry) => JSON.stringify(entry))].join("\n");
    for (const mark of ["BODY-MARK", "SUBJECT-MARK", "REPLY-MARK", "secret plan"]) expect(lines).not.toContain(mark);
    // The audit says what went, by ids, a state and lengths.
    expect(r.audit[0]).toEqual({ action: "client.message", detail: { id: messageIdOf(BOT.id, "body-req-01"), session: session("w1:p2"), state: "delivered", chars: 21, subjectChars: 12 } });
    // Nothing here holds an event bus: a client's message publishes no event (decision 5).
    expect(Object.keys(r.send)).not.toContain("bus");
  });
});
