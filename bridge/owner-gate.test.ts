import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { HTTP_ROUTES, ownerMay } from "./api/http-routes.ts";
import { formatAuditLine } from "./audit.ts";
import { ClientTokenStore, coerceClientTokens, EMPTY_CLIENT_TOKENS, fileClientTokensIo, mintClientToken, writeClientTokensFile } from "./client-tokens.ts";
import { loadConfig, type Config } from "./config.ts";
import { DOOR_ROUTES } from "./door/routes.ts";
import { DEVICES_FILENAME, filePairingIo, PairingStore, sha256Hex } from "./pairing.ts";
import { apiFrontGate, browserPairingGate, clientLocalView, clientOf, clientRecordOf, guard, type PairingGate, requestDevice } from "./server.ts";
import { parseJsonObject } from "../web/src/lib/json.ts";

// ── THE OWNER'S CLIENT AT THE GATE (M109 spec 04a) ─────────────────────────────────────────────
// `apiFrontGate` and `guard` with a real device registry and a real client token file in a scratch state
// folder: a paired phone, an owner token and a plain `read` token. The routes themselves are
// owner-client.test.ts.

const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

const PHONE = "phone-token-placeholder-0000000000000000000";
const HOST = "collie.example";

function config(overrides: Partial<Config> = {}): Config {
  return { ...loadConfig({ HOME: "/tmp/collie-owner-gate-home" }), publicHosts: [HOST], ...overrides };
}

interface Rig {
  gate: PairingGate;
  owner: string;
  see: string;
  read: string;
  send: string;
  control: string;
}

function rig(): Rig {
  const dir = mkdtempSync(join(tmpdir(), "collie-owner-gate-"));
  dirs.push(dir);
  const now = Date.now();
  writeFileSync(join(dir, DEVICES_FILENAME), JSON.stringify({ devices: [{ label: "phone", tokenHash: sha256Hex(PHONE), createdAt: now, lastSeenAt: now }] }));
  const a = mintClientToken(EMPTY_CLIENT_TOKENS, { name: "desk-tui", level: "read", owner: true, now, lifetimeMs: 86_400_000 });
  if (!a.ok) throw new Error(a.reason);
  const s = mintClientToken(a.file, { name: "watcher", level: "see", now, lifetimeMs: 86_400_000 });
  if (!s.ok) throw new Error(s.reason);
  const b = mintClientToken(s.file, { name: "orchestrator", level: "read", now, lifetimeMs: 86_400_000 });
  if (!b.ok) throw new Error(b.reason);
  const c = mintClientToken(b.file, { name: "sender", level: "send", now, lifetimeMs: 86_400_000 });
  if (!c.ok) throw new Error(c.reason);
  const d = mintClientToken(c.file, { name: "controller", level: "control", now, lifetimeMs: 86_400_000 });
  if (!d.ok) throw new Error(d.reason);
  writeClientTokensFile(dir, d.file);
  const clients = new ClientTokenStore(fileClientTokensIo(dir));
  const base = browserPairingGate(new PairingStore(filePairingIo(dir)), undefined, () => "127.0.0.1", "127.0.0.1");
  const gate: PairingGate = { ...base, client: (token) => clients.resolve(token) };
  return { gate, owner: a.token, see: s.token, read: b.token, send: c.token, control: d.token };
}

function req(method: string, path: string, token: string | null, headers: { readonly [name: string]: string } = {}): Request {
  const h = new Headers({ host: HOST, ...headers });
  if (token !== null) h.set("authorization", `Bearer ${token}`);
  return new Request(`http://${HOST}${path}`, { method, headers: h });
}

const front = (r: Rig, method: string, path: string, token: string, cfg = config()) => apiFrontGate(req(method, path, token), new URL(`http://x${path}`).pathname, cfg, r.gate);

/** A sample path of a row's pattern: every id segment as `w1`. */
function sampleOf(re: RegExp): string {
  return re.source.replace(/^\^/u, "").replace(/\$$/u, "").replaceAll("[^/]+", "w1").replaceAll("\\/", "/").replaceAll("\\.", ".");
}

const OWNER_ROWS = HTTP_ROUTES.filter((r) => r.owner === true).flatMap((r) => (r.methods === "*" ? [] : r.methods.map((m) => [m, sampleOf(r.path)] as const)));

