// A subagent's approval drawn over an idle box reaches the pane's status at once (2026-12-09, agy 1.5.26 on
// a crew member). agy draws the alert with no status change of its own: Herdr keeps the pane `done`, so no
// event pokes a poll, and the alert was read only at the idle poll and lifted to `blocked` one poll later.
// Two rules of the shadow close that gap, both harness-neutral: a read that changes a pane's ask tells the
// bridge (`onAskChange`, which pokes the engine), and an idle screen that moved since the last read is read
// again after one fast poll interval (the subagents' elapsed time ticks there while they work).

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { MuxGrid, MuxGridRequest, MuxOutcome } from "../mux/types.ts";
import type { AgentView } from "../types.ts";
import { AskBook } from "./ask.ts";
import { SurfaceShadow } from "./shadow.ts";

const FIXTURES = join(import.meta.dir, "..", "..", "web", "src", "lib", "harness", "agy", "fixtures");
const fx = (name: string): string => readFileSync(join(FIXTURES, name), "utf8");

/** `┃ self needs approval for Bash`, `● Bash(ls /tmp)`, over an empty box; the rail reads `Blocked · Bash · 4s`. */
const APPROVAL = fx("agy--v1526-subagent-approval--w120.txt");
/** Two subagents wait; the alert shows `● Bash(ls /usr)`. */
const TWO = fx("agy--v1526-subagents-approval-two--w120.txt");
/** The alert gone, the subagent runs on: `List /tmp directory · 26s` under the box. */
const RUNNING = fx("agy--v1526-subagent-approved--w120.txt");
/** The same screen one second later: only the rail's elapsed time moved. */
const RUNNING_LATER = RUNNING.replace("· 26s", "· 27s");

const PANE = "w1:p1";
const POLL_MS = 1500;

/** A pane whose screen a test sets; every read is counted. Herdr reads a pane's viewport at revision 0. */
class Pane {
  reads = 0;
  constructor(public screen: string) {}
  readGrid = (paneId: string, request: MuxGridRequest): Promise<MuxOutcome<MuxGrid>> => {
    void request;
    this.reads++;
    return Promise.resolve({ ok: true, value: { paneId, text: this.screen, truncated: false, revision: 0 } });
  };
}

function agent(): AgentView {
  return { paneId: PANE, workspaceId: "w1", workspaceLabel: "one", workspaceNumber: 1, tabId: "w1:t1", agent: "agy", status: "done", cwd: "/x", focused: false };
}

function rig(screen: string) {
  const pane = new Pane(screen);
  const changes: string[] = [];
  const scheduled: { run: () => void; ms: number; cancelled: boolean }[] = [];
  const book = new AskBook(() => 1_000_000, "test-salt");
  const shadow = new SurfaceShadow({
    mux: pane,
    pollMs: POLL_MS,
    compare: false,
    log: () => undefined,
    now: () => 1_000_000,
    version: () => Promise.resolve("1.5.26"),
    asks: { book, generation: () => "agy:session-1" },
    onAskChange: (paneId) => changes.push(paneId),
    schedule: (run, ms) => {
      const entry = { run, ms, cancelled: false };
      scheduled.push(entry);
      return () => {
        entry.cancelled = true;
      };
    },
  });
  /** Run the fresh reads that are due, and wait for them. */
  const runScheduled = async (): Promise<void> => {
    const due = scheduled.splice(0).filter((entry) => !entry.cancelled);
    for (const entry of due) entry.run();
    await new Promise((resolve) => setTimeout(resolve, 0));
    await new Promise((resolve) => setTimeout(resolve, 0));
  };
  return { pane, shadow, changes, scheduled, runScheduled };
}

describe("a subagent's approval over an idle box: the status follows the read", () => {
  test("a read that lifts the alert tells the bridge once; the same alert again does not; its end does", async () => {
    const r = rig(RUNNING);
    await r.shadow.observe([agent()]);
    expect(r.changes).toEqual([]);
    r.pane.screen = APPROVAL;
    await r.shadow.observe([agent()]);
    expect(r.shadow.askOnScreen(PANE)).toBe(true);
    expect(r.changes).toEqual([PANE]);
    await r.shadow.observe([agent()]);
    expect(r.changes).toEqual([PANE]);
    r.pane.screen = RUNNING;
    await r.shadow.observe([agent()]);
    expect(r.shadow.askOnScreen(PANE)).toBe(false);
    expect(r.changes).toEqual([PANE, PANE]);
  });

  test("the next subagent's alert in its place is a change too: a new ask, a new poke", async () => {
    const r = rig(APPROVAL);
    await r.shadow.observe([agent()]);
    const first = r.shadow.surfaceOf(PANE)!.modal;
    r.pane.screen = TWO;
    await r.shadow.observe([agent()]);
    expect(r.shadow.surfaceOf(PANE)!.modal).not.toEqual(first);
    expect(r.changes).toEqual([PANE, PANE]);
  });

  test("an idle screen that moved is read again after one fast poll interval, and that read finds the alert", async () => {
    const r = rig(RUNNING);
    await r.shadow.observe([agent()]);
    // The first read has nothing to compare with: no fresh read.
    expect(r.scheduled).toEqual([]);
    r.pane.screen = RUNNING_LATER;
    await r.shadow.observe([agent()]);
    expect(r.scheduled.map((entry) => entry.ms)).toEqual([POLL_MS]);
    // The subagent asks between the poll and the fresh read: the fresh read sees it, with no poll.
    r.pane.screen = APPROVAL;
    const reads = r.pane.reads;
    await r.runScheduled();
    expect(r.pane.reads).toBe(reads + 1);
    expect(r.shadow.askOnScreen(PANE)).toBe(true);
    expect(r.changes).toEqual([PANE]);
  });

  test("a still screen takes no extra read, and one fresh read waits at a time", async () => {
    const r = rig(RUNNING);
    await r.shadow.observe([agent()]);
    await r.shadow.observe([agent()]);
    expect(r.scheduled).toEqual([]);
    r.pane.screen = RUNNING_LATER;
    await r.shadow.observe([agent()]);
    r.pane.screen = RUNNING;
    await r.shadow.observe([agent()]);
    expect(r.scheduled).toHaveLength(1);
  });
});
