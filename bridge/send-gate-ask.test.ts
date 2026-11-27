import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { HTTP_ROUTES, httpRouteOf } from "./api/http-routes.ts";
import { ClientTokenStore, EMPTY_CLIENT_TOKENS, fileClientTokensIo, mintClientToken, writeClientTokensFile } from "./client-tokens.ts";
import { loadConfig, type Config } from "./config.ts";
import { DEVICES_FILENAME, filePairingIo, PairingStore, sha256Hex } from "./pairing.ts";
import { apiFrontGate, browserPairingGate, guard, type PairingGate } from "./server.ts";

// ── A `send` TOKEN NEVER ANSWERS (M109 spec 04, build 2) ─────────────────────────────────────────
// A program may put a question on the person's phone, but it can never answer anything: not a permission
// dialog, not an agent's ask, not its own ask or another program's. Every answer row stays `device` (the
// owner's client reaches the dialog rows, spec 04a, and no row of the Hill). Both gates, with a real token
// file: `apiFrontGate` before any route, and `guard` at the route.

const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

const PHONE = "phone-token-placeholder-0000000000000000000";
const HOST = "collie.example";

function config(): Config {
  return { ...loadConfig({ HOME: "/tmp/collie-send-gate-ask-home" }), publicHosts: [HOST] };
}

interface Rig {
  readonly gate: PairingGate;
  readonly send: string;
}

function rig(): Rig {
  const dir = mkdtempSync(join(tmpdir(), "collie-send-gate-ask-"));
  dirs.push(dir);
  const now = Date.now();
  writeFileSync(join(dir, DEVICES_FILENAME), JSON.stringify({ devices: [{ label: "phone", tokenHash: sha256Hex(PHONE), createdAt: now, lastSeenAt: now }] }));
  const made = mintClientToken(EMPTY_CLIENT_TOKENS, { name: "nightly-report", level: "read", now, lifetimeMs: 86_400_000 });
  if (!made.ok) throw new Error(made.reason);
  // The file says `send`: what `collie token mint --level send` writes.
  writeClientTokensFile(dir, { ...made.file, tokens: made.file.tokens.map((t) => ({ ...t, level: "send" })) });
  const clients = new ClientTokenStore(fileClientTokensIo(dir));
  const base = browserPairingGate(new PairingStore(filePairingIo(dir)), undefined, () => "127.0.0.1", "127.0.0.1");
  return { gate: { ...base, client: (token) => clients.resolve(token) }, send: made.token };
}

function req(method: string, path: string, token: string): Request {
  return new Request(`http://${HOST}${path}`, { method, headers: { host: HOST, authorization: `Bearer ${token}` } });
}

/** Every route that answers: a dialog, a durable agent's ask, one Hill answer, one Send, and the clears. */
const ANSWER_ROWS: readonly (readonly [string, string])[] = [
  ["POST", "/api/hill/answer"],
  ["POST", "/api/hill/answers"],
  ["POST", "/api/hill/clear"],
  ["POST", "/api/hill/clear/spoken"],
  ["POST", "/api/hill/switch"],
  ["POST", "/api/ask/ask_1"],
  ["POST", "/api/pane/w1/answer"],
  ["POST", "/api/client/ask/ak_aaaaaaaaaaaa/answer"],
  ["POST", "/api/client/ask/ak_aaaaaaaaaaaa"],
  ["PUT", "/api/client/ask/ak_aaaaaaaaaaaa"],
  ["POST", "/api/client/answers"],
];

describe("a send token never answers", () => {
  test("a send token is refused on every ask-answer row, at both gates", () => {
    const r = rig();
    for (const [method, path] of ANSWER_ROWS) {
      const row = httpRouteOf(path, method);
      expect({ method, path, level: row?.level ?? "none" }).toEqual({ method, path, level: "device" });
      const front = apiFrontGate(req(method, path, r.send), new URL(`http://x${path}`).pathname, config(), r.gate)?.status ?? null;
      expect({ method, path, front }).toEqual({ method, path, front: 403 });
      for (const level of ["read", "write", "device-read"] as const) {
        const guarded = guard(req(method, path, r.send), config(), level, r.gate)?.status ?? null;
        expect({ method, path, level, guard: guarded }).toEqual({ method, path, level, guard: 403 });
      }
    }
  });

  test("no row of the Hill or of an answer is a client row or an owner row", () => {
    for (const row of HTTP_ROUTES) {
      if (row.level === "device") continue;
      for (const [method, path] of ANSWER_ROWS) expect(row.path.test(path) && (row.methods === "*" || row.methods.includes(method))).toBe(false);
    }
    expect(HTTP_ROUTES.filter((row) => row.owner === true && /hill/u.test(row.path.source))).toEqual([]);
  });
});
