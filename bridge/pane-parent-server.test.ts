import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { ActivityLedger } from "./activity.ts";
import { HTTP_ROUTES } from "./api/http-routes.ts";
import { AuditLog } from "./audit.ts";
import { ClientTokenStore, EMPTY_CLIENT_TOKENS, fileClientTokensIo, mintClientToken, writeClientTokensFile, type ClientTokenFile } from "./client-tokens.ts";
import { loadConfig } from "./config.ts";
import type { JsonObject } from "./json.ts";
import { declareCapabilities } from "./mux/capabilities.ts";
import { NotifyPrefsStore } from "./notify-prefs.ts";
import { PaneParentStore } from "./pane-parent-store.ts";
import { filePairingIo, PairingStore } from "./pairing.ts";
import { Push } from "./push.ts";
import { startServer } from "./server.ts";
import { SessionRegistry, type SessionParts } from "./sessions.ts";
import { Snooze } from "./snooze.ts";
import type { AgentView } from "./types.ts";
import type { UpdateMonitor } from "./update.ts";
import { asJsonObject, parseJsonObject } from "../web/src/lib/json.ts";

// `POST /api/pane/<id>/parent` (ADR 0205) on the real front door, an ephemeral loopback port, a scratch state
// folder and an engine that never polls: `paneRelation: 2` in `/api/config`, the receipt store (once per request
// id, `409 relation.id_reused`), the gate of a move (a paired device and the owner's client; a `see`, `read`,
// `send` and `control` token do not; a device the header gate holds read only does not), an audit line of ids
// only, and a bridge with no store (`404 relation.unavailable`, `paneRelation: 1`). The route's own rules are
// pane-parent-route.test.ts.

function stubPart<T>(impl: Partial<T>): T {
  // SAFETY: the routes asked here reach only the members each stub names.
  return impl as T;
}

/** Three panes of one space. `p3` carries a program's tag with a role, so a root over it is stored. */
const PANES = [
  // SAFETY: the parent route reads only `paneId`, `workspaceId`, the claim and the relation of a pane.
  { paneId: "p1", tabId: "t1", workspaceId: "w1", workspaceNumber: 1 } as AgentView,
  // SAFETY: as above.
  { paneId: "p2", tabId: "t1", workspaceId: "w1", workspaceNumber: 1 } as AgentView,
  // SAFETY: as above.
  { paneId: "p3", tabId: "t1", workspaceId: "w1", workspaceNumber: 1, relationClaim: { ageMs: 0, tag: { id: "kid", parent: "boss", role: "a-private-word" } } } as AgentView,
];

function parts(applied: string[]): () => SessionParts {
  return () => ({
    herdr: stubPart<SessionParts["herdr"]>({ capabilities: declareCapabilities({ supports: [], topologyLatency: { kind: "push" } }) }),
    engine: stubPart<SessionParts["engine"]>({
      current: () => ({ agents: PANES, shellPanes: [], workspaces: [], tabs: [], bridge: "connected" }),
      noteAttention: () => undefined,
      onUpdate: () => () => undefined,
      pokeNow: () => undefined,
      applyOrderNow: () => undefined,
      applyRelationsNow: () => {
        applied.push("apply");
      },
      stop: () => undefined,
    }),
    poker: stubPart<SessionParts["poker"]>({ stop: () => undefined }),
    notifications: stubPart<SessionParts["notifications"]>({ clearAll: () => undefined }),
  });
}

type Level = "see" | "read" | "send" | "control";

function mint(file: ClientTokenFile, name: string, level: Level, owner = false) {
  const request = { name, level, now: Date.now(), lifetimeMs: 86_400_000 };
  const made = mintClientToken(file, owner ? { ...request, level: "read" as const, owner: true } : request);
  if (!made.ok) throw new Error(made.reason);
  return { file: made.file, token: made.token };
}

const updateMonitor: Pick<UpdateMonitor, "status"> = {
  status: () => ({ current: "1.0.0", latest: "1.0.0", latestUrl: null, releaseAvailable: false, majorAvailable: null, majorUrl: null, installKind: "binary", dismissedVersion: null, dismissedCrewVersion: null, bridgeStale: false, restartNeeded: false, checkedAt: null }),
};

