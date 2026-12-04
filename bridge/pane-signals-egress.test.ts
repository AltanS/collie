import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { ActivityLedger } from "./activity.ts";
import { clientSnapshotBody } from "./api/pane-reach.ts";
import { buildTable, type OperationContext } from "./api/operations.ts";
import { buildReads } from "./api/reads.ts";
import { depsOf, keyOf, MACHINE, world as readsWorld, type World } from "./api/fixtures/reads-world.ts";
import { idOf } from "./api/ids.ts";
import { AuditLog } from "./audit.ts";
import { ClientTokenStore, EMPTY_CLIENT_TOKENS, fileClientTokensIo, mintClientToken, writeClientTokensFile } from "./client-tokens.ts";
import { loadConfig } from "./config.ts";
import { parsePeerSnapshot } from "./crew/merge.ts";
import type { JsonObject, JsonValue } from "./json.ts";
import { localSnapshotView } from "./local-key.ts";
import { localCredentialOf, mintLocalSecret } from "./local-secret.ts";
import { declareCapabilities } from "./mux/capabilities.ts";
import { muxOk } from "./mux/types.ts";
import { NotifyPrefsStore } from "./notify-prefs.ts";
import { filePairingIo, PairingStore } from "./pairing.ts";
import { withoutLeadUnsafeSignals } from "./pane-signals-wire.ts";
import { Push } from "./push.ts";
import { startServer } from "./server.ts";
import { SessionRegistry, type SessionParts } from "./sessions.ts";
import { Snooze } from "./snooze.ts";
import type { AgentView } from "./types.ts";
import type { UpdateMonitor } from "./update.ts";
import { parseJsonObject } from "../web/src/lib/json.ts";

// THE EGRESS SWEEP OF A COPY'S MARK (ADR 0206, addendum "Counsel round", decision 6). A pane's `clipboard` mark
// says THAT a person copied something and when; it reaches a paired device only. Every place that serialises pane
// rows to a caller that is not a paired device gets a pane planted with a mark whose id is a marker word, and the
// marker must be absent from the WHOLE response body. A paired phone's snapshot is the positive control: there
// the marker is present, so an absence elsewhere is the strip's work, not a fixture that never held the mark.
// The local door's snapshot is held by bridge/door/door-server.test.ts ("no copy mark").

const MARK = "EGRESSMARK7Q";
const COPY = { id: MARK, bytes: 3, at: 1 } as const;

function plainPart<T>(impl: Partial<T>): T {
  // SAFETY: the routes these tests call ask the adapter for `mux`, `capabilities`, `listSessions` and `readGrid`,
  // and read every other adapter method as optional; they ask the engine for `current` and `noteAttention`, and
  // the rest of the parts only for `stop` and `clearAll`.
  return impl as T;
}

const BASE = { workspaceId: "w1", workspaceLabel: "w1", workspaceNumber: 1, tabId: "w1:t1", focused: false, cwd: "/tmp" } as const;
const AGENT = { ...BASE, paneId: "w1:p1", agent: "claude", kind: "agent", status: "working", clipboard: COPY } satisfies Partial<AgentView>;
const SHELL = { ...BASE, paneId: "w1:p2", agent: "shell", kind: "shell", status: "unknown", clipboard: COPY } satisfies Partial<AgentView>;

const parts = (): SessionParts => ({
  herdr: plainPart<SessionParts["herdr"]>({
    mux: "herdr",
    capabilities: declareCapabilities({ supports: [], topologyLatency: { kind: "push" } }),
    listSessions: () => Promise.resolve(muxOk([])),
    readGrid: (paneId: string) => Promise.resolve(muxOk({ paneId, text: "a screen", truncated: false, revision: 1 })),
  }),
  engine: plainPart<SessionParts["engine"]>({
    // SAFETY: the routes read paneId, status, kind and the space fields of a pane; the rest stay unset.
    current: () => ({ agents: [AGENT as AgentView], shellPanes: [SHELL as AgentView], workspaces: [], tabs: [], bridge: "connected" }),
    noteAttention: () => undefined,
    noteInput: () => undefined,
    stop: () => undefined,
  }),
  poker: plainPart<SessionParts["poker"]>({ stop: () => undefined }),
  notifications: plainPart<SessionParts["notifications"]>({ clearAll: () => undefined }),
});

/** The reads world (MCP tools and the local API socket) with the mark on every pane. */
function markedWorld(): World {
  const w = readsWorld();
  w.panes = w.panes.map((source) => ({ ...source, pane: { ...source.pane, clipboard: COPY } }));
  w.screens.set(keyOf("main", "w1:p1"), { ok: true, text: "a screen", truncated: false });
  w.bus.publish({ type: "session.status", session: idOf(MACHINE, "w1:p1", "k3f9"), data: { state: "blocked" } });
  return w;
}

