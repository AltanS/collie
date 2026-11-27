import { describe, expect, test } from "bun:test";

import { HILL_MORE_CONTEXT, HILL_OWN_ANSWER, type HillDecision } from "../../web/src/lib/hill/wire.ts";
import { askInput, askRig, ONE, posted, uuid, type AskRig } from "./ask-rig.ts";
import { AskRemindBook, type PaneAgentSession } from "./remind.ts";
import { EXPIRED, HILL_CLIENT_ASKS_OFF, HILL_CLIENT_REFUSED_OFF, HILL_CLIENT_TOKEN_OFF, type HillClientAskInput, type HillClientSender, type HillServiceDeps } from "./service.ts";

// A program's ask in the Hill (M109 spec 04, build 2): a `send` client token asks the person a question
// with options. It has no pane and no session; its answer closes it and goes to the program as data, and
// nothing is ever typed. The operations and the routes are client-ask.test.ts.

const PROGRAM: HillClientSender = { kind: "client", tokenId: "abcdefgh", name: "nightly-report" };
const OTHER: HillClientSender = { kind: "client", tokenId: "qrstuvwx", name: "deploy-bot" };
const P1 = { session: "main", paneId: "%1" };

function question(n: number, over: Partial<HillClientAskInput> = {}): HillClientAskInput {
  return {
    requestId: uuid(500 + n),
    question: `Run the nightly report again, round ${String(n)}?`,
    details: "Last night's run stopped at step 3.",
    options: [{ label: "Run it again now", does: "It starts in a minute." }, { label: "Skip it tonight" }],
    ...over,
  };
}

interface Rig extends AskRig {
  readonly off: Set<string>;
  readonly answered: HillDecision[];
  /** The Hill's switch, as the test moves it. */
  readonly flags: { switchOn: boolean };
}

function rig(over: Partial<HillServiceDeps> = {}): Rig {
  const off = new Set<string>();
  const answered: HillDecision[] = [];
  const flags = { switchOn: true };
  const sessions = new Map<string, PaneAgentSession>([["%1", { current: "s1", previous: null }]]);
  const r = askRig(undefined, (clock) => ({
    clientLive: (id) => !off.has(id),
    clientAnswered: (decision) => answered.push(decision),
    hillSwitch: { on: () => flags.switchOn },
    reminders: new AskRemindBook(clock),
    paneAddress: (session, paneId) => (session === "main" && paneId === "%1" ? ONE.address : null),
    paneAgentSession: (session, paneId) => (session === "main" ? (sessions.get(paneId) ?? null) : null),
    ...over,
  }));
  return Object.assign(r, { off, answered, flags });
}

function asked(r: Rig, n: number, from: HillClientSender = PROGRAM, over: Partial<HillClientAskInput> = {}): HillDecision {
  r.clock += 1000;
  return posted(r.hill.postClient(from, question(n, over)));
}

