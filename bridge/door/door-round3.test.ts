import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { AuditEntry } from "../audit.ts";
import type { BeaconMatcher } from "../beacon/decorate.ts";
import type { BeaconMarker } from "../beacon/types.ts";
import { ASK_FOREGROUND_ANSWER_MS, ASK_FOREGROUND_MARK_MS, AskForegroundBook } from "../hill/ask-foreground.ts";
import { muxOk } from "../mux/types.ts";
import { onDoor } from "./door.rig.ts";
import { DoorSocket, doorSocketPath, type DoorSocketDeps } from "./listener.ts";
import { doorCallerOf, doorCallerRecord } from "./mark.ts";
import { loadPeerReader } from "./peer.ts";
import { placeDoorCaller, type DoorAgentProcess, type DoorTarget, type PlaceDeps } from "./place.ts";
import { DOOR_MARKERS_HEADER, doorCallerMarkers, doorKeepsHeader } from "./routes.ts";

// Round 3 of the local door (ADR 0181), 2026-11-24: under the standard unit the bridge runs in its own user
// namespace and cannot read the environment or the binary of the user's other processes. The guard places
// a caller by its ancestry (`status`), the processes the bridge knows as a pane's agent, the foreground a
// multiplexer reports, and the caller's own markers, which only ever refuse.

const linuxDescribe = describe.skipIf(process.platform !== "linux");

const SCOPE = "/run/tmux/default";
const matcher: Pick<BeaconMatcher, "namespace" | "scope" | "matches"> = {
  namespace: "tmux",
  scope: () => Promise.resolve(SCOPE),
  matches: (pane, marker: BeaconMarker, scope) => scope === marker.scope && pane.paneId === marker.pane,
};
const env = (pane: string) => ({ TMUX: `${SCOPE},1,0`, TMUX_PANE: pane });
const OURS = 1000;

/** A process: its parent, its environment (null: cannot be read), and whether its status can be read. */
interface Proc {
  readonly parent: number;
  readonly env: Record<string, string> | null;
  readonly start?: number;
  readonly status?: false;
}

/** The guard's reading of a planted tree; `%1` is an agent's pane, `%2` a shell pane. */
function deps(tree: Record<number, Proc>, over: Partial<PlaceDeps> & { foreground?: DoorTarget["foreground"] } = {}): PlaceDeps {
  const { foreground, ...rest } = over;
  const target: DoorTarget = { session: "default", matcher, paneIds: () => ["%1", "%2"], isAgent: (pane) => pane === "%1" };
  const read = foreground === undefined ? target : { ...target, foreground };
  const readable = (pid: number) => (tree[pid]?.status === false ? undefined : tree[pid]);
  return {
    environOf: (pid) => tree[pid]?.env ?? null,
    parentOf: (pid) => readable(pid)?.parent ?? null,
    uidOf: (pid) => (readable(pid) === undefined ? null : OURS),
    uid: OURS,
    startTimeOf: (pid) => Promise.resolve(tree[pid] === undefined ? null : (tree[pid].start ?? 7)),
    targets: () => [read],
    ...rest,
  };
}

/** A blind chain, as under the unit: client 50 → agent 51 → service manager 52 (shared with the bridge). */
const BLIND = { 50: { parent: 51, env: null }, 51: { parent: 52, env: null }, 52: { parent: 1, env: null } } satisfies Record<number, Proc>;
const SHARED = new Set([52]);
const agentAt = (pid: number, startTime: number): DoorAgentProcess => ({ session: "default", paneId: "%1", pid, startTime });

