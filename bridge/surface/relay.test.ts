// A viewer in front (surface/relay.ts): an edge whose writer runs under a session host that names the pane's
// foreground viewer through the profile's flag is the pane's; a name chain alone, a shell, an interpreter, a
// host that names another pid, or a viewer that does not check out keeps it out.

import { describe, expect, test } from "bun:test";

import { EDGE_SCHEMA_VERSION, type EdgeRecord } from "../beacon/types.ts";
import { hostNamesViewer, parseProcRelayRow, parsePsRow, programNameOf, relayedBy, RELAY_HOPS_MAX, viewerHostingOf, type ProcessRow, type ProcessTable, type ViewerHosting } from "./relay.ts";

/** The harness whose profile declares the shape. Test files may name it. */
const HARNESS = "claude";
const HOSTING: ViewerHosting = { binary: "claude", hostFlag: "--spawned-by" };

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

const HOST_BIN = "/opt/agent/bin/claude";
const PTY_BIN = "/opt/agent/lib/claude";
const SESSION_BIN = "/opt/agent/versions/9.9.9";

// The field shape: the pane's shell (100) runs the viewer (200); under it the session host (300, which names
// the viewer after the flag), a pseudo-terminal host (350) and the session's own binary (400), which writes
// the hooks under a versioned file name.
const FIELD = {
  100: { ppid: 50, start: 10, argv0: "/bin/zsh", argv: ["/bin/zsh"] },
  200: { ppid: 100, start: 20, argv0: "claude", argv: ["claude"] },
  300: { ppid: 200, start: 30, argv0: HOST_BIN, argv: [HOST_BIN, "daemon", "run", "--spawned-by", "200"] },
  350: { ppid: 300, start: 31, argv0: PTY_BIN, argv: [PTY_BIN, "--pty-host"] },
  400: { ppid: 350, start: 40, argv0: SESSION_BIN, argv: [SESSION_BIN] },
} satisfies ProcessRows;