/** One bridge on a loopback port, with or without the parent store, and a header gate that holds `tablet` read only. */
async function bridge(stateDir: string, parents: PaneParentStore | undefined, lines: string[], applied: string[]) {
  const cfg = { ...loadConfig({ HOME: stateDir, COLLIE_STATE_DIR: stateDir, COLLIE_DEVICE_HEADER: "x-device-id", COLLIE_DEVICE_ALLOWLIST: "phone" }), host: "127.0.0.1", port: 0 };
  const pairing = new PairingStore(filePairingIo(stateDir));
  const phone = (await pairing.enrolApproved("phone")).token;
  const tablet = (await pairing.enrolApproved("tablet")).token;
  let file = EMPTY_CLIENT_TOKENS;
  const tokens: Record<string, string> = {};
  for (const [name, level, owner] of [["watcher", "see", false], ["reader", "read", false], ["build-bot", "send", false], ["conductor", "control", false], ["desk-tui", "read", true]] as const) {
    const made = mint(file, name, level, owner);
    file = made.file;
    tokens[owner ? "owner" : level] = made.token;
  }
  writeClientTokensFile(stateDir, file);
  const options: Parameters<typeof startServer>[0] = {
    cfg,
    registry: new SessionRegistry({ configRoot: stateDir, primarySocketPath: join(stateDir, "herdr.sock"), factory: parts(applied), multiSession: false }),
    push: new Push(cfg),
    snooze: new Snooze(cfg),
    notifyPrefs: new NotifyPrefsStore(cfg),
    // SAFETY: the routes asked here never read the monitor.
    updateMonitor: updateMonitor as UpdateMonitor,
    version: "1.0.0",
    audit: new AuditLog((line) => {
      lines.push(line);
    }),
    activity: new ActivityLedger(cfg),
    crew: { mode: "solo", peerServesBrowser: false, conflict: null, trickReads: false },
    pairing,
    clients: new ClientTokenStore(fileClientTokensIo(stateDir)),
  };
  if (parents !== undefined) options.parents = parents;
  const server = startServer(options);
  return { base: `http://127.0.0.1:${String(server.port)}`, stop: () => void server.stop(true), phone, tablet, tokens };
}

function place(base: string, token: string, paneId: string, body: JsonObject, device = "phone"): Promise<Response> {
  return fetch(`${base}/api/pane/${encodeURIComponent(paneId)}/parent`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json", "x-device-id": device },
    body: JSON.stringify(body),
  });
}
const bodyOf = async (res: Response) => asJsonObject(parseJsonObject(await res.text()));

