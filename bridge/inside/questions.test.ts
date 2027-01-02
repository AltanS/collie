import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { ActivityLedger } from "../activity.ts";
import { AuditLog } from "../audit.ts";
import { loadConfig } from "../config.ts";
import type { JsonObject, JsonValue } from "../json.ts";
import { declareCapabilities } from "../mux/capabilities.ts";
import { NotifyPrefsStore } from "../notify-prefs.ts";
import { filePairingIo, PairingStore } from "../pairing.ts";
import { Push } from "../push.ts";
import { startServer } from "../server.ts";
import { SessionRegistry, type PaneQuestions, type SessionParts } from "../sessions.ts";
import { Snooze } from "../snooze.ts";
import type { AgentView, AnswerRequest, AnswerValues, Ask } from "../types.ts";
import type { UpdateMonitor } from "../update.ts";
import { asJsonObject, parseJsonObject } from "../../web/src/lib/json.ts";
import { DATA_PANE, dataDescribe, dataRig, type DataRig } from "./data-rig.ts";
import type { FakePart } from "./fake-part.ts";
import { answersOf, maskedAsk, OWN_WORDS_MAX, PartQuestions, questionAsk, questionsOf } from "./questions.ts";

const colour = { question: "Which colour?", header: "Colour", multiSelect: false, options: [{ label: "Red", description: "Warm" }, { label: "Blue", description: "", preview: "[ blue ]" }] };
const pets = { question: "Which pets?", header: "Pets", multiSelect: true, options: [{ label: "Cat" }, { label: "Dog" }, { label: "Bird" }] };
const input = (...questions: JsonValue[]): JsonObject => ({ questions });
const read = (...questions: JsonValue[]) => questionsOf(input(...questions)) ?? [];

describe("questionsOf", () => {
  test("one field per question, options by id, with what the agent says about them", () => {
    const ask = questionAsk("quest-1", read(colour, pets));
    expect(ask).toEqual({
      id: "quest-1",
      kind: "questions",
      toolCallId: "quest-1",
      revision: 1,
      title: "Colour, Pets",
      itemId: "",
      options: [],
      fields: [
        { id: "q1", label: "Which colour?", kind: "choice", required: true, header: "Colour", own: true, maxLength: OWN_WORDS_MAX, options: [{ id: "q1.o1", label: "Red", description: "Warm" }, { id: "q1.o2", label: "Blue", preview: "[ blue ]" }] },
        { id: "q2", label: "Which pets?", kind: "choice", required: true, header: "Pets", own: true, maxLength: OWN_WORDS_MAX, multiple: true, options: [{ id: "q2.o1", label: "Cat" }, { id: "q2.o2", label: "Dog" }, { id: "q2.o3", label: "Bird" }] },
      ],
    });
    expect(questionAsk("quest-1", read(colour)).title).toBe("Which colour?");
  });

  test("what cannot be shown whole is not taken: the screen draws it", () => {
    const bad: (JsonObject | null)[] = [
      null,
      {},
      input(),
      input(colour, pets, { ...colour, question: "3" }, { ...colour, question: "4" }, { ...colour, question: "5" }),
      input("Which colour?"),
      input({ ...colour, question: "" }),
      input({ ...colour, options: [] }),
      input({ ...colour, options: "Red" }),
      input({ ...colour, options: [{ label: 7 }] }),
      input({ ...colour, options: Array.from({ length: 9 }, (_, at) => ({ label: `o${String(at)}` })) }),
      input({ ...colour, question: "x".repeat(5000) }),
      input({ ...colour, options: [{ label: "Red", preview: "x".repeat(13 * 1024) }] }),
      // Two that read the same: a person could not tell which one they pick.
      input({ ...colour, options: [{ label: "Red" }, { label: "Red " }] }),
      input(colour, colour),
    ];
    for (const ask of bad) expect(questionsOf(ask)).toBeNull();
  });
});

