import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { formatAuditLine } from "./audit.ts";
import { parseJsonObject } from "../web/src/lib/json.ts";
import { runAsClient } from "./client-mark.ts";
import {
  CLIENT_TOKENS_FILENAME,
  ClientTokenStore,
  EMPTY_CLIENT_TOKENS,
  fileClientTokensIo,
  mintClientToken,
  writeClientTokensFile,
} from "./client-tokens.ts";
import { loadConfig, type Config } from "./config.ts";
import { DEVICE_HEADER } from "./crew/admission.ts";
import { forwardHeaders } from "./crew/forward.ts";
import { createPairLimiter } from "./pair-limit.ts";
import { DEVICES_FILENAME, filePairingIo, PairingStore, sha256Hex } from "./pairing.ts";
import {
  apiFrontGate,
  badBearerLimited,
  browserPairingGate,
  checkAccess,
  clientLocalView,
  guard,
  pairedDeviceId,
  pairedLabel,
  type PairingGate,
  requestDevice,
} from "./server.ts";

// ── THE ONE RIGHTS CHECK FOR A CLIENT TOKEN (M109 spec 01) ─────────────────────────────────────
// `guard` and `apiFrontGate` with a real device registry and a real client token file in a scratch
// state folder, so the store, the gate and the table are exercised together.

const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

const PHONE = "phone-token-placeholder-0000000000000000000";
const HOST = "collie.example";

function config(overrides: Partial<Config> = {}): Config {
  return { ...loadConfig({ HOME: "/tmp/collie-client-gate-home" }), publicHosts: [HOST], ...overrides };
}

interface Rig {
  dir: string;
  gate: PairingGate;
  read: string;
  see: string;
  calls: { resolve: number; client: number; used: string[] };
}

/** A paired phone, a `read` client and a `see` client, over one scratch folder. */
function rig(): Rig {
  const dir = mkdtempSync(join(tmpdir(), "collie-client-gate-"));
  dirs.push(dir);
  const now = Date.now();
  writeFileSync(join(dir, DEVICES_FILENAME), JSON.stringify({ devices: [{ label: "phone", tokenHash: sha256Hex(PHONE), createdAt: now, lastSeenAt: now }] }));
  const a = mintClientToken(EMPTY_CLIENT_TOKENS, { name: "orchestrator", level: "read", now, lifetimeMs: 86_400_000 });
  if (!a.ok) throw new Error(a.reason);
  const b = mintClientToken(a.file, { name: "watcher", level: "see", now, lifetimeMs: null });
  if (!b.ok) throw new Error(b.reason);
  writeClientTokensFile(dir, b.file);
  const pairing = new PairingStore(filePairingIo(dir));
  const clients = new ClientTokenStore(fileClientTokensIo(dir));
  const limiter = createPairLimiter();
  const used: string[] = [];
  const calls = { resolve: 0, client: 0, used };
  const base = browserPairingGate(pairing, undefined, () => "127.0.0.1", "127.0.0.1");
  const gate: PairingGate = {
    ...base,
    resolve: (token) => {
      calls.resolve++;
      return base.resolve(token);
    },
    client: (token) => {
      calls.client++;
      return clients.resolve(token);
    },
    clientUsed: (id) => calls.used.push(id),
    badBearer: () => {
      const hit = limiter.hit("one-source");
      return hit.allowed ? null : badBearerLimited(hit.retryAfterMs);
    },
  };
  return { dir, gate, read: a.token, see: b.token, calls };
}

function req(method: string, path: string, token: string | null, headers: { readonly [name: string]: string } = {}): Request {
  const h = new Headers({ host: HOST, ...headers });
  if (token !== null) h.set("authorization", `Bearer ${token}`);
  return new Request(`http://${HOST}${path}`, { method, headers: h });
}

const front = (r: Rig, method: string, path: string, token: string | null, cfg = config(), headers: { readonly [name: string]: string } = {}) =>
  apiFrontGate(req(method, path, token, headers), new URL(`http://x${path}`).pathname, cfg, r.gate);

/** The routes a client may reach, one sample each, with the level each needs. */
const CLIENT_SAMPLES: readonly [string, string, "see" | "read"][] = [
  ["GET", "/api/snapshot", "see"],
  ["POST", "/api/refresh", "see"],
  ["GET", "/api/config", "see"],
  ["GET", "/api/crew", "see"],
  ["GET", "/api/events", "see"],
  ["GET", "/api/telemetry", "see"],
  ["GET", "/api/tricks", "see"],
  ["GET", "/api/update/check", "see"],
  ["GET", "/api/pane/w1%3Ap1", "read"],
  ["GET", "/api/pane/w1/chat", "read"],
  ["GET", "/api/pane/w1/history", "read"],
  ["GET", "/api/pane/w1/pins", "read"],
  ["GET", "/api/blobs/abc", "read"],
  ["GET", "/api/durable/conversations", "read"],
  ["GET", "/api/durable/conversation/c1/items", "read"],
  ["GET", "/api/send/receipts", "read"],
];