/** The rows the spec names, as method and sample path, in its order. */
const SPEC_ROWS: readonly (readonly [string, string])[] = [
  ["POST", "/api/send"],
  ["DELETE", "/api/send/w1"],
  ["DELETE", "/api/pane/w1/held"],
  ["POST", "/api/pane/w1/reply"],
  ["POST", "/api/pane/w1/keys"],
  ["POST", "/api/pane/w1/send"],
  ["POST", "/api/ask/w1"],
  ["POST", "/api/pane/w1/answer"],
  ["GET", "/api/launchers"],
  ["GET", "/api/folders"],
  ["GET", "/api/folders/complete"],
  ["POST", "/api/launch"],
  ["POST", "/api/pane/w1/close"],
  ["POST", "/api/tab/w1/close"],
  ["POST", "/api/pane/w1/abort"],
  ["GET", "/api/pane/w1/files"],
  ["GET", "/api/pane/w1/files/image"],
  ["POST", "/api/pane/w1/files/exist"],
  // Owner rows by their own ADRs, after the spec (2026-12-02): the seen mark (ADR 0201) and the order (ADR 0202).
  ["POST", "/api/pane/w1/seen"],
  ["POST", "/api/order"],
  // ADR 0205: a person's parent choice, with the rights of a move.
  ["POST", "/api/pane/w1/parent"],
  // Issue #938: Changes (pane and space), pane uploads, and the composer command list.
  ["GET", "/api/pane/w1/changes"],
  ["GET", "/api/workspace/w1/changes"],
  ["POST", "/api/pane/w1/upload"],
  ["GET", "/api/pane/w1/claude-commands"],
];

/** What the owner's client must never reach, by family, with the method each answers. */
const NEVER: readonly (readonly [string, string])[] = [
  // pairing and devices
  ["GET", "/api/pair/approve/x1"],
  ["POST", "/api/pair/approve/x1"],
  ["GET", "/api/devices"],
  ["POST", "/api/devices/revoke"],
  // tokens (no route exists; the table answers no)
  ["POST", "/api/token"],
  ["GET", "/api/tokens"],
  // crew trust and machines
  ["POST", "/api/crew"],
  ["POST", "/api/machines/alerts"],
  // updates
  ["POST", "/api/update"],
  ["POST", "/api/update/check"],
  ["POST", "/api/update/rollback"],
  ["POST", "/api/update/line"],
  // config writes
  ["POST", "/api/config"],
  ["POST", "/api/launchers/added"],
  ["POST", "/api/launchers/added/remove"],
  ["POST", "/api/launch/recent/clear"],
  ["POST", "/api/folders/star"],
  ["PUT", "/api/stt/host"],
  ["POST", "/api/accounts"],
  ["POST", "/api/worktree/folder/set"],
  // tricks, the Hill, views, WalkyTalky
  ["POST", "/api/tricks/switch"],
  ["POST", "/api/tricks/tap"],
  ["POST", "/api/hill/answer"],
  ["POST", "/api/trick-views/switch"],
  ["POST", "/api/walky"],
  // push
  ["POST", "/api/subscribe"],
  ["POST", "/api/notifications/prefs"],
  // every other pane write
  ["POST", "/api/pane/w1/rename"],
  ["POST", "/api/pane/w1/focus"],
  ["POST", "/api/pane/w1/clear"],
  ["POST", "/api/pane/w1/dequeue"],
  ["POST", "/api/pane/w1/action"],
  ["POST", "/api/pane/w1/arrived"],
  ["POST", "/api/pane/w1/pins"],
  ["POST", "/api/tab/w1/rename"],
  ["POST", "/api/space/w1/rename"],
  ["POST", "/api/tab"],
  ["POST", "/api/workspace"],
  ["POST", "/api/worktree"],
  // reads the spec does not name
  ["GET", "/api/pane/w1/subagent/a1"],
  ["GET", "/api/workspace/w1/files"],
  ["GET", "/api/folders/browse"],
  ["GET", "/api/sent"],
  ["GET", "/api/hill"],
  ["GET", "/api/surface"],
  // a method the owner rows do not name
  ["HEAD", "/api/launchers"],
  ["GET", "/api/launch"],
  ["PUT", "/api/launch"],
  ["GET", "/api/pane/w1/close"],
  ["POST", "/api/pane/w1/files"],
  ["DELETE", "/api/pane/w1/keys"],
  ["GET", "/api/pane/w1/upload"],
  ["POST", "/api/pane/w1/changes"],
  ["POST", "/api/workspace/w1/changes"],
  ["POST", "/api/pane/w1/claude-commands"],
  // a longer path under an owner row
  ["GET", "/api/pane/w1/files/image/x"],
  ["POST", "/api/launch/check"],
  ["GET", "/api/not-a-route"],
];

