import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { lstatSync, mkdtempSync, readlinkSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

import { ActivityLedger } from "../activity.ts";
import { AuditLog } from "../audit.ts";
import { loadConfig } from "../config.ts";
import { asJsonObject, asJsonString, parseJsonObject } from "../../web/src/lib/json.ts";
import type { JsonValue } from "../json.ts";
import { declareCapabilities } from "../mux/capabilities.ts";
import { muxOk } from "../mux/types.ts";
import type { AgentView } from "../types.ts";
import { NotifyPrefsStore } from "../notify-prefs.ts";
import { filePairingIo, PairingStore } from "../pairing.ts";
import { Push } from "../push.ts";
import { startServer } from "../server.ts";
import { SessionRegistry, type SessionParts } from "../sessions.ts";
import { Snooze } from "../snooze.ts";
import type { UpdateMonitor } from "../update.ts";
import { DoorSocket, doorSocketPath, type DoorHandler } from "./listener.ts";
import { loadPeerReader } from "./peer.ts";
import type { DoorPlacement } from "./place.ts";

// THE LOCAL DOOR AGAINST THE REAL FRONT DOOR. `startServer` on an ephemeral loopback port with the door
// wired, a real `DoorSocket` on a scratch state folder with the real peer reader (SO_PEERCRED), and real
// requests: over the socket (Bun's `fetch` with `unix`) and over TCP. The pane guard is injected, so a
// test can place the caller in an agent's pane; its walk of /proc is place.test.ts.

/** A part with exactly the named methods. */
function plainPart<T>(impl: Partial<T>): T {
  // SAFETY: the routes these tests call ask the adapter for `mux`, `capabilities`, `listSessions` and
  // `writeKeys` and read every other adapter method as optional; they ask the engine for `current`,
  // `noteAttention` and `noteInput`, and the rest of the parts only for `stop` and `clearAll`.
  return impl as T;
}

const doorLog: string[] = [];

const PANE_BASE = { workspaceId: "w1", workspaceLabel: "w1", workspaceNumber: 1, tabId: "w1:t1", agent: "claude", kind: "agent", focused: false, cwd: "/tmp" } as const;
const AGENT_PANE = { ...PANE_BASE, paneId: "w1:p1", status: "blocked" } satisfies Partial<AgentView>;
// It holds a program's copy (ADR 0206): a device-only field, which the door never gets.
const SHELL_PANE = { ...PANE_BASE, paneId: "w1:p2", status: "idle", clipboard: { id: "copy-1", bytes: 3, at: 1 } } satisfies Partial<AgentView>;

const pressed: string[][] = [];
const parts = (): SessionParts => ({
  // A plain object, not the no-op proxy: a route asks the adapter which optional methods it has.
  herdr: plainPart<SessionParts["herdr"]>({
    mux: "herdr",
    capabilities: declareCapabilities({ supports: [], topologyLatency: { kind: "push" } }),
    listSessions: () => Promise.resolve(muxOk([])),
    writeKeys: (_pane: string, keys: readonly string[]) => {
      pressed.push([...keys]);
      return Promise.resolve(muxOk(undefined));
    },
  }),
  engine: plainPart<SessionParts["engine"]>({
    // SAFETY: the routes read paneId, status, kind and the space fields of a pane; the rest stay unset.
    current: () => ({ agents: [AGENT_PANE as AgentView, SHELL_PANE as AgentView], shellPanes: [], workspaces: [], tabs: [], bridge: "connected" }),
    noteAttention: () => undefined,
    noteInput: () => undefined,
    stop: () => undefined,
  }),
  poker: plainPart<SessionParts["poker"]>({ stop: () => undefined }),
  notifications: plainPart<SessionParts["notifications"]>({ clearAll: () => undefined }),
});
/** The base name of this process's binary, as the door records it for its own caller. */
const OWN_EXE = process.platform === "linux" ? basename(readlinkSync("/proc/self/exe")) : "";


describe.skipIf(process.platform !== "linux")("the local door on the real front door", () => {
  const stateDir = mkdtempSync(join(tmpdir(), "collie-door-server-"));
  const lines: string[] = [];
  let placement: DoorPlacement = { kind: "outside" };
  let base = "";
  let door: DoorSocket;
  let stop: () => void = () => undefined;
  const sock = doorSocketPath(stateDir);

  beforeAll(async () => {
    const cfg = { ...loadConfig({ HOME: stateDir, COLLIE_STATE_DIR: stateDir }), host: "127.0.0.1", port: 0 };
    let handler: DoorHandler | null = null;
    const audit = new AuditLog((line) => void lines.push(line));
    const updateMonitor: Pick<UpdateMonitor, "status"> = {
      status: () => ({ current: "1.0.0", latest: "1.0.0", latestUrl: null, releaseAvailable: false, majorAvailable: null, majorUrl: null, installKind: "binary", dismissedVersion: null, dismissedCrewVersion: null, bridgeStale: false, restartNeeded: false, checkedAt: null }),
    };
    const server = startServer({
      cfg,
      door: { instance: "collie-lab", ready: (h) => (handler = h) },
      registry: new SessionRegistry({ configRoot: stateDir, primarySocketPath: join(stateDir, "herdr.sock"), factory: parts, multiSession: false }),
      push: new Push(cfg),
      snooze: new Snooze(cfg),
      notifyPrefs: new NotifyPrefsStore(cfg),
      // SAFETY: the snapshot route reads `status()` only; no other route of the monitor is asked here.
      updateMonitor: updateMonitor as UpdateMonitor,
      version: "1.0.0",
      audit,
      activity: new ActivityLedger(cfg),
      crew: { mode: "solo", peerServesBrowser: false, conflict: null, trickReads: false },
      pairing: new PairingStore(filePairingIo(stateDir)),
    });
    base = `http://127.0.0.1:${String(server.port)}`;
    door = new DoorSocket({
      socketPath: sock,
      platform: process.platform,
      loadReader: () => loadPeerReader(),
      handler: () => handler,
      place: () => Promise.resolve(placement),
      startTimeOf: () => Promise.resolve(1),
      audit: (entry) => audit.record(entry),
      log: (line) => void doorLog.push(line),
    });
    expect(await door.start()).toBe(true);
    stop = () => void server.stop(true);
  });

  afterAll(async () => {
    await door.stop();
    stop();
    rmSync(stateDir, { recursive: true, force: true });
  });

  // SAFETY: `unix` is Bun's own fetch option, missing from the DOM type of RequestInit; Bun reads it.
  const onDoor = (path: string, init: RequestInit = {}): Promise<Response> => fetch(`http://door${path}`, { ...init, unix: sock } as RequestInit);
  const post = (path: string, body: JsonValue, headers: Record<string, string> = {}): Promise<Response> =>
    onDoor(path, { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json", "collie-caller": "lab-client", ...headers } });
  const codeOf = async (res: Response): Promise<string | undefined> => asJsonString(parseJsonObject(await res.text())?.code);

  test("the socket is 0600 in a folder of 0700", () => {
    expect(lstatSync(sock).mode & 0o777).toBe(0o600);
    expect(lstatSync(join(stateDir, "door")).mode & 0o777).toBe(0o700);
  });

  test("health names the instance, the port, the bridge's pid and the caller as the bridge saw it", async () => {
    const res = await onDoor("/api/health", { headers: { "collie-caller": "lab-client" } });
    expect(res.status).toBe(200);
    const body = parseJsonObject(await res.text()) ?? {};
    expect(body.instance).toBe("collie-lab");
    expect(body.pid).toBe(process.pid);
    expect(asJsonObject(body.caller)).toEqual({ label: "lab-client", pid: process.pid });
    expect(body.mode).toBe("solo");
  });

  test("the list answers with no token on the door, and the same request over TCP is refused", async () => {
    const res = await onDoor("/api/snapshot");
    expect(res.status).toBe(200);
    const panes = asJsonObject(parseJsonObject(await res.text()))?.agents;
    expect(Array.isArray(panes) ? panes.length : -1).toBe(2);
    // TCP with every header the door's listener knows, and a Host that names the door: still unpaired.
    const tcp = await fetch(`${base}/api/snapshot`, { headers: { host: "door", "collie-caller": "lab-client" } });
    expect(tcp.status).toBe(403);
  });

  test("the list through the door carries no device-only pane field: no copy mark (ADR 0206)", async () => {
    const res = await onDoor("/api/snapshot", { headers: { "collie-caller": "lab-client" } });
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).toContain("w1:p2");
    expect(text).not.toContain("clipboard");
    expect(text).not.toContain("copy-1");
  });

  test("a route outside the allow-list answers 404 on the door, local-key routes and static files included", async () => {
    for (const [method, path] of [
      ["GET", "/api/tricks"],
      ["GET", "/api/tricks/parts"],
      ["GET", "/api/telemetry"],
      ["GET", "/api/update/check"],
      ["GET", "/api/devices"],
      ["POST", "/api/pair"],
      ["POST", "/api/update"],
      ["POST", "/api/tab"],
      ["POST", "/api/config"],
      ["GET", "/api/pane/w1%3Ap1/files"],
      ["POST", "/api/pane/w1%3Ap1/close"],
      ["GET", "/crew/v1/hello"],
      ["GET", "/"],
      ["GET", "/index.html"],
    ] as const) {
      const res = await onDoor(path, method === "GET" ? {} : { method, body: "{}" });
      expect({ method, path, status: res.status }).toEqual({ method, path, status: 404 });
    }
  });

  test("a reply and keys through the door name their request id", async () => {
    expect(await codeOf(await post("/api/pane/w1%3Ap2/reply", { text: "hi" }))).toBe("door.request_id_required");
    expect(await codeOf(await post("/api/pane/w1%3Ap2/keys", { keys: ["Enter"] }))).toBe("door.request_id_required");
  });

  test("keys to a pane that shows a dialog need the binding on the door", async () => {
    const res = await post("/api/pane/w1%3Ap1/keys", { id: "door-test-unbound-1", keys: ["1", "Enter"] });
    expect(res.status).toBe(409);
    expect(await codeOf(res)).toBe("door.keys_unbound");
    expect(pressed).toEqual([]);
  });

  test("keys keep their id: a retry with the same id answers the first answer and presses nothing", async () => {
    lines.length = 0;
    const first = await post("/api/pane/w1%3Ap2/keys", { id: "door-test-keys-1", keys: ["Enter"] });
    const firstBody = await first.text();
    const second = await post("/api/pane/w1%3Ap2/keys", { id: "door-test-keys-1", keys: ["Enter"] });
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(await second.text()).toBe(firstBody);
    expect(pressed).toEqual([["Enter"]]);
    // One audit line, from a program through the door, never a person's device.
    await Bun.sleep(10);
    const keyLines = lines.map((line) => parseJsonObject(line) ?? {}).filter((line) => line.action === "keys");
    expect(keyLines).toHaveLength(1);
    expect(keyLines[0]!.via).toBe("door");
    expect(keyLines[0]!.device).toBeUndefined();
    expect(asJsonObject(keyLines[0]!.caller)).toEqual({ label: "lab-client", pid: process.pid, uid: process.getuid!(), exe: OWN_EXE });
  });

  test("a caller in an agent's pane is refused on every request, reads too, with an audit line", async () => {
    lines.length = 0;
    placement = { kind: "agent", session: "default", paneId: "w1:p1", by: "markers" };
    try {
      const read = await onDoor("/api/snapshot", { headers: { "collie-caller": "lab-client" } });
      expect(read.status).toBe(403);
      expect(await codeOf(read)).toBe("door.agent_pane");
      await Bun.sleep(10);
      const refused = lines.map((line) => parseJsonObject(line) ?? {}).find((line) => line.action === "door-refused");
      expect(refused?.paneId).toBe("w1:p1");
      expect(refused?.via).toBe("door");
      expect(asJsonObject(refused?.detail)?.reason).toBe("agent-pane");
    } finally {
      placement = { kind: "outside" };
    }
  });

  test("a caller whose process is gone is refused", async () => {
    placement = { kind: "gone" };
    try {
      expect(await codeOf(await onDoor("/api/snapshot"))).toBe("door.caller_gone");
    } finally {
      placement = { kind: "outside" };
    }
  });

  test("/api/config on the door holds no token, key or trust record", async () => {
    const res = await onDoor("/api/config");
    expect({ status: res.status, log: doorLog.filter((line) => line.includes("failed")) }).toEqual({ status: 200, log: [] });
    const text = await res.text();
    expect(text).not.toMatch(/token|secret|password|privateKey|crew-trust|Bearer/iu);
  });
});
