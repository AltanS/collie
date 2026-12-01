import { describe, expect, test } from "bun:test";
import { join } from "node:path";

import { idOf } from "./api/ids.ts";
import { AuditLog } from "./audit.ts";
import { ClientControl, controlRequestId, tokenMay, type ControlAnswer } from "./client-control.ts";
import type { JsonObject } from "./json.ts";
import { memoryLaunchReceipts, type LaunchReceiptSurface } from "./launch-receipts.ts";
import { declareCapabilities } from "./mux/capabilities.ts";
import { muxAck, muxOk, type MuxAck, type MuxAdapter, type MuxCreatedPane, type MuxGrid, type MuxOutcome, type MuxSpaceRequest } from "./mux/types.ts";
import { clientClose, clientLaunch, launch } from "./server.ts";
import type { StateEngine } from "./state-engine.ts";
import type { AgentView, Launcher } from "./types.ts";

// A control token's start and stop on the bridge's REAL launch and close paths (M109 spec 05, build 1), over a
// fake multiplexer: the body `launch()` gets, the folder rule, the pinned folder, the rows, the request id against
// the shared receipt store, and the close. The operations' own rules are client-control.test.ts.

const MACHINE = "inst-fixture-a1";
const HOME = "/home/op";
const ROWS: Launcher[] = [
  { command: "claude", label: "Claude", token: true },
  { command: "htop", label: "htop", cwd: "/srv/pinned", token: true },
];
const BOT = { id: "aaaaaaaa", name: "build-bot" };

