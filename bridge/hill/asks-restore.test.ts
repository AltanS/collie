import { describe, expect, test } from "bun:test";

import { isAskEnded, type HillDecision } from "../../web/src/lib/hill/wire.ts";
import { parseJsonObject } from "../../web/src/lib/json.ts";
import { askInput, askRig, ONE, posted, uuid, type AskRig } from "./ask-rig.ts";
import { muxOk, muxUnreachable } from "../mux/types.ts";
import { AskForegroundBook } from "./ask-foreground.ts";
import { AskStamps, type AskProcess } from "./ask-stamps.ts";
import { AskRemindBook, type AskPane, type PaneAgentSession } from "./remind.ts";
import { ASK_RESTORE_PAUSES_MS } from "./service.ts";

// THE RESTORE (.adr/0180, 2026-11-24). A resume of an ended ask's conversation in its pane takes the ended mark
// away when the resume's edge arrives, on a foreground reading made then, not at a later sweep on a reading
// from before the resume. The browser leg on the Herdr core once waited more than 32 s for it: the edge decided
// on the shell's reading, the read it started was never decided on, and the sweep then reused a reading up to
// 15 s old, so the mark went two or three sweeps after the resume (up to about 40 s). These cases run the real
// foreground book (ask-foreground.ts) on a fake clock, as Herdr and the Herdr core feed it.

const P1: AskPane = { session: "main", paneId: "%1" };
const AGENT: AskProcess = { pid: 100, startTime: 5000 };
const RESUMED: AskProcess = { pid: 300, startTime: 7000 };
const SHELL = 50;
const HOOKLESS = 400;
const keyOf = (p: AskProcess): string => `${String(p.pid)}:${String(p.startTime)}`;

/** What the fake bridge knows of the pane, and what the restore did. */
interface PaneWorld {
  /** What the pane's hook edges name now, or null. */
  named: PaneAgentSession | null;
  /** What each foreground read of the pane answers, in turn; the last one repeats. `fail` is a read that failed. */
  reads: Array<number | "fail">;
  /** How many foreground reads ran. */
  readCount: number;
  /** The pauses the restore asked for. */
  paused: number[];
  /** Runs at each pause: the world moving while the restore waits. */
  onPause: (() => void) | null;
  readonly alive: Map<string, boolean>;
}

type Rig = AskRig & PaneWorld;

function rig(): Rig {
  const state: PaneWorld = { named: { current: "s1", previous: null, process: AGENT, startSource: "startup" }, reads: [AGENT.pid], readCount: 0, paused: [], onPause: null, alive: new Map([[keyOf(AGENT), true]]) };
  let clockOf: () => number = () => 0;
  let advance: (ms: number) => void = () => undefined;
  // The closures below read the rig once it is built.
  let built: Rig | null = null;
  const me = (): Rig => {
    if (built === null) throw new Error("the rig is not built yet");
    return built;
  };
  const book = new AskForegroundBook(() => clockOf());
  book.setRead("main", () => {
    const answer = me().reads[Math.min(me().readCount, me().reads.length - 1)];
    me().readCount += 1;
    if (answer === "fail" || answer === undefined) return Promise.resolve(muxUnreachable("the socket is gone"));
    return Promise.resolve(muxOk([{ argv: ["x"], pid: answer }]));
  });
  const r = askRig(undefined, (clock) => {
    clockOf = clock;
    return {
      reminders: new AskRemindBook(clock, new AskStamps(null)),
      paneAddress: (session, paneId) => (session === "main" && paneId === "%1" ? ONE.address : null),
      paneAgentSession: (session, paneId) => (session === "main" && paneId === "%1" ? me().named : null),
      panePresent: (session, paneId) => session === "main" && paneId === "%1",
      processAlive: (process) => me().alive.get(keyOf(process)) ?? null,
      processSeen: (process) => me().alive.set(keyOf(process), true),
      paneForeground: (session, paneId, maxAgeMs) => book.fact(session, paneId, maxAgeMs),
      refreshForeground: (session, paneId) => book.refresh(session, paneId),
      pause: (ms) => {
        me().paused.push(ms);
        advance(ms);
        me().onPause?.();
        return Promise.resolve();
      },
      ancestry: { stopped: () => false, descends: () => false },
    };
  });
  advance = (ms) => {
    r.clock += ms;
  };
  const whole: Rig = Object.assign(r, state);
  built = whole;
  return whole;
}

async function postFromPane(r: Rig): Promise<HillDecision> {
  r.clock += 1000;
  const fields = parseJsonObject(JSON.stringify(askInput(1)));
  if (fields === undefined) throw new Error("the ask input is not an object");
  return posted(await r.hill.askPost(ONE, fields, P1));
}

/** Let every queued promise run (the restore's reads and passes resolve at once here). */
async function settle(): Promise<void> {
  for (let i = 0; i < 50; i += 1) await Promise.resolve();
}

/** The agent exits and the pane is a shell: its edges name nobody, its process is gone, the foreground is the shell. */
async function exitToShell(r: Rig): Promise<void> {
  r.named = null;
  r.alive.set(keyOf(AGENT), false);
  r.live.delete(ONE.address);
  r.reads = [SHELL];
  r.clock += 15_000;
  r.hill.sweep(r.clock);
  await settle();
  r.clock += 15_000;
  r.hill.sweep(r.clock);
  await settle();
}

/** `claude --resume` of the same conversation in the pane: a new process, and its start edge. */
function resume(r: Rig): void {
  r.live.add(ONE.address);
  r.named = { current: "s1", previous: null, process: RESUMED, startSource: "resume" };
  r.hill.askEdge(P1, "start", r.clock, null, { session: "s1", pid: RESUMED.pid, pidStartTime: RESUMED.startTime });
}

