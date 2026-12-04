// A viewer in front, in the router (surface/edges.ts header, surface/relay.ts): what a relayed edge may do
// to its pane. It is placed only through a session host that names the foreground viewer; it is always told
// as another process; its end edge ends only its own source; two live relayed writers on one pane make it
// contested, where their edges only ask for a fresh read; and without a table, on a host with no reading,
// or for a profile with no viewer shape, every edge is handled as before.

import { describe, expect, test } from "bun:test";

import type { BeaconMatcher } from "../beacon/decorate.ts";
import type { BeaconLiveness } from "../beacon/reader.ts";
import { EDGE_SCHEMA_VERSION, type EdgeRecord } from "../beacon/types.ts";
import { procProcessTable, type EdgeSpool } from "../beacon-io.ts";
import { muxOk } from "../mux/types.ts";
import { deliverEdge, EDGE_TAG, EdgeRouter, HOOK_LIVENESS_MS, placeEdge, type DropReason, type EdgeRouterDeps, type EdgeSinks, type EdgeTarget, type PlacedEdge, type SavedSource, type SourceStore } from "./edges.ts";
import type { ProcessRow, ProcessTable } from "./relay.ts";

/** The harness whose profile declares the viewer shape. Test files may name it. */
const HARNESS = "claude";
const VIEWER = 5;
const HOST = 6;
const PTY = 7;
const PTY2 = 8;
const PID = 4242;
const PID2 = 4343;
const START = 777;
const SOCKET = "/run/mux.sock";
const T0 = 1_000_000;

function record(over: Partial<EdgeRecord> = {}): EdgeRecord {
  return { schemaVersion: EDGE_SCHEMA_VERSION, harness: HARNESS, event: "Stop", detail: null, pid: PID, pidStartTime: START, markers: [{ namespace: "mux", scope: SOCKET, pane: "w1:p1" }], at: T0, promptHash: null, ...over };
}

/** The field shape with two hosted sessions under one session host: the viewer, its host, a pty host per session, the two writers. */
const ROWS = {
  [VIEWER]: { ppid: 2, start: 100, argv0: "claude", argv: ["claude"] },
  [HOST]: { ppid: VIEWER, start: 200, argv0: "/opt/agent/bin/claude", argv: ["/opt/agent/bin/claude", "daemon", "run", "--spawned-by", String(VIEWER)] },
  [PTY]: { ppid: HOST, start: 300, argv0: "/opt/agent/lib/claude", argv: ["/opt/agent/lib/claude"] },
  [PTY2]: { ppid: HOST, start: 300, argv0: "/opt/agent/lib/claude", argv: ["/opt/agent/lib/claude"] },
  [PID]: { ppid: PTY, start: START, argv0: "/opt/agent/versions/9.9.9", argv: ["/opt/agent/versions/9.9.9"] },
  [PID2]: { ppid: PTY2, start: START, argv0: "/opt/agent/versions/9.9.9", argv: ["/opt/agent/versions/9.9.9"] },
} satisfies Record<number, ProcessRow>;

function table(rows: Record<number, ProcessRow> = ROWS): ProcessTable & { reads: number[] } {
  const reads: number[] = [];
  return {
    reads,
    row: (pid) => {
      reads.push(pid);
      return Promise.resolve(rows[pid] ?? null);
    },
  };
}

const matcher: BeaconMatcher = {
  namespace: "mux",
  scope: () => Promise.resolve(SOCKET),
  matches: (pane, m, s) => m.scope === s && m.pane === pane.paneId,
  notesWithoutHooks: { agentDetection: "-", agentSessionRef: "-" },
};

/** The processes that run; a test may stop one. */
function living(...pids: number[]): BeaconLiveness & { stop: (pid: number) => void } {
  const running = new Set(pids);
  return { startTimeOf: (pid) => Promise.resolve(running.has(pid) ? (pid === VIEWER ? 100 : START) : null), stop: (pid) => void running.delete(pid) };
}

function target(got: { paneId: string; edge: PlacedEdge }[] = []): EdgeTarget {
  return {
    session: "main",
    matcher,
    paneIds: () => ["w1:p1"],
    foreground: () => Promise.resolve(muxOk([{ argv: ["claude"], pid: VIEWER }])),
    deliver: (paneId, edge) => void got.push({ paneId, edge }),
  };
}

class FakeSpool implements EdgeSpool {
  files: string[] = [];
  take(): Promise<readonly string[]> {
    const taken = this.files;
    this.files = [];
    return Promise.resolve(taken);
  }
}