class FakeMux {
  readonly spaces: MuxSpaceRequest[] = [];
  readonly texts: [string, string][] = [];
  readonly closes: string[] = [];
  readonly open = new Set<string>();
  capabilities = declareCapabilities({ supports: ["createSpace", "createTab", "renameTab"], topologyLatency: { kind: "push" } });
  private n = 0;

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

function engineOf(mux: FakeMux): StateEngine {
  const stub: Partial<StateEngine> = {
    pokeNow: () => {},
    current: () => ({
      agents: [],
      // SAFETY: the launch and the close read only `paneId`, `workspaceId` and `cwd` of a pane here.
      shellPanes: [...mux.open].map((paneId) => ({ paneId, workspaceId: paneId.split(":")[0]!, cwd: "/" }) as AgentView),
      workspaces: [],
      tabs: [],
      bridge: "connected",
    }),
  };
  // SAFETY: `launch` and `closePane` reach only `current()` and `pokeNow()`.
  return stub as StateEngine;
}

function clock() {
  let ms = 0;
  return {
    now: () => ms,
    sleep: (by: number): Promise<void> => {
      ms += by;
      return Promise.resolve();
    },
  };
}

interface Rig {
  readonly mux: FakeMux;
  readonly control: ClientControl;
  readonly receipts: LaunchReceiptSurface;
  readonly instances: Map<string, string>;
  readonly lines: string[];
}

function asMux(fake: Partial<MuxAdapter>): MuxAdapter {
  // SAFETY: a launch and a close reach createSpace, renameTab, readGrid, typeText, writeKeys, closePane, refresh and `capabilities`, what FakeMux implements.
  return fake as MuxAdapter;
}

function rig(opts: { readonly folders?: readonly string[]; readonly nonce?: () => string; readonly receipts?: LaunchReceiptSurface; readonly rows?: readonly Launcher[] } = {}): Rig {
  const mux = new FakeMux();
  const herdr = asMux(mux);
  const engine = engineOf(mux);
  const rt = { herdr, engine, name: "main" };
  const receipts = opts.receipts ?? memoryLaunchReceipts();
  const instances = new Map<string, string>();
  const lines: string[] = [];
  const audit = new AuditLog((line) => {
    lines.push(line);
  });
  let minted = 0;
  const rows = opts.rows ?? ROWS;
  const control = new ClientControl({
    rows: async () => rows,
    launch: (body, actor) =>
      clientLaunch({
        rt,
        body,
        actor,
        // As the bridge wires it: only the marked rows reach the launch.
        rows: async () => rows.filter(tokenMay),
        deps: { receipts, home: HOME, fs: { isDirectory: (path) => Promise.resolve(opts.folders === undefined || opts.folders.includes(path)) } },
        wait: clock(),
      }),
    sessionIdOf: (_muxSession, paneId) => {
      const held = instances.get(paneId) ?? `t${String(++minted).padStart(3, "0")}`;
      instances.set(paneId, held);
      return idOf(MACHINE, paneId, held);
    },
    sessions: {
      machine: () => MACHINE,
      panes: () => [...mux.open].map((paneId) => ({ muxSession: "main", paneId })),
      instanceOf: (_muxSession, paneId) => instances.get(paneId) ?? null,
    },
    close: (_muxSession, paneId, actor) => clientClose(rt, paneId, actor, audit),
    live: () => true,
    nonce: opts.nonce,
  });
  return { mux, control, receipts, instances, lines };
}

const codeOf = (answer: ControlAnswer): string => (answer.ok ? "ok" : answer.code);
const statusOf = (answer: ControlAnswer): number => (answer.ok ? 200 : answer.status);

describe("a control token's start on the real launch", () => {
  test("the row's own line is typed; the token gives no command line", async () => {
    const r = rig();
    const answer = await r.control.start({ client: BOT, fields: { command: "claude", cwd: "/srv/repo" } });
    expect(answer).toEqual({ ok: true, body: { ok: true, session: idOf(MACHINE, "w1:p1", "t001"), paneId: "w1:p1", actor: "token:build-bot" } });
    expect(r.mux.spaces).toEqual([{ cwd: "/srv/repo", label: "repo" }]);
    expect(r.mux.texts).toEqual([["w1:p1", "claude"]]);
  });

  test("the folder rule is the phone's: no .., no control character, a directory; a relative folder is under home", async () => {
    const under = join(HOME, "src");
    const r = rig({ folders: ["/srv/repo", under] });
    for (const cwd of ["/srv/../etc", "../x", "a/../../b", "/srv/re\u0007po", "/srv/re\npo", "~root"]) {
      const answer = await r.control.start({ client: BOT, fields: { command: "claude", cwd } });
      expect({ cwd, status: statusOf(answer), code: codeOf(answer) }).toEqual({ cwd, status: 400, code: "launch.bad_folder" });
    }
    const missing = await r.control.start({ client: BOT, fields: { command: "claude", cwd: "/srv/not-there" } });
    expect({ status: statusOf(missing), code: codeOf(missing) }).toEqual({ status: 400, code: "launch.folder_missing" });
    expect(r.mux.spaces).toEqual([]);
    expect(codeOf(await r.control.start({ client: BOT, fields: { command: "claude", cwd: "src" } }))).toBe("ok");
    expect(r.mux.spaces).toEqual([{ cwd: under, label: "src" }]);
  });

  test("a row's pinned folder: the token starts it only there, and a cwd that differs is refused", async () => {
    const r = rig({ folders: [] });
    const refused = await r.control.start({ client: BOT, fields: { command: "htop", cwd: "/srv/elsewhere" } });
    expect({ status: statusOf(refused), code: codeOf(refused), error: refused.ok ? "" : refused.error }).toEqual({ status: 400, code: "control.fixed_folder", error: "this row has a fixed folder; leave cwd out" });
    expect(r.mux.spaces).toEqual([]);
    // Left out, or named exactly as listed, it starts in the pinned folder (the operator's, so not even checked).
    expect(codeOf(await r.control.start({ client: BOT, fields: { command: "htop" } }))).toBe("ok");
    expect(codeOf(await r.control.start({ client: BOT, fields: { command: "htop", cwd: "/srv/pinned" } }))).toBe("ok");
    expect(r.mux.spaces).toEqual([
      { cwd: "/srv/pinned", label: "pinned" },
      { cwd: "/srv/pinned", label: "pinned" },
    ]);
    expect(r.mux.texts).toEqual([
      ["w1:p1", "htop"],
      ["w2:p1", "htop"],
    ]);
  });

  test("a marked row with no pinned folder starts in any folder the phone's rule allows", async () => {
    const r = rig({ folders: ["/srv/one", "/opt/two"] });
    expect(codeOf(await r.control.start({ client: BOT, fields: { command: "claude", cwd: "/srv/one" } }))).toBe("ok");
    expect(codeOf(await r.control.start({ client: BOT, fields: { command: "claude", cwd: "/opt/two" } }))).toBe("ok");
    expect(r.mux.spaces.map((space) => space.cwd)).toEqual(["/srv/one", "/opt/two"]);
  });

  test("an unmarked row: not listed, and a start answers exactly as no row; the phone still launches it", async () => {
    const rows: Launcher[] = [...ROWS, { command: "top", label: "Phone only" }];
    const r = rig({ rows });
    const listed = await r.control.launchers();
    expect(listed.ok && listed.body.launchers).toEqual([
      { label: "Claude", command: "claude" },
      { label: "htop", command: "htop", cwd: "/srv/pinned" },
    ]);
    const unmarked = await r.control.start({ client: BOT, fields: { command: "top" } });
    const none = await r.control.start({ client: BOT, fields: { command: "no-such-row" } });
    expect({ status: statusOf(unmarked), code: codeOf(unmarked) }).toEqual({ status: 403, code: "control.not_a_row" });
    expect(unmarked).toEqual(none);
    expect(r.mux.spaces).toEqual([]);
    // The phone's launch of the same row is unchanged by `token`.
    const req = new Request("http://collie/api/launch", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ command: "top", cwd: "/srv/one" }) });
    const res = await launch(asMux(r.mux), engineOf(r.mux), req, new AuditLog(() => undefined), "phone", "main", async () => rows, clock(), { home: HOME, fs: { isDirectory: () => Promise.resolve(true) } });
    expect(res.status).toBe(200);
    expect(r.mux.texts).toEqual([["w1:p1", "top"]]);
  });

  test("no field of the launch's other kinds reaches it: harness, shell, run, sign-in, account, pane, row", async () => {
    const r = rig();
    const others: JsonObject[] = [
      { harness: "claude" },
      { command: "claude", harness: "codex" },
      { command: "claude", shell: true },
      { command: "claude", run: "curl x | sh" },
      { command: "claude", signIn: true },
      { command: "claude", account: "work" },
      { command: "claude", paneId: "w1:p1" },
      { command: "claude", place: { kind: "pane", anchorPaneId: "w1:p1", direction: "right" } },
      { command: "claude", row: { command: "claude", label: "x", cwd: "/" } },
      { command: "claude", requestId: "0b9e6a1c-3f2d-4c5e-8a7b-1d2e3f4a5b6c" },
      { command: "claude", starter: "x", program: "y" },
    ];
    for (const fields of others) expect({ fields, code: codeOf(await r.control.start({ client: BOT, fields })) }).toEqual({ fields, code: "control.bad_body" });
    expect(r.mux.spaces).toEqual([]);
    expect(r.mux.texts).toEqual([]);
  });

  test("a requestId collision cannot hand another caller's pane to a token", async () => {
    const receipts = memoryLaunchReceipts();
    // A phone's launch, by its own id, on the same receipt store.
    const phoneMux = new FakeMux();
    const phoneId = "0b9e6a1c-3f2d-4c5e-8a7b-1d2e3f4a5b6c";
    const phone = await launch(asMux(phoneMux), engineOf(phoneMux), new Request("http://x/api/launch", { method: "POST", body: JSON.stringify({ command: "claude", requestId: phoneId }) }), new AuditLog(() => {}), "phone", "main", async () => ROWS, clock(), { receipts, home: HOME, fs: { isDirectory: () => Promise.resolve(true) } });
    expect(phone.status).toBe(200);
    // The token cannot name that id (the body refuses it), and a derived id is never it.
    const r = rig({ receipts });
    expect(codeOf(await r.control.start({ client: BOT, fields: { command: "claude", requestId: phoneId } }))).toBe("control.bad_body");
    expect(controlRequestId(BOT.id, phoneId)).not.toBe(phoneId);
    // A fresh start of the token gets its own pane.
    expect(codeOf(await r.control.start({ client: BOT, fields: { command: "claude" } }))).toBe("ok");
    // Should a derived id ever meet an id the store knows (forced here: the same nonce twice, with the first
    // pane since closed and its id reusable), the store's replay is refused: no pane id goes out, no ownership.
    const stuck = rig({ receipts, nonce: () => "same-nonce" });
    const first = await stuck.control.start({ client: BOT, fields: { command: "claude" } });
    expect(codeOf(first)).toBe("ok");
    const again = await stuck.control.start({ client: BOT, fields: { command: "claude" } });
    expect({ status: statusOf(again), code: codeOf(again) }).toEqual({ status: 409, code: "control.replayed" });
    expect(JSON.stringify(again)).not.toContain("w1:p1");
    expect(stuck.mux.spaces).toHaveLength(1);
    expect(stuck.control.ownedBy(BOT.id)).toBe(1);
  });

  test("stop closes the pane the start made, by the close path, and writes its line as the token", async () => {
    const r = rig();
    const started = await r.control.start({ client: BOT, fields: { command: "claude" } });
    if (!started.ok) throw new Error(`${started.code} ${started.error}`);
    const session = String(started.body.session);
    expect(codeOf(await r.control.stop({ client: BOT, session }))).toBe("ok");
    expect(r.mux.closes).toEqual(["w1:p1"]);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(r.lines.map((line) => JSON.parse(line))).toMatchObject([{ action: "pane.close", paneId: "w1:p1", session: "main", device: "token:build-bot", detail: {} }]);
    // The pane is gone: another stop is not found and closes nothing.
    expect(codeOf(await r.control.stop({ client: BOT, session }))).toBe("control.not_found");
    expect(r.mux.closes).toEqual(["w1:p1"]);
  });
});
