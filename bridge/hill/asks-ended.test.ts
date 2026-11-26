import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { HILL_ASK_CLEARED, isAskEnded, type HillAnswerRequest, type HillDecision } from "../../web/src/lib/hill/wire.ts";
import { parseJsonObject } from "../../web/src/lib/json.ts";
import { askInput, askRig, ONE, posted, uuid, type AskRig } from "./ask-rig.ts";
import type { AskForeground } from "./ask-foreground.ts";
import { AskStamps, type AskProcess } from "./ask-stamps.ts";
import { AskRemindBook, type AskPane, type PaneAgentSession } from "./remind.ts";
import { ASK_SESSION_ENDED, TARGET_ENDED, type HillServiceDeps } from "./service.ts";
import { HillStore } from "./store.ts";
import { HOST } from "../host.ts";
import { ensureOwnerOnlyDir, isOwnerOnly, privateRoot } from "../owner-only.ts";

// "Keep, mark ended" (.adr/0180): when the agent of a pane exits and the pane stays, its stamped asks stay open
// with an ended mark; an answer is refused and nothing is typed; a resume of the same conversation brings them
// back; they close when the pane closes or a different conversation provably took the pane. A nested or second
// process (a `claude -p` on tmux or zellij, whose edges take the pane's hook source) never closes or mutes them.

const P1: AskPane = { session: "main", paneId: "%1" };
const AGENT: AskProcess = { pid: 100, startTime: 5000 };
const NESTED: AskProcess = { pid: 200, startTime: 6000 };
const RESUMED: AskProcess = { pid: 300, startTime: 7000 };
/** A hookless agent (Codex) the person started in the pane: it writes no edge. */
const HOOKLESS = 400;
const keyOf = (p: AskProcess): string => `${String(p.pid)}:${String(p.startTime)}`;

/** What the fake bridge knows of the pane. */
interface PaneState {
  /** What the pane's hook edges name now (with the process and the start source), or null. */
  named: PaneAgentSession | null;
  /** The pane is listed: true, false, or null for an unknown census. */
  present: boolean | null;
  /** The pane's walky address now. */
  address: string;
  /** Liveness readings by process. */
  readonly alive: Map<string, boolean | null>;
  /** The multiplexer's foreground reading: `none` is tmux and zellij. */
  foreground: AskForeground;
  /** Processes the process table shows stopped. */
  readonly stopped: Set<string>;
  /** Proven parent chains, `child>ancestor`. */
  readonly chains: Set<string>;
  /** How many fresh foreground reads an answer asked for. */
  refreshed: number;
}

interface Rig extends AskRig {
  readonly book: AskRemindBook;
  readonly pane: PaneState;
}

function rig(stampsDir: string | null = null, store: HillStore | null = null): Rig {
  let book: AskRemindBook | null = null;
  const pane: PaneState = { named: { current: "s1", previous: null, process: AGENT, startSource: "startup" }, present: true, address: ONE.address, alive: new Map([[keyOf(AGENT), true]]), foreground: { kind: "none" }, stopped: new Set(), chains: new Set(), refreshed: 0 };
  const r = askRig(undefined, (clock) => {
    book = new AskRemindBook(clock, new AskStamps(stampsDir));
    const deps: Partial<HillServiceDeps> = {
      reminders: book,
      paneAddress: (session, paneId) => (session === "main" && paneId === "%1" ? pane.address : null),
      paneAgentSession: (session, paneId) => (session === "main" && paneId === "%1" ? pane.named : null),
      panePresent: (session, paneId) => (session === "main" && paneId === "%1" ? pane.present : false),
      processAlive: (process) => pane.alive.get(keyOf(process)) ?? null,
      processSeen: (process) => pane.alive.set(keyOf(process), true),
      paneForeground: () => pane.foreground,
      refreshForeground: async () => {
        pane.refreshed += 1;
      },
      ancestry: { stopped: (process) => pane.stopped.has(keyOf(process)), descends: (child, ancestor) => pane.chains.has(`${keyOf(child)}>${keyOf(ancestor)}`) },
    };
    if (store !== null) return { ...deps, store };
    return deps;
  });
  if (store !== null) r.store = store;
  return Object.assign(r, { book: book!, pane });
}