describe("a viewer in front", () => {
  test("the field shape: the session host names the foreground viewer; four reads", async () => {
    const rows = table(FIELD);
    expect(await relayedBy(record(), [200], rows, HOSTING)).toBe(200);
    // The writer, the pty host, the session host, then the viewer it names.
    expect(rows.reads).toEqual([400, 350, 300, 200]);
  });

  test("a name chain alone never places: a direct child of the viewer with no session host is dropped", async () => {
    const rows = {
      200: { ppid: 100, start: 20, argv0: "claude", argv: ["claude"] },
      400: { ppid: 200, start: 40, argv0: SESSION_BIN, argv: [SESSION_BIN] },
    } satisfies ProcessRows;
    const read = table(rows);
    expect(await relayedBy(record(), [200], read, HOSTING)).toBeNull();
    expect(read.reads).toEqual([400, 200]);
    // Nor a chain of the binary that reaches the viewer with no host flag anywhere.
    const { 300: _host, ...rest } = FIELD;
    expect(await relayedBy(record(), [200], table({ ...rest, 350: { ...FIELD[350], ppid: 200 } }), HOSTING)).toBeNull();
    expect(await relayedBy(record(), [200], table({ ...FIELD, 300: { ...FIELD[300], argv: [HOST_BIN, "daemon", "run"] } }), HOSTING)).toBeNull();
  });

  test("a nested run from the agent's own shell stays out, after one hop of reads", async () => {
    const rows = { ...FIELD, 380: { ppid: 200, start: 35, argv0: "/bin/bash", argv: ["/bin/bash"] }, 400: { ...FIELD[400], ppid: 380 } };
    const read = table(rows);
    expect(await relayedBy(record(), [200], read, HOSTING)).toBeNull();
    expect(read.reads).toEqual([400, 380]);
  });

  test("an interpreter or another program in the chain stays out", async () => {
    expect(await relayedBy(record(), [200], table({ ...FIELD, 350: { ...FIELD[350], argv0: "node" } }), HOSTING)).toBeNull();
    expect(await relayedBy(record(), [200], table({ ...FIELD, 300: { ...FIELD[300], argv0: "/usr/bin/script" } }), HOSTING)).toBeNull();
  });

  test("the session host must name a pid in the foreground, through the profile's own flag", async () => {
    // It names another pid.
    expect(await relayedBy(record(), [200], table({ ...FIELD, 300: { ...FIELD[300], argv: [HOST_BIN, "daemon", "run", "--spawned-by", "999"] } }), HOSTING)).toBeNull();
    // The foreground is another pane's viewer.
    expect(await relayedBy(record(), [500], table({ ...FIELD, 500: FIELD[200] }), HOSTING)).toBeNull();
    // Another flag than the profile's names the viewer.
    expect(await relayedBy(record(), [200], table(FIELD), { ...HOSTING, hostFlag: "--parent" })).toBeNull();
  });

  test("the named viewer is checked, not only named: each failure is a drop", async () => {
    // Its row cannot be read.
    const { 200: _viewer, ...noViewer } = FIELD;
    expect(await relayedBy(record(), [200], table(noViewer), HOSTING)).toBeNull();
    // It runs another program.
    expect(await relayedBy(record(), [200], table({ ...FIELD, 200: { ...FIELD[200], argv0: "/bin/zsh" } }), HOSTING)).toBeNull();
    // It is younger than the session host: the pid was reused after the host started.
    expect(await relayedBy(record(), [200], table({ ...FIELD, 200: { ...FIELD[200], start: 31 } }), HOSTING)).toBeNull();
    // Started in the same tick as the host is no younger.
    expect(await relayedBy(record(), [200], table({ ...FIELD, 200: { ...FIELD[200], start: 30 } }), HOSTING)).toBe(200);
    // It is one of the walk's own processes: a host that names itself or its own child.
    expect(await relayedBy(record(), [300], table({ ...FIELD, 300: { ...FIELD[300], argv: [HOST_BIN, "--spawned-by", "300"] } }), HOSTING)).toBeNull();
    expect(await relayedBy(record(), [350], table({ ...FIELD, 300: { ...FIELD[300], argv: [HOST_BIN, "--spawned-by", "350"] } }), HOSTING)).toBeNull();
  });

  test("a host flag that stands twice, last, or before anything but digits names nobody", () => {
    expect(hostNamesViewer([HOST_BIN, "daemon", "run", "--spawned-by", "200"], "--spawned-by")).toBe(200);
    expect(hostNamesViewer([HOST_BIN, "--spawned-by", "200", "--spawned-by", "300"], "--spawned-by")).toBeNull();
    expect(hostNamesViewer([HOST_BIN, "--spawned-by"], "--spawned-by")).toBeNull();
    expect(hostNamesViewer([HOST_BIN, "--spawned-by", "x"], "--spawned-by")).toBeNull();
    expect(hostNamesViewer([HOST_BIN, "--spawned-by", "0"], "--spawned-by")).toBeNull();
    expect(hostNamesViewer([HOST_BIN, "--spawned-by=200"], "--spawned-by")).toBeNull();
    expect(hostNamesViewer([HOST_BIN], "--spawned-by")).toBeNull();
    expect(hostNamesViewer(undefined, "--spawned-by")).toBeNull();
  });

  test("a reused pid breaks the chain: a parent younger than its child", async () => {
    expect(await relayedBy(record(), [200], table({ ...FIELD, 300: { ...FIELD[300], start: 45 } }), HOSTING)).toBeNull();
    expect(await relayedBy(record(), [200], table({ ...FIELD, 350: { ...FIELD[350], start: 41 } }), HOSTING)).toBeNull();
  });

  test("the writer must be the process that wrote the edge, by its start time", async () => {
    expect(await relayedBy(record({ pidStartTime: 41 }), [200], table(FIELD), HOSTING)).toBeNull();
  });

  test("a process that cannot be read, pid 1, a throwing table and no shape prove nothing", async () => {
    const { 350: _gone, ...rows } = FIELD;
    expect(await relayedBy(record(), [200], table(rows), HOSTING)).toBeNull();
    expect(await relayedBy(record(), [200], table({ ...FIELD, 350: { ...FIELD[350], ppid: 1 } }), HOSTING)).toBeNull();
    const none = table(FIELD);
    expect(await relayedBy(record(), [200], none, null)).toBeNull();
    expect(await relayedBy(record(), [], none, HOSTING)).toBeNull();
    expect(none.reads).toEqual([]);
    const throwing: ProcessTable = { row: () => Promise.reject(new Error("no table")) };
    expect(await relayedBy(record(), [200], throwing, HOSTING)).toBeNull();
    // A host with no reading (Windows): every row is null.
    expect(await relayedBy(record(), [200], { row: () => Promise.resolve(null) }, HOSTING)).toBeNull();
  });

  test("climbs at most RELAY_HOPS_MAX parents", async () => {
    // A straight line of the binary: 1000 is the host that names the viewer 900, then each pid the child of the one before.
    const line = Array.from({ length: RELAY_HOPS_MAX + 2 }, (_v, hop): [number, ProcessRow] => [1000 + hop, { ppid: hop === 0 ? 900 : 999 + hop, start: 1 + hop, argv0: "claude", argv: hop === 0 ? ["claude", "--spawned-by", "900"] : ["claude"] }]);
    const rows = { ...Object.fromEntries(line), 900: { ppid: 50, start: 0, argv0: "claude", argv: ["claude"] } } satisfies ProcessRows;
    const deepest = 1000 + RELAY_HOPS_MAX + 1;
    expect(await relayedBy(record({ pid: deepest, pidStartTime: 1 + RELAY_HOPS_MAX + 1 }), [900], table(rows), HOSTING)).toBeNull();
    expect(await relayedBy(record({ pid: deepest - 1, pidStartTime: RELAY_HOPS_MAX + 1 }), [900], table(rows), HOSTING)).toBe(900);
  });

  test("the shape comes from the edge's own profile; a profile with none, or no profile, has none", () => {
    expect(viewerHostingOf(record())).toEqual(HOSTING);
    expect(viewerHostingOf(record({ harness: "no-profile-here" }))).toBeNull();
    expect(viewerHostingOf(record({ harness: "codex" }))).toBeNull();
    expect(programNameOf("C:\\Tools\\Claude.EXE")).toBe("claude");
  });

  test("two panes, two viewers, one shared daemon: each session host names its own viewer", async () => {
    const viewer = (start: number): ProcessRow => ({ ppid: 100, start, argv0: "claude", argv: ["claude"] });
    const host = (start: number, ppid: number, spawnedBy: number): ProcessRow => ({ ppid, start, argv0: HOST_BIN, argv: [HOST_BIN, "daemon", "run", "--spawned-by", String(spawnedBy)] });
    const pty = (start: number, ppid: number): ProcessRow => ({ ppid, start, argv0: PTY_BIN, argv: [PTY_BIN, "--pty-host"] });
    const writer = (ppid: number, start: number): ProcessRow => ({ ppid, start, argv0: SESSION_BIN, argv: [SESSION_BIN] });
    const rows = {
      100: { ppid: 50, start: 10, argv0: "/bin/zsh" },
      200: viewer(20),
      500: viewer(50),
      250: { ppid: 100, start: 25, argv0: "claude", argv: ["claude"] }, // the shared daemon
      300: host(60, 250, 200),
      350: pty(61, 300),
      400: writer(350, 62),
      600: host(60, 250, 500),
      650: pty(61, 600),
      700: writer(650, 70),
    } satisfies ProcessRows;
    expect(await relayedBy(record({ pid: 400, pidStartTime: 62 }), [200], table(rows), HOSTING)).toBe(200);
    expect(await relayedBy(record({ pid: 700, pidStartTime: 70 }), [500], table(rows), HOSTING)).toBe(500);
    expect(await relayedBy(record({ pid: 400, pidStartTime: 62 }), [500], table(rows), HOSTING)).toBeNull();
  });
});

