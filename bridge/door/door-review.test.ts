import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { ActivityLedger } from "../activity.ts";
import { AuditLog } from "../audit.ts";
import { loadConfig } from "../config.ts";
import { asJsonString, parseJsonObject } from "../../web/src/lib/json.ts";
import type { JsonValue } from "../json.ts";
import { declareCapabilities } from "../mux/capabilities.ts";
import { muxOk } from "../mux/types.ts";
import { NotifyPrefsStore } from "../notify-prefs.ts";
import { filePairingIo, PairingStore } from "../pairing.ts";
import { Push } from "../push.ts";
import { guard, startServer } from "../server.ts";
import { SessionRegistry, type SessionParts } from "../sessions.ts";
import { Snooze } from "../snooze.ts";
import type { AgentView } from "../types.ts";
import type { UpdateMonitor } from "../update.ts";
import { DoorSocket, doorSocketPath, type DoorHandler, type DoorSocketDeps } from "./listener.ts";
import { doorCallerOf, markDoor } from "./mark.ts";
import { loadPeerReader } from "./peer.ts";
import { placeDoorCaller, type DoorTarget } from "./place.ts";
import { DOOR_ALLOWED_HEADERS, DOOR_ROUTES, doorBindingNamed, isDoorRoute } from "./routes.ts";

// The lead's security read of the local door (ADR 0181), 2026-11-24: an empty binding, the headers a door
// request may carry, a Request derived from a door request, the guard's reach, and no stream on the door.

/** A door test is a socket test: Linux only, where the door opens. */
const linuxDescribe = describe.skipIf(process.platform !== "linux");

/** A part with exactly the named methods. */
function plainPart<T>(impl: Partial<T>): T {
  // SAFETY: the routes these tests call ask the adapter for `mux`, `capabilities`, `listSessions` and
  // `writeKeys` and read every other adapter method as optional; they ask the engine for `current`,
  // `noteAttention` and `noteInput`, and the rest of the parts only for `stop` and `clearAll`.
  return impl as T;
}

const PANE_BASE = { workspaceId: "w1", workspaceLabel: "w1", workspaceNumber: 1, tabId: "w1:t1", agent: "claude", kind: "agent", focused: false, cwd: "/tmp" } as const;
const DIALOG_PANE = { ...PANE_BASE, paneId: "w1:p1", status: "blocked" } satisfies Partial<AgentView>;

interface Rig {
  readonly sock: string;
  readonly pressed: string[][];
  stop(): Promise<void>;
}

/** The real front door with the door wired; `lead` adds a crew router, so `?host=` names a member. */
async function rig(lead: boolean): Promise<Rig> {
  const stateDir = mkdtempSync(join(tmpdir(), "collie-door-review-"));
  const pressed: string[][] = [];
  const parts = (): SessionParts => ({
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
      current: () => ({ agents: [DIALOG_PANE as AgentView], shellPanes: [], workspaces: [], tabs: [], bridge: "connected" }),
      noteAttention: () => undefined,
      noteInput: () => undefined,
      stop: () => undefined,
    }),
    poker: plainPart<SessionParts["poker"]>({ stop: () => undefined }),
    notifications: plainPart<SessionParts["notifications"]>({ clearAll: () => undefined }),
  });
  const cfg = { ...loadConfig({ HOME: stateDir, COLLIE_STATE_DIR: stateDir }), host: "127.0.0.1", port: 0 };
  let handler: DoorHandler | null = null;
  const audit = new AuditLog(() => undefined);
  const updateMonitor: Pick<UpdateMonitor, "status"> = {
    status: () => ({ current: "1.0.0", latest: "1.0.0", latestUrl: null, releaseAvailable: false, majorAvailable: null, majorUrl: null, installKind: "binary", dismissedVersion: null, dismissedCrewVersion: null, bridgeStale: false, restartNeeded: false, checkedAt: null }),
  };
  const server = startServer({
    cfg,
    door: { instance: "lab", ready: (h) => (handler = h) },
    registry: new SessionRegistry({ configRoot: stateDir, primarySocketPath: join(stateDir, "herdr.sock"), factory: parts, multiSession: false }),
    push: new Push(cfg),
    snooze: new Snooze(cfg),
    notifyPrefs: new NotifyPrefsStore(cfg),
    // SAFETY: the snapshot route reads `status()` only; no other route of the monitor is asked here.
    updateMonitor: updateMonitor as UpdateMonitor,
    version: "1.0.0",
    audit,
    activity: new ActivityLedger(cfg),
    crew: { mode: lead ? "lead" : "solo", peerServesBrowser: false, conflict: null, trickReads: false },
    pairing: new PairingStore(filePairingIo(stateDir)),
    // A lead's crew router; the door's `?host=` rule needs only that one exists. It answers nothing here.
    crewRouter: lead ? () => () => Promise.resolve(null) : undefined,
  });
  const sock = doorSocketPath(stateDir);
  const door = new DoorSocket({
    socketPath: sock,
    platform: process.platform,
    loadReader: () => loadPeerReader(),
    handler: () => handler,
    place: () => Promise.resolve({ kind: "outside" }),
    startTimeOf: () => Promise.resolve(1),
    audit: () => undefined,
    log: () => undefined,
  });
  if (!(await door.start())) throw new Error("the door did not open");
  return {
    sock,
    pressed,
    stop: async () => {
      await door.stop();
      void server.stop(true);
      rmSync(stateDir, { recursive: true, force: true });
    },
  };
}

