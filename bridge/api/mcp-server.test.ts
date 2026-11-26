import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { ActivityLedger } from "../activity.ts";
import { AuditLog } from "../audit.ts";
import { ClientTokenStore, EMPTY_CLIENT_TOKENS, fileClientTokensIo, mintClientToken, writeClientTokensFile } from "../client-tokens.ts";
import { loadConfig } from "../config.ts";
import type { JsonValue } from "../json.ts";
import { localCredentialOf, mintLocalSecret } from "../local-secret.ts";
import { muxOk } from "../mux/types.ts";
import { NotifyPrefsStore } from "../notify-prefs.ts";
import { filePairingIo, PairingStore } from "../pairing.ts";
import { Push } from "../push.ts";
import { startServer } from "../server.ts";
import { SessionRegistry, type SessionParts } from "../sessions.ts";
import { Snooze } from "../snooze.ts";
import type { UpdateMonitor } from "../update.ts";
import { asJsonObject, asJsonString, parseJsonObject } from "../../web/src/lib/json.ts";
import { depsOf, world } from "./fixtures/reads-world.ts";
import { API_MARKER, API_MARKER_HEADER } from "./http-routes.ts";

// `POST /api/mcp` on the REAL front door (M109 spec 03): `startServer` on an ephemeral loopback port, a real
// token file in a scratch state folder, a paired phone, the local key and the reads fixture world. The
// protocol itself is mcp.test.ts.

function stubPart<T>(impl: Partial<T>): T {
  // SAFETY: a session with no panes is asked `current()`, `noteAttention()`, `listSessions`, `stop` and `clearAll` only.
  return impl as T;
}

const emptyParts = (): SessionParts => ({
  herdr: stubPart<SessionParts["herdr"]>({ listSessions: () => Promise.resolve(muxOk([])) }),
  engine: stubPart<SessionParts["engine"]>({ current: () => ({ agents: [], shellPanes: [], workspaces: [], tabs: [], bridge: "connected" }), noteAttention: () => undefined, stop: () => undefined }),
  poker: stubPart<SessionParts["poker"]>({ stop: () => undefined }),
  notifications: stubPart<SessionParts["notifications"]>({ clearAll: () => undefined }),
});

