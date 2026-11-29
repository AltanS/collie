import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { ActivityLedger } from "./activity.ts";
import { HTTP_ROUTES } from "./api/http-routes.ts";
import { idOf } from "./api/ids.ts";
import type { ApiWorld } from "./api/world.ts";
import { AuditLog } from "./audit.ts";
import { ClientControl } from "./client-control.ts";
import { ClientTokenStore, EMPTY_CLIENT_TOKENS, fileClientTokensIo, mintClientToken, writeClientTokensFile, type ClientPrincipal, type ClientTokenFile } from "./client-tokens.ts";
import { loadConfig } from "./config.ts";
import { declareCapabilities } from "./mux/capabilities.ts";
import { muxAck, muxOk, type MuxAck, type MuxCreatedPane, type MuxGrid, type MuxOutcome, type MuxSpaceRequest } from "./mux/types.ts";
import { NotifyPrefsStore } from "./notify-prefs.ts";
import { filePairingIo, PairingStore } from "./pairing.ts";
import { Push } from "./push.ts";
import { mcpControlDoor, startServer } from "./server.ts";
import { SessionRegistry, type SessionParts } from "./sessions.ts";
import { Snooze } from "./snooze.ts";
import type { AgentView } from "./types.ts";
import type { UpdateMonitor } from "./update.ts";
import type { JsonObject } from "./json.ts";
import { asJsonObject, asJsonString, parseJsonObject } from "../web/src/lib/json.ts";

// The three routes of a `control` token (M109 spec 05, build 1) on the real front door, an ephemeral loopback port,
// a scratch state folder and a fake multiplexer: who reaches them, a start and a stop end to end, and what a refusal
// looks like. The operations are client-control.test.ts; the launch behind them client-control-launch.test.ts.

/** A multiplexer whose spaces are one shell pane each. */
class FakeMux {
  readonly spaces: MuxSpaceRequest[] = [];
  readonly texts: [string, string][] = [];
  readonly closes: string[] = [];
  readonly open = new Set<string>();
  capabilities = declareCapabilities({ supports: ["createSpace", "createTab", "renameTab"], topologyLatency: { kind: "push" } });
  private n = 0;

  listSessions() {
    return Promise.resolve(muxOk([]));
  }
  createSpace(request: MuxSpaceRequest): Promise<MuxOutcome<MuxCreatedPane>> {
    this.spaces.push(request);
    this.n++;
    const paneId = `w${String(this.n)}:p1`;
    this.open.add(paneId);
    return Promise.resolve(muxOk({ paneId, spaceId: `w${String(this.n)}`, spaceLabel: request.label ?? "shell", tabId: `w${String(this.n)}:t1`, cwd: request.cwd ?? "/" }));
  }
  renameTab(): Promise<MuxAck> {
    return Promise.resolve(muxAck());
  }
  readGrid(paneId: string): Promise<MuxOutcome<MuxGrid>> {
    return Promise.resolve(muxOk({ paneId, text: "$ ", truncated: false, revision: 1 }));
  }
  typeText(paneId: string, text: string): Promise<MuxAck> {
    this.texts.push([paneId, text]);
    return Promise.resolve(muxAck());
  }
  writeKeys(): Promise<MuxAck> {
    return Promise.resolve(muxAck());
  }
  closePane(paneId: string): Promise<MuxAck> {
    this.closes.push(paneId);
    this.open.delete(paneId);
    return Promise.resolve(muxAck());
  }
  refresh(): Promise<void> {
    return Promise.resolve();
  }
}

