import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { ActivityLedger } from "../activity.ts";
import { AuditLog } from "../audit.ts";
import { ClientTokenStore, EMPTY_CLIENT_TOKENS, fileClientTokensIo, mintClientToken, writeClientTokensFile, type ClientTokenFile } from "../client-tokens.ts";
import { loadConfig } from "../config.ts";
import { muxOk } from "../mux/types.ts";
import { NotifyPrefsStore } from "../notify-prefs.ts";
import { filePairingIo, PairingStore } from "../pairing.ts";
import { Push } from "../push.ts";
import { mcpClientDoor, startServer } from "../server.ts";
import { SessionRegistry, type SessionParts } from "../sessions.ts";
import { Snooze } from "../snooze.ts";
import type { UpdateMonitor } from "../update.ts";
import { ClientBoxes } from "./client-box.ts";
import { pane } from "./deliver.rig.ts";
import type { WalkySenderRef } from "./service.ts";
import { asJsonObject, parseJsonObject } from "../../web/src/lib/json.ts";
import { ClientSend } from "./client-send.ts";
import { idOf } from "../api/ids.ts";

// The two routes of a `send` token (M109 spec 04) on the real front door, an ephemeral loopback port and a scratch
// state folder: who reaches them, and what a refusal looks like. The work behind them is client-send.test.ts.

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

interface Minted {
  readonly file: ClientTokenFile;
  readonly token: string;
}

function mint(file: ClientTokenFile, name: string, owner = false): Minted {
  const request = { name, level: "read" as const, now: Date.now(), lifetimeMs: 86_400_000 };
  const made = mintClientToken(file, owner ? { ...request, owner: true } : request);
  if (!made.ok) throw new Error(made.reason);
  return { file: made.file, token: made.token };
}