describe("the copy mark through the real front door", () => {
  const stateDir = mkdtempSync(join(tmpdir(), "collie-egress-"));
  const localKey = mintLocalSecret();
  const w = markedWorld();
  const tokens = { phone: "", see: "", read: "", owner: "" };
  let base = "";
  let stop: () => void = () => undefined;

  beforeAll(async () => {
    const cfg = { ...loadConfig({ HOME: stateDir, COLLIE_STATE_DIR: stateDir }), host: "127.0.0.1", port: 0 };
    const pairing = new PairingStore(filePairingIo(stateDir));
    tokens.phone = (await pairing.enrolApproved("phone")).token;
    const now = Date.now();
    const a = mintClientToken(EMPTY_CLIENT_TOKENS, { name: "watcher", level: "see", now, lifetimeMs: 86_400_000 });
    if (!a.ok) throw new Error(a.reason);
    const b = mintClientToken(a.file, { name: "reader", level: "read", now, lifetimeMs: 86_400_000 });
    if (!b.ok) throw new Error(b.reason);
    const c = mintClientToken(b.file, { name: "desk", level: "read", owner: true, now, lifetimeMs: 86_400_000 });
    if (!c.ok) throw new Error(c.reason);
    writeClientTokensFile(stateDir, c.file);
    tokens.see = a.token;
    tokens.read = b.token;
    tokens.owner = c.token;
    const updateMonitor: Pick<UpdateMonitor, "status"> = {
      status: () => ({ current: "1.0.0", latest: "1.0.0", latestUrl: null, releaseAvailable: false, majorAvailable: null, majorUrl: null, installKind: "binary", dismissedVersion: null, dismissedCrewVersion: null, bridgeStale: false, restartNeeded: false, checkedAt: null }),
    };
    const server = startServer({
      cfg,
      registry: new SessionRegistry({ configRoot: stateDir, primarySocketPath: join(stateDir, "herdr.sock"), factory: parts, multiSession: false }),
      push: new Push(cfg),
      snooze: new Snooze(cfg),
      notifyPrefs: new NotifyPrefsStore(cfg),
      // SAFETY: the snapshot route reads `status()` only; no other route of the monitor is asked here.
      updateMonitor: updateMonitor as UpdateMonitor,
      version: "1.0.0",
      audit: new AuditLog(() => undefined),
      activity: new ActivityLedger(cfg),
      crew: { mode: "solo", peerServesBrowser: false, conflict: null, trickReads: false },
      pairing,
      clients: new ClientTokenStore(fileClientTokensIo(stateDir)),
      localCredential: localCredentialOf(localKey),
      events: w.bus,
      apiWorld: depsOf(w),
    });
    base = `http://127.0.0.1:${String(server.port)}`;
    stop = () => void server.stop(true);
  });

  afterAll(() => {
    stop();
    rmSync(stateDir, { recursive: true, force: true });
  });

  const get = (path: string, token: string | null): Promise<Response> => fetch(`${base}${path}`, { headers: token === null ? {} : { authorization: `Bearer ${token}` } });
  const mcp = (token: string, body: JsonValue): Promise<Response> =>
    fetch(`${base}/api/mcp`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json", accept: "application/json, text/event-stream" }, body: JSON.stringify(body) });

  test("control: a paired phone's snapshot carries the mark", async () => {
    const res = await get("/api/snapshot", tokens.phone);
    expect(res.status).toBe(200);
    expect(await res.text()).toContain(MARK);
  });

  test("the snapshot for a client token at see, at read, and the owner's: no mark anywhere in the body", async () => {
    for (const level of ["see", "read", "owner"] as const) {
      const res = await get("/api/snapshot", tokens[level]);
      expect({ level, status: res.status }).toEqual({ level, status: 200 });
      const text = await res.text();
      expect(text).toContain("w1:p2");
      expect({ level, leaks: text.includes(MARK) || text.includes("clipboard") }).toEqual({ level, leaks: false });
    }
  });

  test("the snapshot for the host's local key (the see view) and for a caller with no token: no mark", async () => {
    const local = await get("/api/snapshot", localKey);
    expect(local.status).toBe(200);
    expect(await local.text()).not.toContain(MARK);
    const none = await get("/api/snapshot", null);
    expect(none.status).not.toBe(200);
    expect(await none.text()).not.toContain(MARK);
  });

  test("a single pane's read for a client token carries the screen, never a row: no mark", async () => {
    const res = await get(`/api/pane/${encodeURIComponent("w1:p2")}`, tokens.read);
    const text = await res.text();
    expect(text).not.toContain(MARK);
  });

  test("the event stream for a client token: no mark", async () => {
    const res = await get("/api/events?wait=0&after=other.0", tokens.read);
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).toContain("session.status");
    expect(text).not.toContain(MARK);
  });

  test("the MCP tools for a client token (sessions, read_session): no mark", async () => {
    await mcp(tokens.read, { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "lab", version: "1.0.0" } } });
    const sessions = await (await mcp(tokens.read, { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "sessions", arguments: {} } })).text();
    expect(sessions).toContain("inst-fixture-a1");
    expect(sessions).not.toContain(MARK);
    const read = await (await mcp(tokens.read, { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "read_session", arguments: { session: idOf(MACHINE, "w1:p1", "k3f9") } } })).text();
    expect(read).not.toContain(MARK);
  });

  test("the copy route itself refuses every client token, the owner's included", async () => {
    for (const level of ["see", "read", "owner"] as const) {
      const res = await fetch(`${base}/api/pane/${encodeURIComponent("w1:p2")}/clipboard`, {
        method: "POST",
        headers: { authorization: `Bearer ${tokens[level]}`, "content-type": "application/json", origin: base },
        body: JSON.stringify({ id: MARK }),
      });
      expect({ level, status: res.status }).toEqual({ level, status: 403 });
    }
  });
});

