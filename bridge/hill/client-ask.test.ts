import { describe, expect, spyOn, test } from "bun:test";

import { asJsonObject } from "../../web/src/lib/json.ts";
import type { JsonObject } from "../json.ts";
import { ClientBoxes } from "../walky/client-box.ts";
import { CLIENT_OFF } from "../walky/deliver.ts";
import { ClientSend } from "../walky/client-send.ts";
import { askRig, uuid, type AskRig } from "./ask-rig.ts";
import { ASK_REFUSALS, CLIENT_ASK_LIMIT, ClientAsks, hillRequestIdOf, type AskAnswer } from "./client-ask.ts";
import type { HillServiceDeps } from "./service.ts";

// The operations `ask.post`, `ask.status` and `ask.withdraw` of a `send` token (M109 spec 04, build 2), over a real
// Hill service and a real mailbox in memory. The store rules are client-ask-store.test.ts; the routes and the
// gates are client-ask-server.test.ts and send-gate-ask.test.ts.

const BOT = { id: "abcdefgh", name: "nightly-report" };
const OTHER = { id: "qrstuvwx", name: "deploy-bot" };

interface Rig {
  readonly r: AskRig;
  readonly asks: ClientAsks;
  readonly boxes: ClientBoxes;
  readonly live: Set<string>;
  readonly audit: Array<{ action: string; detail: JsonObject }>;
  readonly hillAudit: string[];
  readonly flags: { on: boolean };
}

function rig(over: Partial<HillServiceDeps> = {}): Rig {
  const live = new Set([BOT.id, OTHER.id]);
  const audit: Array<{ action: string; detail: JsonObject }> = [];
  const hillAudit: string[] = [];
  const flags = { on: true };
  let clock = 1000;
  const boxes = new ClientBoxes(null, (id) => live.has(id), () => clock);
  const r = askRig(undefined, () => ({
    clientLive: (id) => live.has(id),
    clientAnswered: (decision) => {
      const answer = decision.answer;
      if (decision.from.clientId === undefined || answer === null || (decision.state !== "answered" && decision.state !== "dismissed")) return;
      boxes.addAnswer(decision.from.clientId, { askId: decision.id, state: decision.state, intent: answer.intent, label: answer.label, text: answer.text });
    },
    hillSwitch: { on: () => flags.on },
    audit: (entry) => hillAudit.push(JSON.stringify(entry)),
    ...over,
  }));
  const asks = new ClientAsks({
    hill: r.hill,
    boxes,
    now: () => r.clock,
    audit: (action, detail) => audit.push({ action, detail }),
    // A wait steps the clock instead of sleeping.
    sleep: (ms) => {
      r.clock += ms;
      clock = r.clock;
      return Promise.resolve();
    },
  });
  return { r, asks, boxes, live, audit, hillAudit, flags };
}

function body(n: number, over: JsonObject = {}): JsonObject {
  return { question: `Run the nightly report again, round ${String(n)}?`, details: "Last night's run stopped at step 3.", options: [{ label: "Run it again now", does: "It starts in a minute." }, { label: "Skip it tonight" }], requestId: `req-${String(n).padStart(8, "0")}`, ...over };
}

function ok(answer: AskAnswer): JsonObject {
  if (!answer.ok) throw new Error(`refused: ${answer.code} ${answer.reason ?? ""}`);
  return answer.body;
}

function idOf(answer: AskAnswer): string {
  return String(asJsonObject(ok(answer).ask)?.id ?? "");
}

const noWait = { wait: null, signal: new AbortController().signal, claimWait: () => () => undefined };

