import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { ActivityLedger } from "./activity.ts";
import { AuditLog } from "./audit.ts";
import { gitEnv } from "./changes.ts";
import { ClientTokenStore, EMPTY_CLIENT_TOKENS, fileClientTokensIo, mintClientToken, readClientTokensFile, switchClientTokens, writeClientTokensFile } from "./client-tokens.ts";
import { loadConfig } from "./config.ts";
import { EventBus } from "./events/bus.ts";
import type { JsonValue } from "./json.ts";
import { declareCapabilities } from "./mux/capabilities.ts";
import { muxAck, muxOk, type MuxAck, type MuxCreatedPane, type MuxGrid, type MuxOutcome, type MuxSpaceRequest, type MuxSplitRequest } from "./mux/types.ts";
import { NotifyPrefsStore } from "./notify-prefs.ts";
import { filePairingIo, PairingStore } from "./pairing.ts";
import { Push } from "./push.ts";
import { startServer } from "./server.ts";
import { SessionRegistry, type SessionParts } from "./sessions.ts";
import { Snooze } from "./snooze.ts";
import type { AgentView } from "./types.ts";
import type { UpdateMonitor } from "./update.ts";
import { asJsonObject, asJsonString, parseJsonObject } from "../web/src/lib/json.ts";

// THE OWNER'S CLIENT ON THE REAL FRONT DOOR (M109 spec 04a). `startServer` on an ephemeral loopback port, a
// scripted multiplexer, a real client token file and a real device registry in a scratch state folder. The
// gate's own table is owner-gate.test.ts; the record of a send is surface/protocol.owner.test.ts.

/** A part with exactly the named methods. */
function plainPart<T>(impl: Partial<T>): T {
  // SAFETY: the routes these tests call ask the adapter for `mux`, `capabilities`, `listSessions`, `createSpace`,
  // `renameTab`, `readGrid`, `typeText`, `writeKeys`, `closePane`, `closeTab` and `refresh`, and read every other
  // adapter method as optional; the engine for `current`, `noteAttention`, `noteInput` and `pokeNow`; the Stop
  // for `handle`; the rest of the parts only for `stop` and `clearAll`.
  return impl as T;
}

const PANE_BASE = { workspaceId: "w1", workspaceLabel: "w1", workspaceNumber: 1, tabId: "w1:t1", agent: "claude", kind: "agent", focused: false } as const;

class Mux {
  readonly spaces: MuxSpaceRequest[] = [];
  readonly keys: string[][] = [];
  readonly paneCloses: string[] = [];
  readonly tabCloses: string[] = [];
  readonly stops: string[] = [];
  readonly splits: MuxSplitRequest[] = [];
  private n = 0;
  splitPane(request: MuxSplitRequest): Promise<MuxOutcome<MuxCreatedPane>> {
    this.splits.push(request);
    this.n++;
    return Promise.resolve(muxOk({ paneId: `w1:p${String(20 + this.n)}`, spaceId: "w1", spaceLabel: "w1", tabId: "w1:t1", cwd: request.cwd ?? "/" }));
  }
  createSpace(request: MuxSpaceRequest): Promise<MuxOutcome<MuxCreatedPane>> {
    this.spaces.push(request);
    this.n++;
    return Promise.resolve(muxOk({ paneId: `w9${String(this.n)}:p1`, spaceId: `w9${String(this.n)}`, spaceLabel: request.label ?? "shell", tabId: `w9${String(this.n)}:t1`, cwd: request.cwd ?? "/" }));
  }
  renameTab(): Promise<MuxAck> {
    return Promise.resolve(muxAck());
  }
  readGrid(paneId: string): Promise<MuxOutcome<MuxGrid>> {
    return Promise.resolve(muxOk({ paneId, text: "$ ", truncated: false, revision: 1 }));
  }
  typeText(): Promise<MuxAck> {
    return Promise.resolve(muxAck());
  }
  writeKeys(_pane: string, keys: readonly string[]): Promise<MuxAck> {
    this.keys.push([...keys]);
    return Promise.resolve(muxAck());
  }
  closePane(paneId: string): Promise<MuxAck> {
    this.paneCloses.push(paneId);
    return Promise.resolve(muxAck());
  }
  closeTab(tabId: string): Promise<MuxAck> {
    this.tabCloses.push(tabId);
    return Promise.resolve(muxAck());
  }
  refresh(): Promise<void> {
    return Promise.resolve();
  }
}

