import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { ActivityLedger } from "./activity.ts";
import { AuditLog } from "./audit.ts";
import { ClientTokenStore, EMPTY_CLIENT_TOKENS, fileClientTokensIo, mintClientToken, writeClientTokensFile, type ClientTokenFile } from "./client-tokens.ts";
import { loadConfig } from "./config.ts";
import type { JsonObject } from "./json.ts";
import { declareCapabilities } from "./mux/capabilities.ts";
import { NotifyPrefsStore } from "./notify-prefs.ts";
import { OrderStore } from "./order-store.ts";
import { filePairingIo, PairingStore } from "./pairing.ts";
import { Push } from "./push.ts";
import { startServer } from "./server.ts";
import { SessionRegistry, type SessionParts } from "./sessions.ts";
import { Snooze } from "./snooze.ts";
import type { AgentView } from "./types.ts";
import type { UpdateMonitor } from "./update.ts";
import { asJsonObject, parseJsonObject } from "../web/src/lib/json.ts";

// `POST /api/order` (ADR 0202) on the real front door, an ephemeral loopback port, a scratch state folder and an
// engine that never polls: the receipt store (once per request id, `409 order.id_reused`), the rights row (a paired
// device and the owner's client move; a read, a send and a control token do not), a bridge with no store (404),
// and a second move that reads the first one's order although the engine still draws the old rows. The move's own
// rules are order-route.test.ts.

function stubPart<T>(impl: Partial<T>): T {
  // SAFETY: the routes asked here reach only the members each stub names.
  return impl as T;
}

/** Three panes in one tab, by place; a multiplexer with no move, so Collie keeps the list (zellij, herdr-core). */
const PANES = ["p1", "p2", "p3"].map(
  // SAFETY: the order route reads only `paneId`, `tabId` and `tabPosition` of a pane.
  (paneId, tabPosition) => ({ paneId, tabId: "t1", tabPosition, workspaceId: "w1", workspaceNumber: 1 }) as AgentView,
);

function parts(): SessionParts {
  return {
    herdr: stubPart<SessionParts["herdr"]>({ capabilities: declareCapabilities({ supports: [], topologyLatency: { kind: "push" } }) }),
    engine: stubPart<SessionParts["engine"]>({
      current: () => ({ agents: [], shellPanes: PANES, workspaces: [], tabs: [], bridge: "connected" }),
      noteAttention: () => undefined,
      onUpdate: () => () => undefined,
      pokeNow: () => undefined,
      applyOrderNow: () => undefined,
      stop: () => undefined,
    }),
    poker: stubPart<SessionParts["poker"]>({ stop: () => undefined }),
    notifications: stubPart<SessionParts["notifications"]>({ clearAll: () => undefined }),
  };
}

interface Minted {
  readonly file: ClientTokenFile;
  readonly token: string;
}

function mint(file: ClientTokenFile, name: string, level: "read" | "send" | "control", owner = false): Minted {
  const request = { name, level, now: Date.now(), lifetimeMs: 86_400_000 };
  const made = mintClientToken(file, owner ? { ...request, level: "read" as const, owner: true } : request);
  if (!made.ok) throw new Error(made.reason);
  return { file: made.file, token: made.token };
}

const updateMonitor: Pick<UpdateMonitor, "status"> = {
  status: () => ({ current: "1.0.0", latest: "1.0.0", latestUrl: null, releaseAvailable: false, majorAvailable: null, majorUrl: null, installKind: "binary", dismissedVersion: null, dismissedCrewVersion: null, bridgeStale: false, restartNeeded: false, checkedAt: null }),
};

/** One bridge on a loopback port, with or without Collie's order store. */
async function bridge(stateDir: string, order: OrderStore | undefined, lines: string[]) {
  const cfg = { ...loadConfig({ HOME: stateDir, COLLIE_STATE_DIR: stateDir }), host: "127.0.0.1", port: 0 };
  const pairing = new PairingStore(filePairingIo(stateDir));
  const phone = (await pairing.enrolApproved("phone")).token;
  const tablet = (await pairing.enrolApproved("tablet")).token;
  const a = mint(EMPTY_CLIENT_TOKENS, "reader", "read");
  const b = mint(a.file, "build-bot", "send");
  const c = mint(b.file, "desk-tui", "read", true);
  const d = mint(c.file, "conductor", "control");
  writeClientTokensFile(stateDir, d.file);
  const options: Parameters<typeof startServer>[0] = {
    cfg,
    registry: new SessionRegistry({ configRoot: stateDir, primarySocketPath: join(stateDir, "herdr.sock"), factory: parts, multiSession: false }),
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
  if (order !== undefined) options.order = order;
  const server = startServer(options);
  return {
    base: `http://127.0.0.1:${String(server.port)}`,
    stop: () => void server.stop(true),
    tokens: { phone, tablet, read: a.token, send: b.token, owner: c.token, control: d.token },
  };
}

const move = (base: string, token: string, body: JsonObject): Promise<Response> =>
  fetch(`${base}/api/order`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(body) });
const bodyOf = async (res: Response) => asJsonObject(parseJsonObject(await res.text()));

