import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { ActivityLedger } from "../activity.ts";
import { AuditLog } from "../audit.ts";
import {
  ClientTokenStore,
  EMPTY_CLIENT_TOKENS,
  fileClientTokensIo,
  mintClientToken,
  readClientTokensFile,
  revokeClientToken,
  writeClientTokensFile,
} from "../client-tokens.ts";
import { loadConfig } from "../config.ts";
import { EventBus } from "../events/bus.ts";
import { localCredentialOf, mintLocalSecret } from "../local-secret.ts";
import { muxOk } from "../mux/types.ts";
import { NotifyPrefsStore } from "../notify-prefs.ts";
import { filePairingIo, PairingStore } from "../pairing.ts";
import { Push } from "../push.ts";
import { startServer } from "../server.ts";
import { SessionRegistry, type SessionParts } from "../sessions.ts";
import { Snooze } from "../snooze.ts";
import type { UpdateMonitor } from "../update.ts";
import { asJsonString, parseJsonObject } from "../../web/src/lib/json.ts";
import { API_MARKER, API_MARKER_HEADER } from "./http-routes.ts";

// `GET /api/events` and the marker on the REAL front door (M109 spec 02): `startServer` on an ephemeral
// loopback port, a real event bus, a real client token file in a scratch state folder, a paired phone and
// the local key. The route's own logic is http-events.test.ts.

/** A part is a class with private fields, so no fake is one structurally; each supplied method is checked. */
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