describe("ask.post", () => {
  test("posts the question with its options; the answer names the ask and its state", () => {
    const t = rig();
    const answer = ok(t.asks.post({ client: BOT, fields: body(1) }));
    expect(answer.ask).toMatchObject({ state: "open", question: "Run the nightly report again, round 1?", details: "Last night's run stopped at step 3.", options: [{ option: 1, label: "Run it again now", does: "It starts in a minute." }, { option: 2, label: "Skip it tonight" }] });
    expect(t.audit).toEqual([{ action: "client.ask", detail: { ask: asJsonObject(answer.ask)?.id ?? "", options: 2, questionChars: 38, detailsChars: 35 } }]);
  });

  test("a client's ask carries no file, link, image or view, and a body that names one is refused", () => {
    const t = rig();
    for (const key of ["files", "file", "links", "link", "images", "image", "media", "view", "body", "url", "markdown", "about", "replyTo", "session"]) {
      expect({ key, answer: t.asks.post({ client: BOT, fields: body(1, { [key]: key === "files" ? [{ path: "/etc/hosts" }] : "x" }) }) }).toMatchObject({ key, answer: { ok: false, code: "ask.not_plain", status: 400 } });
    }
    expect(t.asks.post({ client: BOT, fields: body(1, { options: [{ label: "Open it", link: "https://example.com" }, { label: "Skip it" }] }) })).toMatchObject({ ok: false, code: "ask.not_plain" });
    // Any other unknown key is a body that cannot be read.
    expect(t.asks.post({ client: BOT, fields: body(1, { priority: "now" }) })).toMatchObject({ ok: false, code: "ask.bad_body" });
    expect(t.r.hill.list().open).toHaveLength(0);
  });

  test("the sixth open ask of a token is refused; the eleventh post in an hour is refused", () => {
    const t = rig();
    for (let n = 1; n <= 5; n += 1) ok(t.asks.post({ client: BOT, fields: body(n) }));
    expect(t.asks.post({ client: BOT, fields: body(6) })).toMatchObject({ ok: false, code: "ask.too_many_open", status: 429 });
    // Take them back: the hour still counts five posts; five more fit, the eleventh does not.
    for (const decision of t.r.hill.list().open) ok(t.asks.withdraw({ client: BOT, id: decision.id }));
    for (let n = 7; n <= 11; n += 1) ok(t.asks.post({ client: BOT, fields: body(n) }));
    for (const decision of t.r.hill.list().open) ok(t.asks.withdraw({ client: BOT, id: decision.id }));
    expect(CLIENT_ASK_LIMIT).toBe(10);
    expect(t.asks.post({ client: BOT, fields: body(12) })).toMatchObject({ ok: false, code: "ask.rate_limit", status: 429, retryAfterSeconds: 60 });
    // Another token has its own hour; and an hour later this one asks again.
    ok(t.asks.post({ client: OTHER, fields: body(13) }));
    t.r.clock += 60 * 60 * 1000;
    ok(t.asks.post({ client: BOT, fields: body(14) }));
  });

  test("the same request id replays and posts once", () => {
    const t = rig();
    const first = idOf(t.asks.post({ client: BOT, fields: body(1) }));
    expect(idOf(t.asks.post({ client: BOT, fields: body(1) }))).toBe(first);
    expect(t.r.hill.list().open).toHaveLength(1);
    expect(t.audit).toHaveLength(1);
    expect(t.asks.post({ client: BOT, fields: body(1, { question: "Run something else?" }) })).toMatchObject({ ok: false, code: "ask.id_reused", status: 409 });
    // The Hill's id is derived from the token and the request id: another token's same id is its own ask.
    expect(hillRequestIdOf(BOT.id, "req-00000001")).not.toBe(hillRequestIdOf(OTHER.id, "req-00000001"));
    expect(idOf(t.asks.post({ client: OTHER, fields: body(1) }))).not.toBe(first);
    // A replay at the hour's cap still answers.
    for (let n = 2; n <= 10; n += 1) {
      const id = idOf(t.asks.post({ client: BOT, fields: body(n) }));
      ok(t.asks.withdraw({ client: BOT, id }));
    }
    expect(t.asks.post({ client: BOT, fields: body(20) })).toMatchObject({ ok: false, code: "ask.rate_limit" });
    expect(idOf(t.asks.post({ client: BOT, fields: body(1) }))).toBe(first);
  });

  test("Asks off refuses a post with a sentence", () => {
    const t = rig();
    t.flags.on = false;
    const answer = t.asks.post({ client: BOT, fields: body(1) });
    expect(answer).toEqual({ ok: false, code: "ask.asks_off", status: 503, error: ASK_REFUSALS["ask.asks_off"].error });
    expect(ASK_REFUSALS["ask.asks_off"].error).toContain("Settings, Tricks");
  });

  test("the Hill's own rules refuse with their reason", () => {
    const t = rig();
    expect(t.asks.post({ client: BOT, fields: body(1, { question: "Run it again." }) })).toMatchObject({ ok: false, code: "ask.bad_body", reason: 'the question must end with "?"' });
    expect(t.asks.post({ client: BOT, fields: body(1, { requestId: "short" }) })).toMatchObject({ ok: false, code: "ask.bad_body" });
    expect(t.asks.post({ client: BOT, fields: body(1, { expiresHours: 1.5 }) })).toMatchObject({ ok: false, code: "ask.bad_body" });
  });

  test("a bare label is refused in the words of the JSON field, never the CLI's flags", () => {
    const t = rig();
    const refused = t.asks.post({ client: BOT, fields: body(1, { options: [{ label: "Run it again now" }, { label: "Yes" }] }) });
    expect(refused).toMatchObject({ ok: false, code: "ask.bad_body" });
    const reason = refused.ok ? "" : (refused.reason ?? "");
    expect(reason).toContain('options[1].label "Yes"');
    expect(reason).toContain("start the label with a verb");
    expect(reason).not.toContain("--option");
    expect(reason).not.toContain("option-");
    const few = t.asks.post({ client: BOT, fields: body(1, { options: [{ label: "Run it again now" }] }) });
    expect(few).toMatchObject({ ok: false, code: "ask.bad_body" });
    expect(few.ok ? "" : (few.reason ?? "")).not.toContain("--");
    expect(t.r.hill.list().open).toHaveLength(0);
  });
});