describe("the routes of a send token", () => {
  const stateDir = mkdtempSync(join(tmpdir(), "collie-client-send-server-"));
  let base = "";
  let stop: () => void = () => undefined;
  const tokens = { phone: "", read: "", send: "", owner: "" };

  beforeAll(async () => {
    const cfg = { ...loadConfig({ HOME: stateDir, COLLIE_STATE_DIR: stateDir }), host: "127.0.0.1", port: 0 };
    const pairing = new PairingStore(filePairingIo(stateDir));
    tokens.phone = (await pairing.enrolApproved("phone")).token;
    const a = mint(EMPTY_CLIENT_TOKENS, "reader");
    const b = mint(a.file, "build-bot");
    const c = mint(b.file, "desk-tui", true);
    writeClientTokensFile(stateDir, { ...c.file, tokens: c.file.tokens.map((t) => (t.name === "build-bot" ? { ...t, level: "send" } : t)) });
    tokens.read = a.token;
    tokens.send = b.token;
    tokens.owner = c.token;
    const clients = new ClientTokenStore(fileClientTokensIo(stateDir));
    const boxes = new ClientBoxes(join(stateDir, "walky"), (id) => clients.liveById(id, "send"));
    const clientSend = new ClientSend({
      sessions: { machine: () => "m1", panes: () => [], instanceOf: () => null },
      memberId: () => null,
      walky: { send: () => Promise.reject(new Error("no send in this test")), status: () => ({ receipts: [], message: null, elsewhere: [] }), paneAt: () => null },
      enabled: () => true,
      boxes,
      inline: () => false,
    });
    const updateMonitor: Pick<UpdateMonitor, "status"> = {
      status: () => ({ current: "1.0.0", latest: "1.0.0", latestUrl: null, releaseAvailable: false, majorAvailable: null, majorUrl: null, installKind: "binary", dismissedVersion: null, dismissedCrewVersion: null, bridgeStale: false, restartNeeded: false, checkedAt: null }),
    };
    const server = startServer({
      cfg,
      registry: new SessionRegistry({ configRoot: stateDir, primarySocketPath: join(stateDir, "herdr.sock"), factory: emptyParts, multiSession: false }),
      push: new Push(cfg),
      snooze: new Snooze(cfg),
      notifyPrefs: new NotifyPrefsStore(cfg),
      // SAFETY: the routes asked here never read the monitor; the snapshot route would read `status()` only.
      updateMonitor: updateMonitor as UpdateMonitor,
      version: "1.0.0",
      audit: new AuditLog(() => undefined),
      activity: new ActivityLedger(cfg),
      crew: { mode: "solo", peerServesBrowser: false, conflict: null, trickReads: false },
      pairing,
      clients,
      clientSend,
    });
    base = `http://127.0.0.1:${String(server.port)}`;
    stop = () => void server.stop(true);
  });

  afterAll(() => {
    stop();
    rmSync(stateDir, { recursive: true, force: true });
  });

  const session = idOf("m1", "w1:p2", "aaaa");
  const post = (token: string, body: { readonly text: string; readonly requestId: string } = { text: "hi", requestId: "req-00000001" }): Promise<Response> =>
    fetch(`${base}/api/pane/${session}/message`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json", origin: base }, body: JSON.stringify(body) });
  const inbox = (token: string): Promise<Response> => fetch(`${base}/api/client/inbox`, { headers: { authorization: `Bearer ${token}` } });

  test("a paired device, the owner's client and a read token are refused; a send token reaches the work", async () => {
    for (const who of ["phone", "owner", "read"] as const) {
      expect({ who, post: (await post(tokens[who])).status, inbox: (await inbox(tokens[who])).status }).toEqual({ who, post: 403, inbox: 403 });
    }
    const sent = await post(tokens.send);
    expect(sent.status).toBe(404);
    expect(asJsonObject(parseJsonObject(await sent.text()))).toMatchObject({ ok: false, code: "api.session_unknown" });
    const read = await inbox(tokens.send);
    expect(read.status).toBe(200);
    expect(asJsonObject(parseJsonObject(await read.text()))).toEqual({ ok: true, items: [], cursor: "0", timedOut: false });
  });

  test("a body that cannot be read is send.bad_body, and a crew host on a solo bridge is no crew", async () => {
    const bad = await fetch(`${base}/api/pane/${session}/message`, { method: "POST", headers: { authorization: `Bearer ${tokens.send}`, "content-type": "application/json" }, body: "not json" });
    expect(bad.status).toBe(400);
    expect(asJsonObject(parseJsonObject(await bad.text()))?.code).toBe("send.bad_body");
    const big = await post(tokens.send, { text: "x".repeat(70_000), requestId: "req-00000002" });
    expect(big.status).toBe(400);
    // A solo bridge leads no crew: a `?host=` naming anything but this machine is refused, never served here.
    for (const host of ["desk", "inst-member-b2", "..%2Fetc", "a%20b"]) {
      const crew = await fetch(`${base}/api/pane/${session}/message?host=${host}`, { method: "POST", headers: { authorization: `Bearer ${tokens.send}`, "content-type": "application/json" }, body: JSON.stringify({ text: "hi", requestId: "req-00000003" }) });
      expect({ host, status: crew.status, code: asJsonObject(parseJsonObject(await crew.text()))?.code }).toEqual({ host, status: 404, code: "send.no_crew" });
    }
    // A blank `?host=` is this machine, as before: the session is looked up here.
    const blank = await fetch(`${base}/api/pane/${session}/message?host=`, { method: "POST", headers: { authorization: `Bearer ${tokens.send}`, "content-type": "application/json" }, body: JSON.stringify({ text: "hi", requestId: "req-00000004" }) });
    expect(asJsonObject(parseJsonObject(await blank.text()))?.code).toBe("api.session_unknown");
  });

  test("the MCP door is a send token's alone, bound to its own id and stored name", async () => {
    const senders: WalkySenderRef[] = [];
    const target = pane("w1:p2");
    const send = new ClientSend({
      sessions: { machine: () => "m1", panes: () => [{ muxSession: "main", paneId: "w1:p2" }], instanceOf: () => "aaaa" },
      memberId: () => null,
      walky: {
        send: async (input, sender) => {
          senders.push(sender);
          return { ok: true, receipts: [{ id: input.id, target: "local/w1:p2", state: "delivered", verified: "local", at: 0, by: "solo" }] };
        },
        status: () => ({ receipts: [], message: null, elsewhere: [] }),
        paneAt: () => target,
      },
      enabled: () => true,
      boxes: new ClientBoxes(null, () => true),
      inline: () => false,
    });
    const claim = () => () => undefined;
    expect(mcpClientDoor({ kind: "client", id: "aaaaaaaa", name: "reader", level: "read" }, send, claim)).toBeUndefined();
    expect(mcpClientDoor({ kind: "client", id: "bbbbbbbb", name: "watcher", level: "see" }, send, claim)).toBeUndefined();
    expect(mcpClientDoor({ kind: "client", id: "cccccccc", name: "desk-tui", level: "read", owner: true }, send, claim)).toBeUndefined();
    expect(mcpClientDoor({ kind: "client", id: "dddddddd", name: "build-bot", level: "send" }, undefined, claim)).toBeUndefined();
    const door = mcpClientDoor({ kind: "client", id: "dddddddd", name: "build-bot", level: "send" }, send, claim);
    const answer = await door?.send({ session: idOf("m1", "w1:p2", "aaaa"), text: "hi", subject: null, requestId: "req-00000001" });
    expect(answer?.ok).toBe(true);
    expect(senders).toEqual([{ kind: "client", client: { home: null, tokenId: "dddddddd", name: "build-bot" } }]);
  });
});