describe("answersOf", () => {
  const answers = (values: AnswerValues) => answersOf(read(colour, pets), values);

  test("the agent reads its own question and labels, in the question's order, own words last", () => {
    expect(answers({ q1: "q1.o2", q2: ["q2.o3", "q2.o1"] })).toEqual({ "Which colour?": "Blue", "Which pets?": "Cat, Bird" });
    expect(answers({ q1: " teal, please ", q2: ["a fish", "q2.o2"] })).toEqual({ "Which colour?": "teal, please", "Which pets?": "Dog, a fish" });
  });

  test("the agent gets its own text back where the shown one was cleaned", () => {
    const odd = { question: "Which\u001b[31m one?\n", options: [{ label: " A\u0007 " }] };
    const [question] = read(odd);
    expect(question?.field.label).not.toContain("\u001b");
    expect(answersOf(read(odd), { q1: "q1.o1" })).toEqual({ [odd.question]: " A\u0007 " });
  });

  test("a missing, empty, doubled or overlong answer is refused with words", () => {
    const bad: AnswerValues[] = [
      {},
      { q1: "q1.o1" },
      { q1: "q1.o1", q2: [] },
      { q1: "  ", q2: ["q2.o1"] },
      { q1: true, q2: ["q2.o1"] },
      { q1: ["q1.o1", "q1.o2"], q2: ["q2.o1"] },
      { q1: "q1.o1", q2: ["a fish", "a horse"] },
      { q1: "x".repeat(OWN_WORDS_MAX + 1), q2: ["q2.o1"] },
      { q1: "q1.o1", q2: ["q2.o1"], q3: "more" },
    ];
    for (const values of bad) expect(answers(values)).toBeString();
    // Counted as the phone counts them: an emoji is one.
    expect(answers({ q1: "🐕".repeat(OWN_WORDS_MAX), q2: ["q2.o1"] })).toBeObject();
  });
});

test("maskedAsk covers every shown text and keeps the ids", () => {
  const masked = maskedAsk(questionAsk("quest-1", read(colour)), () => "***");
  expect(JSON.stringify(masked)).not.toMatch(/colour|\bred\b|blue|warm/iu);
  expect(masked.id).toBe("quest-1");
  expect(masked.fields?.[0]?.options?.map((option) => option.id)).toEqual(["q1.o1", "q1.o2"]);
});

const rigs: DataRig[] = [];
afterEach(() => {
  for (const made of rigs.splice(0)) made.stop();
});