// SAFETY: `unix` is Bun's own fetch option, missing from the DOM type of RequestInit; Bun reads it.
const onDoor = (sock: string, path: string, init: RequestInit = {}): Promise<Response> => fetch(`http://door${path}`, { ...init, unix: sock } as RequestInit);
const keys = (sock: string, path: string, body: JsonValue): Promise<Response> =>
  onDoor(sock, path, { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } });
const codeOf = async (res: Response): Promise<string | undefined> => asJsonString(parseJsonObject(await res.text())?.code);

const EMPTY_BINDINGS: readonly JsonValue[] = ["", "   ", "\n\t ", null, ["", "  "], [" ", "\n"], 7];

describe("an empty binding is no binding", () => {
  test("doorBindingNamed counts only a binding with text in it", () => {
    for (const value of EMPTY_BINDINGS) expect({ value, named: doorBindingNamed(value) }).toEqual({ value, named: false });
    expect(doorBindingNamed(undefined)).toBe(false);
    expect(doorBindingNamed("Do you want to proceed?")).toBe(true);
    expect(doorBindingNamed(["Do you want", " proceed?"])).toBe(true);
    expect(doorBindingNamed(["Do you want", 3])).toBe(false);
  });
});

linuxDescribe("an empty binding on the door, on this collie's pane and on a ?host= forward", () => {
  let solo: Rig;
  let lead: Rig;
  beforeAll(async () => {
    solo = await rig(false);
    lead = await rig(true);
  });
  afterAll(async () => {
    await solo.stop();
    await lead.stop();
  });

  test("keys to this collie's dialog pane with an empty, blank or null binding: 409, nothing pressed", async () => {
    let n = 0;
    for (const value of EMPTY_BINDINGS) {
      const res = await keys(solo.sock, "/api/pane/w1%3Ap1/keys", { id: `door-empty-bind-${String(++n)}`, keys: ["1", "Enter"], expected_prompt: value });
      expect({ value, status: res.status, code: await codeOf(res) }).toEqual({ value, status: 409, code: "door.keys_unbound" });
    }
    expect(solo.pressed).toEqual([]);
  });

  test("keys with ?host= are refused before any forward, bound or not: writes are local (round 2, item 12)", async () => {
    let n = 0;
    for (const value of [...EMPTY_BINDINGS, "Do you want to proceed?"]) {
      const res = await keys(lead.sock, "/api/pane/w1%3Ap1/keys?host=member-1", { id: `door-empty-host-${String(++n)}`, keys: ["1", "Enter"], expected_prompt: value });
      expect({ value, status: res.status, code: await codeOf(res) }).toEqual({ value, status: 409, code: "door.local_only" });
    }
    expect(lead.pressed).toEqual([]);
  });
});

