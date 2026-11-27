import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { HTTP_ROUTES, httpRouteOf, type HttpRoute } from "./api/http-routes.ts";
import { ClientTokenStore, EMPTY_CLIENT_TOKENS, fileClientTokensIo, mintClientToken, writeClientTokensFile, type ClientTokenFile } from "./client-tokens.ts";
import { loadConfig, type Config } from "./config.ts";
import { DEVICES_FILENAME, filePairingIo, PairingStore, sha256Hex } from "./pairing.ts";
import { apiFrontGate, browserPairingGate, guard, isOpenApiRoute, type PairingGate } from "./server.ts";

// ── A `send` TOKEN AT THE GATES (M109 spec 04) ─────────────────────────────────────────────────
// `apiFrontGate` and `guard` with a real device registry and a real token file: the whole rights table, both
// gates, for a `see`, a `read`, a `send` and an owner token. The routes themselves are walky/client-send.test.ts.

const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

const PHONE = "phone-token-placeholder-0000000000000000000";
const HOST = "collie.example";

function config(): Config {
  return { ...loadConfig({ HOME: "/tmp/collie-send-gate-home" }), publicHosts: [HOST] };
}

interface Rig {
  readonly gate: PairingGate;
  readonly see: string;
  readonly read: string;
  readonly send: string;
  readonly owner: string;
}

interface Minted {
  readonly file: ClientTokenFile;
  readonly token: string;
}

function mint(file: ClientTokenFile, name: string, level: "see" | "read", owner = false): Minted {
  const request = { name, level, now: Date.now(), lifetimeMs: 86_400_000 };
  const made = mintClientToken(file, owner ? { ...request, owner: true } : request);
  if (!made.ok) throw new Error(made.reason);
  return { file: made.file, token: made.token };
}

function rig(): Rig {
  const dir = mkdtempSync(join(tmpdir(), "collie-send-gate-"));
  dirs.push(dir);
  const now = Date.now();
  writeFileSync(join(dir, DEVICES_FILENAME), JSON.stringify({ devices: [{ label: "phone", tokenHash: sha256Hex(PHONE), createdAt: now, lastSeenAt: now }] }));
  const a = mint(EMPTY_CLIENT_TOKENS, "watcher", "see");
  const b = mint(a.file, "reader", "read");
  const c = mint(b.file, "build-bot", "read");
  const d = mint(c.file, "desk-tui", "read", true);
  // The file says `send` for the bot: what `collie token mint --level send` writes.
  writeClientTokensFile(dir, { ...d.file, tokens: d.file.tokens.map((t) => (t.name === "build-bot" ? { ...t, level: "send" } : t)) });
  const clients = new ClientTokenStore(fileClientTokensIo(dir));
  const base = browserPairingGate(new PairingStore(filePairingIo(dir)), undefined, () => "127.0.0.1", "127.0.0.1");
  return { gate: { ...base, client: (token) => clients.resolve(token) }, see: a.token, read: b.token, send: c.token, owner: d.token };
}

function req(method: string, path: string, token: string): Request {
  return new Request(`http://${HOST}${path}`, { method, headers: { host: HOST, authorization: `Bearer ${token}` } });
}

const front = (r: Rig, method: string, path: string, token: string): number | null => apiFrontGate(req(method, path, token), new URL(`http://x${path}`).pathname, config(), r.gate)?.status ?? null;
const guarded = (r: Rig, method: string, path: string, token: string, level: "read" | "write" | "device-read"): number | null => guard(req(method, path, token), config(), level, r.gate)?.status ?? null;

/** Sample paths of a row's pattern, each one that this row decides (the first row that matches). */
function samplesOf(row: HttpRoute): readonly (readonly [string, string])[] {
  const base = row.path.source
    .replace(/^\^/u, "")
    .replace(/\$$/u, "")
    .replaceAll("[^/]+", "w1")
    .replace(/\(\?:([a-z-]+)(?:\|[a-z|-]+)?\)/gu, "$1")
    .replaceAll("\\/", "/")
    .replaceAll("\\.", ".");
  const paths = base.includes("(?:/.*)?") ? [base.replace("(?:/.*)?", ""), base.replace("(?:/.*)?", "/zz/yy")] : [base];
  const methods = row.methods === "*" ? ["GET", "POST", "DELETE", "PUT"] : row.methods;
  return methods.flatMap((method) => paths.filter((path) => httpRouteOf(path, method) === row).map((path) => [method, path] as const));
}