async function postFromPane(r: Rig, n: number): Promise<HillDecision> {
  r.clock += 1000;
  const fields = parseJsonObject(JSON.stringify(askInput(n)));
  if (fields === undefined) throw new Error("the ask input is not an object");
  return posted(await r.hill.askPost(ONE, fields, P1));
}

function answerOf(decision: HillDecision, rid: number, intent: string, text: string | null = null): HillAnswerRequest {
  return { rid: uuid(rid), node: `hill/${decision.id}`, intent, value: { text } };
}

/** The agent exits: no hook source, its process gone, the pane a shell. */
function exitAgent(r: Rig): void {
  r.pane.named = null;
  r.pane.alive.set(keyOf(AGENT), false);
  r.live.delete(ONE.address);
}

function sweep(r: Rig, times = 1): void {
  for (let i = 0; i < times; i += 1) {
    r.clock += 15_000;
    r.hill.sweep(r.clock);
  }
}

describe("the two things that must never happen", () => {
  test("never types into a pane whose agent is gone: a single answer and a Send are refused, the ask stays open and ended", async () => {
    const r = rig();
    const a = await postFromPane(r, 1);
    exitAgent(r);
    sweep(r, 4);
    expect(r.store.get(a.id)?.state).toBe("open");
    expect(isAskEnded(r.store.get(a.id)!)).toBe(true);
    const single = await r.hill.answer(answerOf(a, 50, "edge", "Keep my note."), a.id, "Pixel 9");
    expect(single).toMatchObject({ kind: "receipt", receipt: { code: "rejected", reason: ASK_SESSION_ENDED, state: "open" } });
    const send = await r.hill.answerAsks({ rid: uuid(51), answers: [{ id: a.id, intent: "edge", text: null }] }, "Pixel 9");
    expect(send).toMatchObject({ kind: "refused", refusal: { code: "session_ended", id: a.id } });
    expect(r.sent).toEqual([]);
    expect(r.store.get(a.id)?.state).toBe("open");
  });

  test("the gap before the sweep: the first answer after the exit refuses and marks, it does not close", async () => {
    const r = rig();
    const a = await postFromPane(r, 1);
    exitAgent(r);
    const single = await r.hill.answer(answerOf(a, 50, "edge"), a.id, "Pixel 9");
    expect(single).toMatchObject({ kind: "receipt", receipt: { code: "rejected", reason: ASK_SESSION_ENDED } });
    expect(r.store.get(a.id)).toMatchObject({ state: "open", ask: { endedAt: r.clock } });
    expect(r.sent).toEqual([]);
  });

  test("never types into another conversation: a new agent in the same pane inside the sweep window closes the ask", async () => {
    const r = rig();
    const a = await postFromPane(r, 1);
    // Claude exits and a new conversation starts in the same pane at once: the old sweep would not see a gap.
    r.pane.alive.set(keyOf(AGENT), false);
    r.pane.named = { current: "s2", previous: null, process: RESUMED, startSource: "startup" };
    const single = await r.hill.answer(answerOf(a, 50, "edge"), a.id, "Pixel 9");
    expect(single).toMatchObject({ kind: "receipt", receipt: { code: "gone", reason: TARGET_ENDED, state: "undeliverable" } });
    expect(r.store.get(a.id)).toMatchObject({ state: "undeliverable", closedReason: TARGET_ENDED });
    expect(r.sent).toEqual([]);
  });

  test("a fork in the pane: refused and kept open, never typed into the fork", async () => {
    const r = rig();
    const a = await postFromPane(r, 1);
    r.pane.alive.set(keyOf(AGENT), false);
    r.pane.named = { current: "s-fork", previous: null, process: RESUMED, startSource: "fork" };
    expect(await r.hill.answer(answerOf(a, 50, "edge"), a.id, "Pixel 9")).toMatchObject({ kind: "receipt", receipt: { code: "rejected", reason: ASK_SESSION_ENDED } });
    expect(await r.hill.answerAsks({ rid: uuid(51), answers: [{ id: a.id, intent: "edge", text: null }] }, "Pixel 9")).toMatchObject({ kind: "refused", refusal: { code: "session_ended" } });
    sweep(r, 3);
    expect(r.store.get(a.id)?.state).toBe("open");
    expect(r.sent).toEqual([]);
  });

  test("a live agent with no known session is ended until the edges name one", async () => {
    const r = rig();
    const a = await postFromPane(r, 1);
    // Claude left; another agent with no hooks runs in the pane (it is placed).
    r.pane.named = null;
    r.pane.alive.set(keyOf(AGENT), false);
    sweep(r);
    expect(isAskEnded(r.store.get(a.id)!)).toBe(true);
    expect(await r.hill.answer(answerOf(a, 50, "edge"), a.id, "Pixel 9")).toMatchObject({ kind: "receipt", receipt: { code: "rejected" } });
    expect(r.sent).toEqual([]);
  });
});