/** Routes no client reaches, of every family, with the method each answers. */
const DEVICE_SAMPLES: readonly [string, string][] = [
  ["POST", "/api/send"],
  ["DELETE", "/api/send/r1"],
  ["POST", "/api/ask/a1"],
  ["POST", "/api/pane/w1/reply"],
  ["POST", "/api/pane/w1/keys"],
  ["POST", "/api/pane/w1/upload"],
  ["POST", "/api/pane/w1/pins"],
  ["DELETE", "/api/pane/w1/held"],
  ["GET", "/api/pane/w1/files"],
  ["GET", "/api/pane/w1/changes"],
  ["GET", "/api/workspace/w1/changes"],
  ["GET", "/api/pane/w1/claude-commands"],
  ["GET", "/api/pane/w1/walky"],
  ["POST", "/api/tab"],
  ["POST", "/api/launch"],
  ["GET", "/api/launchers"],
  ["GET", "/api/sent"],
  ["GET", "/api/folders/browse"],
  ["GET", "/api/accounts"],
  ["GET", "/api/machines"],
  ["POST", "/api/tricks/switch"],
  ["GET", "/api/hill"],
  ["POST", "/api/walky"],
  ["GET", "/api/report/context"],
  ["GET", "/api/surface"],
  ["POST", "/api/subscribe"],
  ["POST", "/api/notifications/prefs"],
  ["POST", "/api/update"],
  ["POST", "/api/update/check"],
  ["POST", "/api/telemetry"],
  ["GET", "/api/stt/host"],
  ["GET", "/api/devices"],
  ["POST", "/api/devices/revoke"],
  ["GET", "/api/pair/approve/x1"],
  ["POST", "/api/pair/approve/x1"],
  ["HEAD", "/api/snapshot"],
  ["GET", "/api/not-a-route"],
];

describe("what a client token reaches", () => {
  test("a client token at read reaches the read routes and nothing else", () => {
    const r = rig();
    for (const [method, path] of CLIENT_SAMPLES) expect({ method, path, denied: front(r, method, path, r.read)?.status ?? null }).toEqual({ method, path, denied: null });
    for (const [method, path] of DEVICE_SAMPLES) expect({ method, path, denied: front(r, method, path, r.read)?.status }).toEqual({ method, path, denied: 403 });
    // A see token reaches only the see rows.
    for (const [method, path, level] of CLIENT_SAMPLES) {
      expect({ path, denied: front(r, method, path, r.see)?.status ?? null }).toEqual({ path, denied: level === "see" ? null : 403 });
    }
    // The phone still reaches everything the front gate lets a device reach.
    for (const [method, path] of DEVICE_SAMPLES) expect(front(r, method, path, PHONE)).toBeNull();
    expect(r.calls.used.length).toBeGreaterThan(0);
  });

  test("a client token cannot pair, mint, list or revoke", () => {
    const r = rig();
    for (const [method, path] of [
      ["GET", "/api/pair/approve/x1"],
      ["POST", "/api/pair/approve/x1"],
      ["GET", "/api/devices"],
      ["POST", "/api/devices/revoke"],
      ["POST", "/api/token"],
      ["GET", "/api/tokens"],
      ["POST", "/api/token/mint"],
      ["POST", "/api/tokens/revoke"],
    ] as const) {
      expect({ path, status: front(r, method, path, r.read)?.status }).toEqual({ path, status: 403 });
    }
  });

  test("a see token gets the local snapshot view, a read token the full body", () => {
    const r = rig();
    const view = (token: string, path: string) => clientLocalView(req("GET", path, token), path, r.gate);
    expect(view(r.see, "/api/snapshot")).toBe(true);
    expect(view(r.read, "/api/snapshot")).toBe(false);
    expect(view(r.see, "/api/config")).toBe(true);
    expect(view(r.read, "/api/config")).toBe(false);
    for (const path of ["/api/tricks", "/api/update/check"]) {
      expect(view(r.see, path)).toBe(true);
      expect(view(r.read, path)).toBe(true);
    }
    expect(view(PHONE, "/api/snapshot")).toBe(false);
    // The four routes that have a local view ask this for a client (pinned by source, as Bun.serve is not stood up).
    const src = readFileSync(join(import.meta.dir, "server.ts"), "utf8");
    expect(src.match(/clientLocalView\(req, pathname, pairingGate\)/gu)?.length).toBe(4);
  });
});