describe("the pane guard by what it can read", () => {
  test("the caller's environ cannot be read and its ancestry is clean: outside", async () => {
    expect(await placeDoorCaller(50, 7, { ...deps(BLIND), sharedAncestors: SHARED, agentProcesses: () => [] })).toEqual({ kind: "outside" });
  });

  test("a caller that descends from a pane's agent process is refused with no environ", async () => {
    const placed = await placeDoorCaller(50, 7, { ...deps(BLIND), sharedAncestors: SHARED, agentProcesses: () => [agentAt(51, 7)] });
    expect(placed).toEqual({ kind: "agent", session: "default", paneId: "%1", by: "process" });
    // The agent process itself is refused too.
    expect(await placeDoorCaller(51, 7, { ...deps(BLIND), sharedAncestors: SHARED, agentProcesses: () => [agentAt(51, 7)] })).toMatchObject({ kind: "agent", by: "process" });
  });

  test("a reused pid with another start time is not that agent", async () => {
    expect(await placeDoorCaller(50, 7, { ...deps(BLIND), sharedAncestors: SHARED, agentProcesses: () => [agentAt(51, 9)] })).toEqual({ kind: "outside" });
  });

  test("an own-uid ancestor whose status cannot be read refuses writes", async () => {
    const tree = { ...BLIND, 51: { parent: 52, env: null, status: false as const } };
    expect(await placeDoorCaller(50, 7, { ...deps(tree), sharedAncestors: SHARED })).toEqual({ kind: "unreadable", pid: 51 });
    // A caller whose own status cannot be read while it runs is unreadable; one that is gone is gone.
    expect(await placeDoorCaller(50, 7, { ...deps({ ...BLIND, 50: { parent: 51, env: null, status: false } }), sharedAncestors: SHARED })).toEqual({ kind: "unreadable", pid: 50 });
    expect(await placeDoorCaller(49, 7, { ...deps(BLIND), sharedAncestors: SHARED })).toEqual({ kind: "gone" });
  });

  test("markers from the header refuse and never allow", async () => {
    const blind = { ...deps(BLIND), sharedAncestors: SHARED };
    expect(await placeDoorCaller(50, 7, blind, { word: env("%1") })).toEqual({ kind: "agent", session: "default", paneId: "%1", by: "word" });
    // A shell pane's markers in the header do not make a pane of an outside caller.
    expect(await placeDoorCaller(50, 7, blind, { word: env("%2") })).toEqual({ kind: "outside" });
    // Nor do they lift a refusal the chain gives: the agent's own markers, its process, or an unreadable ancestor.
    expect(await placeDoorCaller(60, 7, deps({ 60: { parent: 1, env: env("%1") } }), { word: env("%2") })).toMatchObject({ kind: "agent", by: "markers" });
    expect(await placeDoorCaller(50, 7, { ...blind, agentProcesses: () => [agentAt(51, 7)] }, { word: env("%2") })).toMatchObject({ kind: "agent", by: "process" });
    const hidden = { ...deps({ ...BLIND, 51: { parent: 52, env: null, status: false } }), sharedAncestors: SHARED };
    expect(await placeDoorCaller(50, 7, hidden, { word: env("%2") })).toEqual({ kind: "unreadable", pid: 51 });
  });

  test("a pane's foreground holds a process of the chain: refused; it is read only when an environment was hidden", async () => {
    let reads = 0;
    const foreground = (pane: string) => {
      reads++;
      return Promise.resolve(pane === "%1" ? [51] : null);
    };
    expect(await placeDoorCaller(50, 7, { ...deps(BLIND, { foreground }), sharedAncestors: SHARED })).toEqual({ kind: "agent", session: "default", paneId: "%1", by: "process" });
    expect(reads).toBe(1);
    // A readable chain is placed by its markers; the foreground is not asked.
    const open = { 50: { parent: 51, env: {} }, 51: { parent: 1, env: {} } };
    expect(await placeDoorCaller(50, 7, deps(open, { foreground }))).toEqual({ kind: "outside" });
    expect(reads).toBe(1);
  });

  test("another uid above the caller ends the walk with no read of its own", async () => {
    const tree = deps({ 70: { parent: 71, env: null }, 71: { parent: 1, env: null } });
    const ofRoot = { ...tree, uidOf: (pid: number) => (pid === 71 ? 0 : OURS) };
    expect(await placeDoorCaller(70, 7, ofRoot)).toEqual({ kind: "outside" });
  });
});

describe("the cost of the foreground read", () => {
  /** The asks' book with a counted read of pane `%1` (agent 51 in front) and a clock the test moves. */
  function book() {
    let now = 0;
    let reads = 0;
    const made = new AskForegroundBook(() => now);
    made.setRead("default", () => {
      reads++;
      return Promise.resolve(muxOk([{ argv: ["claude"], pid: 51 }]));
    });
    const foreground = (pane: string, write: boolean) => made.within("default", pane, write ? ASK_FOREGROUND_ANSWER_MS : ASK_FOREGROUND_MARK_MS);
    return { foreground, reads: () => reads, at: (ms: number) => void (now = ms) };
  }

  test("a polling reader makes at most one foreground read per pane in 30 seconds", async () => {
    const b = book();
    const guard = { ...deps(BLIND, { foreground: b.foreground }), sharedAncestors: SHARED };
    for (let second = 0; second <= 30; second++) {
      b.at(second * 1000);
      expect(await placeDoorCaller(50, 7, guard, { write: false })).toMatchObject({ kind: "agent", by: "process" });
    }
    expect(b.reads()).toBe(1);
    b.at(30_001);
    await placeDoorCaller(50, 7, guard, { write: false });
    expect(b.reads()).toBe(2);
  });

  test("a write reads the foreground again when the reading is older than 3 seconds", async () => {
    const b = book();
    const guard = { ...deps(BLIND, { foreground: b.foreground }), sharedAncestors: SHARED };
    await placeDoorCaller(50, 7, guard, { write: false });
    expect(b.reads()).toBe(1);
    b.at(3_000);
    expect(await placeDoorCaller(50, 7, guard, { write: true })).toMatchObject({ kind: "agent", by: "process" });
    expect(b.reads()).toBe(1);
    b.at(3_001);
    expect(await placeDoorCaller(50, 7, guard, { write: true })).toMatchObject({ kind: "agent", by: "process" });
    expect(b.reads()).toBe(2);
  });

  test("a failed read before a write gives no fact; the other signs still decide", async () => {
    const made = new AskForegroundBook(() => 0);
    made.setRead("default", () => Promise.reject(new Error("down")));
    const foreground = (pane: string) => made.within("default", pane, ASK_FOREGROUND_ANSWER_MS);
    const guard = { ...deps(BLIND, { foreground }), sharedAncestors: SHARED };
    expect(await placeDoorCaller(50, 7, guard, { write: true })).toEqual({ kind: "outside" });
    expect(await placeDoorCaller(50, 7, guard, { word: env("%1"), write: true })).toMatchObject({ kind: "agent", by: "word" });
  });

  test("a caller the hook process places makes no foreground read", async () => {
    const b = book();
    const guard = { ...deps(BLIND, { foreground: b.foreground }), sharedAncestors: SHARED, agentProcesses: () => [agentAt(51, 7)] };
    expect(await placeDoorCaller(50, 7, guard, { write: true })).toEqual({ kind: "agent", session: "default", paneId: "%1", by: "process" });
    expect(b.reads()).toBe(0);
  });
});