describe("POST /api/order on the real front door", () => {
  const stateDir = mkdtempSync(join(tmpdir(), "collie-order-route-server-"));
  const store = new OrderStore({ read: async () => undefined, write: async () => undefined });
  const lines: string[] = [];
  let rig: Awaited<ReturnType<typeof bridge>>;
  const moves = () => lines.filter((line) => line.includes("order.move")).length;
  const panes = () => store.list({ level: "pane", session: "default", tabId: "t1" });

  beforeAll(async () => {
    rig = await bridge(stateDir, store, lines);
  });

  afterAll(() => {
    rig.stop();
    rmSync(stateDir, { recursive: true, force: true });
  });

  test("/api/config says order: 1", async () => {
    expect((await bodyOf(await fetch(`${rig.base}/api/config`, { headers: { authorization: `Bearer ${rig.tokens.phone}` } })))?.order).toBe(1);
  });

  test("a paired device moves once per request id; a second move reads the first one's order; another body is 409 order.id_reused", async () => {
    const first = { requestId: "move-00000001", level: "pane", id: "p3", before: "p1" };
    const res = await move(rig.base, rig.tokens.phone, first);
    expect(res.status).toBe(200);
    const receipt = await bodyOf(res);
    expect(receipt).toEqual({ ok: true, receipt: { requestId: "move-00000001", outcome: "moved", via: "collie", order: ["p3", "p1", "p2"] } });
    // The engine never polled, so it still draws p1, p2, p3. The second move starts from p3, p1, p2.
    const second = await move(rig.base, rig.tokens.phone, { requestId: "move-00000002", level: "pane", id: "p1", before: null });
    expect((await bodyOf(second))?.receipt).toMatchObject({ outcome: "moved", order: ["p3", "p2", "p1"] });
    expect(panes()).toEqual(["p3", "p2", "p1"]);
    expect(moves()).toBe(2);
    // The first request again: its first answer, and nothing moves.
    const again = await move(rig.base, rig.tokens.phone, first);
    expect(again.status).toBe(200);
    expect(await bodyOf(again)).toEqual(receipt);
    expect(panes()).toEqual(["p3", "p2", "p1"]);
    expect(moves()).toBe(2);
    const reused = await move(rig.base, rig.tokens.phone, { ...first, before: null });
    expect(reused.status).toBe(409);
    expect((await bodyOf(reused))?.code).toBe("order.id_reused");
    expect(panes()).toEqual(["p3", "p2", "p1"]);
  });

  test("the owner's client moves, once per request id; a read, a send and a control token get 403", async () => {
    for (const who of ["read", "send", "control"] as const) {
      const res = await move(rig.base, rig.tokens[who], { requestId: `deny-${who}-0001`, level: "pane", id: "p2", before: "p3" });
      expect({ who, status: res.status }).toEqual({ who, status: 403 });
    }
    expect(panes()).toEqual(["p3", "p2", "p1"]);
    const body = { requestId: "owner-0000001", level: "pane", id: "p1", before: "p3" };
    const res = await move(rig.base, rig.tokens.owner, body);
    expect(res.status).toBe(200);
    expect((await bodyOf(res))?.receipt).toMatchObject({ outcome: "moved", order: ["p1", "p3", "p2"] });
    expect((await move(rig.base, rig.tokens.owner, body)).status).toBe(200);
    expect(moves()).toBe(3);
    // The owner's client's own receipt store answers first (bridge/owner-client.ts), in its own family.
    const reused = await move(rig.base, rig.tokens.owner, { ...body, before: null });
    expect(reused.status).toBe(409);
    expect((await bodyOf(reused))?.code).toBe("owner.id_reused");
    expect(panes()).toEqual(["p1", "p3", "p2"]);
  });

  test("two callers that count their request ids from 1 each get their own receipt; one caller that reuses its id with another move gets 409", async () => {
    const shared = "count-0000001";
    const one = await move(rig.base, rig.tokens.phone, { requestId: shared, level: "pane", id: "p1", before: null });
    const two = await move(rig.base, rig.tokens.tablet, { requestId: shared, level: "pane", id: "p2", before: null });
    expect(one.status).toBe(200);
    expect(two.status).toBe(200);
    expect((await bodyOf(one))?.receipt).toMatchObject({ requestId: shared, outcome: "moved" });
    expect((await bodyOf(two))?.receipt).toMatchObject({ requestId: shared, outcome: "moved" });
    expect(panes()?.at(-1)).toBe("p2");
    const reused = await move(rig.base, rig.tokens.tablet, { requestId: shared, level: "pane", id: "p3", before: null });
    expect(reused.status).toBe(409);
    expect((await bodyOf(reused))?.code).toBe("order.id_reused");
    // The first caller's own answer is still its own.
    const again = await move(rig.base, rig.tokens.phone, { requestId: shared, level: "pane", id: "p1", before: null });
    expect(again.status).toBe(200);
    expect((await bodyOf(again))?.receipt).toMatchObject({ requestId: shared, outcome: "moved" });
  });
});

describe("a bridge with no order store", () => {
  const stateDir = mkdtempSync(join(tmpdir(), "collie-order-route-none-"));
  let rig: Awaited<ReturnType<typeof bridge>>;

  beforeAll(async () => {
    rig = await bridge(stateDir, undefined, []);
  });

  afterAll(() => {
    rig.stop();
    rmSync(stateDir, { recursive: true, force: true });
  });

  test("has no route (404 order.unavailable) and no order in /api/config, as a 1.31 bridge", async () => {
    const res = await move(rig.base, rig.tokens.phone, { requestId: "move-00000001", level: "pane", id: "p3", before: "p1" });
    expect(res.status).toBe(404);
    expect((await bodyOf(res))?.code).toBe("order.unavailable");
    expect((await bodyOf(await fetch(`${rig.base}/api/config`, { headers: { authorization: `Bearer ${rig.tokens.phone}` } })))?.order).toBeUndefined();
  });
});