describe("an answer reaches only the conversation that asked, also while its process lives", () => {
  test("a stopped agent and a new conversation in the foreground: the answer is refused and nothing is typed", async () => {
    // Ctrl+Z on Claude (stopped, alive), then a new `claude` in the same pane: its edges take the pane's source.
    for (const where of ["herdr", "tmux", "tmux, stopped"] as const) {
      const r = rig();
      const a = await postFromPane(r, 1);
      r.pane.named = { current: "s2", previous: null, process: RESUMED, startSource: "startup" };
      if (where === "herdr") r.pane.foreground = { kind: "pids", pids: [RESUMED.pid] };
      if (where === "tmux, stopped") r.pane.stopped.add(keyOf(AGENT));
      r.hill.askEdge(P1, "start", r.clock, null, { session: "s2", pid: RESUMED.pid, pidStartTime: RESUMED.startTime });
      const single = await r.hill.answer(answerOf(a, 50, "edge"), a.id, "Pixel 9");
      expect(single).toMatchObject({ kind: "receipt", receipt: { code: "rejected", reason: ASK_SESSION_ENDED, state: "open" } });
      expect(await r.hill.answerAsks({ rid: uuid(51), answers: [{ id: a.id, intent: "edge", text: null }] }, "Pixel 9")).toMatchObject({ kind: "refused", refusal: { code: "session_ended" } });
      sweep(r, 3);
      expect(r.store.get(a.id)?.state).toBe("open");
      expect(isAskEnded(r.store.get(a.id)!)).toBe(true);
      expect(r.sent).toEqual([]);
    }
  });

  test("a stopped agent and a hookless agent in the foreground: refused", async () => {
    // The hookless agent writes no edge, so the pane's source can still name the stamped conversation (Herdr reads
    // the foreground; tmux proves the stop), or the source is gone and nothing proves who is in front.
    for (const where of ["herdr, source still names it", "tmux, source still names it, stopped", "no source"] as const) {
      const r = rig();
      const a = await postFromPane(r, 1);
      if (where === "herdr, source still names it") r.pane.foreground = { kind: "pids", pids: [HOOKLESS] };
      if (where === "tmux, source still names it, stopped") r.pane.stopped.add(keyOf(AGENT));
      if (where === "no source") r.pane.named = null;
      const single = await r.hill.answer(answerOf(a, 50, "edge"), a.id, "Pixel 9");
      expect(single).toMatchObject({ kind: "receipt", receipt: { code: "rejected", reason: ASK_SESSION_ENDED } });
      expect(r.store.get(a.id)?.state).toBe("open");
      expect(r.sent).toEqual([]);
    }
  });

  test("an answer asks for a fresh foreground reading before it is decided", async () => {
    const r = rig();
    const a = await postFromPane(r, 1);
    r.pane.foreground = { kind: "pids", pids: [AGENT.pid] };
    expect(await r.hill.answer(answerOf(a, 50, "edge"), a.id, "Pixel 9")).toMatchObject({ kind: "receipt", receipt: { code: "ok" } });
    expect(r.pane.refreshed).toBe(1);
  });
});