describe("the caller's markers header", () => {
  test("only the marker variables are read, and it passes the header allow-list", () => {
    expect(doorKeepsHeader(DOOR_MARKERS_HEADER)).toBe(true);
    expect(doorCallerMarkers(new URLSearchParams({ TMUX_PANE: "%1", TMUX: `${SCOPE},1,0`, HOME: "/x" }).toString())).toEqual({ TMUX_PANE: "%1", TMUX: `${SCOPE},1,0` });
    expect(doorCallerMarkers("HOME=/x")).toBeUndefined();
    expect(doorCallerMarkers(`TMUX_PANE=${"x".repeat(5000)}`)).toBeUndefined();
    expect(doorCallerMarkers(null)).toBeUndefined();
  });
});

describe("the caller's binary in the record", () => {
  test("argv[0] is kept only when exe cannot be read, under its own name", () => {
    const base = { label: "lab", pid: 1, uid: 2, startTime: 3 };
    expect(doorCallerRecord({ ...base, exe: "bun", argv0: "ignored" })).toEqual({ label: "lab", pid: 1, uid: 2, exe: "bun" });
    expect(doorCallerRecord({ ...base, exe: null, argv0: "my-client" })).toEqual({ label: "lab", pid: 1, uid: 2, argv0: "my-client" });
    expect(doorCallerRecord({ ...base, exe: null, argv0: null })).toEqual({ label: "lab", pid: 1, uid: 2 });
  });
});

const dirs: string[] = [];
const doors: DoorSocket[] = [];
afterEach(async () => {
  for (const made of doors.splice(0)) await made.stop();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A listener on a scratch folder whose guard reads `tree` with this test process as the caller. */
function door(tree: (self: number) => Record<number, Proc>, over: Partial<DoorSocketDeps> = {}) {
  const audit: AuditEntry[] = [];
  const state = mkdtempSync(join(tmpdir(), "collie-door-r3-"));
  dirs.push(state);
  const planted = deps(tree(process.pid));
  const made = new DoorSocket({
    socketPath: doorSocketPath(state),
    platform: "linux",
    loadReader: () => loadPeerReader(),
    handler: () => (req) => {
      if (new URL(req.url).pathname === "/api/health") return Promise.resolve(Response.json({ caller: { pid: doorCallerOf(req)?.pid ?? null } }));
      return Promise.resolve(Response.json({ ok: true, caller: doorCallerOf(req) === null ? null : doorCallerRecord(doorCallerOf(req)!) }));
    },
    place: (pid, startTime, ask) => placeDoorCaller(pid, startTime, { ...planted, startTimeOf: () => Promise.resolve(7) }, ask),
    startTimeOf: () => Promise.resolve(7),
    exeOf: () => null,
    argv0Of: () => "my-client",
    audit: (entry) => void audit.push(entry),
    log: () => undefined,
    ...over,
  });
  doors.push(made);
  return { door: made, audit, sock: doorSocketPath(state) };
}

linuxDescribe("the guard on the socket", () => {
  test("the caller's environ cannot be read and its ancestry is clean: outside, writes pass", async () => {
    const { door: d, sock } = door((self) => ({ [self]: { parent: 1, env: null } }));
    expect(await d.start()).toBe(true);
    const res = await onDoor(sock, "/api/send", { method: "POST", body: "{}", headers: { "content-type": "application/json" } });
    expect(res.status).toBe(200);
    // The binary could not be read: the record names argv[0], the caller's own word, under `argv0`.
    expect(await res.json()).toMatchObject({ ok: true, caller: { argv0: "my-client" } });
  });

  test("the header's markers of an agent's pane refuse with an audit line that names the signal", async () => {
    const { door: d, sock, audit } = door((self) => ({ [self]: { parent: 1, env: null } }));
    expect(await d.start()).toBe(true);
    const res = await onDoor(sock, "/api/snapshot", { headers: { [DOOR_MARKERS_HEADER]: new URLSearchParams(env("%1")).toString() } });
    expect(res.status).toBe(403);
    expect(audit.at(-1)).toMatchObject({ action: "door-refused", paneId: "%1", detail: { reason: "agent-pane", by: "word" }, caller: { argv0: "my-client" } });
  });
});