describe("the owner's client at the gate", () => {
  test("the owner rows are exactly the ones the spec names", () => {
    expect(OWNER_ROWS.map(([m, p]) => `${m} ${p}`).toSorted()).toEqual(SPEC_ROWS.map(([m, p]) => `${m} ${p}`).toSorted());
    // Every owner row is a `device` row: no other client reaches it by its level.
    expect(HTTP_ROUTES.filter((r) => r.owner === true).every((r) => r.level === "device")).toBe(true);
    // The door's write rows are owner rows, method and sample for method and sample.
    for (const d of DOOR_ROUTES.filter((x) => x.write)) expect({ door: d.path.source, owner: ownerMay(sampleOf(d.path), d.method) }).toEqual({ door: d.path.source, owner: true });
  });

  test("an owner token reaches its rows and the client rows, at full body, and a write passes only there", () => {
    const r = rig();
    for (const [method, path] of SPEC_ROWS) {
      expect({ method, path, front: front(r, method, path, r.owner)?.status ?? null }).toEqual({ method, path, front: null });
      for (const level of ["write", "device-read"] as const) expect({ method, path, level, guard: guard(req(method, path, r.owner), config(), level, r.gate)?.status ?? null }).toEqual({ method, path, level, guard: null });
    }
    for (const path of ["/api/snapshot", "/api/config", "/api/pane/w1/chat", "/api/events", "/api/send/receipts"]) expect({ path, front: front(r, "GET", path, r.owner)?.status ?? null }).toEqual({ path, front: null });
    // Full body where a `read` client gets it; the local-always views stay the view (no trick part, no log tail).
    expect(clientLocalView(req("GET", "/api/snapshot", r.owner), "/api/snapshot", r.gate)).toBe(false);
    expect(clientLocalView(req("GET", "/api/config", r.owner), "/api/config", r.gate)).toBe(false);
    expect(clientLocalView(req("GET", "/api/tricks", r.owner), "/api/tricks", r.gate)).toBe(true);
    expect(clientLocalView(req("GET", "/api/update/check", r.owner), "/api/update/check", r.gate)).toBe(true);
  });

  test("an owner token is refused on pairing, devices, tokens, trust, update, config writes, tricks, push", () => {
    const r = rig();
    for (const [method, path] of NEVER) {
      expect({ method, path, front: front(r, method, path, r.owner)?.status }).toEqual({ method, path, front: 403 });
      // And the second wall: `guard` refuses it at write and device-read on those paths too.
      for (const level of ["write", "device-read"] as const) expect({ method, path, level, guard: guard(req(method, path, r.owner), config(), level, r.gate)?.status }).toEqual({ method, path, level, guard: 403 });
    }
  });

  test("see, read, send and control tokens are refused on every owner row", () => {
    const r = rig();
    expect(OWNER_ROWS.length).toBe(SPEC_ROWS.length);
    for (const [who, token] of [["see", r.see], ["read", r.read], ["send", r.send], ["control", r.control]] as const) {
      for (const [method, path] of OWNER_ROWS) {
        expect({ who, method, path, front: front(r, method, path, token)?.status }).toEqual({ who, method, path, front: 403 });
        for (const level of ["read", "write", "device-read"] as const) {
          expect({ who, method, path, level, guard: guard(req(method, path, token), config(), level, r.gate)?.status }).toEqual({ who, method, path, level, guard: 403 });
        }
      }
    }
  });

  test("the header-device gate does not block an owner token and still blocks an unlisted device", async () => {
    const r = rig();
    const cfg = config({ deviceHeader: "x-collie-device", deviceAllowlist: ["desk"] });
    // The owner's client, with no header and with an unlisted one: the token is the credential.
    expect(guard(req("POST", "/api/pane/w1/keys", r.owner), cfg, "write", r.gate)).toBeNull();
    expect(guard(req("POST", "/api/pane/w1/keys", r.owner, { "x-collie-device": "stranger" }), cfg, "write", r.gate)).toBeNull();
    expect(guard(req("POST", "/api/pane/w1/upload", r.owner), cfg, "write", r.gate)).toBeNull();
    expect(guard(req("GET", "/api/pane/w1/files", r.owner), cfg, "device-read", r.gate)).toBeNull();
    expect(guard(req("GET", "/api/pane/w1/changes", r.owner), cfg, "device-read", r.gate)).toBeNull();
    expect(guard(req("GET", "/api/workspace/w1/changes", r.owner), cfg, "device-read", r.gate)).toBeNull();
    expect(guard(req("GET", "/api/pane/w1/claude-commands", r.owner), cfg, "device-read", r.gate)).toBeNull();
    // Off its rows the header changes nothing for it.
    expect(guard(req("POST", "/api/pane/w1/rename", r.owner, { "x-collie-device": "desk" }), cfg, "write", r.gate)?.status).toBe(403);
    // The phone: an unlisted or missing header is refused, the listed one passes, as before.
    const refused = async (headers: Record<string, string>) => guard(req("POST", "/api/pane/w1/keys", PHONE, { origin: `http://${HOST}`, ...headers }), cfg, "write", r.gate)?.text();
    expect(await refused({ "x-collie-device": "stranger" })).toBe("device not authorised");
    expect(await refused({})).toBe("device not authorised");
    expect(guard(req("POST", "/api/pane/w1/keys", PHONE, { "x-collie-device": "desk", origin: `http://${HOST}` }), cfg, "write", r.gate)).toBeNull();
    // The owner's client is never a device: no name a header allowlist holds, never authorised by it.
    expect(requestDevice(req("POST", "/api/pane/w1/keys", r.owner, { "x-collie-device": "desk" }), cfg, r.gate)).toEqual({ enforced: true, device: "token:desk-tui", authorized: false });
  });

  test("a write under a mount reads the routed path: the owner row passes, any other is refused", () => {
    const r = rig();
    const cfg = config({ basePath: "/collie/" });
    expect(guard(req("POST", "/collie/api/launch", r.owner), cfg, "write", r.gate)).toBeNull();
    expect(guard(req("POST", "/collie/api/tab", r.owner), cfg, "write", r.gate)?.status).toBe(403);
    // Unmounted, the mount's own prefix is no owner row.
    expect(guard(req("POST", "/collie/api/launch", r.owner), config(), "write", r.gate)?.status).toBe(403);
  });

  test("the audit record says owner, with the name and the id, never the token", () => {
    const r = rig();
    const request = req("POST", "/api/pane/w1/keys", r.owner, { "collie-caller": "collie-tui/0.0.11" });
    const client = clientOf(request, r.gate);
    expect(client?.owner).toBe(true);
    const record = clientRecordOf(client!, request);
    expect(record).toEqual({ kind: "owner", name: "desk-tui", id: client!.id, claims: "collie-tui/0.0.11" });
    const line = formatAuditLine({ action: "keys", via: "token", client: record, detail: {} }, 0, "preview");
    expect(parseJsonObject(line)?.client).toEqual({ kind: "owner", name: "desk-tui", id: client!.id, claims: "collie-tui/0.0.11" });
    expect(line).not.toContain(r.owner.slice(12));
    // A plain client's record has no kind, as in spec 01.
    const plain = clientOf(req("GET", "/api/snapshot", r.read), r.gate);
    expect(clientRecordOf(plain!, req("GET", "/api/snapshot", r.read)).kind).toBeUndefined();
  });

  test("the file: an owner entry is read at read only, and any other owner value is a plain client", () => {
    const hash = "a".repeat(64);
    const entry = (over: Record<string, string | boolean | number>) => ({ id: "abcdefgh", name: "desk", level: "read", tokenHash: hash, createdAt: 1, expiresAt: null, ...over });
    expect(coerceClientTokens({ tokens: [entry({ owner: true })] }).tokens[0]?.owner).toBe(true);
    // An owner at another level is no entry this build writes: dropped whole, never a control token.
    expect(coerceClientTokens({ tokens: [entry({ owner: true, level: "control" })] }).tokens).toEqual([]);
    expect(coerceClientTokens({ tokens: [entry({ owner: true, level: "see" })] }).tokens).toEqual([]);
    // A malformed owner value is the smaller reach.
    for (const owner of ["yes", 1, false]) expect(coerceClientTokens({ tokens: [entry({ owner })] }).tokens[0]?.owner).toBeUndefined();
    // A mint with --owner is at read, and an owner mint at another level is refused.
    const made = mintClientToken(EMPTY_CLIENT_TOKENS, { name: "desk", level: "read", owner: true, now: 1, lifetimeMs: null });
    expect(made.ok && made.entry.owner).toBe(true);
    expect(mintClientToken(EMPTY_CLIENT_TOKENS, { name: "desk", level: "control", owner: true, now: 1, lifetimeMs: null })).toEqual({ ok: false, reason: "level-not-in-build" });
  });
});