describe("a foreground reading that is not in is no fact", () => {
  test("a first reading that is not in yet sets no ended mark", async () => {
    // Herdr, just after a bridge restart: the pane was never read. The sweep moves nothing; an answer is refused
    // until a reading lands, and goes through once it does.
    const r = rig();
    const a = await postFromPane(r, 1);
    r.pane.foreground = { kind: "unknown" };
    sweep(r, 3);
    expect(r.store.get(a.id)?.state).toBe("open");
    expect(isAskEnded(r.store.get(a.id)!)).toBe(false);
    expect(await r.hill.answer(answerOf(a, 50, "edge"), a.id, "Pixel 9")).toMatchObject({ kind: "receipt", receipt: { code: "rejected", reason: ASK_SESSION_ENDED, state: "open" } });
    expect(isAskEnded(r.store.get(a.id)!)).toBe(false);
    expect(r.sent).toEqual([]);
    // The read lands: the same answer a moment later goes through.
    r.pane.foreground = { kind: "pids", pids: [AGENT.pid] };
    expect(await r.hill.answer(answerOf(a, 51, "edge"), a.id, "Pixel 9")).toMatchObject({ kind: "receipt", receipt: { code: "ok" } });
    expect(r.sent).toHaveLength(1);
  });

  test("a stale reading clears no mark and sets none", async () => {
    const r = rig();
    const a = await postFromPane(r, 1);
    const b = await postFromPane(r, 2);
    // a: ended by a real reading that names another process in front.
    r.pane.foreground = { kind: "pids", pids: [HOOKLESS] };
    sweep(r);
    expect(isAskEnded(r.store.get(a.id)!)).toBe(true);
    const endedAt = r.store.get(a.id)?.ask?.endedAt;
    // The reading goes stale: the mark stays as it was, and nothing new is marked.
    r.pane.foreground = { kind: "unknown" };
    sweep(r, 3);
    expect(r.store.get(a.id)?.ask?.endedAt).toBe(endedAt);
    expect(r.store.get(b.id)?.ask?.endedAt).toBe(endedAt);
    // A fresh reading that names the agent clears both.
    r.pane.foreground = { kind: "pids", pids: [AGENT.pid] };
    sweep(r);
    expect(isAskEnded(r.store.get(a.id)!)).toBe(false);
    expect(isAskEnded(r.store.get(b.id)!)).toBe(false);
    // And a stale reading on an unmarked ask sets none.
    r.pane.foreground = { kind: "unknown" };
    sweep(r, 2);
    expect(isAskEnded(r.store.get(a.id)!)).toBe(false);
  });
});