function stubPart<T>(impl: Partial<T>): T {
  // SAFETY: the routes asked here reach only the members each stub names.
  return impl as T;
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

describe("the routes of a control token", () => {
  const stateDir = mkdtempSync(join(tmpdir(), "collie-client-control-server-"));
  const mux = new FakeMux();
  const instances = new Map<string, string>();
  const lines: string[] = [];
  let base = "";
  let stop: () => void = () => undefined;
  const tokens = { phone: "", read: "", send: "", owner: "", control: "", other: "" };

  beforeAll(async () => {
    const cfg = { ...loadConfig({ HOME: stateDir, COLLIE_STATE_DIR: stateDir }), host: "127.0.0.1", port: 0 };
    mkdirSync(dirname(cfg.launchersFile), { recursive: true });
    writeFileSync(cfg.launchersFile, `[[launchers]]\ncommand = "claude"\nlabel = "Claude"\ntoken = true\n\n[[launchers]]\ncommand = "htop"\ncwd = ${JSON.stringify(stateDir)}\ntoken = true\n\n[[launchers]]\ncommand = "top"\nlabel = "Phone only"\n`);
    const pairing = new PairingStore(filePairingIo(stateDir));
    tokens.phone = (await pairing.enrolApproved("phone")).token;
    const a = mint(EMPTY_CLIENT_TOKENS, "reader", "read");
    const b = mint(a.file, "build-bot", "send");
    const c = mint(b.file, "desk-tui", "read", true);
    const d = mint(c.file, "conductor", "control");
    const e = mint(d.file, "second-conductor", "control");
    writeClientTokensFile(stateDir, e.file);
    Object.assign(tokens, { read: a.token, send: b.token, owner: c.token, control: d.token, other: e.token });
    const clients = new ClientTokenStore(fileClientTokensIo(stateDir));
    const parts = (): SessionParts => ({
      herdr: stubPart<SessionParts["herdr"]>(mux),
      engine: stubPart<SessionParts["engine"]>({
        current: () => ({
          agents: [],
          // SAFETY: the routes here read only `paneId`, `workspaceId` and `cwd` of a shell pane.
          shellPanes: [...mux.open].map((paneId) => ({ paneId, workspaceId: paneId.split(":")[0]!, cwd: "/" }) as AgentView),
          workspaces: [],
          tabs: [],
          bridge: "connected",
        }),
        noteAttention: () => undefined,
        onUpdate: () => () => undefined,
        pokeNow: () => undefined,
        stop: () => undefined,
      }),
      poker: stubPart<SessionParts["poker"]>({ stop: () => undefined }),
      notifications: stubPart<SessionParts["notifications"]>({ clearAll: () => undefined }),
    });
    const updateMonitor: Pick<UpdateMonitor, "status"> = {
      status: () => ({ current: "1.0.0", latest: "1.0.0", latestUrl: null, releaseAvailable: false, majorAvailable: null, majorUrl: null, installKind: "binary", dismissedVersion: null, dismissedCrewVersion: null, bridgeStale: false, restartNeeded: false, checkedAt: null }),
    };
    // The control routes read only `machine` and `instanceOf` of the world.
    const apiWorld = stubPart<ApiWorld>({ machine: () => "m1", instanceOf: (_muxSession: string, paneId: string) => instances.get(paneId) ?? null });
    let minted = 0;
    const server = startServer({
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
      clients,
      apiWorld,
      walkyInstance: (_session, paneId) => {
        const held = instances.get(paneId) ?? `t${String(++minted).padStart(3, "0")}`;
        instances.set(paneId, held);
        return held;
      },
    });
    base = `http://127.0.0.1:${String(server.port)}`;
    stop = () => void server.stop(true);
  });

  afterAll(() => {
    stop();
    rmSync(stateDir, { recursive: true, force: true });
  });

  const headers = (token: string) => ({ authorization: `Bearer ${token}`, "content-type": "application/json" });
  const list = (token: string, query = ""): Promise<Response> => fetch(`${base}/api/client/launchers${query}`, { headers: headers(token) });
  const start = (token: string, body: JsonObject = { command: "claude" }, query = ""): Promise<Response> =>
    fetch(`${base}/api/client/session${query}`, { method: "POST", headers: headers(token), body: JSON.stringify(body) });
  const startRaw = (token: string, text: string): Promise<Response> => fetch(`${base}/api/client/session`, { method: "POST", headers: headers(token), body: text });
  const halt = (token: string, session: string, query = ""): Promise<Response> => fetch(`${base}/api/client/session/${encodeURIComponent(session)}/stop${query}`, { method: "POST", headers: headers(token) });
  const bodyOf = async (res: Response) => asJsonObject(parseJsonObject(await res.text()));

  test("a send token gets 403 on all three routes, as do a read token, the owner's client and a paired phone", async () => {
    const someone = idOf("m1", "w1:p1", "t001");
    for (const who of ["send", "read", "owner", "phone"] as const) {
      const statuses = { who, list: (await list(tokens[who])).status, start: (await start(tokens[who])).status, stop: (await halt(tokens[who], someone)).status };
      expect(statuses).toEqual({ who, list: 403, start: 403, stop: 403 });
    }
    expect(mux.spaces).toEqual([]);
    // `GET /api/launchers` stays a paired device's: a control token does not reach it.
    expect((await fetch(`${base}/api/launchers`, { headers: headers(tokens.control) })).status).toBe(403);
    // Nor any other method or path under the family.
    expect((await fetch(`${base}/api/client/session`, { method: "DELETE", headers: headers(tokens.control) })).status).toBe(403);
    expect((await fetch(`${base}/api/launch`, { method: "POST", headers: headers(tokens.control), body: JSON.stringify({ command: "claude" }) })).status).toBe(403);
  });

  test("a control token lists the rows: label, command and pinned folder only", async () => {
    const res = await list(tokens.control);
    expect(res.status).toBe(200);
    expect(res.headers.get("collie-api")).toBe("experimental; v=1");
    expect(await bodyOf(res)).toEqual({ ok: true, launchers: [{ label: "Claude", command: "claude" }, { label: "htop", command: "htop", cwd: stateDir }] });
  });

  test("a control token starts a row and stops its own session; another control token's stop is 404", async () => {
    const res = await start(tokens.control, { command: "claude", cwd: stateDir });
    expect(res.status).toBe(200);
    const body = await bodyOf(res);
    const session = idOf("m1", "w1:p1", "t001");
    expect(body).toEqual({ ok: true, session, paneId: "w1:p1", actor: "token:conductor" });
    expect(mux.texts).toEqual([["w1:p1", "claude"]]);
    // Another token, at the same level, may not stop it, and learns nothing: the answer of an unknown id.
    const theirs = await halt(tokens.other, session);
    const unknown = await halt(tokens.other, idOf("m1", "w9:p9", "zzzz"));
    expect([theirs.status, unknown.status]).toEqual([404, 404]);
    expect(await bodyOf(theirs)).toEqual(await bodyOf(unknown));
    expect(mux.closes).toEqual([]);
    const stopped = await halt(tokens.control, session);
    expect(stopped.status).toBe(200);
    expect(await bodyOf(stopped)).toEqual({ ok: true, session, stopped: true, actor: "token:conductor" });
    expect(mux.closes).toEqual(["w1:p1"]);
    expect((await halt(tokens.control, session)).status).toBe(404);
    await new Promise((resolve) => setTimeout(resolve, 20));
    const actions = lines.map((line) => asJsonObject(parseJsonObject(line)) ?? {});
    const action = (line: JsonObject): string => asJsonString(line.action) ?? "";
    expect(actions.filter((line) => action(line).startsWith("client.session.") || action(line) === "pane.close").map((line) => [action(line), line.device, line.via, asJsonObject(line.client)?.name])).toEqual([
      ["client.session.start", "token:conductor", "token", "conductor"],
      // The other token's two refused stops: a line each, with an id and a code.
      ["client.session.stop", "token:second-conductor", "token", "second-conductor"],
      ["client.session.stop", "token:second-conductor", "token", "second-conductor"],
      ["pane.close", "token:conductor", "token", "conductor"],
      ["client.session.stop", "token:conductor", "token", "conductor"],
      // The second stop of the same session, refused: not found.
      ["client.session.stop", "token:conductor", "token", "conductor"],
    ]);
    // No line holds the command or the folder.
    expect(lines.filter((line) => line.includes("claude") || line.includes(stateDir))).toEqual([]);
  });

  test("a refusal: an extra field, no row, an unreadable body, host, any other query", async () => {
    const refused = async (res: Response) => ({ status: res.status, code: (await bodyOf(res))?.code });
    expect(await refused(await start(tokens.control, { command: "claude", run: "echo hi" }))).toEqual({ status: 400, code: "control.bad_body" });
    expect(await refused(await start(tokens.control, { command: "claude", harness: "codex" }))).toEqual({ status: 400, code: "control.bad_body" });
    expect(await refused(await startRaw(tokens.control, "not json"))).toEqual({ status: 400, code: "control.bad_body" });
    expect(await refused(await start(tokens.control, { command: "bash" }))).toEqual({ status: 403, code: "control.not_a_row" });
    // A row the operator did not mark `token = true` answers exactly as no row.
    const unmarked = await start(tokens.control, { command: "top" });
    expect(unmarked.status).toBe(403);
    expect(await bodyOf(unmarked)).toEqual(await bodyOf(await start(tokens.control, { command: "bash" })));
    expect(await refused(await start(tokens.control, { command: "claude" }, "?host=inst-member-b2"))).toEqual({ status: 400, code: "control.no_host" });
    expect(await refused(await list(tokens.control, "?host="))).toEqual({ status: 400, code: "control.no_host" });
    expect(await refused(await halt(tokens.control, idOf("m1", "w1:p1", "t001"), "?host=inst-member-b2"))).toEqual({ status: 400, code: "control.no_host" });
    expect(await refused(await start(tokens.control, { command: "claude" }, "?session=other"))).toEqual({ status: 400, code: "control.bad_query" });
    expect(mux.spaces).toHaveLength(1);
  });

  test("drift: the routes and both gates agree with the rights table's send and control rows", async () => {
    // A concrete path per row: each id part becomes a session id (none of them exists, so nothing acts).
    const sample = idOf("m1", "w9:p9", "zzzz");
    const pathOf = (path: RegExp): string => path.source.replace(/^\^/u, "").replace(/\$$/u, "").replaceAll("[^\\/]+", "[^/]+").replaceAll("\\/", "/").replaceAll("[^/]+", encodeURIComponent(sample));
    const call = (token: string, method: string, path: string): Promise<Response> =>
      fetch(`${base}${path}`, method === "GET" || method === "DELETE" ? { method, headers: headers(token) } : { method, headers: headers(token), body: "{}" });
    const rows = HTTP_ROUTES.filter((row) => row.level === "send" || row.level === "control");
    expect(rows.map((row) => row.op).toSorted()).toEqual(["ask.post", "ask.status", "ask.withdraw", "launchers.list", "message.inbox", "message.send", "session.start", "session.stop"]);
    const seen: { op: string; method: string; who: string; passed: boolean }[] = [];
    for (const row of rows) {
      for (const method of row.methods === "*" ? [] : row.methods) {
        for (const who of ["send", "control"] as const) {
          const res = await call(tokens[who], method, pathOf(row.path));
          seen.push({ op: row.op, method, who, passed: res.status !== 403 });
        }
      }
    }
    // A control token passes exactly the send and the control rows; a send token exactly the send rows.
    expect(seen.filter((one) => !one.passed).map((one) => [one.op, one.who])).toEqual([
      ["launchers.list", "send"],
      ["session.start", "send"],
      ["session.stop", "send"],
    ]);
    expect(seen.filter((one) => one.passed && one.who === "send").every((one) => rows.find((row) => row.op === one.op)?.level === "send")).toBe(true);
    // And no write row of a paired device (the owner's included) lets a control token through. The `see` rows that
    // take a POST (a refresh, the MCP endpoint) type nothing and are not write rows.
    for (const row of HTTP_ROUTES.filter((one) => one.level === "device" && one.methods !== "*")) {
      for (const method of (row.methods === "*" ? [] : row.methods).filter((one) => one !== "GET")) {
        expect({ op: row.op, method, status: (await call(tokens.control, method, pathOf(row.path))).status }).toEqual({ op: row.op, method, status: 403 });
      }
    }
    expect(mux.spaces).toHaveLength(1);
    expect(mux.closes).toEqual(["w1:p1"]);
  });

  test("the MCP door is a control token's alone, bound to its own id and stored name", () => {
    const control = new ClientControl({
      rows: async () => [],
      launch: () => Promise.reject(new Error("no launch here")),
      sessionIdOf: () => "",
      sessions: { machine: () => "m1", panes: () => [], instanceOf: () => null },
      close: () => Promise.reject(new Error("no close here")),
      live: () => true,
    });
    const principal = (level: ClientPrincipal["level"], owner = false): ClientPrincipal => (owner ? { kind: "client", id: "aaaaaaaa", name: "x", level, owner: true } : { kind: "client", id: "aaaaaaaa", name: "x", level });
    expect(mcpControlDoor(principal("send"), control)).toBeUndefined();
    expect(mcpControlDoor(principal("read", true), control)).toBeUndefined();
    expect(mcpControlDoor(principal("control"), undefined)).toBeUndefined();
    expect(mcpControlDoor(principal("control"), control)).toBeDefined();
  });
});