function router(over: { liveness?: BeaconLiveness; table?: ProcessTable | null; store?: SourceStore } = {}) {
  const spool = new FakeSpool();
  const got: { paneId: string; edge: PlacedEdge }[] = [];
  const lines: string[] = [];
  const drops: DropReason[] = [];
  const foreign: string[] = [];
  let clock = T0;
  const deps: EdgeRouterDeps = {
    spool,
    liveness: over.liveness ?? living(VIEWER, PID, PID2),
    targets: () => [target(got)],
    onDrop: (_record, reason) => void drops.push(reason),
    onForeign: (_pane, pid, ended) => void foreign.push(`${String(pid)}${ended ? " end" : ""}`),
    log: (line) => void lines.push(line),
    now: () => clock,
  };
  const stored = over.store === undefined ? deps : { ...deps, store: over.store };
  const withTable = over.table === null ? stored : { ...stored, table: over.table ?? table() };
  const r = new EdgeRouter(withTable);
  const send = async (...records: EdgeRecord[]) => {
    for (const one of records) spool.files.push(JSON.stringify({ ...one, at: clock }));
    await r.tick();
  };
  return { r, got, lines, drops, foreign, send, kinds: () => got.map((g) => g.edge.kind), advance: (ms: number) => (clock += ms) };
}

describe("a relayed edge and a running install", () => {
  test("no table, a host with no reading, a profile with no viewer shape: dropped as before, and nothing is read", async () => {
    const bare = router({ table: null });
    await bare.send(record({ event: "UserPromptSubmit" }));
    expect(bare.drops).toEqual(["not-foreground"]);
    expect(bare.r.hooksOf("main", "w1:p1")).toBe("none");

    // Windows: the real table reads nothing there.
    const windows = router({ table: procProcessTable({ platform: "win32" }) });
    await windows.send(record({ event: "UserPromptSubmit" }));
    expect(windows.drops).toEqual(["not-foreground"]);

    // A harness whose profile declares no viewer shape: the walk never starts.
    const read = table();
    const other = router({ table: read });
    await other.send(record({ harness: "codex", event: "UserPromptSubmit" }));
    expect(other.drops).toEqual(["not-foreground"]);
    expect(read.reads).toEqual([]);
  });

  test("an edge from the foreground reads nothing from the table and is placed as before", async () => {
    const read = table();
    const placed = await placeEdge(record({ pid: VIEWER, pidStartTime: 100 }), [target()], living(VIEWER), read);
    expect(placed.kind === "placed" && placed.relayedBy).toBeUndefined();
    expect(read.reads).toEqual([]);
  });
});

describe("what a relayed edge may do to its pane", () => {
  test("it is placed, the pane's hooks read live, and every one of its edges is told as another process", async () => {
    const { r, send, kinds, foreign, lines } = router();
    await send(record({ event: "SessionStart", source: "startup", session: "s1" }), record({ event: "UserPromptSubmit", session: "s1" }), record({ event: "Stop", session: "s1" }));
    expect(kinds()).toEqual(["start", "prompt", "stop"]);
    expect(r.hooksOf("main", "w1:p1")).toBe("live");
    expect(r.agentSessionOf("main", "w1:p1")?.current).toBe("s1");
    expect(foreign).toEqual([String(PID), String(PID), String(PID)]);
    expect(lines.filter((line) => line.includes(EDGE_TAG) && !line.includes(".dropped")).every((line) => line.includes(`via=${String(VIEWER)}`))).toBe(true);
  });

  test("it never types and never answers: its delivery reaches only the fold, the prompt receipt check and the hold book", () => {
    const calls: string[] = [];
    const sinks: EdgeSinks = {
      fold: (_pane, kind) => (calls.push(`fold:${kind}`), true),
      promptEdge: () => void calls.push("promptEdge"),
      hold: (_pane, kind) => void calls.push(`hold:${kind}`),
    };
    for (const kind of ["prompt", "dialog", "stop", "end"] as const) deliverEdge(sinks, "w1:p1", { kind, record: record({ promptHash: "a".repeat(64) }), at: T0 });
    expect(calls).toEqual(["fold:prompt", "promptEdge", "hold:prompt", "fold:dialog", "hold:dialog", "fold:stop", "hold:stop", "fold:end", "hold:end"]);
    // The sinks are the whole of what a placed edge reaches: none of them writes to a pane.
    expect(Object.keys(sinks).toSorted()).toEqual(["fold", "hold", "promptEdge"]);
  });

  test("its end edge ends only its own source: a source of another process stays, and the end only asks for a read", async () => {
    // The viewer itself wrote the pane's source from the foreground.
    const { r, send, kinds, foreign } = router();
    await send(record({ pid: VIEWER, pidStartTime: 100, event: "UserPromptSubmit", session: "own" }));
    expect(r.agentSessionOf("main", "w1:p1")?.current).toBe("own");
    await send(record({ event: "SessionEnd", session: "hosted" }));
    expect(r.hooksOf("main", "w1:p1")).toBe("live");
    expect(r.agentSessionOf("main", "w1:p1")?.current).toBe("own");
    expect(r.agentProcesses().map((p) => p.pid)).toEqual([VIEWER]);
    expect(kinds()).toEqual(["prompt", "reread"]);
    expect(foreign).toEqual([`${String(PID)} end`]);
    // Its own source it does end.
    const own = router();
    await own.send(record({ event: "UserPromptSubmit" }), record({ event: "SessionEnd" }));
    expect(own.r.hooksOf("main", "w1:p1")).toBe("none");
    expect(own.kinds()).toEqual(["prompt", "end"]);
  });
});