describe("a nested or second process never closes", () => {
  test("a nested run with proven ancestry keeps the parent's asks answerable", async () => {
    // tmux and zellij: the nested `claude -p` (started by the agent's own tool) takes the pane's hook source.
    const r = rig();
    const a = await postFromPane(r, 1);
    r.pane.chains.add(`${keyOf(NESTED)}>${keyOf(AGENT)}`);
    r.pane.named = { current: "nested", previous: null, process: NESTED, startSource: "startup" };
    r.hill.askEdge(P1, "start", r.clock, null, { session: "nested", pid: NESTED.pid, pidStartTime: NESTED.startTime });
    sweep(r, 3);
    expect(r.store.get(a.id)?.state).toBe("open");
    expect(isAskEnded(r.store.get(a.id)!)).toBe(false);
    const single = await r.hill.answer(answerOf(a, 50, "edge"), a.id, "Pixel 9");
    expect(single).toMatchObject({ kind: "receipt", receipt: { code: "ok" } });
    expect(r.sent).toHaveLength(1);
  });

  test("on Herdr a nested run keeps the parent's asks answerable while the foreground reading names the parent", async () => {
    const r = rig();
    const a = await postFromPane(r, 1);
    r.pane.foreground = { kind: "pids", pids: [AGENT.pid, NESTED.pid] };
    r.pane.named = { current: "nested", previous: null, process: NESTED, startSource: "startup" };
    sweep(r, 2);
    expect(isAskEnded(r.store.get(a.id)!)).toBe(false);
    expect(await r.hill.answer(answerOf(a, 50, "edge"), a.id, "Pixel 9")).toMatchObject({ kind: "receipt", receipt: { code: "ok" } });
  });

  test("a second process with no proven ancestry mutes, never closes", async () => {
    const r = rig();
    const a = await postFromPane(r, 1);
    r.pane.named = { current: "nested", previous: null, process: NESTED, startSource: "startup" };
    r.hill.askEdge(P1, "start", r.clock, null, { session: "nested", pid: NESTED.pid, pidStartTime: NESTED.startTime });
    sweep(r, 3);
    expect(r.store.get(a.id)?.state).toBe("open");
    expect(isAskEnded(r.store.get(a.id)!)).toBe(true);
    expect(await r.hill.answer(answerOf(a, 50, "edge"), a.id, "Pixel 9")).toMatchObject({ kind: "receipt", receipt: { code: "rejected" } });
    expect(r.sent).toEqual([]);
    // Its end forgets the pane's source: no holder, nothing proves who is in front. Still muted.
    r.pane.named = null;
    r.hill.askEdge(P1, "end", r.clock, null, { session: "nested", pid: NESTED.pid, pidStartTime: NESTED.startTime });
    sweep(r);
    expect(isAskEnded(r.store.get(a.id)!)).toBe(true);
    // The parent's next edge names its conversation again: answerable.
    r.pane.named = { current: "s1", previous: null, process: AGENT, startSource: "startup" };
    r.hill.askEdge(P1, "stop", r.clock, null, { session: "s1", pid: AGENT.pid, pidStartTime: AGENT.startTime });
    expect(isAskEnded(r.store.get(a.id)!)).toBe(false);
    expect(await r.hill.answer(answerOf(a, 51, "edge"), a.id, "Pixel 9")).toMatchObject({ kind: "receipt", receipt: { code: "ok" } });
  });

  test("after the agent exits, a new conversation in the pane closes them", async () => {
    const r = rig();
    const a = await postFromPane(r, 1);
    exitAgent(r);
    sweep(r, 2);
    expect(r.store.get(a.id)?.state).toBe("open");
    r.live.add(ONE.address);
    r.pane.named = { current: "s2", previous: null, process: RESUMED, startSource: "startup" };
    r.hill.askEdge(P1, "start", r.clock, null, { session: "s2", pid: RESUMED.pid, pidStartTime: RESUMED.startTime });
    expect(r.store.get(a.id)).toMatchObject({ state: "undeliverable", closedReason: TARGET_ENDED });
  });

  test("an in-process switch to another conversation closes them", async () => {
    const r = rig();
    const a = await postFromPane(r, 1);
    // `/resume` to another conversation in the same process.
    r.pane.named = { current: "s7", previous: "s1", process: AGENT, startSource: "resume" };
    r.hill.askEdge(P1, "start", r.clock, null, { session: "s7", pid: AGENT.pid, pidStartTime: AGENT.startTime });
    expect(r.store.get(a.id)).toMatchObject({ state: "undeliverable", closedReason: TARGET_ENDED });
  });

  test("an in-process fork keeps them, muted, and a later nested run does not bring them back", async () => {
    const r = rig();
    const a = await postFromPane(r, 1);
    r.pane.named = { current: "s-fork", previous: "s1", process: AGENT, startSource: "fork" };
    r.hill.askEdge(P1, "start", r.clock, null, { session: "s-fork", pid: AGENT.pid, pidStartTime: AGENT.startTime });
    expect(isAskEnded(r.store.get(a.id)!)).toBe(true);
    // The process left that conversation: its liveness proves nothing for the ask any more.
    r.pane.named = { current: "nested", previous: null, process: NESTED, startSource: "startup" };
    sweep(r, 2);
    expect(r.store.get(a.id)?.state).toBe("open");
    expect(isAskEnded(r.store.get(a.id)!)).toBe(true);
  });

  test("`/clear` keeps its own reason", async () => {
    const r = rig();
    const a = await postFromPane(r, 1);
    r.hill.askRemind(ONE, P1, { kind: "start", source: "clear", sessionId: "s2" });
    r.pane.named = { current: "s2", previous: "s1", process: AGENT, startSource: "clear" };
    r.hill.askEdge(P1, "start", r.clock, null, { session: "s2", pid: AGENT.pid, pidStartTime: AGENT.startTime });
    expect(r.store.get(a.id)).toMatchObject({ state: "withdrawn", closedReason: HILL_ASK_CLEARED });
  });
});