describe("the gate's order for a client token", () => {
  test("a ct_ bearer never reaches the device registry, and a device token never reaches the client store", () => {
    const r = rig();
    expect(guard(req("GET", "/api/snapshot", r.read), config(), "read", r.gate)).toBeNull();
    expect(guard(req("GET", "/api/snapshot", "ct_aaaaaaaa_bad"), config(), "read", r.gate)?.status).toBe(403);
    requestDevice(req("GET", "/api/snapshot", r.read), config(), r.gate);
    pairedLabel(req("GET", "/api/snapshot", r.read), r.gate);
    expect(r.calls.resolve).toBe(0);
    const clientCalls = r.calls.client;
    expect(guard(req("GET", "/api/snapshot", PHONE), config(), "read", r.gate)).toBeNull();
    expect(guard(req("GET", "/api/snapshot", "not-a-known-device-token"), config(), "read", r.gate)?.status).toBe(403);
    expect(r.calls.client).toBe(clientCalls);
  });

  test("a client is never authorised at write or device-read, also with the header gate off", () => {
    const r = rig();
    const cfg = config({ deviceHeader: "" });
    for (const level of ["write", "device-read"] as const) {
      const denied = guard(req("POST", "/api/pane/w1/reply", r.read, { origin: `http://${HOST}` }), cfg, level, r.gate);
      expect(denied?.status).toBe(403);
    }
    const who = requestDevice(req("GET", "/api/snapshot", r.read), cfg, r.gate);
    expect(who).toEqual({ enforced: true, device: "token:orchestrator", authorized: false });
    // The phone, as before, is a writer.
    expect(guard(req("POST", "/api/pane/w1/reply", PHONE, { origin: `http://${HOST}` }), cfg, "write", r.gate)).toBeNull();
  });

  test("pairedLabel is null for a client: no push poll, no tricks watch", () => {
    const r = rig();
    expect(pairedLabel(req("GET", "/api/snapshot", r.read), r.gate)).toBeNull();
    expect(pairedDeviceId(req("GET", "/api/snapshot", r.read), r.gate)).toBeNull();
    expect(pairedLabel(req("GET", "/api/snapshot", PHONE), r.gate)).toBe("phone");
  });

  test("a forward to a member carries token:<name> and runs only after the level check", () => {
    const r = rig();
    // The member is asked only a declared client read: anything else is refused at the lead's front gate.
    expect(front(r, "GET", "/api/pane/w1/chat?host=m1", r.read)).toBeNull();
    expect(front(r, "GET", "/api/pane/w1/files?host=m1", r.read)?.status).toBe(403);
    expect(front(r, "POST", "/api/pane/w1/reply?host=m1", r.read)?.status).toBe(403);
    const device = requestDevice(req("GET", "/api/pane/w1/chat?host=m1", r.read), config(), r.gate).device;
    expect(forwardHeaders(req("GET", "/api/pane/w1/chat", r.read), device).get(DEVICE_HEADER)).toBe("token:orchestrator");
    // The bearer itself never crosses the link.
    expect(forwardHeaders(req("GET", "/api/pane/w1/chat", r.read), device).get("authorization")).toBeNull();
  });

  // Spec 04 makes this true and turns the stub into a test: a member whose header gate is off trusts the
  // lead for every write (bridge/crew/peer-gate.ts `crewGate`), so the lead must never forward a client's write.
  // Failing by design under `bun test --todo` until spec 04 writes it.
  test.todo("a client write is never forwarded to a member whose header gate is off", () => {
    expect("spec 04 has not built client writes").toBe("built");
  });

  test("an unreadable token file is 503 for a client bearer and nothing for a phone", () => {
    const r = rig();
    writeFileSync(join(r.dir, CLIENT_TOKENS_FILENAME), "{ torn");
    expect(guard(req("GET", "/api/snapshot", r.read), config(), "read", r.gate)?.status).toBe(503);
    expect(guard(req("GET", "/api/snapshot", PHONE), config(), "read", r.gate)).toBeNull();
  });

  test("off refuses every client token and no phone", () => {
    const r = rig();
    const file = parseJsonObject(readFileSync(join(r.dir, CLIENT_TOKENS_FILENAME), "utf8")) ?? {};
    writeFileSync(join(r.dir, CLIENT_TOKENS_FILENAME), JSON.stringify({ ...file, off: true }));
    const denied = guard(req("GET", "/api/snapshot", r.read), config(), "read", r.gate);
    expect(denied?.status).toBe(403);
    expect(guard(req("GET", "/api/snapshot", PHONE), config(), "read", r.gate)).toBeNull();
  });
});

