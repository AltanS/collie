import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { askStanding, processKey, type AskStandingFacts } from "./ask-ended.ts";
import { AskForegroundBook, parseProcRow, procAskAncestry } from "./ask-foreground.ts";
import { AskProcessLiveness, ASK_PROCESS_FRESH_MS } from "./ask-process.ts";
import { AskStamps, type AskProcess } from "./ask-stamps.ts";
import { HOST } from "../host.ts";
import { ensureOwnerOnlyDir, isOwnerOnly, privateRoot } from "../owner-only.ts";

// The one decider of "Keep, mark ended" (.adr/0180), row by row; the stamp file; the liveness reader.

const P: AskProcess = { pid: 10, startTime: 1 };
const Q: AskProcess = { pid: 20, startTime: 2 };

const NONE = { kind: "none" } as const;
const pids = (...list: number[]) => ({ kind: "pids", pids: list }) as const;
const UNKNOWN = { kind: "unknown" } as const;

function facts(over: Partial<AskStandingFacts> = {}): AskStandingFacts {
  return { stamp: { agentSession: "x", process: P }, present: true, placed: true, pane: { current: "x", process: P, startSource: "startup" }, stampedAlive: true, foreground: NONE, stopped: new Set(), holderDescends: false, ...over };
}

describe("askStanding", () => {
  test("the pane: not listed is gone, unknown is unknown, whatever else holds", () => {
    expect(askStanding(facts({ present: false }))).toBe("gone");
    expect(askStanding(facts({ present: null }))).toBe("unknown");
  });

  test("the stamped conversation named by the pane's edges: live when placed and its process owns the terminal", () => {
    // No foreground read (tmux, zellij): the edges and no proven stop.
    expect(askStanding(facts())).toBe("live");
    expect(askStanding(facts({ placed: false }))).toBe("ended");
    expect(askStanding(facts({ stopped: new Set([processKey(P)]) }))).toBe("ended");
    // A foreground read (Herdr, the core): the edges' process must be in it.
    expect(askStanding(facts({ foreground: pids(P.pid) }))).toBe("live");
    expect(askStanding(facts({ foreground: pids(99) }))).toBe("ended");
    // A reading that is not in (never read, too old, failed) is no fact; a placed-or-stopped fact still decides.
    expect(askStanding(facts({ foreground: UNKNOWN }))).toBe("unknown");
    expect(askStanding(facts({ foreground: UNKNOWN, placed: false }))).toBe("ended");
    expect(askStanding(facts({ foreground: UNKNOWN, stopped: new Set([processKey(P)]) }))).toBe("ended");
    // Resumed in a new process: still the same conversation.
    expect(askStanding(facts({ pane: { current: "x", process: Q, startSource: "resume" }, stampedAlive: false }))).toBe("live");
    expect(askStanding(facts({ pane: { current: "x", process: Q, startSource: "resume" }, stampedAlive: false, foreground: pids(Q.pid) }))).toBe("live");
  });

  test("the same process names another conversation: startup or resume closes; fork, clear, compact or unknown keeps it muted", () => {
    for (const source of ["startup", "resume"]) expect(askStanding(facts({ pane: { current: "y", process: P, startSource: source } }))).toBe("close");
    for (const source of ["fork", "clear", "compact", null]) expect(askStanding(facts({ pane: { current: "y", process: P, startSource: source } }))).toBe("ended");
  });

  test("another process holds the pane's source while the stamped process lives: live only with proof, never closed", () => {
    const other = { current: "y", process: Q, startSource: "startup" };
    // No foreground read: a proven descendant of the stamped process (a nested run) is the proof.
    expect(askStanding(facts({ pane: other, holderDescends: true }))).toBe("live");
    expect(askStanding(facts({ pane: other }))).toBe("ended");
    expect(askStanding(facts({ pane: other, holderDescends: true, stopped: new Set([processKey(P)]) }))).toBe("ended");
    expect(askStanding(facts({ pane: other, holderDescends: true, placed: false }))).toBe("ended");
    // A foreground read: it must name the stamped process; a chain is not enough.
    expect(askStanding(facts({ pane: other, foreground: pids(P.pid, Q.pid) }))).toBe("live");
    expect(askStanding(facts({ pane: other, foreground: pids(Q.pid), holderDescends: true }))).toBe("ended");
    expect(askStanding(facts({ pane: other, foreground: UNKNOWN, holderDescends: true }))).toBe("unknown");
    expect(askStanding(facts({ pane: other, foreground: UNKNOWN }))).toBe("unknown");
    expect(askStanding(facts({ pane: null, foreground: UNKNOWN }))).toBe("unknown");
    expect(askStanding(facts({ pane: other, foreground: UNKNOWN, placed: false }))).toBe("ended");
    // The stamped process dead: a new conversation closes whatever the reading; anything else is ended.
    expect(askStanding(facts({ pane: other, foreground: UNKNOWN, stampedAlive: false }))).toBe("close");
    expect(askStanding(facts({ pane: null, foreground: UNKNOWN, stampedAlive: false }))).toBe("ended");
    // No holder at all: nothing to prove on tmux; the foreground read still can.
    expect(askStanding(facts({ pane: null }))).toBe("ended");
    expect(askStanding(facts({ pane: null, holderDescends: true }))).toBe("ended");
    expect(askStanding(facts({ pane: null, foreground: pids(P.pid) }))).toBe("live");
    expect(askStanding(facts({ pane: null, foreground: pids(77) }))).toBe("ended");
  });

  test("a hosted session (its edges placed through the viewer in front, surface/relay.ts) is never answerable: its process is not the foreground", () => {
    // The viewer V is the pane's foreground; the hosted writer P stamped the ask and holds the pane's hook source.
    const V = 30;
    const hosted = { current: "x", process: P, startSource: "startup" };
    expect(askStanding(facts({ pane: hosted, foreground: pids(V) }))).toBe("ended");
    // A second hosted session of the same viewer holds the source now: still not live, and never closed.
    expect(askStanding(facts({ pane: { current: "y", process: Q, startSource: "startup" }, foreground: pids(V) }))).toBe("ended");
    // A contested pane has no source: the stamped process alone decides, and it is not in front either.
    expect(askStanding(facts({ pane: null, foreground: pids(V) }))).toBe("ended");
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
    const state = mkdtempSync(join(tmpdir(), "collie-stamps-"));
    // Windows: the bridge gives the state dir an owner-only access list at start (M43 spec 04), and the
    // asks folder inherits it. NTFS has no 0600 or 0700, so the check reads that list instead.
    if (HOST.platform === "win32") ensureOwnerOnlyDir(state, HOST, { root: privateRoot("state"), repair: true });
    const dir = join(state, "asks");
    const book = new AskStamps(dir);
    book.put({ id: "ak_1", agentSession: "x", session: "main", paneId: "%1", process: P });
    book.put({ id: "ak_1", agentSession: "other", session: "main", paneId: "%1", process: null });
    for (const [path, mode] of [[dir, 0o700], [join(dir, "stamps.json"), 0o600]] as const) {
      if (HOST.platform !== "win32") expect(statSync(path).mode & 0o777).toBe(mode);
      else expect(isOwnerOnly(path, HOST)).toEqual({ state: "private" });
    }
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

describe("the process table (Linux /proc)", () => {
  /** A fake /proc: pid to [state, ppid, start]. */
  type ProcTable = Record<number, [string, number, number]>;
  function table(rows: ProcTable) {
    return (path: string): string | null => {
      const pid = Number(/^\/proc\/(\d+)\/stat$/u.exec(path)?.[1]);
      const row = rows[pid];
      if (row === undefined) return null;
      const tail = Array.from({ length: 17 }, () => "0").join(" ");
      return `${String(pid)} (my (odd) name) ${row[0]} ${String(row[1])} ${tail} ${String(row[2])} 0 0`;
    };
  }

  test("reads state, parent and start time after the last bracket", () => {
    expect(parseProcRow(table({ 5: ["S", 4, 1234] })("/proc/5/stat") ?? "")).toEqual({ state: "S", ppid: 4, start: 1234 });
    expect(parseProcRow("garbage")).toBeNull();
  });

  test("a stopped process, by its start time", () => {
    const procs = procAskAncestry(table({ 10: ["T", 1, 1] }), "linux");
    expect(procs.stopped({ pid: 10, startTime: 1 })).toBe(true);
    expect(procs.stopped({ pid: 10, startTime: 2 })).toBe(false);
    expect(procAskAncestry(table({ 10: ["S", 1, 1] }), "linux").stopped({ pid: 10, startTime: 1 })).toBe(false);
  });

  test("a chain reaches the ancestor through a shell; a reused pid, a gap or the step limit is no proof", () => {
    // claude (10) -> bash (11) -> claude -p (12)
    const rows: ProcTable = { 10: ["S", 1, 100], 11: ["S", 10, 200], 12: ["S", 11, 300] };
    expect(procAskAncestry(table(rows), "linux").descends({ pid: 12, startTime: 300 }, { pid: 10, startTime: 100 })).toBe(true);
    expect(procAskAncestry(table(rows), "linux").descends({ pid: 12, startTime: 300 }, { pid: 10, startTime: 999 })).toBe(false);
    expect(procAskAncestry(table(rows), "linux").descends({ pid: 10, startTime: 100 }, { pid: 12, startTime: 300 })).toBe(false);
    // The shell's pid now belongs to a younger process: the chain is broken.
    expect(procAskAncestry(table({ ...rows, 11: ["S", 10, 400] }), "linux").descends({ pid: 12, startTime: 300 }, { pid: 10, startTime: 100 })).toBe(false);
    expect(procAskAncestry(table({ 10: ["S", 1, 100], 12: ["S", 11, 300] }), "linux").descends({ pid: 12, startTime: 300 }, { pid: 10, startTime: 100 })).toBe(false);
    const long: ProcTable = { 1000: ["S", 1, 0] };
    for (let i = 1; i <= 40; i += 1) long[1000 + i] = ["S", 1000 + i - 1, i];
    expect(procAskAncestry(table(long), "linux").descends({ pid: 1040, startTime: 40 }, { pid: 1000, startTime: 0 })).toBe(false);
  });

  test("off Linux nothing is proven", () => {
    const procs = procAskAncestry(table({ 10: ["T", 1, 100], 12: ["S", 10, 300] }), "darwin");
    expect(procs.stopped({ pid: 10, startTime: 100 })).toBe(false);
    expect(procs.descends({ pid: 12, startTime: 300 }, { pid: 10, startTime: 100 })).toBe(false);
  });
});

describe("AskForegroundBook", () => {
  test("none with no read; unknown until read, then the pids while fresh; a failed or empty read is unknown; unsupported is none", async () => {
    let clock = 0;
    const book = new AskForegroundBook(() => clock);
    expect(book.fact("main", "%1", 30_000)).toEqual({ kind: "none" });
    let answer: Parameters<typeof book.setRead>[1] = async () => ({ ok: true, value: [{ argv: ["claude"], pid: 10 }] });
    book.setRead("main", (pane) => answer!(pane));
    expect(book.fact("main", "%1", 30_000)).toEqual({ kind: "unknown" });
    await book.refresh("main", "%1");
    expect(book.fact("main", "%1", 3_000)).toEqual({ kind: "pids", pids: [10] });
    clock += 5_000;
    expect(book.fact("main", "%1", 3_000)).toEqual({ kind: "unknown" });
    answer = async () => ({ ok: true, value: [{ argv: ["sh"] }] });
    await book.refresh("main", "%1");
    expect(book.fact("main", "%1", 3_000)).toEqual({ kind: "unknown" });
    answer = async () => ({ ok: false, reason: "unsupported", capability: "paneGrid", detail: "no" });
    await book.refresh("main", "%1");
    expect(book.fact("main", "%1", 3_000)).toEqual({ kind: "none" });
    answer = async () => Promise.reject(new Error("socket"));
    await book.refresh("main", "%1");
    expect(book.fact("main", "%1", 3_000)).toEqual({ kind: "unknown" });
  });
});