describe("a program's ask in the store", () => {
  test("a client's ask shows on the phone as a program's, with the token's stored name", () => {
    const r = rig();
    const a = asked(r, 1);
    expect(a.from).toEqual({ kind: "client", address: null, trickId: null, trickKey: null, memberId: "m_aaaaaaaaaa", harness: null, label: "nightly-report", host: "desk", trickHost: null });
    expect(a).toMatchObject({ about: null, replyTo: null, target: null, body: "", links: [], media: [], recommends: null, ask: { words: false, files: [], root: null, mark: "fresh" } });
    expect(a.options.map((option) => option.intent)).toEqual(["option-1", "option-2"]);
    expect(a.options[0]).toMatchObject({ label: "Run it again now", detail: "It starts in a minute." });
    // The token's id stays in the store, the key its asks are filed under; the phone's list never has it.
    expect(r.store.get(a.id)?.from.clientId).toBe("abcdefgh");
    const listed = r.hill.list().open.find((decision) => decision.id === a.id);
    expect(listed?.from.label).toBe("nightly-report");
    expect(JSON.stringify(listed)).not.toContain("abcdefgh");
    // A token named "Collie" is not Collie.
    const fake = posted(r.hill.postClient({ kind: "client", tokenId: "zzzzzzzz", name: "Collie" }, question(2)));
    expect(fake.from.label).toBe("Collie (a program)");
  });

  test("another send token cannot read, wait on or withdraw it", () => {
    const r = rig();
    const a = asked(r, 1);
    expect(r.hill.clientLook(OTHER, a.id)).toEqual({ kind: "missing" });
    expect(r.hill.clientLook(OTHER, "ak_test99999999")).toEqual({ kind: "missing" });
    expect(r.hill.clientWithdraw(OTHER, a.id)).toMatchObject({ ok: false, missing: true });
    expect(r.store.get(a.id)?.state).toBe("open");
    expect(r.hill.clientLook(PROGRAM, a.id)).toMatchObject({ kind: "held", decision: { id: a.id, state: "open" } });
    // An agent's ask is not a program's either.
    const agent = posted(r.hill.post(ONE, askInput(9)));
    expect(r.hill.clientLook(PROGRAM, agent.id)).toEqual({ kind: "missing" });
    expect(r.hill.clientWithdraw(PROGRAM, agent.id)).toMatchObject({ ok: false, missing: true });
  });

  test("the sixth open ask of a token is refused (store part); another token keeps its own five", () => {
    const r = rig();
    for (let n = 1; n <= 5; n += 1) asked(r, n);
    const sixth = r.hill.postClient(PROGRAM, question(6));
    expect(sixth).toMatchObject({ ok: false, code: "too_many_open" });
    if (!sixth.ok) expect(sixth.error).toContain("this program has 5 open asks");
    expect(r.hill.postClient(OTHER, question(7)).ok).toBe(true);
  });

  test("an ask expires after its hours and closes with the existing reason", () => {
    const r = rig();
    const a = asked(r, 1);
    const b = asked(r, 2, PROGRAM, { expiresHours: 2 });
    expect(a.expiresAt).toBe(a.at + 24 * 3_600_000);
    expect(b.expiresAt).toBe(b.at + 2 * 3_600_000);
    expect(r.hill.postClient(PROGRAM, question(3, { expiresHours: 0 }))).toMatchObject({ ok: false, code: "bad_body" });
    expect(r.hill.postClient(PROGRAM, question(3, { expiresHours: 169 }))).toMatchObject({ ok: false, code: "bad_body" });
    r.hill.sweep(b.at + 2 * 3_600_000);
    expect(r.store.get(b.id)).toMatchObject({ state: "expired", closedReason: EXPIRED });
    expect(r.store.get(a.id)?.state).toBe("open");
  });

  test("token off closes the token's open asks at the next check (store part)", () => {
    const r = rig();
    const a = asked(r, 1);
    const other = asked(r, 2, OTHER);
    r.off.add(PROGRAM.tokenId);
    r.hill.sweep(r.clock);
    expect(r.store.get(a.id)).toMatchObject({ state: "withdrawn", closedReason: HILL_CLIENT_TOKEN_OFF });
    expect(r.store.get(other.id)?.state).toBe("open");
    expect(r.answered).toHaveLength(0);
  });

  test("Asks off refuses a post with a sentence, and closes the open ones at the next sweep", () => {
    const r = rig();
    const a = asked(r, 1);
    r.flags.switchOn = false;
    expect(r.hill.postClient(PROGRAM, question(2))).toEqual({ ok: false, code: "hill_off", error: HILL_CLIENT_REFUSED_OFF });
    r.hill.sweep(r.clock);
    expect(r.store.get(a.id)).toMatchObject({ state: "withdrawn", closedReason: HILL_CLIENT_ASKS_OFF });
  });

  test("the same request id replays and posts once; other content under it is refused", () => {
    const r = rig();
    const a = asked(r, 1);
    expect(posted(r.hill.postClient(PROGRAM, question(1))).id).toBe(a.id);
    expect(r.hill.list().open).toHaveLength(1);
    expect(r.hill.postClient(PROGRAM, question(1, { question: "Run something else?" }))).toMatchObject({ ok: false, code: "request_id_reused" });
    // Another token's same request id is its own ask.
    expect(posted(r.hill.postClient(OTHER, question(1))).id).not.toBe(a.id);
  });

  test("the ask rules hold: a question ends with ?, 2 to 5 options, no bare label", () => {
    const r = rig();
    expect(r.hill.postClient(PROGRAM, question(1, { question: "Run it again." }))).toMatchObject({ ok: false, code: "bad_title" });
    expect(r.hill.postClient(PROGRAM, question(1, { options: [{ label: "Run it again now" }] }))).toMatchObject({ ok: false, code: "bad_option" });
    expect(r.hill.postClient(PROGRAM, question(1, { options: [{ label: "Yes" }, { label: "No" }] }))).toMatchObject({ ok: false, code: "bad_option" });
    expect(r.hill.postClient(PROGRAM, question(1, { details: "x".repeat(241) }))).toMatchObject({ ok: false, code: "bad_summary" });
  });

  test("no program's ask is taken on a bridge that cannot check tokens, or on a crew member", () => {
    expect(rig({ clientLive: undefined }).hill.postClient(PROGRAM, question(1)).ok).toBe(false);
    expect(rig({ crewMode: () => "peer" }).hill.postClient(PROGRAM, question(1))).toMatchObject({ ok: false, code: "not_on_lead" });
  });
});