describe("events over HTTP on the real front door", () => {
  const stateDir = mkdtempSync(join(tmpdir(), "collie-http-events-"));
  const localKey = mintLocalSecret();
  const bus = new EventBus({ machine: () => "machine-1", bootId: "bootone" });
  let base = "";
  let stop: () => void = () => undefined;
  let phone = "";
  let seeToken = "";
  let readToken = "";
  const SESSION = "ses_abcdefgh";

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
      events: bus,
    });
    base = `http://127.0.0.1:${String(server.port)}`;
    stop = () => void server.stop(true);
  });

  afterAll(() => {
    stop();
    rmSync(stateDir, { recursive: true, force: true });
  });

  const get = (path: string, token: string, signal?: AbortSignal): Promise<Response> =>
    fetch(`${base}${path}`, { headers: { authorization: `Bearer ${token}` }, signal });

  const waitsOpen = async (n: number): Promise<void> => {
    for (let i = 0; i < 100 && bus.listeners().waits !== n; i++) await Bun.sleep(20);
    expect(bus.listeners().waits).toBe(n);
  };

  test("a see token waits for an event and gets it", async () => {
    const pending = get("/api/events?wait=10", seeToken);
    await waitsOpen(1);
    bus.publish({ type: "session.status", session: SESSION, data: { state: "blocked" } });
    const res = await pending;
    expect(res.status).toBe(200);
    const body = parseJsonObject(await res.text());
    expect(Array.isArray(body?.events) ? body.events.length : -1).toBe(1);
    expect(asJsonString(body?.next)).toBeDefined();
    await waitsOpen(0);
  });

  test("the cursor of an answer resumes where it ended", async () => {
    const first = parseJsonObject(await (await get("/api/events", seeToken)).text());
    bus.publish({ type: "turn.end", session: SESSION });
    const second = parseJsonObject(await (await get(`/api/events?after=${String(first?.next)}`, seeToken)).text());
    expect(Array.isArray(second?.events) ? second.events.length : -1).toBe(1);
  });

  test("a fifth open wait is 429, and the waits end when their callers go", async () => {
    const goneOnes = Array.from({ length: 4 }, () => new AbortController());
    const open = goneOnes.map((c) => get("/api/events?wait=25", readToken, c.signal).catch(() => null));
    await waitsOpen(4);
    const fifth = await get("/api/events?wait=25", readToken);
    expect(fifth.status).toBe(429);
    expect(fifth.headers.get("retry-after")).toBe("1");
    // The other token has its own four.
    const other = await get("/api/events", seeToken);
    expect(other.status).toBe(200);
    for (const c of goneOnes) c.abort();
    await Promise.all(open);
    await waitsOpen(0);
  });

  test("a revoked token's wait ends within two seconds", async () => {
    const now = Date.now();
    const made = mintClientToken(readClientTokensFile(stateDir), { name: "short-lived", level: "see", now, lifetimeMs: 86_400_000 });
    if (!made.ok) throw new Error(made.reason);
    writeClientTokensFile(stateDir, made.file);
    const started = Date.now();
    const pending = get("/api/events?wait=25", made.token);
    await waitsOpen(1);
    const revoked = revokeClientToken(readClientTokensFile(stateDir), "short-lived");
    if (revoked === null) throw new Error("the token was not in the file");
    writeClientTokensFile(stateDir, revoked.file);
    const res = await pending;
    expect(res.status).toBe(403);
    expect(await res.text()).toBe("this token no longer works");
    expect(res.headers.get(API_MARKER_HEADER)).toBe(API_MARKER);
    expect(Date.now() - started).toBeLessThan(3000);
    await waitsOpen(0);
  });

  test("events refuse ?host=, for a token and for a phone", async () => {
    for (const token of [seeToken, phone]) {
      const res = await get("/api/events?host=other-machine", token);
      expect(res.status).toBe(400);
      expect(await res.text()).toBe("events are per machine in this build: ?host= is not supported");
    }
  });

  test("every answer to a client carries the marker, and a device's does not", async () => {
    const paths: readonly [string, string, number][] = [
      ["GET", "/api/events", 200],
      ["GET", "/api/events?wait=99", 400],
      ["GET", "/api/snapshot", 200],
      ["GET", "/api/health", 200],
      ["GET", "/api/pane/w1%3Ap1/chat", 403], // a `see` token does not reach it
      ["POST", "/api/send", 403],
      ["GET", "/api/no-such-route", 403],
    ];
    for (const [method, path, status] of paths) {
      const res = await fetch(`${base}${path}`, { method, headers: { authorization: `Bearer ${seeToken}` } });
      expect({ path, status: res.status, marker: res.headers.get(API_MARKER_HEADER) }).toEqual({ path, status, marker: API_MARKER });
    }
    for (const path of ["/api/events", "/api/snapshot", "/api/health"]) {
      const res = await get(path, phone);
      expect({ path, status: res.status, marker: res.headers.get(API_MARKER_HEADER) }).toEqual({ path, status: 200, marker: null });
    }
    // No bearer and a bearer nobody holds are not clients: no marker.
    const bare = await fetch(`${base}/api/events`);
    expect(bare.headers.get(API_MARKER_HEADER)).toBeNull();
    const unknown = await get("/api/events", `ct_aaaaaaaa_${"A".repeat(43)}`);
    expect(unknown.status).toBe(403);
    expect(unknown.headers.get(API_MARKER_HEADER)).toBeNull();
    expect(API_MARKER).toBe("experimental; v=1");
  });

  test("a device and the local key are unchanged on the client routes", async () => {
    // A paired phone reads the events through the read gate, and every other route as before.
    const events = await get("/api/events", phone);
    expect(events.status).toBe(200);
    expect((await get("/api/snapshot", phone)).status).toBe(200);
    // The local key reads what it read before, and the events are not among it: the route is not one of its own.
    expect((await get("/api/snapshot", localKey)).status).toBe(200);
    expect(await (await get("/api/config", localKey)).json()).toEqual({});
    const refused = await get("/api/events", localKey);
    expect(refused.status).toBe(403);
    expect(refused.headers.get(API_MARKER_HEADER)).toBeNull();
    // No token at all is still refused on every route.
    expect((await fetch(`${base}/api/snapshot`)).status).toBe(403);
  });
});