describe("the MCP endpoint on the real front door", () => {
  const stateDir = mkdtempSync(join(tmpdir(), "collie-mcp-server-"));
  const localKey = mintLocalSecret();
  const w = world();
  let base = "";
  let stop: () => void = () => undefined;
  let phone = "";
  let seeToken = "";
  let readToken = "";

  beforeAll(async () => {
    const cfg = { ...loadConfig({ HOME: stateDir, COLLIE_STATE_DIR: stateDir }), host: "127.0.0.1", port: 0 };
    const pairing = new PairingStore(filePairingIo(stateDir));
    phone = (await pairing.enrolApproved("phone")).token;
    const now = Date.now();
    const a = mintClientToken(EMPTY_CLIENT_TOKENS, { name: "watcher", level: "see", now, lifetimeMs: 86_400_000 });
    if (!a.ok) throw new Error(a.reason);
    const b = mintClientToken(a.file, { name: "reader", level: "read", now, lifetimeMs: 86_400_000 });
    if (!b.ok) throw new Error(b.reason);
    writeClientTokensFile(stateDir, b.file);
    seeToken = a.token;
    readToken = b.token;
    const updateMonitor: Pick<UpdateMonitor, "status"> = {
      status: () => ({ current: "1.0.0", latest: "1.0.0", latestUrl: null, releaseAvailable: false, majorAvailable: null, majorUrl: null, installKind: "binary", dismissedVersion: null, dismissedCrewVersion: null, bridgeStale: false, restartNeeded: false, checkedAt: null }),
    };
    const server = startServer({
      cfg,
      registry: new SessionRegistry({ configRoot: stateDir, primarySocketPath: join(stateDir, "herdr.sock"), factory: emptyParts, multiSession: false }),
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

  /** One request; `body` is sent as it is (a text) on a POST only. */
  const rpc = (token: string | null, body: string, method = "POST", signal?: AbortSignal): Promise<Response> => {
    const headers = new Headers({ "content-type": "application/json", accept: "application/json, text/event-stream" });
    if (token !== null) headers.set("authorization", `Bearer ${token}`);
    const init: RequestInit = { method, headers };
    if (method === "POST") init.body = body;
    if (signal !== undefined) init.signal = signal;
    return fetch(`${base}/api/mcp`, init);
  };
  const send = (token: string | null, message: JsonValue, signal?: AbortSignal): Promise<Response> => rpc(token, JSON.stringify(message), "POST", signal);

  const waitsOpen = async (n: number): Promise<void> => {
    for (let i = 0; i < 200 && w.bus.listeners().waits !== n; i++) await Bun.sleep(20);
    expect(w.bus.listeners().waits).toBe(n);
  };

  test("a legacy client initializes, lists three tools and calls sessions, over HTTP", async () => {
    const init = await send(readToken, { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "claude-code", version: "2.1.0" } } });
    expect(init.status).toBe(200);
    expect(init.headers.get("content-type")).toContain("application/json");
    expect(init.headers.get("mcp-session-id")).toBeNull();
    expect(asJsonObject(parseJsonObject(await init.text())?.result)?.protocolVersion).toBe("2025-11-25");
    const list = parseJsonObject(await (await send(readToken, { jsonrpc: "2.0", id: 2, method: "tools/list" })).text());
    const tools = asJsonObject(list?.result)?.tools;
    expect((Array.isArray(tools) ? tools : []).map((t) => asJsonObject(t)?.name)).toEqual(["sessions", "read_session", "wait_for"]);
    const called = parseJsonObject(await (await send(readToken, { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "sessions", arguments: {} } })).text());
    const rows = asJsonObject(asJsonObject(called?.result)?.structuredContent)?.sessions;
    expect(Array.isArray(rows) ? rows.length : -1).toBe(2);
  });

  test("GET and DELETE are 405", async () => {
    for (const method of ["GET", "DELETE"]) {
      const res = await rpc(readToken, "", method);
      expect(res.status).toBe(405);
      expect(res.headers.get("allow")).toBe("POST");
    }
  });

  test("?host= is refused", async () => {
    const res = await fetch(`${base}/api/mcp?host=other`, { method: "POST", headers: { authorization: `Bearer ${readToken}` }, body: "{}" });
    expect(res.status).toBe(400);
  });

  test("a device and the local key are refused", async () => {
    for (const token of [phone, localKey]) {
      const res = await send(token, { jsonrpc: "2.0", id: 1, method: "tools/list" });
      expect(res.status).toBe(403);
      expect(await res.text()).toBe("this endpoint is for client tokens");
    }
  });

  test("every answer carries the marker", async () => {
    const answers = [
      await send(seeToken, { jsonrpc: "2.0", id: 1, method: "ping" }),
      await send(seeToken, { jsonrpc: "2.0", method: "notifications/initialized" }),
      await send(seeToken, [{ jsonrpc: "2.0", id: 1, method: "ping" }]),
      await rpc(seeToken, "", "GET"),
      await send(seeToken, { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "read_session", arguments: { session: "x" } } }),
    ];
    expect(answers.map((r) => r.status)).toEqual([200, 202, 400, 405, 200]);
    for (const res of answers) expect(res.headers.get(API_MARKER_HEADER)).toBe(API_MARKER);
    // A notification's answer has no body.
    expect(await answers[1]!.text()).toBe("");
    // The phone's refusal carries none.
    expect((await send(phone, { jsonrpc: "2.0", id: 1, method: "ping" })).headers.get(API_MARKER_HEADER)).toBeNull();
  });

  test("wait_for counts toward the four waits", async () => {
    const callers = Array.from({ length: 4 }, () => new AbortController());
    const open = callers.map((c, i) =>
      send(readToken, { jsonrpc: "2.0", id: i, method: "tools/call", params: { name: "wait_for", arguments: { timeout_seconds: 25 } } }, c.signal).catch(() => null),
    );
    await waitsOpen(4);
    const fifth = await fetch(`${base}/api/events?wait=25`, { headers: { authorization: `Bearer ${readToken}` } });
    expect(fifth.status).toBe(429);
    // A fifth wait_for is a result with isError, and names the limit.
    const result = asJsonObject(parseJsonObject(await (await send(readToken, { jsonrpc: "2.0", id: 9, method: "tools/call", params: { name: "wait_for", arguments: { timeout_seconds: 2 } } })).text())?.result);
    expect(result?.isError).toBe(true);
    expect(JSON.stringify(result?.content)).toContain("at most 4");
    for (const c of callers) c.abort();
    await Promise.all(open);
    await waitsOpen(0);
  });

  test("a bad bearer is 401 and counts toward the brake", async () => {
    // No bearer at all: 401 too, and it is not a bearer, so it is not counted.
    const none = await send(null, { jsonrpc: "2.0", id: 1, method: "ping" });
    expect(none.status).toBe(401);
    expect(none.headers.get("www-authenticate")).toBeNull();
    const bad = `ct_aaaaaaaa_${"A".repeat(43)}`;
    const statuses: number[] = [];
    for (let i = 0; i < 11; i++) statuses.push((await send(bad, { jsonrpc: "2.0", id: 1, method: "ping" })).status);
    expect(statuses.slice(0, 10)).toEqual(Array.from({ length: 10 }, () => 401));
    expect(statuses[10]).toBe(429);
    // A good token always passes.
    const good = await send(readToken, { jsonrpc: "2.0", id: 1, method: "ping" });
    expect(good.status).toBe(200);
    expect(asJsonString(parseJsonObject(await good.text())?.jsonrpc)).toBe("2.0");
  });
});