describe("a program's ask is never typed and never reaches an agent", () => {
  test("the answer reaches the asking client as data and is typed nowhere (one Send)", async () => {
    const r = rig();
    const a = asked(r, 1);
    const b = asked(r, 2);
    const outcome = await r.hill.answerAsks(
      {
        rid: uuid(90),
        answers: [
          { id: a.id, intent: "option-1", text: "Only the first half." },
          { id: b.id, intent: HILL_OWN_ANSWER, text: "Ask me tomorrow." },
        ],
      },
      "Pixel 9",
    );
    expect(outcome).toMatchObject({ kind: "done", result: { delivery: "none", items: [{ id: a.id, code: "ok", state: "answered" }, { id: b.id, code: "ok", state: "answered" }] } });
    expect(r.sent).toHaveLength(0);
    expect(r.store.get(a.id)).toMatchObject({ state: "answered", answer: { intent: "option-1", label: "Run it again now", text: "Only the first half.", delivery: "none" } });
    expect(r.answered.map((decision) => decision.id)).toEqual([a.id, b.id]);
  });

  test("the single answer route types nothing either", async () => {
    const r = rig();
    const a = asked(r, 1);
    const outcome = await r.hill.answer({ rid: uuid(91), node: `hill/${a.id}`, intent: HILL_MORE_CONTEXT, value: { text: "Which step?" } }, a.id, "Pixel 9");
    expect(outcome).toMatchObject({ kind: "receipt", receipt: { code: "ok", state: "answered", delivery: "none" } });
    expect(r.sent).toHaveLength(0);
    expect(r.answered.map((decision) => decision.answer?.intent)).toEqual([HILL_MORE_CONTEXT]);
  });

  test("a Send of a program's ask and an agent's ask together is refused whole", async () => {
    const r = rig();
    const a = asked(r, 1);
    const agent = posted(r.hill.post(ONE, askInput(9)));
    const outcome = await r.hill.answerAsks(
      {
        rid: uuid(92),
        answers: [
          { id: a.id, intent: "option-1", text: null },
          { id: agent.id, intent: "edge", text: null },
        ],
      },
      "Pixel 9",
    );
    expect(outcome).toMatchObject({ kind: "refused", refusal: { code: "mixed_sessions" } });
    expect(r.sent).toHaveLength(0);
    expect(r.store.get(a.id)?.state).toBe("open");
  });

  test("the reminder hook never prints a client's ask to an agent", () => {
    const r = rig();
    const a = asked(r, 1);
    r.clock += 1000;
    const start = r.hill.askRemind(ONE, P1, { kind: "start", source: "startup", sessionId: "s1" });
    const prompt = r.hill.askRemind(ONE, P1, { kind: "prompt", hash: "h", at: r.clock, sessionId: "s1" });
    for (const answer of [start, prompt]) {
      expect(JSON.stringify(answer)).not.toContain(a.id);
      expect(JSON.stringify(answer)).not.toContain("nightly report");
    }
    // With an agent's own ask beside it, only the agent's is listed.
    const own = posted(r.hill.post(ONE, askInput(9)));
    r.clock += 1000;
    const listed = r.hill.askRemind(ONE, P1, { kind: "prompt", hash: "h2", at: r.clock, sessionId: "s1" });
    expect(JSON.stringify(listed)).toContain(own.id);
    expect(JSON.stringify(listed)).not.toContain(a.id);
  });

  test("a pane's end, a session's end and a clear in a pane do not touch a client's ask", () => {
    const r = rig();
    const a = asked(r, 1);
    posted(r.hill.post(ONE, askInput(9)));
    // A /clear in the pane: the hook's call, then the pane's own start edge.
    r.hill.askRemind(ONE, P1, { kind: "start", source: "clear", sessionId: "s2" });
    r.hill.askEdge(P1, "start", r.clock, null);
    // The pane and its session end: two sweeps with neither listed.
    r.live.clear();
    r.hill.sweep(r.clock + 1000);
    r.hill.sweep(r.clock + 2000);
    expect(r.store.get(a.id)?.state).toBe("open");
  });

  test("the person's Clear removes the answered ask and the client still learns its state", async () => {
    const r = rig();
    const a = asked(r, 1);
    await r.hill.answerAsks({ rid: uuid(93), answers: [{ id: a.id, intent: "option-2", text: null }] }, "Pixel 9");
    expect(r.hill.clear([a.id])?.cleared).toEqual([a.id]);
    expect(r.hill.clientLook(PROGRAM, a.id)).toEqual({ kind: "left", state: "answered" });
    expect(r.hill.clientLook(OTHER, a.id)).toEqual({ kind: "missing" });
  });

  test("a client's ask is not carried to a deputy and not adopted from one", () => {
    const r = rig();
    const a = asked(r, 1);
    expect(r.hill.carryView(10).open.map((decision) => decision.id)).not.toContain(a.id);
    const r2 = rig();
    expect(r2.hill.adoptCarried([r.store.get(a.id)!], new Map())).toEqual([]);
  });

  test("the store file keeps a program's ask across a restart, and refuses a forged one", async () => {
    const { mkdtempSync, rmSync, readFileSync, writeFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const { tmpdir } = await import("node:os");
    const { HillStore, DECISIONS_FILE } = await import("./store.ts");
    const dir = mkdtempSync(join(tmpdir(), "collie-client-ask-"));
    try {
      const store = new HillStore(dir, () => 1000);
      const r = rig({ store });
      const a = asked(r, 1);
      const again = new HillStore(dir, () => 1000);
      expect(again.get(a.id)?.from).toMatchObject({ kind: "client", clientId: "abcdefgh", label: "nightly-report" });
      // A program's ask with an address, or with a linked file, does not read.
      const file = join(dir, DECISIONS_FILE);
      const raw = readFileSync(file, "utf8");
      expect(raw).toContain('"kind":"client","address":null');
      writeFileSync(file, raw.replace('"kind":"client","address":null', '"kind":"client","address":"local/%1#aaaa"'));
      expect(new HillStore(dir, () => 1000).get(a.id)).toBeUndefined();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