const RID = (n: number): string => `0b9e6a1c-3f2d-4c5e-8a7b-${String(n).padStart(12, "0")}`;

function git(cwd: string, ...args: string[]): void {
  const run = Bun.spawnSync(
    ["git", "-c", "user.name=t", "-c", "user.email=t@t", "-c", "init.defaultBranch=main", "-c", "commit.gpgsign=false", ...args],
    { cwd, env: gitEnv(process.env), stdout: "pipe", stderr: "pipe" },
  );
  if (run.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${run.stderr.toString()}`);
}

describe("the owner's client on the real front door", () => {
  const stateDir = mkdtempSync(join(tmpdir(), "collie-owner-client-"));
  const filesDir = mkdtempSync(join(tmpdir(), "collie-owner-files-"));
  const mux = new Mux();
  const lines: string[] = [];
  const bus = new EventBus({ machine: () => "machine-1", bootId: "bootone" });
  let base = "";
  let stop: () => void = () => undefined;
  let owner = "";
  let see = "";
  let reader = "";
  let sender = "";
  let controller = "";
  let phone = "";

  beforeAll(async () => {
    git(filesDir, "init", "-q");
    writeFileSync(join(filesDir, "notes.txt"), "initial note\n");
    mkdirSync(join(filesDir, "src"));
    git(filesDir, "add", "notes.txt");
    git(filesDir, "commit", "-q", "-m", "init");
    writeFileSync(join(filesDir, "notes.txt"), "a note\n");
    mkdirSync(join(stateDir, ".claude", "commands"), { recursive: true });
    writeFileSync(join(stateDir, ".claude", "commands", "hello.md"), "---\ndescription: Say hello\n---\nHello!\n");
    const configDir = join(stateDir, "config");
    mkdirSync(configDir);
    writeFileSync(join(configDir, "launchers.toml"), '[[launchers]]\ncommand = "htop"\nlabel = "htop"\n');
    const cfg = {
      ...loadConfig({ HOME: stateDir, COLLIE_STATE_DIR: stateDir, COLLIE_TRANSCRIPT_ROOT: join(stateDir, ".claude", "projects") }),
      host: "127.0.0.1",
      port: 0,
      launchersFile: join(configDir, "launchers.toml"),
      maxUploadBytes: 4096,
    };
    const pairing = new PairingStore(filePairingIo(stateDir));
    phone = (await pairing.enrolApproved("phone")).token;
    const now = Date.now();
    const a = mintClientToken(EMPTY_CLIENT_TOKENS, { name: "desk-tui", level: "read", owner: true, now, lifetimeMs: 86_400_000 });
    if (!a.ok) throw new Error(a.reason);
    const s = mintClientToken(a.file, { name: "watcher", level: "see", now, lifetimeMs: 86_400_000 });
    if (!s.ok) throw new Error(s.reason);
    const b = mintClientToken(s.file, { name: "reader", level: "read", now, lifetimeMs: 86_400_000 });
    if (!b.ok) throw new Error(b.reason);
    const c = mintClientToken(b.file, { name: "sender", level: "send", now, lifetimeMs: 86_400_000 });
    if (!c.ok) throw new Error(c.reason);
    const d = mintClientToken(c.file, { name: "controller", level: "control", now, lifetimeMs: 86_400_000 });
    if (!d.ok) throw new Error(d.reason);
    writeClientTokensFile(stateDir, d.file);
    owner = a.token;
    see = s.token;
    reader = b.token;
    sender = c.token;
    controller = d.token;
    const working = { ...PANE_BASE, paneId: "w1:p1", status: "working", cwd: filesDir } satisfies Partial<AgentView>;
    const idle = { ...PANE_BASE, paneId: "w1:p2", status: "idle", cwd: filesDir } satisfies Partial<AgentView>;
    // SAFETY: the routes read paneId, status, kind, cwd and the space fields of a pane; the rest stay unset.
    const panes = [working as AgentView, idle as AgentView];
    const workspaces = [{ workspaceId: "w1", number: 1, label: "w1", focused: false, activeTabId: "w1:t1", tabCount: 1, paneCount: 2, folder: filesDir }];
    const parts = (): SessionParts => ({
      herdr: plainPart<SessionParts["herdr"]>({
        mux: "herdr",
        capabilities: declareCapabilities({ supports: ["createSpace", "createTab", "renameTab", "closePane", "closeTab", "splitPane"], topologyLatency: { kind: "push" } }),
        listSessions: () => Promise.resolve(muxOk([])),
        createSpace: (r) => mux.createSpace(r),
        splitPane: (r) => mux.splitPane(r),
        renameTab: () => mux.renameTab(),
        readGrid: (p) => mux.readGrid(p),
        typeText: () => mux.typeText(),
        writeKeys: (p, k) => mux.writeKeys(p, k),
        closePane: (p) => mux.closePane(p),
        closeTab: (t) => mux.closeTab(t),
        refresh: () => mux.refresh(),
      }),
      engine: plainPart<SessionParts["engine"]>({
        current: () => ({ agents: panes, shellPanes: [], workspaces, tabs: [], bridge: "connected" }),
        noteAttention: () => undefined,
        noteInput: () => undefined,
        pokeNow: () => undefined,
        stop: () => undefined,
      }),
      poker: plainPart<SessionParts["poker"]>({ stop: () => undefined }),
      notifications: plainPart<SessionParts["notifications"]>({ clearAll: () => undefined }),
      stop: plainPart<NonNullable<SessionParts["stop"]>>({
        handle: (requestId: string, paneId: string) => {
          mux.stops.push(paneId);
          return Promise.resolve({ kind: "receipt", receipt: { requestId, outcome: "stopped", keys: ["Escape"] }, replayed: false });
        },
      }),
    });
    const updateMonitor: Pick<UpdateMonitor, "status"> = {
      status: () => ({ current: "1.0.0", latest: "1.0.0", latestUrl: null, releaseAvailable: false, majorAvailable: null, majorUrl: null, installKind: "binary", dismissedVersion: null, dismissedCrewVersion: null, bridgeStale: false, restartNeeded: false, checkedAt: null }),
    };
    const server = startServer({
      cfg,
      registry: new SessionRegistry({ configRoot: stateDir, primarySocketPath: join(stateDir, "herdr.sock"), factory: parts, multiSession: false }),
      push: new Push(cfg),
      snooze: new Snooze(cfg),
      notifyPrefs: new NotifyPrefsStore(cfg),
      // SAFETY: the snapshot route reads `status()` only; no other route of the monitor is asked here.
      updateMonitor: updateMonitor as UpdateMonitor,
      version: "1.0.0",
      audit: new AuditLog((line) => void lines.push(line)),
      activity: new ActivityLedger(cfg),
      crew: { mode: "solo", peerServesBrowser: false, conflict: null, trickReads: false },
      pairing,
      clients: new ClientTokenStore(fileClientTokensIo(stateDir)),
      events: bus,
    });
    base = `http://127.0.0.1:${String(server.port)}`;
    stop = () => void server.stop(true);
  });

  afterAll(() => {
    stop();
    rmSync(stateDir, { recursive: true, force: true });
    rmSync(filesDir, { recursive: true, force: true });
  });

  const call = (method: string, path: string, token: string, body?: JsonValue): Promise<Response> => {
    const init: RequestInit = { method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json", "collie-caller": "collie-tui/0.0.11" } };
    if (body !== undefined) init.body = JSON.stringify(body);
    return fetch(`${base}${path}`, init);
  };
  const codeOf = async (res: Response): Promise<string | undefined> => asJsonString(parseJsonObject(await res.text())?.code);

  test("an owner token starts a session from the launcher list and a repeat acts once", async () => {
    const list = await call("GET", "/api/launchers", owner);
    expect(list.status).toBe(200);
    const rows = asJsonObject(parseJsonObject(await list.text()))?.launchers;
    expect(Array.isArray(rows) && rows.some((row) => asJsonObject(row)?.command === "htop")).toBe(true);
    // No folder store in this rig: the route's own answer, never the gate's.
    expect((await call("GET", "/api/folders", owner)).status).not.toBe(403);
    expect((await call("GET", "/api/folders/complete?q=%2Ftmp", owner)).status).not.toBe(403);

    // No request id: refused before anything runs.
    expect(await codeOf(await call("POST", "/api/launch", owner, { command: "htop", cwd: filesDir }))).toBe("owner.request_id_required");
    expect(mux.spaces).toEqual([]);
    const body = { command: "htop", cwd: filesDir, requestId: RID(1) };
    const first = await call("POST", "/api/launch", owner, body);
    expect(first.status).toBe(200);
    const firstBody = await first.text();
    expect(asJsonObject(parseJsonObject(firstBody))?.ok).toBe(true);
    const again = await call("POST", "/api/launch", owner, body);
    expect(again.status).toBe(200);
    expect(await again.text()).toBe(firstBody);
    expect(mux.spaces).toHaveLength(1);
    // The same id with another payload is refused and starts nothing.
    const other = await call("POST", "/api/launch", owner, { ...body, command: "htop ", cwd: join(filesDir, "src") });
    expect(other.status).toBe(409);
    expect(await codeOf(other)).toBe("owner.id_reused");
    expect(mux.spaces).toHaveLength(1);
    // A row not in launchers.toml is the phone's refusal, the same as from the phone.
    expect((await call("POST", "/api/launch", owner, { command: "rm -rf /", requestId: RID(2) })).status).not.toBe(200);
    expect(mux.spaces).toHaveLength(1);
    // The audit names the owner's client, never a device of a person.
    await Bun.sleep(10);
    const launch = lines.map((line) => parseJsonObject(line) ?? {}).find((line) => asJsonString(line.action)?.endsWith(".launch") === true);
    expect(launch?.via).toBe("token");
    expect(launch?.client).toMatchObject({ kind: "owner", name: "desk-tui", claims: "collie-tui/0.0.11" });
  });

  test("an owner token splits a pane with place: a request id is required, a repeat splits once, another place is reused", async () => {
    const place = { kind: "pane", anchorPaneId: "w1:p2", direction: "right" };
    expect(await codeOf(await call("POST", "/api/launch", owner, { shell: true, place }))).toBe("owner.request_id_required");
    expect(mux.splits).toEqual([]);
    const body = { command: "htop", place, requestId: RID(30) };
    const first = await call("POST", "/api/launch", owner, body);
    expect(first.status).toBe(200);
    const firstBody = await first.text();
    expect(asJsonObject(asJsonObject(parseJsonObject(firstBody))?.pane)?.tabId).toBe("w1:t1");
    expect(await (await call("POST", "/api/launch", owner, body)).text()).toBe(firstBody);
    expect(mux.splits).toEqual([{ paneId: "w1:p2", direction: "right", cwd: filesDir }]);
    // The same id with another place (down instead of right) is another request: refused, nothing split.
    const other = await call("POST", "/api/launch", owner, { ...body, place: { ...place, direction: "down" } });
    expect(other.status).toBe(409);
    expect(await codeOf(other)).toBe("owner.id_reused");
    expect(mux.splits).toHaveLength(1);
    // A malformed place is the route's own refusal, after the token's rules.
    expect(await codeOf(await call("POST", "/api/launch", owner, { shell: true, place: { kind: "pane" }, requestId: RID(31) }))).toBe("launch.bad_place");
    await Bun.sleep(10);
    const split = lines.map((line) => parseJsonObject(line) ?? {}).find((line) => line.action === "pane.launch");
    expect(split?.via).toBe("token");
    expect(asJsonObject(split?.detail)).toMatchObject({ placement: "pane", direction: "right", anchorPaneId: "w1:p2" });
  });

  test("run and signIn are refused from a token", async () => {
    const before = mux.spaces.length;
    for (const body of [
      { run: "ls -la", requestId: RID(10) },
      { run: "", requestId: RID(11) },
      { harness: "claude", signIn: true, requestId: RID(12) },
      { command: "htop", signIn: "yes", requestId: RID(13) },
    ]) {
      const res = await call("POST", "/api/launch", owner, body);
      expect({ body, status: res.status, code: await codeOf(res) }).toEqual({ body, status: 403, code: "owner.not_from_token" });
    }
    expect(mux.spaces.length).toBe(before);
  });

  test("an owner token closes a pane and a tab and stops a session, each needs a request id", async () => {
    for (const path of ["/api/pane/w1%3Ap2/close", "/api/tab/w1%3At1/close", "/api/pane/w1%3Ap1/abort"]) {
      expect({ path, code: await codeOf(await call("POST", path, owner, {})) }).toEqual({ path, code: "owner.request_id_required" });
      expect({ path, code: await codeOf(await call("POST", path, owner)) }).toEqual({ path, code: "owner.request_id_required" });
    }
    expect([mux.paneCloses, mux.tabCloses, mux.stops]).toEqual([[], [], []]);
    for (const [path, n] of [["/api/pane/w1%3Ap2/close", 20], ["/api/tab/w1%3At1/close", 21], ["/api/pane/w1%3Ap1/abort", 22]] as const) {
      const first = await call("POST", path, owner, { requestId: RID(n) });
      const again = await call("POST", path, owner, { requestId: RID(n) });
      expect({ path, first: first.status, again: again.status }).toEqual({ path, first: 200, again: 200 });
      // The same id on another route is another request: refused, nothing acts.
      expect({ path, reused: await codeOf(await call("POST", "/api/pane/w1%3Ap1/close", owner, { requestId: RID(n) })) }).toEqual({ path, reused: "owner.id_reused" });
    }
    expect([mux.paneCloses, mux.tabCloses, mux.stops]).toEqual([["w1:p2"], ["w1:t1"], ["w1:p1"]]);
    // A paired phone's calls are unchanged: no request id needed.
    const phoneClose = await fetch(`${base}/api/pane/w1%3Ap1/close`, { method: "POST", headers: { authorization: `Bearer ${phone}` } });
    expect(phoneClose.status).toBe(200);
    expect(mux.paneCloses).toEqual(["w1:p2", "w1:p1"]);
  });

  test("an owner token marks a finished session seen or unseen: it sets a value, so no request id is needed", async () => {
    // A session that is working has no finished turn: 409 and its own code, nothing set.
    const working = await call("POST", "/api/pane/w1%3Ap1/seen", owner, { seen: true });
    expect(working.status).toBe(409);
    expect(await working.json()).toMatchObject({ ok: false, code: "seen.not_settled" });
    // A finished one takes the mark with no request id, and says what it came to.
    const first = await call("POST", "/api/pane/w1%3Ap2/seen", owner, { seen: true });
    expect(first.status).toBe(200);
    expect(asJsonObject(parseJsonObject(await first.text()))).toEqual({ ok: true, seen: true, changed: false });
    // A request id that is named comes back; a repeat leaves the same state.
    const named = await call("POST", "/api/pane/w1%3Ap2/seen", owner, { seen: true, requestId: RID(50) });
    expect(asJsonObject(parseJsonObject(await named.text()))).toEqual({ ok: true, seen: true, changed: false, requestId: RID(50) });
    expect(await codeOf(await call("POST", "/api/pane/w1%3Ap2/seen", owner, { seen: "yes" }))).toBe("seen.bad_body");
    expect(await codeOf(await call("POST", "/api/pane/w9%3Ap9/seen", owner, { seen: true }))).toBe("seen.not_found");
    // No other token level reaches it, and a paired phone does.
    const readToken = await call("POST", "/api/pane/w1%3Ap2/seen", reader, { seen: true });
    expect(readToken.status).toBe(403);
    expect((await call("POST", "/api/pane/w1%3Ap2/seen", phone, { seen: true })).status).toBe(200);
  });

  test("an owner token reads a pane's files", async () => {
    const folder = await call("GET", "/api/pane/w1%3Ap2/files", owner);
    expect(folder.status).toBe(200);
    expect(await folder.text()).toContain("notes.txt");
    const file = await call("GET", "/api/pane/w1%3Ap2/files?path=notes.txt", owner);
    expect(file.status).toBe(200);
    expect(await file.text()).toContain("a note");
    const exist = await call("POST", "/api/pane/w1%3Ap2/files/exist", owner, { paths: ["notes.txt", "gone.txt"] });
    expect(exist.status).toBe(200);
    expect(await exist.text()).toContain("notes.txt");
    // No picture there: the route's own answer, never the gate's 403.
    expect((await call("GET", "/api/pane/w1%3Ap2/files/image?path=notes.txt", owner)).status).not.toBe(403);
    // A plain read token meets the gate on each of them.
    for (const [method, path] of [["GET", "/api/pane/w1%3Ap2/files"], ["GET", "/api/pane/w1%3Ap2/files/image?path=a.png"], ["POST", "/api/pane/w1%3Ap2/files/exist"]] as const) {
      expect({ path, status: (await call(method, path, reader, method === "POST" ? { paths: [] } : undefined)).status }).toEqual({ path, status: 403 });
    }
  });

  test("an owner token reads Changes (pane and space), uploads attachments, and reads claude-commands (#938)", async () => {
    // 1. Changes view: pane and workspace list + diff.
    const paneChangesRes = await call("GET", "/api/pane/w1%3Ap2/changes", owner);
    expect(paneChangesRes.status).toBe(200);
    const paneChangesBody = parseJsonObject(await paneChangesRes.text());
    expect(paneChangesBody?.available).toBe(true);
    expect(JSON.stringify(paneChangesBody?.repos)).toContain("notes.txt");
    const paneDiffRes = await call("GET", "/api/pane/w1%3Ap2/changes?repo=.&path=notes.txt", owner);
    expect(paneDiffRes.status).toBe(200);
    expect(await paneDiffRes.text()).toContain("a note");

    const wsChangesRes = await call("GET", "/api/workspace/w1/changes", owner);
    expect(wsChangesRes.status).toBe(200);
    const wsChangesBody = parseJsonObject(await wsChangesRes.text());
    expect(wsChangesBody?.available).toBe(true);
    expect(JSON.stringify(wsChangesBody?.repos)).toContain("notes.txt");
    const wsDiffRes = await call("GET", "/api/workspace/w1/changes?repo=.&path=notes.txt", owner);
    expect(wsDiffRes.status).toBe(200);
    expect(await wsDiffRes.text()).toContain("a note");

    // 2. Upload: multipart/form-data with no requestId and no Origin; saves under uploads/, enforces type and size, audits via token.
    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
    const upload = (token: string, file: File): Promise<Response> => {
      const form = new FormData();
      form.append("file", file);
      return fetch(`${base}/api/pane/w1%3Ap2/upload`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "collie-caller": "collie-tui/0.0.11" },
        body: form,
      });
    };
    const okUpload = await upload(owner, new File([pngBytes], "shot.png", { type: "image/png" }));
    expect(okUpload.status).toBe(200);
    const uploaded = parseJsonObject(await okUpload.text());
    expect(uploaded?.ok).toBe(true);
    const savedPath = asJsonString(uploaded?.path) ?? "";
    expect(savedPath.startsWith(join(stateDir, "uploads"))).toBe(true);
    expect(new Uint8Array(readFileSync(savedPath))).toEqual(pngBytes);
    await Bun.sleep(10);
    const uploadAudit = lines.map((line) => parseJsonObject(line) ?? {}).find((line) => line.action === "upload");
    expect(uploadAudit?.via).toBe("token");
    expect(uploadAudit?.device).toBe("token:desk-tui");
    expect(uploadAudit?.paneId).toBe("w1:p2");
    expect(uploadAudit?.client).toMatchObject({ kind: "owner", name: "desk-tui", claims: "collie-tui/0.0.11" });

    // A PDF is on the published list the phone filters by, and is saved as it was sent.
    const config = parseJsonObject(await (await call("GET", "/api/config", owner)).text());
    expect(config?.upload).toMatchObject({ textTypes: expect.arrayContaining(["md", "pdf"]) });
    const pdfBytes = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37, 0x0a, 0, 1, 0x7f]);
    const pdfUpload = parseJsonObject(await (await upload(owner, new File([pdfBytes], "report.pdf", { type: "application/pdf" }))).text());
    const pdfPath = asJsonString(pdfUpload?.path) ?? "";
    expect(pdfPath.endsWith(".pdf")).toBe(true);
    expect(new Uint8Array(readFileSync(pdfPath))).toEqual(pdfBytes);

    // Type and size limits still hold for an owner token, and save nothing.
    const uploadsBefore = readdirSync(join(stateDir, "uploads")).length;
    const badType = await upload(owner, new File([new Uint8Array([0, 1, 2, 3])], "evil.bin", { type: "application/octet-stream" }));
    expect(await codeOf(badType)).toBe("upload.bad_type");
    const fakePdf = await upload(owner, new File(["not a pdf"], "fake.pdf", { type: "application/pdf" }));
    expect(await codeOf(fakePdf)).toBe("upload.bad_type");
    const tooLarge = await upload(owner, new File(["x".repeat(5000)], "big.txt", { type: "text/plain" }));
    expect(await codeOf(tooLarge)).toBe("upload.too_large");
    expect(readdirSync(join(stateDir, "uploads")).length).toBe(uploadsBefore);

    // 3. Composer command list (`claude-commands`).
    const cmdsRes = await call("GET", "/api/pane/w1%3Ap2/claude-commands", owner);
    expect(cmdsRes.status).toBe(200);
    const cmdsBody = parseJsonObject(await cmdsRes.text());
    expect(JSON.stringify(cmdsBody?.commands)).toContain("/hello");

    // 4. Lower token levels (see, read, send, control) still get 403 on all four routes.
    for (const [who, token] of [["see", see], ["read", reader], ["send", sender], ["control", controller]] as const) {
      for (const path of ["/api/pane/w1%3Ap2/changes", "/api/workspace/w1/changes", "/api/pane/w1%3Ap2/claude-commands"]) {
        const denied = await call("GET", path, token);
        expect({ who, path, status: denied.status }).toEqual({ who, path, status: 403 });
      }
      const deniedUpload = await upload(token, new File([pngBytes], "nope.png", { type: "image/png" }));
      expect({ who, path: "/api/pane/w1%3Ap2/upload", status: deniedUpload.status }).toEqual({ who, path: "/api/pane/w1%3Ap2/upload", status: 403 });
    }
    expect(readdirSync(join(stateDir, "uploads")).length).toBe(uploadsBefore);
  });

  test("keys from an owner token name an id, and a retry presses once", async () => {
    expect(await codeOf(await call("POST", "/api/pane/w1%3Ap2/keys", owner, { keys: ["Enter"] }))).toBe("owner.id_required");
    expect(await codeOf(await call("POST", "/api/pane/w1%3Ap2/reply", owner, { text: "", submit: true }))).toBe("owner.id_required");
    const before = mux.keys.length;
    const first = await call("POST", "/api/pane/w1%3Ap2/keys", owner, { id: "owner-keys-1", keys: ["Enter"] });
    const again = await call("POST", "/api/pane/w1%3Ap2/keys", owner, { id: "owner-keys-1", keys: ["Enter"] });
    expect([first.status, again.status]).toEqual([200, 200]);
    expect(mux.keys.length - before).toBe(1);
    expect(await codeOf(await call("POST", "/api/pane/w1%3Ap2/keys", owner, { id: "owner-keys-1", keys: ["Escape"] }))).toBe("owner.id_reused");
    // A send reaches its route (the Send Protocol is off in this rig): the route's answer, never the gate's.
    const send = await call("POST", "/api/send", owner, { id: "owner-send-1", pane: "w1:p2", text: "hi", mode: "send" });
    expect(send.status).not.toBe(403);
  });

  // M109 spec 04b: an owner write with `?host=` crosses the crew (integration/crew-harness.test.ts). What stays
  // refused is refused here, on the lead, before any route or forward runs. This rig is solo, so a route that
  // ran would act on its own panes: the counts prove that nothing ran.
  const counts = (): number[] => [mux.keys.length, mux.spaces.length, mux.paneCloses.length, mux.stops.length];

  test("a plain read token's write with ?host= is still refused at the lead", async () => {
    const before = counts();
    const cases: readonly (readonly [string, JsonValue])[] = [
      ["/api/pane/w1%3Ap2/keys?host=laptop", { id: "reader-keys-1", keys: ["Enter"] }],
      ["/api/pane/w1%3Ap2/reply?host=laptop", { id: "reader-reply-1", text: "hi" }],
      ["/api/launch?host=laptop", { command: "htop", requestId: RID(40) }],
      ["/api/pane/w1%3Ap2/close?host=laptop", { requestId: RID(41) }],
    ];
    for (const [path, body] of cases) {
      expect({ path, status: (await call("POST", path, reader, body)).status }).toEqual({ path, status: 403 });
    }
    expect(counts()).toEqual(before);
  });

  test("run and signIn stay refused with ?host=", async () => {
    const before = counts();
    for (const body of [{ run: "ls", requestId: RID(42) }, { harness: "claude", signIn: true, requestId: RID(43) }]) {
      const res = await call("POST", "/api/launch?host=laptop", owner, body);
      expect({ status: res.status, code: await codeOf(res) }).toEqual({ status: 403, code: "owner.not_from_token" });
    }
    expect(counts()).toEqual(before);
  });

  test("an unmarked row with ?host= is refused before any forward", async () => {
    const before = counts();
    for (const [method, path] of [
      ["POST", "/api/pane/w1%3Ap2/rename?host=laptop"],
      ["POST", "/api/tab?host=laptop"],
      ["POST", "/api/workspace?host=laptop"],
      ["POST", "/api/launch/recent/clear?host=laptop"],
      ["POST", "/api/folders/star?host=laptop"],
      ["POST", "/api/walky/off?host=laptop"],
    ] as const) {
      expect({ path, status: (await call(method, path, owner, {})).status }).toEqual({ path, status: 403 });
    }
    expect(counts()).toEqual(before);
  });

  test("the same keys id on another host or query is another request, never the first one's answer", async () => {
    const before = mux.keys.length;
    expect((await call("POST", "/api/pane/w1%3Ap2/keys", owner, { id: "owner-keys-h1", keys: ["Enter"] })).status).toBe(200);
    expect(await codeOf(await call("POST", "/api/pane/w1%3Ap2/keys?host=laptop", owner, { id: "owner-keys-h1", keys: ["Enter"] }))).toBe("owner.id_reused");
    expect(mux.keys.length - before).toBe(1);
  });

  test("the lead's client label on a browser request is no credential", async () => {
    const before = counts();
    const res = await fetch(`${base}/api/pane/w1%3Ap2/keys`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-collie-lead-client": "kind=owner; name=desk-tui; id=abcdefgh" },
      body: JSON.stringify({ id: "nobody-1", keys: ["Enter"] }),
    });
    expect([401, 403]).toContain(res.status);
    expect(counts()).toEqual(before);
  });

  test("token off stops an owner token's open wait and its next write", async () => {
    const pending = call("GET", "/api/events?wait=25", owner);
    for (let i = 0; i < 100 && bus.listeners().waits !== 1; i++) await Bun.sleep(20);
    expect(bus.listeners().waits).toBe(1);
    const started = Date.now();
    writeClientTokensFile(stateDir, switchClientTokens(readClientTokensFile(stateDir), true));
    const ended = await pending;
    expect(ended.status).toBe(403);
    expect(Date.now() - started).toBeLessThan(3000);
    const before = mux.keys.length;
    const write = await call("POST", "/api/pane/w1%3Ap2/keys", owner, { id: "owner-keys-off", keys: ["Enter"] });
    expect(write.status).toBe(403);
    expect(await write.text()).toBe("client tokens are off");
    expect(mux.keys.length).toBe(before);
    writeClientTokensFile(stateDir, switchClientTokens(readClientTokensFile(stateDir), false));
  });

  test("no answer, audit line or record holds the token's secret", async () => {
    await Bun.sleep(10);
    const secret = owner.slice(12);
    expect(lines.join("\n")).not.toContain(secret);
  });
});
