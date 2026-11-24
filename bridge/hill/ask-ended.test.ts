import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { askStanding, type AskStandingFacts } from "./ask-ended.ts";
import { AskProcessLiveness, ASK_PROCESS_FRESH_MS } from "./ask-process.ts";
import { AskStamps, type AskProcess } from "./ask-stamps.ts";

// The one decider of "Keep, mark ended" (.adr/0180), row by row; the stamp file; the liveness reader.

const P: AskProcess = { pid: 10, startTime: 1 };
const Q: AskProcess = { pid: 20, startTime: 2 };

function facts(over: Partial<AskStandingFacts> = {}): AskStandingFacts {
  return { stamp: { agentSession: "x", process: P }, present: true, placed: true, pane: { current: "x", process: P, startSource: "startup" }, stampedAlive: true, ...over };
}

describe("askStanding", () => {
  test("the pane: not listed is gone, unknown is unknown, whatever else holds", () => {
    expect(askStanding(facts({ present: false }))).toBe("gone");
    expect(askStanding(facts({ present: null }))).toBe("unknown");
  });

  test("the stamped conversation named by the pane's edges: live when placed, else ended", () => {
    expect(askStanding(facts())).toBe("live");
    expect(askStanding(facts({ placed: false }))).toBe("ended");
    // Resumed in a new process: still the same conversation.
    expect(askStanding(facts({ pane: { current: "x", process: Q, startSource: "resume" }, stampedAlive: false }))).toBe("live");
  });

  test("the same process names another conversation: startup or resume closes; fork, clear, compact or unknown keeps it muted", () => {
    for (const source of ["startup", "resume"]) expect(askStanding(facts({ pane: { current: "y", process: P, startSource: source } }))).toBe("close");
    for (const source of ["fork", "clear", "compact", null]) expect(askStanding(facts({ pane: { current: "y", process: P, startSource: source } }))).toBe("ended");
  });

  test("another process holds the pane's source while the stamped process lives: nothing changes", () => {
    expect(askStanding(facts({ pane: { current: "nested", process: Q, startSource: "startup" } }))).toBe("live");
    expect(askStanding(facts({ pane: null }))).toBe("live");
    expect(askStanding(facts({ pane: null, placed: false }))).toBe("ended");
  });

  test("the stamped process is dead: a new conversation closes, anything else is ended", () => {
    expect(askStanding(facts({ stampedAlive: false, pane: { current: "y", process: Q, startSource: "startup" } }))).toBe("close");
    expect(askStanding(facts({ stampedAlive: false, pane: { current: "y", process: Q, startSource: "fork" } }))).toBe("ended");
    expect(askStanding(facts({ stampedAlive: false, pane: { current: "y", process: Q, startSource: null } }))).toBe("ended");
    expect(askStanding(facts({ stampedAlive: false, pane: null }))).toBe("ended");
  });

  test("unknown is never proof: no reading, or no process on record, never closes", () => {
    expect(askStanding(facts({ stampedAlive: null, pane: { current: "y", process: Q, startSource: "startup" } }))).toBe("ended");
    expect(askStanding(facts({ stamp: { agentSession: "x", process: null }, stampedAlive: null, pane: { current: "y", process: Q, startSource: "startup" } }))).toBe("ended");
  });
});

describe("AskStamps", () => {
  test("keeps stamps in a 0600 file in a 0700 folder, reads them back, and moves a process only when it changed", () => {
    const dir = join(mkdtempSync(join(tmpdir(), "collie-stamps-")), "asks");
    const book = new AskStamps(dir);
    book.put({ id: "ak_1", agentSession: "x", session: "main", paneId: "%1", process: P });
    book.put({ id: "ak_1", agentSession: "other", session: "main", paneId: "%1", process: null });
    expect(statSync(dir).mode & 0o777).toBe(0o700);
    expect(statSync(join(dir, "stamps.json")).mode & 0o777).toBe(0o600);
    book.noteProcess("main", "%1", "x", Q);
    book.put({ id: "ak_2", agentSession: "x", session: "main", paneId: "%2", process: P });
    const again = new AskStamps(dir);
    expect(again.get("ak_1")).toEqual({ id: "ak_1", agentSession: "x", session: "main", paneId: "%1", process: Q });
    expect(again.inPane("main", "%1").map((stamp) => stamp.id)).toEqual(["ak_1"]);
    again.processLeft("main", "%1", "y", Q);
    expect(again.get("ak_1")?.process).toBeNull();
    again.keepOnly(new Set(["ak_2"]));
    expect(new AskStamps(dir).all().map((stamp) => stamp.id)).toEqual(["ak_2"]);
  });

  test("a file that does not read starts empty; an entry that does not read is skipped", () => {
    const dir = mkdtempSync(join(tmpdir(), "collie-stamps-"));
    writeFileSync(join(dir, "stamps.json"), "not json");
    expect(new AskStamps(dir).all()).toEqual([]);
    writeFileSync(join(dir, "stamps.json"), JSON.stringify({ v: 1, stamps: [{ id: "ak_1" }, { id: "ak_2", agentSession: "x", session: "s", paneId: "%1", process: null }] }));
    expect(new AskStamps(dir).all().map((stamp) => stamp.id)).toEqual(["ak_2"]);
    expect(readFileSync(join(dir, "stamps.json"), "utf8")).toContain("ak_1");
  });
});

describe("AskProcessLiveness", () => {
  test("unknown until read; alive while fresh; dead for good; an edge counts as a reading", async () => {
    let clock = 0;
    const starts = new Map<number, number | null>([[10, 1]]);
    const live = new AskProcessLiveness({ startTimeOf: (pid) => Promise.resolve(starts.get(pid) ?? null) }, () => clock);
    expect(live.alive(P)).toBeNull();
    await live.settled();
    expect(live.alive(P)).toBe(true);
    clock += ASK_PROCESS_FRESH_MS;
    starts.set(10, 99);
    expect(live.alive(P)).toBeNull();
    await live.settled();
    expect(live.alive(P)).toBe(false);
    live.seen(P);
    expect(live.alive(P)).toBe(false);
    live.seen(Q);
    expect(live.alive(Q)).toBe(true);
  });
});