/** One sample request per allow-list row; the test below proves every row has one. */
const SAMPLES: readonly { readonly method: "GET" | "POST" | "DELETE"; readonly path: string; readonly body?: JsonValue }[] = [
  { method: "GET", path: "/api/health" },
  { method: "GET", path: "/api/snapshot" },
  { method: "POST", path: "/api/refresh" },
  { method: "GET", path: "/api/pane/w9%3Ap9" },
  { method: "GET", path: "/api/pane/w9%3Ap9/chat" },
  { method: "GET", path: "/api/pane/w9%3Ap9/history" },
  { method: "GET", path: "/api/pane/w9%3Ap9/pins" },
  { method: "GET", path: "/api/pane/w9%3Ap9/claude-commands" },
  { method: "GET", path: "/api/blobs/0123abcd" },
  { method: "GET", path: "/api/durable/conversations" },
  { method: "GET", path: "/api/durable/conversation/c1/items" },
  { method: "GET", path: "/api/send/receipts?pane=w9%3Ap9" },
  { method: "GET", path: "/api/config" },
  { method: "GET", path: "/api/crew" },
  { method: "POST", path: "/api/send", body: { id: "door-stream-send-1", pane: "w9:p9", text: "x", mode: "send" } },
  { method: "DELETE", path: "/api/send/door-stream-send-1?pane=w9%3Ap9" },
  { method: "DELETE", path: "/api/pane/w9%3Ap9/held?request=door-stream-send-1" },
  { method: "POST", path: "/api/pane/w9%3Ap9/reply", body: { id: "door-stream-reply-1", text: "x" } },
  { method: "POST", path: "/api/pane/w9%3Ap9/keys", body: { id: "door-stream-keys-1", keys: ["Enter"] } },
  { method: "POST", path: "/api/pane/w9%3Ap9/send", body: { id: "door-stream-dsend-1", text: "x" } },
  { method: "POST", path: "/api/ask/ask-0123456789abcd", body: { pane: "w9:p9", hash: "0abc12", optionId: "1", origin: "person_tap" } },
  { method: "POST", path: "/api/pane/w9%3Ap9/answer", body: { id: "a1", revision: 1, optionId: "1" } },
];

describe("a Request derived from a door request is not a door request", () => {
  test("every allow-list row has a sample", () => {
    for (const row of DOOR_ROUTES) {
      const covered = SAMPLES.some((s) => s.method === row.method && row.path.test(new URL(`http://door${s.path}`).pathname));
      expect({ row: `${row.method} ${String(row.path)}`, covered }).toEqual({ row: `${row.method} ${String(row.path)}`, covered: true });
    }
  });

  test("new Request(req) and req.clone() of a marked request are refused by guard for a write, on every row", () => {
    const cfg = { ...loadConfig({ HOME: "/nonexistent" }), host: "127.0.0.1", port: 8787 };
    // The worst gate for this question: one that would take any token as the host's own local key. A
    // write never asks it, and nothing pairs, so a derived request has nothing to stand on.
    const gate = { resolve: () => null, local: () => true };
    for (const sample of SAMPLES) {
      const marked = new Request(`http://door${sample.path}`, { method: sample.method, headers: { host: "door" } });
      markDoor(marked, { label: "lab", pid: 1, uid: 1, startTime: 1, exe: null });
      expect(guard(marked, cfg, "write", gate)).toBeNull();
      for (const [how, derived] of [["new Request", new Request(marked)], ["clone", marked.clone()]] as const) {
        const answer = guard(derived, cfg, "write", gate);
        expect({ path: sample.path, how, refused: answer !== null && answer.status === 403 }).toEqual({ path: sample.path, how, refused: true });
      }
    }
  });
});