describe("ask.status and ask.withdraw", () => {
  test("another send token cannot read, wait on or withdraw it", async () => {
    const t = rig();
    const id = idOf(t.asks.post({ client: BOT, fields: body(1) }));
    expect(await t.asks.status({ client: OTHER, id, ...noWait })).toMatchObject({ ok: false, code: "ask.unknown", status: 404 });
    expect(await t.asks.status({ client: OTHER, id, ...noWait, wait: "5" })).toMatchObject({ ok: false, code: "ask.unknown" });
    expect(t.asks.withdraw({ client: OTHER, id })).toMatchObject({ ok: false, code: "ask.unknown", status: 404 });
    // The same as an id nobody holds.
    expect(await t.asks.status({ client: BOT, id: "ak_000000000000", ...noWait })).toMatchObject({ ok: false, code: "ask.unknown" });
    expect(t.r.store.get(id)?.state).toBe("open");
  });

  test("the answer reaches the asking client as data and is typed nowhere", async () => {
    const t = rig();
    const id = idOf(t.asks.post({ client: BOT, fields: body(1) }));
    const waiting = t.asks.status({ client: BOT, id, wait: "20", signal: new AbortController().signal, claimWait: () => () => undefined });
    await t.r.hill.answerAsks({ rid: uuid(90), answers: [{ id, intent: "option-2", text: "Run it tomorrow instead." }] }, "Pixel 9");
    const read = ok(await waiting);
    expect(read.ask).toMatchObject({ id, state: "answered", answer: { choice: "option", option: 2, label: "Skip it tonight", text: "Run it tomorrow instead." } });
    expect(JSON.stringify(read)).not.toContain("Pixel 9");
    expect(t.r.sent).toHaveLength(0);
    // The mailbox holds it as an `answer` item, once.
    expect(t.boxes.read(BOT.id, 0).answers).toMatchObject([{ askId: id, state: "answered", intent: "option-2", text: "Run it tomorrow instead." }]);
    expect(t.boxes.read(OTHER.id, 0).answers).toEqual([]);
  });

  test("an inbox read lists the answer as an item, beside the replies", async () => {
    const t = rig();
    const id = idOf(t.asks.post({ client: BOT, fields: body(1) }));
    await t.r.hill.answerAsks({ rid: uuid(90), answers: [{ id, intent: "own", text: "Ask me at noon." }] }, "Pixel 9");
    const send = new ClientSend({
      sessions: { machine: () => "m1", panes: () => [], instanceOf: () => null },
      memberId: () => null,
      walky: { send: () => Promise.reject(new Error("no send in this test")), status: () => ({ receipts: [], message: null, elsewhere: [] }), paneAt: () => null },
      enabled: () => true,
      boxes: t.boxes,
      inline: () => false,
    });
    const inbox = await send.inbox({ client: BOT, after: null, wait: null, limit: null, signal: new AbortController().signal, claimWait: () => () => undefined });
    expect(inbox).toMatchObject({ ok: true, body: { items: [{ kind: "answer", askId: id, choice: "own", text: "Ask me at noon.", cursor: "1" }], cursor: "1" } });
  });

  test("token off closes the token's open asks at the next check and a waiting status call ends", async () => {
    const t = rig();
    const id = idOf(t.asks.post({ client: BOT, fields: body(1) }));
    const waiting = t.asks.status({ client: BOT, id, wait: "20", signal: new AbortController().signal, claimWait: () => () => undefined });
    t.live.delete(BOT.id);
    const read = ok(await waiting);
    expect(read.ended).toBe(CLIENT_OFF);
    t.r.hill.sweep(t.r.clock);
    expect(t.r.store.get(id)).toMatchObject({ state: "withdrawn", closedReason: "the program's token stopped working" });
  });

  test("an ask expires after its hours and closes with the existing reason; status says so", async () => {
    const t = rig();
    const id = idOf(t.asks.post({ client: BOT, fields: body(1, { expiresHours: 1 }) }));
    t.r.hill.sweep(t.r.clock + 60 * 60 * 1000);
    expect(ok(await t.asks.status({ client: BOT, id, ...noWait })).ask).toMatchObject({ id, state: "expired", closedReason: "expired" });
  });

  test("a wait times out with the ask still open, and a fifth wait is refused", async () => {
    const t = rig();
    const id = idOf(t.asks.post({ client: BOT, fields: body(1) }));
    expect(ok(await t.asks.status({ client: BOT, id, wait: "3", signal: new AbortController().signal, claimWait: () => () => undefined }))).toMatchObject({ timedOut: true, ask: { state: "open" } });
    expect(await t.asks.status({ client: BOT, id, wait: "3", signal: new AbortController().signal, claimWait: () => null })).toMatchObject({ ok: false, code: "ask.too_many_waits" });
    expect(await t.asks.status({ client: BOT, id, wait: "26", signal: new AbortController().signal, claimWait: () => () => undefined })).toMatchObject({ ok: false, code: "ask.bad_query" });
  });

  test("the person's Clear closes it and the client learns it", async () => {
    const t = rig();
    const id = idOf(t.asks.post({ client: BOT, fields: body(1) }));
    await t.r.hill.answerAsks({ rid: uuid(90), answers: [{ id, intent: "option-1", text: null }] }, "Pixel 9");
    t.r.hill.clear([id]);
    expect(ok(await t.asks.status({ client: BOT, id, ...noWait })).ask).toEqual({ id, state: "answered", cleared: true, answer: { choice: "option", option: 1, label: "Run it again now", text: null, at: new Date(t.r.clock).toISOString() } });
    expect(await t.asks.status({ client: OTHER, id, ...noWait })).toMatchObject({ ok: false, code: "ask.unknown" });
  });

  test("a withdraw closes the open ask once; a closed one is ask.closed", () => {
    const t = rig();
    const id = idOf(t.asks.post({ client: BOT, fields: body(1) }));
    expect(ok(t.asks.withdraw({ client: BOT, id })).ask).toMatchObject({ id, state: "withdrawn", closedReason: "by the poster" });
    expect(t.asks.withdraw({ client: BOT, id })).toMatchObject({ ok: false, code: "ask.closed", status: 409 });
  });

  test("no log, audit line, event or push holds the answer text", async () => {
    const log = spyOn(console, "log");
    const warn = spyOn(console, "warn");
    const error = spyOn(console, "error");
    try {
      const t = rig();
      const id = idOf(t.asks.post({ client: BOT, fields: body(1) }));
      await t.r.hill.answerAsks({ rid: uuid(90), answers: [{ id, intent: "own", text: "SECRET-ANSWER-WORDS" }] }, "Pixel 9");
      ok(await t.asks.status({ client: BOT, id, ...noWait }));
      const written = [...t.hillAudit, ...t.audit.map((entry) => JSON.stringify(entry)), ...[log, warn, error].flatMap((spy) => spy.mock.calls.map((call) => JSON.stringify(call)))];
      expect(written.length).toBeGreaterThan(0);
      for (const line of written) {
        expect(line).not.toContain("SECRET-ANSWER-WORDS");
        expect(line).not.toContain("nightly report");
        expect(line).not.toContain("nightly-report");
      }
    } finally {
      log.mockRestore();
      warn.mockRestore();
      error.mockRestore();
    }
  });
});