dataDescribe("a part's question over the real socket", () => {
  const NOW = Date.parse("2027-01-02T10:00:00Z");
  async function asked(wordMs = 800) {
    const rig = await dataRig({ harness: "claude", version: "2.1.200" });
    rigs.push(rig);
    const questions = new PartQuestions({
      enqueue: (address, command) => rig.hub.enqueue(address, command),
      withdraw: (id) => rig.hub.withdraw(id),
      waitFor: (id, states, ms) => rig.hub.waitFor(id, states, ms),
      failReasonOf: (id) => rig.hub.failReasonOf(id),
      clock: () => NOW,
      wordMs,
    });
    rig.hub.listen({
      ask: (from, ask) => questions.ask(from, ask),
      gone: (from) => questions.gone(from.partId),
      event: (from, event) => {
        if (event.kind === "ask.close") questions.closed(from.partId, event.ask);
      },
    });
    const part = await rig.part({ asks: ["permission", "question"] });
    const open = (ask: string, body: JsonValue = input(colour)) => part.event("ask.open", { ask, askKind: "question", tool: "AskUserQuestion", input: body });
    const answer = (requestId: string, values: AnswerValues = { q1: "q1.o1" }, askId = "quest-1") => questions.answer(DATA_PANE, { requestId, askId, revision: 1, values });
    return { rig, questions, part, open, answer };
  }
  /** The part's half: take the answer of its ask, then give the word. */
  async function serve(part: FakePart, word: "sent" | "desk" | "silent") {
    const { command } = await part.next({ ask: "quest-1", waitMs: 2000 });
    if (command === null) throw new Error("no answer came");
    await part.event("taken", { cmd: command.id });
    if (word === "sent") await part.event("sent", { cmd: command.id });
    if (word === "desk") await part.event("failed", { cmd: command.id, reason: "desk" });
    return command;
  }

  test("a tap becomes one answer with the agent's own words, and the question is gone", async () => {
    const { questions, part, open, answer } = await asked();
    expect((await open("quest-1")).body).toMatchObject({ wait: true });
    expect(questions.askOf(DATA_PANE)?.fields?.[0]?.label).toBe("Which colour?");
    expect(questions.askOf({ session: "main", paneId: "w1:p2" })).toBeNull();
    const served = serve(part, "sent");
    expect(await answer("tap-00000001")).toEqual({ ok: true, value: { kind: "taken", replayed: false } });
    expect(await served).toMatchObject({ kind: "answer", ask: "quest-1", answers: { "Which colour?": "Red" } });
    expect(questions.askOf(DATA_PANE)).toBeNull();
    expect(await answer("tap-00000002")).toEqual({ ok: true, value: { kind: "too-late", replayed: false } });
  });

  test("the part's next wait on the same ask keeps the question and its id", async () => {
    const { questions, open } = await asked();
    await open("quest-1");
    const first = questions.askOf(DATA_PANE);
    expect((await open("quest-1")).body).toMatchObject({ wait: true });
    expect(questions.askOf(DATA_PANE)).toBe(first!);
  });

  test("the desk first: too late, by the program", async () => {
    const { questions, part, open, answer } = await asked();
    await open("quest-1");
    const served = serve(part, "desk");
    expect(await answer("tap-00000001")).toEqual({ ok: true, value: { kind: "too-late", replayed: false, decided: { by: "program", at: "2027-01-02T10:00:00.000Z" } } });
    await served;
    expect(questions.askOf(DATA_PANE)).toBeNull();
  });

  test("the part closes its ask while an answer waits for it: too late, and no poll gets the answer", async () => {
    const { part, open, answer } = await asked(3000);
    await open("quest-1");
    const tap = answer("tap-00000001");
    await part.event("ask.close", { ask: "quest-1", how: "desk" });
    expect(await tap).toMatchObject({ ok: true, value: { kind: "too-late", decided: { by: "program" } } });
  });

  test("the turn ends with its `ask.close` lost: the question is gone, and a later turn's question stands", async () => {
    const { rig, questions, part, open, answer } = await asked(3000);
    await open("quest-1");
    const tap = answer("tap-00000001");
    await part.event("turn.end", { turn: null });
    expect(await tap).toMatchObject({ ok: true, value: { kind: "too-late", decided: { by: "program" } } });
    expect(questions.askOf(DATA_PANE)).toBeNull();
    expect(rig.hub.askOpen(DATA_PANE)).toBe(false);
    await open("quest-2");
    await part.event("turn.start", { turn: null });
    expect(questions.askOf(DATA_PANE)?.id).toBe("quest-2");
  });

  test("no poll takes it: nothing was answered, the question stays and the next tap works", async () => {
    const { questions, part, open, answer } = await asked(300);
    await open("quest-1");
    expect((await answer("tap-00000001")).ok).toBe(false);
    expect(questions.askOf(DATA_PANE)).not.toBeNull();
    const served = serve(part, "sent");
    expect(await answer("tap-00000002", { q1: "q1.o2" })).toMatchObject({ ok: true, value: { kind: "taken" } });
    expect(await served).toMatchObject({ answers: { "Which colour?": "Blue" } });
  });

  test("taken with no word: unknown, and another tap never answers a second time", async () => {
    const { part, open, answer } = await asked(300);
    await open("quest-1");
    const served = serve(part, "silent");
    expect(await answer("tap-00000001")).toMatchObject({ ok: true, value: { kind: "unknown" } });
    await served;
    expect(await answer("tap-00000002")).toMatchObject({ ok: true, value: { kind: "too-late", decided: { by: "phone" } } });
    expect(await part.next({ ask: "quest-1", waitMs: 1000 })).toMatchObject({ command: null });
  });

  test("a bad answer is refused before anything is queued", async () => {
    const { questions, open, answer } = await asked();
    await open("quest-1");
    expect((await answer("tap-00000001", { q9: "x" })).ok).toBe(false);
    const option: AnswerRequest = { requestId: "tap-00000002", askId: "quest-1", revision: 1, optionId: "q1.o1" };
    expect((await questions.answer(DATA_PANE, option)).ok).toBe(false);
    expect(questions.askOf(DATA_PANE)).not.toBeNull();
  });

  test("a question the phone cannot show whole asks the part not to wait; a part that goes takes its questions along", async () => {
    const { questions, part, open } = await asked();
    expect((await open("quest-0", input({ question: "?" }))).body).toEqual({ wait: false });
    expect(questions.askOf(DATA_PANE)).toBeNull();
    await open("quest-1");
    await part.bye();
    expect(questions.askOf(DATA_PANE)).toBeNull();
  });

  test("the hub keeps the two answers apart: no decision for a question, no answers for a permission", async () => {
    const { rig, part, open } = await asked();
    rig.hub.listen({ ask: () => ({ wait: true }) });
    await open("quest-1");
    await part.event("ask.open", { ask: "perm-1", askKind: "permission", tool: "Bash" });
    expect(rig.hub.enqueue(DATA_PANE, { id: "ans-cross001", kind: "answer", ask: "quest-1", decision: "allow" })).toEqual({ ok: false, reason: "bad" });
    expect(rig.hub.enqueue(DATA_PANE, { id: "ans-cross002", kind: "answer", ask: "perm-1", answers: { a: "b" } })).toEqual({ ok: false, reason: "bad" });
  });

  test("a part that does not declare questions keeps them on the screen", async () => {
    const { rig, questions } = await asked();
    const old = await rig.part({ asks: ["permission"] });
    expect((await old.event("ask.open", { ask: "quest-1", askKind: "question", tool: "AskUserQuestion", input: input(colour) })).body).toEqual({ wait: false });
    expect(questions.askOf(DATA_PANE)).toBeNull();
  });
});