const SEND_ROWS = HTTP_ROUTES.filter((row) => row.level === "send");
const DEVICE_ROWS = HTTP_ROUTES.filter((row) => row.level === "device" && row.path.source !== "^\\/api\\/health$");

describe("a send token at the gates", () => {
  test("the send rows are a program's message, its mailbox and its own asks, and nothing else", () => {
    expect(SEND_ROWS.flatMap(samplesOf)).toEqual([
      ["POST", "/api/pane/w1/message"],
      ["GET", "/api/client/inbox"],
      ["POST", "/api/client/ask"],
      ["GET", "/api/client/ask/w1"],
      ["DELETE", "/api/client/ask/w1"],
    ]);
    // No send row is an owner row, and the send rows sit before every device family.
    expect(SEND_ROWS.some((row) => row.owner === true)).toBe(false);
    const firstDevice = HTTP_ROUTES.findIndex((row) => row.level === "device");
    for (const row of SEND_ROWS) expect(HTTP_ROUTES.indexOf(row)).toBeLessThan(firstDevice);
  });

  test("a read token is refused on every send row, at both gates", () => {
    const r = rig();
    for (const [method, path] of SEND_ROWS.flatMap(samplesOf)) {
      const level = method === "GET" ? "read" : "write";
      for (const [who, token] of [
        ["see", r.see],
        ["read", r.read],
        ["owner", r.owner],
      ] as const) {
        expect({ who, method, path, front: front(r, method, path, token) }).toEqual({ who, method, path, front: 403 });
        expect({ who, method, path, guard: guarded(r, method, path, token, level) }).toEqual({ who, method, path, guard: 403 });
        expect({ who, method, path, guard: guarded(r, method, path, token, "read") }).toEqual({ who, method, path, guard: 403 });
      }
      // The send token passes both gates there.
      expect({ method, path, front: front(r, method, path, r.send), guard: guarded(r, method, path, r.send, level) }).toEqual({ method, path, front: null, guard: null });
    }
  });

  test("a send token is refused on every owner row and every device row", () => {
    const r = rig();
    const samples = DEVICE_ROWS.flatMap(samplesOf);
    // Every device family is reached by a sample, the owner rows included.
    expect(new Set(samples.map(([method, path]) => httpRouteOf(path, method))).size).toBe(DEVICE_ROWS.length);
    for (const [method, path] of samples) {
      // `POST /api/pair` is open to every caller before any gate (an unpaired phone's first step); `guard` below still refuses it.
      if (!isOpenApiRoute(path, method)) expect({ method, path, front: front(r, method, path, r.send) }).toEqual({ method, path, front: 403 });
      for (const level of ["read", "write", "device-read"] as const) expect({ method, path, level, guard: guarded(r, method, path, r.send, level) }).toEqual({ method, path, level, guard: 403 });
    }
  });

  test("a send token is a read token plus the send rows: its reads pass, and a write passes only on a send row", () => {
    const r = rig();
    for (const row of HTTP_ROUTES.filter((one) => one.level === "see" || one.level === "read")) {
      for (const [method, path] of samplesOf(row)) {
        expect({ method, path, front: front(r, method, path, r.send), guard: guarded(r, method, path, r.send, "read") }).toEqual({ method, path, front: null, guard: null });
        // A read row is never a write for it.
        expect({ method, path, write: guarded(r, method, path, r.send, "write") }).toEqual({ method, path, write: 403 });
      }
    }
    // An unknown route is a refusal for it, as for every client.
    expect(front(r, "POST", "/api/not-a-route", r.send)).toBe(403);
    expect(front(r, "POST", "/api/token", r.send)).toBe(403);
  });

  test("the read token's reach is what it was: every see and read row, no write", () => {
    const r = rig();
    for (const row of HTTP_ROUTES.filter((one) => one.level === "see" || one.level === "read")) {
      for (const [method, path] of samplesOf(row)) expect({ method, path, front: front(r, method, path, r.read), guard: guarded(r, method, path, r.read, "read") }).toEqual({ method, path, front: null, guard: null });
    }
  });
});