describe("kept, restored, closed", () => {
  test("keeps the ask past many sweeps while the pane stays, and closes it when the pane is gone at two good sweeps", async () => {
    const r = rig();
    const a = await postFromPane(r, 1);
    exitAgent(r);
    sweep(r, 10);
    expect(r.store.get(a.id)?.state).toBe("open");
    r.pane.present = null;
    sweep(r, 3);
    expect(r.store.get(a.id)?.state).toBe("open");
    r.pane.present = false;
    sweep(r);
    expect(r.store.get(a.id)?.state).toBe("open");
    sweep(r);
    expect(r.store.get(a.id)).toMatchObject({ state: "undeliverable", closedReason: TARGET_ENDED });
  });

  test("a resume of the same id restores: the start edge clears the mark, the reminder lists it in full, and a Send types", async () => {
    const r = rig();
    const a = await postFromPane(r, 1);
    exitAgent(r);
    sweep(r, 2);
    expect(isAskEnded(r.store.get(a.id)!)).toBe(true);
    r.live.add(ONE.address);
    r.pane.named = { current: "s1", previous: null, process: RESUMED, startSource: "resume" };
    r.hill.askEdge(P1, "start", r.clock, null, { session: "s1", pid: RESUMED.pid, pidStartTime: RESUMED.startTime });
    expect(isAskEnded(r.store.get(a.id)!)).toBe(false);
    expect(r.hill.askRemind(ONE, P1, { kind: "start", source: "resume", sessionId: "s1" })).toMatchObject({ kind: "list", form: "full", asks: [{ id: a.id }] });
    const send = await r.hill.answerAsks({ rid: uuid(60), answers: [{ id: a.id, intent: "edge", text: null }] }, "Pixel 9");
    expect(send).toMatchObject({ kind: "done" });
    expect(r.sent).toHaveLength(1);
    expect(r.sent[0]?.to).toBe(ONE.address);
  });

  test("re-addresses at the restore when the token changed, and never before it", async () => {
    const r = rig();
    const a = await postFromPane(r, 1);
    exitAgent(r);
    const fresh = "local/%1#cccc";
    r.pane.address = fresh;
    sweep(r, 3);
    expect(r.store.get(a.id)?.from.address).toBe(ONE.address);
    r.live.add(fresh);
    r.pane.named = { current: "s1", previous: null, process: RESUMED, startSource: "resume" };
    sweep(r);
    expect(r.store.get(a.id)).toMatchObject({ state: "open", from: { address: fresh } });
    expect(isAskEnded(r.store.get(a.id)!)).toBe(false);
  });

  test("an unstamped ask keeps today's close", async () => {
    const r = rig();
    r.clock += 1000;
    const a = posted(r.hill.post(ONE, askInput(1)));
    exitAgent(r);
    sweep(r, 2);
    expect(r.store.get(a.id)).toMatchObject({ state: "undeliverable", closedReason: TARGET_ENDED });
  });

  test("the agent's take back and replace work on an ended ask, also from the pane's shell", async () => {
    const r = rig();
    const a = await postFromPane(r, 1);
    const b = await postFromPane(r, 2);
    exitAgent(r);
    sweep(r);
    // `collie walky cancel` run in the pane's shell: no session known for the pane.
    expect(await r.hill.askCancel(ONE, a.id, { answered: false, because: null }, P1)).toMatchObject({ ok: true, decision: { state: "withdrawn" } });
    r.live.add(ONE.address);
    r.pane.named = { current: "s1", previous: null, process: RESUMED, startSource: "resume" };
    const fields = parseJsonObject(JSON.stringify(askInput(3, { supersedes: b.id })));
    const replaced = await r.hill.askPost(ONE, fields!, P1);
    expect(replaced.ok).toBe(true);
    expect(r.store.get(b.id)?.state).toBe("superseded");
  });
});