describe("reading a process row", () => {
  test("macOS: one ps line, the start as the pid probe reads it, argv from the command line", () => {
    expect(parsePsRow(`  300 Wed Dec  2 00:43:10 2026     ${HOST_BIN} daemon run --spawned-by 200\n`)).toEqual({
      ppid: 300,
      start: Date.UTC(2026, 11, 2, 0, 43, 10) / 1000,
      argv0: HOST_BIN,
      argv: [HOST_BIN, "daemon", "run", "--spawned-by", "200"],
    });
    expect(parsePsRow("")).toBeNull();
    expect(parsePsRow("  300 yesterday claude")).toBeNull();
  });

  test("macOS: a path with a space reads as another first word, and the walk drops", async () => {
    const spaced = "/opt/My Agent/bin/claude";
    const host = parsePsRow(`  200 Wed Dec  2 00:43:10 2026 ${spaced} daemon run --spawned-by 200\n`);
    expect(host?.argv0).toBe("/opt/My");
    const pty = parsePsRow(`  300 Wed Dec  2 00:43:11 2026 /opt/My Agent/lib/claude --pty-host\n`);
    expect(pty?.argv0).toBe("/opt/My");
    const viewer = parsePsRow(`  100 Wed Dec  2 00:43:09 2026 claude\n`);
    const writer = parsePsRow(`  350 Wed Dec  2 00:43:12 2026 /opt/My Agent/versions/9.9.9\n`);
    const rows = { 200: viewer!, 300: host!, 350: pty!, 400: writer! } satisfies ProcessRows;
    expect(await relayedBy(record({ pidStartTime: writer!.start }), [200], table(rows), HOSTING)).toBeNull();
    // The same rows with the space gone place, so the drop is the space's.
    const plain = { ...rows, 300: parsePsRow(`  200 Wed Dec  2 00:43:10 2026 ${HOST_BIN} daemon run --spawned-by 200\n`)!, 350: parsePsRow(`  300 Wed Dec  2 00:43:11 2026 ${PTY_BIN} --pty-host\n`)! };
    expect(await relayedBy(record({ pidStartTime: writer!.start }), [200], table(plain), HOSTING)).toBe(200);
  });

  test("Linux: parent and start after the last `)`, argv from the command line", () => {
    const stat = "400 (9.9.9 (x)) S 350 400 400 0 -1 4194560 0 0 0 0 0 0 0 0 20 0 1 0 9876 0 0";
    expect(parseProcRelayRow(stat, `${HOST_BIN}\0--resume\0abc\0`)).toEqual({ ppid: 350, start: 9876, argv0: HOST_BIN, argv: [HOST_BIN, "--resume", "abc"] });
    expect(parseProcRelayRow(stat, "")).toBeNull();
    expect(parseProcRelayRow("garbage", "claude\0")).toBeNull();
  });
});