describe("the copy mark through the local API socket's operations", () => {
  const ctx = (): OperationContext => ({ signal: new AbortController().signal, offered: ["hello", "sessions", "brief", "read", "accounts", "asks.list", "machines", "events"], standing: () => true, claimWait: () => () => undefined });

  test("sessions, brief, read and events: no mark", async () => {
    const w = markedWorld();
    const table = buildTable({ version: () => "9.9.9-test", bus: w.bus, reads: buildReads(depsOf(w)) });
    const session = idOf(MACHINE, "w1:p1", "k3f9");
    const runs: [string, JsonObject][] = [
      ["sessions", {}],
      ["brief", { session }],
      ["read", { session }],
      ["events", { after: "other.0" }],
    ];
    for (const [op, args] of runs) {
      const result = await table.get(op)!.run(args, ctx());
      expect({ op, ok: result.ok }).toEqual({ op, ok: true });
      expect({ op, leaks: JSON.stringify(result).includes(MARK) }).toEqual({ op, leaks: false });
    }
  });
});

describe("the copy mark through the lead (CREW_PROTOCOL.md 9.1)", () => {
  const member = (): JsonValue => ({ sessions: [], agents: [], shellPanes: [{ ...SHELL, paneId: "w1:p2", host: "m1", clipboard: COPY }] });

  test("a member's mark kept by the lead reaches a client at read and at see with no trace", () => {
    const parsed = parsePeerSnapshot(member(), "box.example-tailnet.test")!;
    // Control: the lead keeps the mark for its paired phones.
    expect(JSON.stringify(parsed)).toContain(MARK);
    const merged = parseJsonObject(JSON.stringify({ agents: parsed.agents, shellPanes: parsed.shellPanes, workspaces: [] }))!;
    expect(JSON.stringify(clientSnapshotBody(merged))).not.toContain(MARK);
    expect(JSON.stringify(localSnapshotView(merged))).not.toContain(MARK);
  });

  test("a member answering an older lead that does not read the signals sends no mark", () => {
    const body = { agents: [], shellPanes: [{ ...SHELL, clipboard: COPY }] };
    expect(JSON.stringify(withoutLeadUnsafeSignals(body))).not.toContain(MARK);
  });
});

describe("a caller that is not positively a paired device gets no device-only field", () => {
  // A bridge started with no pairing store answers a read with no token at all. Before the counsel round the
  // snapshot took "no client token and no door" as a paired device and sent such a caller the copy mark.
  const stateDir = mkdtempSync(join(tmpdir(), "collie-egress-unpaired-"));
  let base = "";
  let stop: () => void = () => undefined;

  beforeAll(() => {
    const cfg = { ...loadConfig({ HOME: stateDir, COLLIE_STATE_DIR: stateDir }), host: "127.0.0.1", port: 0 };
    const updateMonitor: Pick<UpdateMonitor, "status"> = {
      status: () => ({ current: "1.0.0", latest: "1.0.0", latestUrl: null, releaseAvailable: false, majorAvailable: null, majorUrl: null, installKind: "binary", dismissedVersion: null, dismissedCrewVersion: null, bridgeStale: false, restartNeeded: false, checkedAt: null }),
    };
    const server = startServer({
      cfg,
      registry: new SessionRegistry({ configRoot: stateDir, primarySocketPath: join(stateDir, "herdr.sock"), factory: parts, multiSession: false }),
      push: new Push(cfg),
      snooze: new Snooze(cfg),
      notifyPrefs: new NotifyPrefsStore(cfg),
      // SAFETY: the snapshot route reads `status()` only; no other route of the monitor is asked here.
      updateMonitor: updateMonitor as UpdateMonitor,
      version: "1.0.0",
      audit: new AuditLog(() => undefined),
      activity: new ActivityLedger(cfg),
      crew: { mode: "solo", peerServesBrowser: false, conflict: null, trickReads: false },
    });
    base = `http://127.0.0.1:${String(server.port)}`;
    stop = () => void server.stop(true);
  });

  afterAll(() => {
    stop();
    rmSync(stateDir, { recursive: true, force: true });
  });

  test("the snapshot answers, and holds the panes but no mark", async () => {
    const res = await fetch(`${base}/api/snapshot`);
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).toContain("w1:p2");
    expect(text).not.toContain(MARK);
  });
});