describe("the pane's question on the real front door", () => {
  const stateDir = mkdtempSync(join(tmpdir(), "collie-questions-server-"));
  const SECRET = `sk-ant-api03-your-key-here-${"0".repeat(30)}`;
  const shown: Ask = questionAsk("quest-1", read({ ...colour, question: `Keep ${SECRET}?` }));
  const taps: [string, AnswerRequest][] = [];
  const question: PaneQuestions = {
    askOf: (paneId) => (paneId === "p1" ? shown : null),
    answerAsk: (paneId, answer) => {
      taps.push([paneId, answer]);
      return Promise.resolve({ ok: true, value: { kind: "taken", replayed: false } });
    },
  };
  let base = "";
  let stop = () => {};
  let token = "";
  const headers = () => ({ authorization: `Bearer ${token}`, "content-type": "application/json" });

  function stub<T>(impl: Partial<T>): T {
    // SAFETY: the routes asked here reach only the members each stub names.
    return impl as T;
  }

  beforeAll(async () => {
    const agents = ["p1", "p2"].map((paneId) => stub<AgentView>({ paneId, tabId: "t1", workspaceId: "w1", workspaceNumber: 1, agent: "claude", status: "blocked" }));
    const factory = (): SessionParts => ({
      herdr: stub<SessionParts["herdr"]>({ capabilities: declareCapabilities({ supports: [], topologyLatency: { kind: "push" } }) }),
      engine: stub<SessionParts["engine"]>({
        current: () => ({ agents, shellPanes: [], workspaces: [], tabs: [], bridge: "connected" }),
        noteAttention: () => undefined,
        onUpdate: () => () => undefined,
        pokeNow: () => undefined,
        stop: () => undefined,
      }),
      poker: stub<SessionParts["poker"]>({ stop: () => undefined }),
      notifications: stub<SessionParts["notifications"]>({ clearAll: () => undefined }),
      question,
    });
    const cfg = { ...loadConfig({ HOME: stateDir, COLLIE_STATE_DIR: stateDir }), host: "127.0.0.1", port: 0, redact: true };
    const pairing = new PairingStore(filePairingIo(stateDir));
    token = (await pairing.enrolApproved("phone")).token;
    const server = startServer({
      cfg,
      registry: new SessionRegistry({ configRoot: stateDir, primarySocketPath: join(stateDir, "herdr.sock"), factory, multiSession: false }),
      push: new Push(cfg),
      snooze: new Snooze(cfg),
      notifyPrefs: new NotifyPrefsStore(cfg),
      updateMonitor: stub<UpdateMonitor>({
        status: () => ({ current: "1.0.0", latest: "1.0.0", latestUrl: null, releaseAvailable: false, majorAvailable: null, majorUrl: null, installKind: "binary", dismissedVersion: null, dismissedCrewVersion: null, bridgeStale: false, restartNeeded: false, checkedAt: null }),
      }),
      version: "1.0.0",
      audit: new AuditLog(() => {}),
      activity: new ActivityLedger(cfg),
      crew: { mode: "solo", peerServesBrowser: false, conflict: null, trickReads: false },
      pairing,
    });
    base = `http://127.0.0.1:${String(server.port)}`;
    stop = () => void server.stop(true);
  });

  afterAll(() => {
    stop();
    rmSync(stateDir, { recursive: true, force: true });
  });

  test("the snapshot carries it on its own pane, with the mirror's mask", async () => {
    const text = await (await fetch(`${base}/api/snapshot`, { headers: headers() })).text();
    expect(text).not.toContain(SECRET);
    const rows = asJsonObject(parseJsonObject(text))?.agents;
    const of = (paneId: string) => (Array.isArray(rows) ? rows : []).map((row) => asJsonObject(row)).find((row) => row?.paneId === paneId);
    expect(of("p1")?.question).toMatchObject({ id: "quest-1", kind: "questions", fields: [{ id: "q1", options: [{ id: "q1.o1", label: "Red" }, { id: "q1.o2", label: "Blue" }] }] });
    expect(of("p2")).toBeDefined();
    expect(of("p2")?.question).toBeUndefined();
  });

  test("the answer route hands the tap to it once, by id; the same request again is answered from its receipt", async () => {
    const body = { requestId: "0b6f4c1e-5a7d-4c1b-9a57-2f1f0c9d3e11", askId: "quest-1", revision: 1, values: { q1: ["q1.o1", "é".repeat(2000)] } };
    for (const replayed of [false, true]) {
      const res = await fetch(`${base}/api/pane/p1/answer`, { method: "POST", headers: headers(), body: JSON.stringify(body) });
      expect({ replayed, status: res.status }).toEqual({ replayed, status: 200 });
    }
    expect(taps).toEqual([["p1", body]]);
  });
});