describe("two hosted sessions under one viewer", () => {
  test("while both live, neither holds the pane's source and their edges only ask for a read; when one ends, the other holds again", async () => {
    const { r, send, kinds, lines } = router();
    await send(record({ event: "UserPromptSubmit", session: "a", promptHash: "a".repeat(64) }));
    expect(r.agentSessionOf("main", "w1:p1")?.current).toBe("a");
    // The second session's first edge contests the pane: the first one's source goes.
    await send(record({ pid: PID2, event: "UserPromptSubmit", session: "b", promptHash: "b".repeat(64) }));
    expect(r.hooksOf("main", "w1:p1")).toBe("none");
    expect(r.agentSessionOf("main", "w1:p1")).toBeUndefined();
    await send(record({ event: "Stop", session: "a" }), record({ pid: PID2, event: "Notification", detail: "permission_prompt", session: "b" }));
    expect(r.hooksOf("main", "w1:p1")).toBe("none");
    expect(r.agentProcesses()).toEqual([]);
    expect(kinds()).toEqual(["prompt", "reread", "reread", "reread"]);
    expect(lines.filter((line) => line.includes("as=reread"))).toHaveLength(3);
    // The second one ends: the first holds the pane again with its next edge.
    await send(record({ pid: PID2, event: "SessionEnd", session: "b" }));
    expect(kinds().at(-1)).toBe("reread");
    await send(record({ event: "UserPromptSubmit", session: "a" }));
    expect(kinds().at(-1)).toBe("prompt");
    expect(r.agentSessionOf("main", "w1:p1")?.current).toBe("a");
  });

  test("a writer that dies with no end edge leaves the pane at the next liveness check", async () => {
    const liveness = living(VIEWER, PID, PID2);
    const { r, send, kinds, advance } = router({ liveness });
    await send(record({ event: "UserPromptSubmit", session: "a" }), record({ pid: PID2, event: "UserPromptSubmit", session: "b" }));
    expect(r.hooksOf("main", "w1:p1")).toBe("none");
    liveness.stop(PID2);
    advance(HOOK_LIVENESS_MS);
    await r.tick();
    await send(record({ event: "Stop", session: "a" }));
    expect(kinds()).toEqual(["prompt", "reread", "stop"]);
    expect(r.hooksOf("main", "w1:p1")).toBe("live");
  });

  test("a saved relayed source is placed again after a restart and still claims its pane; with no table it is dropped", async () => {
    const saved: SavedSource = { session: "main", paneId: "w1:p1", record: record({ event: "UserPromptSubmit", session: "a" }) };
    const store: SourceStore = { load: () => [saved], save: () => undefined };
    const restarted = router({ store });
    await restarted.r.tick();
    expect(restarted.r.hooksOf("main", "w1:p1")).toBe("live");
    await restarted.send(record({ pid: PID2, event: "UserPromptSubmit", session: "b" }));
    expect(restarted.r.hooksOf("main", "w1:p1")).toBe("none");

    const bare = router({ store, table: null });
    await bare.r.tick();
    expect(bare.r.hooksOf("main", "w1:p1")).toBe("none");
  });
});