describe("an ask belongs to its conversation", () => {
  test("another conversation in the pane does not list, count or cancel it; no session known sees it", async () => {
    const r = rig();
    const a = await postFromPane(r, 1);
    r.pane.named = { current: "s-fork", previous: null, process: RESUMED, startSource: "fork" };
    expect((await r.hill.askOpen(ONE, P1)).ok && (await r.hill.askOpen(ONE, P1))).toMatchObject({ decisions: [] });
    expect(await r.hill.askCancel(ONE, a.id, { answered: false, because: null }, P1)).toMatchObject({ ok: false, missing: true });
    for (let n = 2; n <= 6; n += 1) await postFromPane(r, n);
    r.pane.named = null;
    const listed = await r.hill.askOpen(ONE, P1);
    expect(listed.ok && listed.decisions.length).toBe(6);
  });
});

describe("a bridge restart", () => {
  test("keeps the ended mark and the stamp; the resume restores; the file is 0600 and holds no answer", async () => {
    const dir = mkdtempSync(join(tmpdir(), "collie-ask-ended-"));
    // Windows: NTFS has no 0600, so the check reads the access list the folder inherits from an owner-only parent.
    if (HOST.platform === "win32") ensureOwnerOnlyDir(dir, HOST, { root: privateRoot("state"), repair: true });
    const store = new HillStore(dir, () => 1000);
    const r = rig(dir, store);
    const a = await postFromPane(r, 1);
    exitAgent(r);
    sweep(r);
    expect(isAskEnded(r.store.get(a.id)!)).toBe(true);
    if (HOST.platform !== "win32") expect(statSync(join(dir, "stamps.json")).mode & 0o777).toBe(0o600);
    else expect(isOwnerOnly(join(dir, "stamps.json"), HOST)).toEqual({ state: "private" });
    expect(readFileSync(join(dir, "stamps.json"), "utf8")).toContain('"agentSession":"s1"');

    const again = rig(dir, new HillStore(dir, () => 1000));
    exitAgent(again);
    again.clock = r.clock;
    expect(again.book.stampOf(a.id)).toBe("s1");
    expect(isAskEnded(again.store.get(a.id)!)).toBe(true);
    again.live.add(ONE.address);
    again.pane.named = { current: "s1", previous: null, process: RESUMED, startSource: null };
    again.hill.askEdge(P1, "start", again.clock, null, { session: "s1", pid: RESUMED.pid, pidStartTime: RESUMED.startTime });
    expect(isAskEnded(again.store.get(a.id)!)).toBe(false);
  });

  test("after a restart a process with no reading is unknown: ended, never closed", async () => {
    const r = rig();
    const a = await postFromPane(r, 1);
    r.pane.alive.clear();
    r.pane.named = { current: "s2", previous: null, process: RESUMED, startSource: "startup" };
    sweep(r, 3);
    expect(r.store.get(a.id)?.state).toBe("open");
    expect(isAskEnded(r.store.get(a.id)!)).toBe(true);
  });
});

describe("a mark with no stamp", () => {
  test("goes at the next sweep (a deputy took the asks over, or the stamp file did not read): the old rule holds", async () => {
    const r = rig();
    r.clock += 1000;
    const a = posted(r.hill.post(ONE, askInput(1)));
    r.store.put({ ...r.store.get(a.id)!, ask: { ...r.store.get(a.id)!.ask!, endedAt: 5 } });
    sweep(r);
    expect(isAskEnded(r.store.get(a.id)!)).toBe(false);
    expect(r.store.get(a.id)?.state).toBe("open");
  });
});