describe("bad bearers", () => {
  test("ten bad bearers slow the eleventh", async () => {
    const r = rig();
    const statuses: number[] = [];
    for (let i = 0; i < 11; i++) statuses.push(guard(req("GET", "/api/snapshot", i % 2 === 0 ? "ct_aaaaaaaa_x" : "nobody-at-all"), config(), "read", r.gate)?.status ?? 0);
    expect(statuses.slice(0, 10)).toEqual(Array<number>(10).fill(403));
    expect(statuses[10]).toBe(429);
    const limited = guard(req("GET", "/api/snapshot", "nobody"), config(), "read", r.gate);
    expect(limited?.headers.get("retry-after")).toMatch(/^\d+$/u);
    expect(await limited?.text()).not.toContain("device not paired");
  });

  test("a valid bearer passes from a source in backoff", () => {
    const r = rig();
    for (let i = 0; i < 12; i++) guard(req("GET", "/api/snapshot", "nobody"), config(), "read", r.gate);
    expect(guard(req("GET", "/api/snapshot", "nobody"), config(), "read", r.gate)?.status).toBe(429);
    expect(guard(req("GET", "/api/snapshot", PHONE), config(), "read", r.gate)).toBeNull();
    expect(guard(req("GET", "/api/snapshot", r.read), config(), "read", r.gate)).toBeNull();
  });
});

describe("the Origin rule for bearer requests", () => {
  test("a bearer write with no Origin passes the origin rule and still needs its level", async () => {
    const r = rig();
    const cfg = config();
    // No Origin, a non-loopback Host: the origin rule is skipped for a valid client token...
    expect(checkAccess(req("POST", "/api/refresh", r.read), cfg, "write", { bearerClient: true })).toEqual({ ok: true });
    // ...and the level still decides: a read client cannot write.
    const denied = guard(req("POST", "/api/pane/w1/reply", r.read), cfg, "write", r.gate);
    expect(denied?.status).toBe(403);
    expect(await denied?.text()).toBe("this token's level does not reach this route");
    // A device token keeps today's rule; a present Origin still must match; the Host allowlist stays.
    expect(checkAccess(req("POST", "/api/pane/w1/reply", PHONE), cfg, "write")).toEqual({ ok: false, reason: "origin required" });
    expect(checkAccess(req("POST", "/api/refresh", r.read, { origin: "http://evil.example" }), cfg, "write", { bearerClient: true })).toEqual({ ok: false, reason: "cross-origin rejected" });
    expect(checkAccess(new Request("http://evil.example/api/refresh", { method: "POST", headers: { host: "evil.example" } }), cfg, "write", { bearerClient: true })).toEqual({ ok: false, reason: "host not allowed" });
    // An unknown ct_ bearer gets no exemption.
    expect(guard(req("POST", "/api/pane/w1/reply", "ct_aaaaaaaa_x"), cfg, "write", r.gate)?.status).toBe(403);
  });

  test("no Origin exemption on /api/pair, also with a ct_ bearer", () => {
    const r = rig();
    // `/api/pair` asks `checkAccess` itself, with no flag (server.ts): a client token buys nothing there.
    expect(checkAccess(req("POST", "/api/pair", r.read), config(), "write")).toEqual({ ok: false, reason: "origin required" });
    expect(front(r, "POST", "/api/pair", r.read)).toBeNull();
    const src = readFileSync(join(import.meta.dir, "server.ts"), "utf8");
    expect(src).toContain('const gate = checkAccess(req, cfg, "write");\n        if (!gate.ok) return text(gate.reason, 403);');
    expect(src.match(/bearerClient: client\?\.kind === "client"/gu)?.length).toBe(1);
  });
});

describe("attribution", () => {
  test("an audit line written during a client's request names it, never its token", () => {
    const r = rig();
    const lines: string[] = [];
    runAsClient({ name: "orchestrator", id: "abcdefgh", claims: "my-agent" }, () => {
      lines.push(formatAuditLine({ action: "stt.model.read", device: "token:orchestrator", via: "token", client: { name: "orchestrator", id: "abcdefgh", claims: "my-agent" } }, 0));
    });
    expect(JSON.parse(lines[0]!)).toMatchObject({ via: "token", client: { name: "orchestrator", id: "abcdefgh", claims: "my-agent" }, device: "token:orchestrator" });
    const secret = r.read.split("_").slice(2).join("_");
    expect(lines[0]).not.toContain(secret);
  });
});