describe("the restore: the resume's edge takes the ended mark away on a reading made then", () => {
  test("the last reading is the shell's, from just before the resume: the start edge reads again and clears at once, with no sweep", async () => {
    const r = rig();
    const a = await postFromPane(r);
    await exitToShell(r);
    expect(isAskEnded(r.store.get(a.id)!)).toBe(true);
    // A refused Send just before the resume reads the foreground fresh (the shell), as in the leg's case 38.
    await r.hill.answerAsks({ rid: uuid(70), answers: [{ id: a.id, intent: "edge", text: null }] }, "Pixel 9");
    expect(isAskEnded(r.store.get(a.id)!)).toBe(true);
    r.clock += 1000;
    r.reads = [RESUMED.pid];
    const before = r.readCount;
    resume(r);
    await settle();
    expect(r.readCount).toBe(before + 1);
    expect(r.paused).toEqual([]);
    expect(r.store.get(a.id)?.state).toBe("open");
    expect(isAskEnded(r.store.get(a.id)!)).toBe(false);
    expect(r.sent).toEqual([]);
    // Answerable again: a Send types into the resumed conversation's pane.
    expect(await r.hill.answerAsks({ rid: uuid(71), answers: [{ id: a.id, intent: "edge", text: null }] }, "Pixel 9")).toMatchObject({ kind: "done" });
    expect(r.sent).toHaveLength(1);
  });

  test("a foreground that trails the edge: the follow reads again over about 5 s and clears when the reading names the resumed process", async () => {
    const r = rig();
    const a = await postFromPane(r);
    await exitToShell(r);
    r.reads = [SHELL, SHELL, RESUMED.pid];
    r.readCount = 0;
    resume(r);
    await settle();
    expect(isAskEnded(r.store.get(a.id)!)).toBe(false);
    expect(r.readCount).toBe(3);
    expect(r.paused).toEqual(ASK_RESTORE_PAUSES_MS.slice(1, 3));
    expect(r.paused.reduce((sum, ms) => sum + ms, 0)).toBeLessThanOrEqual(5_000);
  });

  test("a pane not placed yet at the edge (the census trails): a later read of the follow clears", async () => {
    const r = rig();
    const a = await postFromPane(r);
    await exitToShell(r);
    r.reads = [RESUMED.pid];
    r.named = { current: "s1", previous: null, process: RESUMED, startSource: "resume" };
    // The address places no agent at the edge nor at the first read; the census lists it during the first pause.
    r.onPause = () => r.live.add(ONE.address);
    r.hill.askEdge(P1, "start", r.clock, null, { session: "s1", pid: RESUMED.pid, pidStartTime: RESUMED.startTime });
    expect(isAskEnded(r.store.get(a.id)!)).toBe(true);
    await settle();
    expect(isAskEnded(r.store.get(a.id)!)).toBe(false);
    expect(r.paused).toEqual([ASK_RESTORE_PAUSES_MS[1]!]);
  });
});

describe("the restore moves no safety rule (.adr/0180)", () => {
  test("a reading that names another process never clears: the follow ends after its bound, the ask stays ended, nothing is typed", async () => {
    const r = rig();
    const a = await postFromPane(r);
    await exitToShell(r);
    r.reads = [HOOKLESS];
    r.readCount = 0;
    resume(r);
    await settle();
    expect(r.readCount).toBe(ASK_RESTORE_PAUSES_MS.length);
    expect(r.store.get(a.id)?.state).toBe("open");
    expect(isAskEnded(r.store.get(a.id)!)).toBe(true);
    expect(await r.hill.answerAsks({ rid: uuid(72), answers: [{ id: a.id, intent: "edge", text: null }] }, "Pixel 9")).toMatchObject({ kind: "refused", refusal: { code: "session_ended" } });
    expect(r.sent).toEqual([]);
  });

  test("a read that fails (unknown) clears nothing", async () => {
    const r = rig();
    const a = await postFromPane(r);
    await exitToShell(r);
    r.clock += 31_000;
    r.reads = ["fail"];
    r.readCount = 0;
    resume(r);
    await settle();
    expect(r.readCount).toBe(ASK_RESTORE_PAUSES_MS.length);
    expect(isAskEnded(r.store.get(a.id)!)).toBe(true);
    expect(r.sent).toEqual([]);
  });

  test("the follow ends when the pane's edges name another conversation", async () => {
    const r = rig();
    const a = await postFromPane(r);
    await exitToShell(r);
    r.reads = [SHELL];
    r.readCount = 0;
    // During the first pause the same process switches to another conversation (its edges name s9).
    r.onPause = () => {
      r.named = { current: "s9", previous: "s1", process: RESUMED, startSource: "clear" };
    };
    resume(r);
    await settle();
    expect(r.readCount).toBe(1);
    expect(r.paused).toEqual([ASK_RESTORE_PAUSES_MS[1]!]);
    expect(r.sent).toEqual([]);
    // An edge of the other conversation starts no follow.
    r.onPause = null;
    r.hill.askEdge(P1, "prompt", r.clock, "h", { session: "s9", pid: RESUMED.pid, pidStartTime: RESUMED.startTime });
    await settle();
    expect(r.readCount).toBe(1);
    expect(r.store.get(a.id)?.state).toBe("open");
  });

  test("an end edge starts no follow", async () => {
    const r = rig();
    const a = await postFromPane(r);
    await exitToShell(r);
    r.readCount = 0;
    r.hill.askEdge(P1, "end", r.clock, null, { session: "s1", pid: AGENT.pid, pidStartTime: AGENT.startTime });
    await settle();
    expect(r.readCount).toBeLessThanOrEqual(1);
    expect(r.paused).toEqual([]);
    expect(isAskEnded(r.store.get(a.id)!)).toBe(true);
  });
});