linuxDescribe("the listener strips what a door request has no business carrying", () => {
  test("only the allow-listed headers reach the handler; Host is door, the length is the door's own", async () => {
    const stateDir = mkdtempSync(join(tmpdir(), "collie-door-headers-"));
    const seen: Record<string, string>[] = [];
    const deps: DoorSocketDeps = {
      socketPath: doorSocketPath(stateDir),
      platform: "linux",
      loadReader: () => loadPeerReader(),
      handler: () => (req) => {
        const got: Record<string, string> = {};
        req.headers.forEach((value, key) => {
          got[key] = value;
        });
        seen.push(got);
        return Promise.resolve(Response.json({ caller: { pid: doorCallerOf(req)?.pid ?? null } }));
      },
      place: () => Promise.resolve({ kind: "outside" }),
      startTimeOf: () => Promise.resolve(1),
      audit: () => undefined,
      log: () => undefined,
    };
    const door = new DoorSocket(deps);
    try {
      expect(await door.start()).toBe(true);
      const sent = ["authorization", "cookie", "origin", "referer", "forwarded", "x-forwarded-for", "x-forwarded-host", "x-forwarded-proto", "x-real-ip", "x-forwarded-port", "tailscale-user-login", "tailscale-user-name", "cf-access-jwt-assertion", "cf-ray", "cf-connecting-ip", "cf-visitor", "x-device-id", "x-anything-new", "user-agent"];
      const headers = new Headers({ "collie-caller": "lab", host: "evil.example", accept: "application/json", "accept-encoding": "identity", "if-none-match": "\"e1\"" });
      for (const name of sent) headers.set(name, "planted");
      await onDoor(deps.socketPath, "/api/health", { headers });
      // The self-check child's health request comes first; the test's own is the last one.
      const got = seen.at(-1) ?? {};
      expect(Object.keys(got).toSorted()).toEqual(["accept", "accept-encoding", "collie-caller", "host", "if-none-match"]);
      for (const name of Object.keys(got)) expect(DOOR_ALLOWED_HEADERS.includes(name) || name === "host").toBe(true);
      expect(got.host).toBe("door");
      expect(got["collie-caller"]).toBe("lab");
    } finally {
      await door.stop();
      rmSync(stateDir, { recursive: true, force: true });
    }
  });
});

describe("the guard's reach: the panes of this instance only", () => {
  test("a caller in an agent's pane of another instance on this machine reads as outside (ADR 0181, threat table)", async () => {
    // Pinned so a later cross-instance check is a deliberate change: this instance's matcher knows its own
    // Herdr server only; a pane of a second instance (another socket, or a crew member reached with
    // `?host=`) is not among its targets.
    const ownSocket = "/run/user/1000/herdr/sessions/this/herdr.sock";
    const target: DoorTarget = {
      session: "this",
      matcher: { namespace: "herdr", scope: () => Promise.resolve(ownSocket), matches: (pane, marker, scope) => scope === marker.scope && pane.paneId === marker.pane },
      paneIds: () => ["w1:p1"],
      isAgent: () => true,
    };
    const otherInstance = { HERDR_PANE_ID: "w1:p1", HERDR_SOCKET_PATH: "/run/user/1000/herdr/sessions/other/herdr.sock" };
    const placed = await placeDoorCaller(10, 7, {
      environOf: (pid) => (pid === 10 ? otherInstance : null),
      parentOf: () => 1,
      uidOf: () => 1000,
      uid: 1000,
      startTimeOf: () => Promise.resolve(7),
      targets: () => [target],
    });
    expect(placed).toEqual({ kind: "outside" });
  });
});

linuxDescribe("no stream on the door", () => {
  let solo: Rig;
  beforeAll(async () => {
    solo = await rig(false);
  });
  afterAll(async () => {
    await solo.stop();
  });

  test("the front door serves no event stream at all, by source", () => {
    const src = readFileSync(join(import.meta.dir, "..", "server.ts"), "utf8");
    expect(src.includes("text/event-stream")).toBe(false);
  });

  test("every allow-list row answers one finished body, never an event stream, within its bound", async () => {
    for (const sample of SAMPLES) {
      expect(isDoorRoute(new URL(`http://door${sample.path}`).pathname, sample.method)).toBe(true);
      const started = Date.now();
      // `identity`, so the length the door framed is the length of the text read here.
      const headers = new Headers({ "accept-encoding": "identity" });
      const init: RequestInit = { method: sample.method, signal: AbortSignal.timeout(20_000), headers };
      if (sample.body !== undefined) {
        headers.set("content-type", "application/json");
        init.body = JSON.stringify(sample.body);
      }
      const res = await onDoor(solo.sock, sample.path, init);
      const body = await res.text();
      const type = res.headers.get("content-type") ?? "";
      expect({ path: sample.path, stream: type.includes("event-stream"), framed: res.headers.get("content-length") === String(Buffer.byteLength(body)) }).toEqual({ path: sample.path, stream: false, framed: true });
      expect(Date.now() - started).toBeLessThan(20_000);
    }
  }, 60_000);
});