describe("POST /api/pane/<id>/parent on the real front door", () => {
  const stateDir = mkdtempSync(join(tmpdir(), "collie-pane-parent-server-"));
  const store = new PaneParentStore({ read: async () => undefined, write: async () => undefined });
  const lines: string[] = [];
  const applied: string[] = [];
  let rig: Awaited<ReturnType<typeof bridge>>;
  const changes = () => lines.filter((line) => line.includes("pane.parent"));

  beforeAll(async () => {
    rig = await bridge(stateDir, store, lines, applied);
  });

  afterAll(() => {
    rig.stop();
    rmSync(stateDir, { recursive: true, force: true });
  });

  test("/api/config says paneRelation: 2", async () => {
    expect((await bodyOf(await fetch(`${rig.base}/api/config`, { headers: { authorization: `Bearer ${rig.phone}`, "x-device-id": "phone" } })))?.paneRelation).toBe(2);
  });

  test("a paired device sets once per request id; the same id answers the first answer; another body is 409 relation.id_reused", async () => {
    const first = { requestId: "parent-0000001", parent: "p1" };
    const res = await place(rig.base, rig.phone, "p2", first);
    expect(res.status).toBe(200);
    const receipt = await bodyOf(res);
    expect(receipt).toEqual({ ok: true, receipt: { requestId: "parent-0000001", outcome: "set", stored: "under" } });
    expect(store.get("default", "p2")).toEqual({ parent: "p1" });
    expect(applied.length).toBe(1);
    const again = await place(rig.base, rig.phone, "p2", first);
    expect(again.status).toBe(200);
    expect(await bodyOf(again)).toEqual(receipt);
    expect(changes().length).toBe(1);
    const reused = await place(rig.base, rig.phone, "p2", { ...first, parent: null });
    expect(reused.status).toBe(409);
    expect(await bodyOf(reused)).toMatchObject({ ok: false, code: "relation.id_reused" });
    expect(store.get("default", "p2")).toEqual({ parent: "p1" });
    // The same id for another pane is another request, not a reuse.
    expect((await place(rig.base, rig.phone, "p3", first)).status).toBe(200);
  });

  test("null over a program's tag stores root; the audit line holds ids only, never the role or a title", async () => {
    const res = await place(rig.base, rig.phone, "p3", { requestId: "parent-0000002", parent: null });
    expect((await bodyOf(res))?.receipt).toMatchObject({ outcome: "set", stored: "root" });
    expect(store.get("default", "p3")).toEqual({ root: true });
    const line = changes().at(-1) ?? "";
    expect(line).toContain("\"paneId\":\"p3\"");
    expect(line).toContain("\"stored\":\"root\"");
    expect(lines.join("\n")).not.toContain("a-private-word");
  });

  test("a refusal is a real status with a relation code, and writes nothing", async () => {
    const before = changes().length;
    const cases: [string, JsonObject, number, string][] = [
      ["p1", { requestId: "parent-0000010", parent: "p1" }, 409, "relation.self"],
      ["p1", { requestId: "parent-0000011", parent: "nope" }, 404, "relation.unknown_parent"],
      ["nope", { requestId: "parent-0000012", parent: "p1" }, 404, "relation.unknown_row"],
      ["p1", { requestId: "bad", parent: "p2" }, 400, "relation.bad_body"],
    ];
    for (const [paneId, body, status, code] of cases) {
      const res = await place(rig.base, rig.phone, paneId, body);
      expect({ code, status: res.status, body: await bodyOf(res) }).toMatchObject({ code, status, body: { ok: false, code } });
    }
    expect(changes().length).toBe(before);
  });

  test("the gate of a move: a see, read, send and control token get 403; the owner's client sets, once per id; a read-only device is refused", async () => {
    for (const who of ["see", "read", "send", "control"] as const) {
      const res = await place(rig.base, rig.tokens[who] ?? "", "p1", { requestId: `deny-${who}-00001`, parent: "p2" });
      expect({ who, status: res.status }).toEqual({ who, status: 403 });
    }
    // The header gate holds `tablet` read only: a paired device that may not write may not place either.
    const readOnly = await place(rig.base, rig.tablet, "p1", { requestId: "deny-tablet-0001", parent: "p2" }, "tablet");
    expect(readOnly.status).toBe(403);
    expect(store.get("default", "p1")).toBeUndefined();
    const owner = rig.tokens.owner ?? "";
    const body = { requestId: "owner-00000001", parent: "p2" };
    const res = await place(rig.base, owner, "p1", body);
    expect(res.status).toBe(200);
    expect(store.get("default", "p1")).toEqual({ parent: "p2" });
    expect((await place(rig.base, owner, "p1", body)).status).toBe(200);
    // The owner's client's own receipt store answers first (bridge/owner-client.ts), in its own family.
    const reused = await place(rig.base, owner, "p1", { ...body, parent: null });
    expect(reused.status).toBe(409);
    expect((await bodyOf(reused))?.code).toBe("owner.id_reused");
    // A write from the owner's client names a request id.
    const bare = await place(rig.base, owner, "p1", { parent: null });
    expect(bare.status).toBe(400);
    expect((await bodyOf(bare))?.code).toBe("owner.request_id_required");
  });

  test("the rights row is the move's: device level, the owner's client, op control", () => {
    const rowOf = (path: string) => HTTP_ROUTES.find((row) => row.path.test(path) && (row.methods === "*" || row.methods.includes("POST")));
    const order = rowOf("/api/order");
    const parent = rowOf("/api/pane/w1:p1/parent");
    expect(parent?.path.source).toContain("parent");
    expect({ level: parent?.level, owner: parent?.owner, op: parent?.op }).toEqual({ level: order?.level, owner: order?.owner, op: order?.op });
  });
});

describe("a bridge with no parent store", () => {
  const stateDir = mkdtempSync(join(tmpdir(), "collie-pane-parent-none-"));
  let rig: Awaited<ReturnType<typeof bridge>>;

  beforeAll(async () => {
    rig = await bridge(stateDir, undefined, [], []);
  });

  afterAll(() => {
    rig.stop();
    rmSync(stateDir, { recursive: true, force: true });
  });

  test("has no route (404 relation.unavailable) and says paneRelation: 1", async () => {
    const res = await place(rig.base, rig.phone, "p2", { requestId: "parent-0000001", parent: "p1" });
    expect(res.status).toBe(404);
    expect((await bodyOf(res))?.code).toBe("relation.unavailable");
    expect((await bodyOf(await fetch(`${rig.base}/api/config`, { headers: { authorization: `Bearer ${rig.phone}`, "x-device-id": "phone" } })))?.paneRelation).toBe(1);
  });
});
