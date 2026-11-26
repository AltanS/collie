import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { ActivityLedger } from "../activity.ts";
import { AuditLog } from "../audit.ts";
import { ClientTokenStore, EMPTY_CLIENT_TOKENS, fileClientTokensIo, mintClientToken, writeClientTokensFile, type ClientTokensFile } from "../client-tokens.ts";
import { loadConfig } from "../config.ts";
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
import { MCP_NEEDS_TOKEN, MCP_TOKENS_OFF, OAUTH_DISCOVERY_BODY } from "./mcp.ts";

// What a client sees when it cannot sign in at the MCP endpoint (M109 nits): the OAuth discovery probes, and the
// 401 as JSON-RPC. The real front door on an ephemeral loopback port, a scratch state folder. The endpoint's
// protocol is mcp.test.ts, its other answers mcp-server.test.ts.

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

describe("a client that cannot sign in at the MCP endpoint", () => {
  const stateDir = mkdtempSync(join(tmpdir(), "collie-mcp-nits-"));
  const localKey = mintLocalSecret();
  const w = world();
  let base = "";
  let stop: () => void = () => undefined;
  let file: ClientTokensFile = EMPTY_CLIENT_TOKENS;
  let readToken = "";
  let expiredToken = "";

  beforeAll(async () => {
    const cfg = { ...loadConfig({ HOME: stateDir, COLLIE_STATE_DIR: stateDir }), host: "127.0.0.1", port: 0 };
    const pairing = new PairingStore(filePairingIo(stateDir));
    await pairing.enrolApproved("phone");
    const now = Date.now();
    const a = mintClientToken(EMPTY_CLIENT_TOKENS, { name: "reader", level: "read", now, lifetimeMs: 86_400_000 });
    if (!a.ok) throw new Error(a.reason);
    const b = mintClientToken(a.file, { name: "old", level: "read", now: now - 2 * 86_400_000, lifetimeMs: 86_400_000 });
    if (!b.ok) throw new Error(b.reason);
    file = b.file;
    writeClientTokensFile(stateDir, file);
    readToken = a.token;
    expiredToken = b.token;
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

  const ping = (token: string | null): Promise<Response> => {
    const headers = new Headers({ "content-type": "application/json" });
    if (token !== null) headers.set("authorization", `Bearer ${token}`);
    return fetch(`${base}/api/mcp`, { method: "POST", headers, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }) });
  };

  test("an OAuth discovery path answers 404 JSON with the token hint, and the app's own paths still get the app", async () => {
    const paths = ["/.well-known/oauth-protected-resource", "/.well-known/oauth-protected-resource/api/mcp", "/.well-known/oauth-authorization-server", "/.well-known/oauth-authorization-server/api/mcp"];
    for (const method of ["GET", "POST", "HEAD"]) {
      for (const path of paths) {
        const res = await fetch(`${base}${path}`, { method });
        expect(res.status).toBe(404);
        expect(res.headers.get("content-type")).toBe("application/json");
        if (method === "HEAD") continue;
        const text = await res.text();
        expect(text).toBe(OAUTH_DISCOVERY_BODY);
        expect(asJsonObject(parseJsonObject(text))).toEqual({
          error: "not_found",
          error_description: "Collie has no OAuth sign-in. Use a client token: collie token mint <name> --out <file>, then send it as Authorization: Bearer.",
        });
      }
    }
    // The paths the app may route are not touched: `/register`, `/authorize`, `/token`, the root and a path of
    // another well-known family get what they got before (never the discovery JSON).
    for (const path of ["/", "/register", "/authorize", "/token", "/.well-known/other"]) {
      const res = await fetch(`${base}${path}`);
      expect(await res.text()).not.toContain("Collie has no OAuth sign-in");
      expect(res.headers.get("content-type")).not.toBe("application/json");
    }
  });

  test("a non-loopback peer is still refused before the discovery answer", () => {
    // A test cannot make a non-loopback TCP peer, so the order is pinned by source, as access-jwt.test.ts pins the gates.
    const src = readFileSync(join(import.meta.dir, "..", "server.ts"), "utf8");
    const peer = src.indexOf('text("non-loopback peer rejected", 403)');
    const gate = src.indexOf("await accessGate.admit(req, pathname)");
    const discovery = src.indexOf("pathname.startsWith(OAUTH_DISCOVERY_PREFIX)");
    const front = src.indexOf("apiFrontGate(req, pathname, cfg, pairingGate)");
    expect(peer).toBeGreaterThan(0);
    expect(discovery).toBeGreaterThan(peer);
    expect(discovery).toBeGreaterThan(gate);
    expect(front).toBeGreaterThan(discovery);
    // The Host check runs for the discovery path too: a refused Host is not answered with the hint.
    expect(src.slice(discovery, discovery + 200)).toContain('checkAccess(req, cfg, "read").ok');
  });

  test("a Host the front door refuses does not get the discovery answer", async () => {
    const res = await fetch(`${base}/.well-known/oauth-protected-resource`, { headers: { host: "evil.example" } });
    expect(await res.text()).not.toContain("Collie has no OAuth sign-in");
  });

  test("the mcp endpoint's 401 is a JSON-RPC error with no WWW-Authenticate", async () => {
    const bad = `ct_aaaaaaaa_${"A".repeat(43)}`;
    for (const token of [null, bad, expiredToken]) {
      const res = await ping(token);
      expect(res.status).toBe(401);
      expect(res.headers.get("content-type")).toContain("application/json");
      expect(res.headers.get("www-authenticate")).toBeNull();
      expect(parseJsonObject(await res.text())).toEqual({ jsonrpc: "2.0", id: null, error: { code: -32001, message: MCP_NEEDS_TOKEN } });
    }
    expect(MCP_NEEDS_TOKEN).toBe("This endpoint needs a Collie client token as Authorization: Bearer. Make one with: collie token mint <name> --out <file>");
    // Switched off: its own sentence, still 401 and still no challenge.
    writeClientTokensFile(stateDir, { ...file, off: true });
    const off = await ping(readToken);
    expect(off.status).toBe(401);
    expect(off.headers.get("www-authenticate")).toBeNull();
    const body = parseJsonObject(await off.text());
    expect(asJsonString(asJsonObject(body?.error)?.message)).toBe(MCP_TOKENS_OFF);
    expect(MCP_TOKENS_OFF).toBe("Client tokens are off on this Collie. The owner turns them on with: collie token on");
    writeClientTokensFile(stateDir, file);
    expect((await ping(readToken)).status).toBe(200);
  });

  test("another route's refusal is still plain text", async () => {
    const none = await fetch(`${base}/api/snapshot`);
    expect(none.status).toBe(403);
    expect(none.headers.get("content-type")).not.toContain("application/json");
    expect(none.headers.get("www-authenticate")).toBeNull();
    const bad = await fetch(`${base}/api/snapshot`, { headers: { authorization: `Bearer ct_bbbbbbbb_${"B".repeat(43)}` } });
    expect(bad.status).toBe(403);
    expect(bad.headers.get("content-type")).not.toContain("application/json");
    expect(await bad.text()).toBe("token not valid");
  });
});
