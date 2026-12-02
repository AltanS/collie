// A viewer in front (surface/relay.ts): an edge whose writer runs under the pane's foreground through its own
// harness binary alone is the pane's; a shell, an interpreter or another program in the chain keeps it out.

import { describe, expect, test } from "bun:test";

import { EDGE_SCHEMA_VERSION, type EdgeRecord } from "../beacon/types.ts";
import { harnessBinaryOf, parseProcRelayRow, parsePsRow, programNameOf, relayedBy, RELAY_HOPS_MAX, type ProcessRow, type ProcessTable } from "./relay.ts";

/** The harness of the field case. Test files may name it. */
const HARNESS = "claude";
const BINARY = "claude";

/** A process table's rows by pid, as a test writes them. */
type ProcessRows = Record<number, ProcessRow>;

function record(over: Partial<EdgeRecord> = {}): EdgeRecord {
  return { schemaVersion: EDGE_SCHEMA_VERSION, harness: HARNESS, event: "UserPromptSubmit", detail: null, pid: 400, pidStartTime: 40, markers: [], at: 1_000_000, promptHash: null, ...over };
}

function table(rows: ProcessRows): ProcessTable & { reads: number[] } {
  const reads: number[] = [];
  return {
    reads,
    row: (pid) => {
      reads.push(pid);
      return Promise.resolve(rows[pid] ?? null);
    },
  };
}

// The field case, 2026-12-02 (Claude Code 2.1.334, macOS, Herdr core): the pane's shell (100) runs the
// viewer (200); under it the session host (300, `daemon run --spawned-by 200`), the pseudo-terminal host
// (350, `--bg-pty-host`) and the session's own binary (400, `versions/2.1.334`), which writes the hooks.
const FIELD = {
  100: { ppid: 50, start: 10, argv0: "/bin/zsh" },
  200: { ppid: 100, start: 20, argv0: "claude" },
  300: { ppid: 200, start: 30, argv0: "/Users/someone/.local/bin/claude" },
  350: { ppid: 300, start: 31, argv0: "/Users/someone/.local/share/claude/ClaudeCode.app/Contents/MacOS/claude" },
  400: { ppid: 350, start: 40, argv0: "/Users/someone/.local/share/claude/versions/2.1.334" },
} satisfies ProcessRows;

describe("a viewer in front", () => {
  test("the field case: the writer runs under the foreground viewer through its own binary alone", async () => {
    expect(await relayedBy(record(), [200], table(FIELD), BINARY)).toBe(200);
  });

  test("a nested run from the agent's own shell stays out: the shell sits in the chain", async () => {
    const rows = { ...FIELD, 300: { ppid: 200, start: 30, argv0: "/bin/zsh" }, 350: { ppid: 300, start: 31, argv0: "claude" } };
    expect(await relayedBy(record(), [200], table(rows), BINARY)).toBeNull();
  });

  test("an interpreter or another program in the chain stays out", async () => {
    expect(await relayedBy(record(), [200], table({ ...FIELD, 350: { ppid: 300, start: 31, argv0: "node" } }), BINARY)).toBeNull();
    expect(await relayedBy(record(), [200], table({ ...FIELD, 300: { ppid: 200, start: 30, argv0: "/usr/bin/script" } }), BINARY)).toBeNull();
  });

  test("a foreground that is not the harness binary proves nothing: a host left under a shell", async () => {
    // The viewer exited and the shell is the foreground again, while the host it started still runs.
    const rows = { ...FIELD, 300: { ppid: 100, start: 30, argv0: "claude" } };
    expect(await relayedBy(record(), [100], table(rows), BINARY)).toBeNull();
  });

  test("a chain that never meets the foreground proves nothing", async () => {
    expect(await relayedBy(record(), [999], table(FIELD), BINARY)).toBeNull();
    expect(await relayedBy(record(), [], table(FIELD), BINARY)).toBeNull();
  });

  test("a reused pid breaks the chain: a parent younger than its child", async () => {
    expect(await relayedBy(record(), [200], table({ ...FIELD, 300: { ppid: 200, start: 45, argv0: "claude" } }), BINARY)).toBeNull();
  });

  test("the writer must be the process that wrote the edge, by its start time", async () => {
    expect(await relayedBy(record({ pidStartTime: 41 }), [200], table(FIELD), BINARY)).toBeNull();
  });

  test("a process that cannot be read, pid 1 and no binary prove nothing", async () => {
    const { 350: _gone, ...rows } = FIELD;
    expect(await relayedBy(record(), [200], table(rows), BINARY)).toBeNull();
    expect(await relayedBy(record(), [200], table({ ...FIELD, 350: { ppid: 1, start: 31, argv0: "claude" } }), BINARY)).toBeNull();
    expect(await relayedBy(record(), [200], table(FIELD), null)).toBeNull();
    const throwing: ProcessTable = { row: () => Promise.reject(new Error("no table")) };
    expect(await relayedBy(record(), [200], throwing, BINARY)).toBeNull();
  });

  test("climbs at most RELAY_HOPS_MAX parents", async () => {
    // A straight line of the harness binary: 1000, then each pid the child of the one before it.
    const line = Array.from({ length: RELAY_HOPS_MAX + 2 }, (_v, hop): [number, ProcessRow] => [1000 + hop, { ppid: hop === 0 ? 50 : 999 + hop, start: 1 + hop, argv0: "claude" }]);
    const rows = Object.fromEntries(line) satisfies ProcessRows;
    const deepest = 1000 + RELAY_HOPS_MAX + 1;
    const edge = record({ pid: deepest, pidStartTime: 1 + RELAY_HOPS_MAX + 1 });
    expect(await relayedBy(edge, [1000], table(rows), BINARY)).toBeNull();
    expect(await relayedBy(edge, [1001], table(rows), BINARY)).toBe(1001);
  });

  test("the binary comes from the edge's own profile", () => {
    expect(harnessBinaryOf(record())).toBe(BINARY);
    expect(harnessBinaryOf(record({ harness: "no-profile-here" }))).toBeNull();
    expect(programNameOf("C:\\Tools\\Claude.EXE")).toBe("claude");
  });
});

describe("reading a process row", () => {
  test("macOS: one ps line, the start as the pid probe reads it, a name with spaces kept whole", () => {
    expect(parsePsRow("  300 Wed Dec  2 00:43:10 2026     /Users/someone/Library/Application Support/x/claude\n")).toEqual({
      ppid: 300,
      start: Date.UTC(2026, 11, 2, 0, 43, 10) / 1000,
      argv0: "/Users/someone/Library/Application Support/x/claude",
    });
    expect(parsePsRow("")).toBeNull();
    expect(parsePsRow("  300 yesterday claude")).toBeNull();
  });

  test("Linux: parent and start after the last `)`, argv[0] from the command line", () => {
    const stat = "400 (2.1.334 (x)) S 350 400 400 0 -1 4194560 0 0 0 0 0 0 0 0 20 0 1 0 9876 0 0";
    expect(parseProcRelayRow(stat, "/home/someone/.local/bin/claude\0--resume\0abc\0")).toEqual({ ppid: 350, start: 9876, argv0: "/home/someone/.local/bin/claude" });
    expect(parseProcRelayRow(stat, "")).toBeNull();
    expect(parseProcRelayRow("garbage", "claude\0")).toBeNull();
  });
});
