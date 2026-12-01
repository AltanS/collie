import { describe, expect, test } from "bun:test";

import { AuditLog, type AuditEntry } from "./audit.ts";
import { harnessLaunch } from "./harness-launch.ts";
import type { JsonObject } from "./json.ts";
import { memoryLaunchReceipts } from "./launch-receipts.ts";
import { launch, type LaunchDeps } from "./server.ts";
import type { StateEngine } from "./state-engine.ts";
import type { AgentView, CreateResponse, Launcher, WorkspaceView } from "./types.ts";
import { declareCapabilities, type MuxCapability } from "./mux/capabilities.ts";
import {
  muxAck,
  muxGone,
  muxOk,
  muxRefused,
  muxUnconfirmed,
  muxUnsupported,
  type MuxAck,
  type MuxAdapter,
  type MuxCreatedPane,
  type MuxGrid,
  type MuxOutcome,
  type MuxPane,
  type MuxSnapshot,
  type MuxSpaceRequest,
  type MuxSplitRequest,
  type MuxTabRequest,
} from "./mux/types.ts";

// M110 spec 02: `POST /api/launch` with `place`. The claims, each a test below:
//
//   1. Every refusal of the parser reaches the route as `launch.bad_place` (400), and nothing is created.
//   2. `place: { kind: "tab", anchorPaneId }` is the legacy `paneId` call: the same create, the same answer.
//      `{ kind: "tab", spaceId }` and `{ kind: "space" }` reach the right create.
//   3. A `pane` start of a shell, a row and an agent splits the anchor, types into the NEW pane, renames no
//      tab, and answers the new pane in the anchor's tab.
//   4. A split whose answer was lost answers `write_outcome_unknown` at once and types nothing, also when one
//      new pane stands in the anchor's tab afterwards (the hijack case).
//   5. The anchor gone (before, and mid-flight), the capability absent, a starter, a refused split.
//   6. A repeat `requestId` makes one pane; one in flight joins it.
//   7. The audit line under `COLLIE_AUDIT_CONTENT=none` keeps the placement, the side and the anchor.

const ID = "4d3c2b1a-0f9e-4d8c-8b7a-6f5e4d3c2b1a";
const ROW: Launcher = { command: "htop", label: "htop" };

function pane(overrides: Partial<AgentView> = {}): AgentView {
  return {
    paneId: "w3:p1",
    workspaceId: "w3",
    workspaceLabel: "Work",
    workspaceNumber: 1,
    tabId: "w3:t1",
    agent: "shell",
    status: "unknown",
    cwd: "/home/op/anchor",
    focused: true,
    ...overrides,
  };
}

function space(overrides: Partial<WorkspaceView> = {}): WorkspaceView {
  return { workspaceId: "w3", number: 1, label: "Work", focused: true, activeTabId: "w3:t1", tabCount: 1, paneCount: 1, ...overrides };
}

function engineWith(panes: AgentView[] = [pane()], workspaces: WorkspaceView[] = [space()]): StateEngine {
  const stub: Partial<StateEngine> = {
    pokeNow: () => {},
    current: () => ({ agents: [], shellPanes: panes, workspaces, tabs: [], bridge: "connected" }),
  };
  // SAFETY: `launch` reaches `current()` (the anchor, the space and the labels) and `pokeNow()` only.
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

/** A multiplexer that can split. Every call is noted, in order. */
class SplitMux {
  readonly calls: string[] = [];
  readonly splits: MuxSplitRequest[] = [];
  readonly tabs: MuxTabRequest[] = [];
  readonly spaces: MuxSpaceRequest[] = [];
  readonly texts: Array<[string, string]> = [];
  readonly keys: Array<[string, readonly string[]]> = [];
  readonly renames: Array<[string, string]> = [];
  readonly closes: string[] = [];
  capabilities = declareCapabilities({ supports: ["createSpace", "createTab", "renameTab", "splitPane"], topologyLatency: { kind: "push" } });
  /** What the next split answers instead of a pane. */
  splitAnswer: MuxOutcome<MuxCreatedPane> | null = null;
  /** Thrown from the middle of a split, after it was asked: an adapter that did not answer at all. */
  splitThrows: Error | null = null;
  /** Panes the snapshot lists, for the look a lost tab or space create runs. */
  listed: MuxPane[] = [];
  gate: Promise<void> | null = null;
  private n = 0;

  constructor(supports?: readonly MuxCapability[]) {
    if (supports !== undefined) this.capabilities = declareCapabilities({ supports, topologyLatency: { kind: "push" } });
  }

  async splitPane(request: MuxSplitRequest): Promise<MuxOutcome<MuxCreatedPane>> {
    this.calls.push("splitPane");
    this.splits.push(request);
    if (this.gate) await this.gate;
    if (this.splitThrows !== null) throw this.splitThrows;
    if (this.splitAnswer !== null) return this.splitAnswer;
    this.n++;
    return muxOk({ paneId: `w3:p${String(10 + this.n)}`, spaceId: "w3", spaceLabel: "w3", tabId: "w3:t1", cwd: request.cwd ?? "/" });
  }
  createTab(request: MuxTabRequest): Promise<MuxOutcome<MuxCreatedPane>> {
    this.calls.push("createTab");
    this.tabs.push(request);
    return Promise.resolve(muxOk({ paneId: "w3:p50", spaceId: request.spaceId, spaceLabel: request.spaceId, tabId: "w3:t2", cwd: request.cwd ?? "/" }));
  }
  createSpace(request: MuxSpaceRequest): Promise<MuxOutcome<MuxCreatedPane>> {
    this.calls.push("createSpace");
    this.spaces.push(request);
    return Promise.resolve(muxOk({ paneId: "w9:p1", spaceId: "w9", spaceLabel: request.label ?? "w9", tabId: "w9:t1", cwd: request.cwd }));
  }
  snapshot(): Promise<MuxSnapshot> {
    this.calls.push("snapshot");
    return Promise.resolve({ panes: this.listed, spaces: [], tabs: [] });
  }
  renameTab(tabId: string, label: string): Promise<MuxAck> {
    this.renames.push([tabId, label]);
    return Promise.resolve(muxAck());
  }
  readGrid(paneId: string): Promise<MuxOutcome<MuxGrid>> {
    return Promise.resolve(muxOk({ paneId, text: "$ ", truncated: false, revision: 1 }));
  }
  typeText(paneId: string, text: string): Promise<MuxAck> {
    this.texts.push([paneId, text]);
    return Promise.resolve(muxAck());
  }
  writeKeys(paneId: string, keys: readonly string[]): Promise<MuxAck> {
    this.keys.push([paneId, keys]);
    return Promise.resolve(muxAck());
  }
  closePane(paneId: string): Promise<MuxAck> {
    this.closes.push(paneId);
    return Promise.resolve(muxAck());
  }
  refresh(): Promise<void> {
    return Promise.resolve();
  }
}

function asMux(fake: Partial<MuxAdapter>): MuxAdapter {
  // SAFETY: a launch reaches the creates, `snapshot`, `renameTab`, `readGrid`, `typeText`, `writeKeys`,
  // `closePane`, `refresh` and `capabilities`, which is what SplitMux implements.
  return fake as MuxAdapter;
}

const post = (body: JsonObject) =>
  new Request("http://x/api/launch", { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } });

interface Run {
  readonly mux?: SplitMux;
  readonly engine?: StateEngine;
  readonly deps?: LaunchDeps;
  readonly audit?: AuditLog;
  /** Send the body as it is: no fresh `requestId` beside a `place` that has none. */
  readonly asIs?: boolean;
}

async function run(body: JsonObject, opts: Run = {}) {
  const mux = opts.mux ?? new SplitMux();
  // A start with `place` must name a request id (M110 round 2), so a test that is about something else gets one.
  const sent = opts.asIs === true || !("place" in body) || "requestId" in body ? body : { ...body, requestId: crypto.randomUUID() };
  const res = await launch(
    asMux(mux),
    opts.engine ?? engineWith(),
    post(sent),
    opts.audit ?? new AuditLog(() => {}),
    null,
    "default",
    () => Promise.resolve([ROW]),
    clock(),
    { harnesses: { launch: harnessLaunch }, home: "/home/op", fs: { isDirectory: () => Promise.resolve(true) }, ...opts.deps },
  );
  // SAFETY: `launch` answers a CreateResponse as JSON, or a plain-text 400 that parses to `null` here.
  const parsed = (await res.json().catch(() => null)) as (CreateResponse & { code?: string; detail?: JsonObject }) | null;
  return { status: res.status, body: parsed, mux };
}

const SPLIT_RIGHT = { kind: "pane", anchorPaneId: "w3:p1", direction: "right" } as const;

/** One pane as the multiplexer's snapshot lists it, for the look a lost create runs. */
function listed(paneId: string, tabId: string, focused: boolean): MuxPane {
  return { paneId, spaceId: "w3", spaceLabel: "Work", spaceNumber: 1, tabId, agent: "shell", status: "unknown", cwd: "/home/op/anchor", focused, alive: true, revision: 1 };
}

describe("the parser's refusals reach the route as launch.bad_place, and nothing is created", () => {
  const bodies: readonly (readonly [string, JsonObject, string])[] = [
    ["place beside paneId", { shell: true, paneId: "w3:p1", place: { kind: "space" } }, "with_pane_id"],
    ["an unknown key", { shell: true, place: { ...SPLIT_RIGHT, ratio: "0.3" } }, "unknown_key"],
    ["an unknown kind", { shell: true, place: { kind: "window" } }, "unknown_kind"],
    ["an unknown direction", { shell: true, place: { ...SPLIT_RIGHT, direction: "left" } }, "unknown_direction"],
    ["a missing anchor", { shell: true, place: { kind: "pane", direction: "down" } }, "no_anchor"],
    ["a tab in a named space is not in build 1", { shell: true, place: { kind: "tab", spaceId: "w3" } }, "unknown_key"],
    ["no kind", { shell: true, place: { anchorPaneId: "w3:p1" } }, "missing_kind"],
    ["a padded anchor", { shell: true, place: { ...SPLIT_RIGHT, anchorPaneId: "w3:p1 " } }, "padded"],
    ["paneId: null beside place", { shell: true, paneId: null, place: SPLIT_RIGHT }, "with_pane_id"],
    ["a direction on a tab", { shell: true, place: { kind: "tab", anchorPaneId: "w3:p1", direction: "right" } }, "direction_not_allowed"],
    ["a value that is not a string", { shell: true, place: { ...SPLIT_RIGHT, anchorPaneId: 3 } }, "not_string"],
    ["place that is not an object", { shell: true, place: "pane" }, "not_object"],
  ];
  for (const [name, body, problem] of bodies) {
    test(name, async () => {
      const { status, body: answer, mux } = await run(body);
      expect(status).toBe(400);
      expect(answer).toMatchObject({ ok: false, code: "launch.bad_place", detail: { problem } });
      expect(mux.calls).toEqual([]);
    });
  }

  test("a bad place is refused before the requestId is looked at, and before a starter is handed over", async () => {
    const { status, body } = await run({ starter: "s1", place: { kind: "nope" }, requestId: ID });
    expect(status).toBe(400);
    expect(body?.code).toBe("launch.bad_place");
  });

  test("a start with place and no requestId is 400 no_request_id, for every kind, before anything is touched", async () => {
    for (const place of [SPLIT_RIGHT, { kind: "tab", anchorPaneId: "w3:p1" }, { kind: "space" }, { ...SPLIT_RIGHT, anchorPaneId: "w3:p404" }] as const) {
      const { status, body, mux } = await run({ shell: true, place }, { asIs: true });
      expect({ place, status, problem: body?.detail?.problem }).toEqual({ place, status: 400, problem: "no_request_id" });
      expect(mux.calls).toEqual([]);
    }
    // A starter is held to it too, and the legacy fields are not.
    const starter = await run({ starter: "s1", place: SPLIT_RIGHT }, { asIs: true, mux: new SplitMux(["starters", "splitPane"]) });
    expect(starter.body?.detail?.problem).toBe("no_request_id");
    const legacy = await run({ shell: true, paneId: "w3:p1" }, { asIs: true });
    expect(legacy.status).toBe(200);
  });
});

describe("tab and space placements reach the create they name", () => {
  test("place tab beside a pane equals the legacy paneId call", async () => {
    const legacy = await run({ command: "htop", paneId: "w3:p1" });
    const placed = await run({ command: "htop", place: { kind: "tab", anchorPaneId: "w3:p1" } });
    expect(placed.mux.tabs).toEqual(legacy.mux.tabs);
    expect(placed.mux.tabs).toEqual([{ spaceId: "w3", label: "htop", cwd: "/home/op/anchor" }]);
    expect(placed.mux.calls).toEqual(legacy.mux.calls);
    expect(placed.body).toEqual(legacy.body);
    expect(placed.mux.texts).toEqual(legacy.mux.texts);
  });

  test("spaceId inside place is an unknown key, and nothing is created", async () => {
    const { status, body, mux } = await run({ shell: true, place: { kind: "tab", spaceId: "w3" } });
    expect(status).toBe(400);
    expect(body).toMatchObject({ code: "launch.bad_place", detail: { problem: "unknown_key" } });
    expect(mux.calls).toEqual([]);
  });

  test("place space creates a space, as no place does", async () => {
    const placed = await run({ command: "htop", cwd: "/home/op/work", place: { kind: "space" } });
    const plain = await run({ command: "htop", cwd: "/home/op/work" });
    expect(placed.mux.spaces).toEqual(plain.mux.spaces);
    expect(placed.mux.spaces).toHaveLength(1);
    expect(placed.mux.renames).toEqual(plain.mux.renames);
  });
});

describe("a pane placement splits the anchor and types into the new pane", () => {
  test("a shell: split right, nothing typed, no tab renamed, the new pane in the anchor's tab", async () => {
    const { status, body, mux } = await run({ shell: true, place: SPLIT_RIGHT });
    expect(status).toBe(200);
    expect(mux.splits).toEqual([{ paneId: "w3:p1", direction: "right", cwd: "/home/op/anchor" }]);
    expect(mux.calls).toEqual(["splitPane"]);
    expect(mux.texts).toEqual([]);
    expect(mux.renames).toEqual([]);
    expect(body).toEqual({ ok: true, pane: { paneId: "w3:p11", workspaceId: "w3", workspaceLabel: "Work", tabId: "w3:t1", cwd: "/home/op/anchor" }, placed: SPLIT_RIGHT });
  });

  test("a launcher row: split down, the line typed into the NEW pane, never into the anchor", async () => {
    const { body, mux } = await run({ command: "htop", place: { ...SPLIT_RIGHT, direction: "down" } });
    expect(mux.splits).toEqual([{ paneId: "w3:p1", direction: "down", cwd: "/home/op/anchor" }]);
    expect(mux.texts).toEqual([["w3:p11", "htop"]]);
    expect(mux.keys.map(([paneId]) => paneId)).toEqual(["w3:p11"]);
    expect(mux.renames).toEqual([]);
    expect(body).toMatchObject({ ok: true, pane: { paneId: "w3:p11", tabId: "w3:t1" } });
  });

  test("an agent: the agent's binary typed into the new pane, in the folder asked", async () => {
    const { body, mux } = await run({ harness: "claude", cwd: "/home/op/elsewhere", place: SPLIT_RIGHT });
    expect(mux.splits).toEqual([{ paneId: "w3:p1", direction: "right", cwd: "/home/op/elsewhere" }]);
    expect(mux.texts).toEqual([["w3:p11", "claude"]]);
    expect(body).toMatchObject({ ok: true, pane: { paneId: "w3:p11" } });
  });

  test("a row's pinned folder wins over the anchor's folder", async () => {
    const pinned: Launcher = { command: "htop", label: "htop", cwd: "/home/op/pinned" };
    const mux = new SplitMux();
    await launch(asMux(mux), engineWith(), post({ command: "htop", place: SPLIT_RIGHT, requestId: ID }), new AuditLog(() => {}), null, "default", () => Promise.resolve([pinned]), clock(), {
      home: "/home/op",
      fs: { isDirectory: () => Promise.resolve(true) },
    });
    expect(mux.splits[0]?.cwd).toBe("/home/op/pinned");
  });
});

describe("a split is never adopted by a look", () => {
  test("an unconfirmed split answers write_outcome_unknown at once, types nothing and reads no snapshot", async () => {
    const mux = new SplitMux();
    mux.splitAnswer = muxUnconfirmed("herdr pane.split: timed out after 5000ms");
    const receipts = memoryLaunchReceipts();
    const { status, body } = await run({ command: "htop", place: SPLIT_RIGHT, requestId: ID }, { mux, deps: { receipts } });
    expect(status).toBe(504);
    expect(body).toMatchObject({ code: "write_outcome_unknown" });
    expect(mux.calls).toEqual(["splitPane"]);
    expect(mux.texts).toEqual([]);
    expect(mux.keys).toEqual([]);
    expect(mux.calls).not.toContain("snapshot");
    // The id is kept as unknown, so a retap never splits again.
    expect(receipts.get(ID)).toMatchObject({ state: "unknown" });
    const again = await run({ command: "htop", place: SPLIT_RIGHT, requestId: ID }, { mux, deps: { receipts } });
    expect(again.status).toBe(504);
    expect(again.body).toMatchObject({ code: "write_outcome_unknown" });
    expect(mux.splits).toHaveLength(1);
    expect(mux.calls).toEqual(["splitPane"]);
  });

  test("a throw in the middle of a split leaves the id unknown, types nothing, and a retry never splits again", async () => {
    const mux = new SplitMux();
    mux.splitThrows = new Error("socket reset in the middle of the reply");
    const receipts = memoryLaunchReceipts();
    // The throw goes on to the caller (the server's own handler answers 500); what matters is what it left behind.
    await expect(run({ command: "htop", place: SPLIT_RIGHT, requestId: ID }, { mux, deps: { receipts } })).rejects.toThrow("socket reset");
    expect(mux.texts).toEqual([]);
    expect(receipts.get(ID)).toMatchObject({ state: "unknown" });
    mux.splitThrows = null;
    const again = await run({ command: "htop", place: SPLIT_RIGHT, requestId: ID }, { mux, deps: { receipts } });
    expect(again.status).toBe(504);
    expect(mux.splits).toHaveLength(1);
  });

  test("the hijack case: one new pane stands in the anchor's tab afterwards, and it is still not adopted", async () => {
    const mux = new SplitMux();
    mux.splitAnswer = muxUnconfirmed("herdr pane.split: connection closed before a reply");
    // Exactly one new pane in the anchor's tab, in the folder asked: the shape a tab look would adopt.
    // It may be a pane somebody else opened in that moment, so a split never reads it.
    mux.listed = [listed("w3:p1", "w3:t1", true), listed("w3:p77", "w3:t1", false)];
    const { status, body } = await run({ command: "htop", place: SPLIT_RIGHT }, { mux });
    expect(status).toBe(504);
    expect(body).toMatchObject({ code: "write_outcome_unknown" });
    expect(mux.texts).toEqual([]);
    expect(mux.keys).toEqual([]);
    expect(mux.calls).not.toContain("snapshot");
  });

  test("the control: a lost TAB create with the same new pane listed IS found by its folder", async () => {
    const mux = new SplitMux();
    mux.listed = [listed("w3:p1", "w3:t1", true)];
    const created = listed("w3:p77", "w3:t2", false);
    mux.createTab = (request: MuxTabRequest) => {
      mux.tabs.push(request);
      mux.listed = [...mux.listed, created];
      return Promise.resolve(muxUnconfirmed("timed out"));
    };
    const { body } = await run({ shell: true, place: { kind: "tab", anchorPaneId: "w3:p1" } }, { mux });
    expect(body).toMatchObject({ ok: true, pane: { paneId: "w3:p77" } });
  });
});

describe("the anchor, the capability, a starter and a refused split", () => {
  test("an anchor that is not in the snapshot is 404 launch.pane_unknown, before anything is touched", async () => {
    const { status, body, mux } = await run({ shell: true, place: { ...SPLIT_RIGHT, anchorPaneId: "w3:p404" } });
    expect(status).toBe(404);
    expect(body?.code).toBe("launch.pane_unknown");
    expect(mux.calls).toEqual([]);
  });

  test("an anchor that closes mid-flight (the split answers gone) is launch.pane_unknown, and the id may run again", async () => {
    const mux = new SplitMux();
    mux.splitAnswer = muxGone("herdr pane.split: pane_not_found: pane not found");
    const receipts = memoryLaunchReceipts();
    const { status, body } = await run({ command: "htop", place: SPLIT_RIGHT, requestId: ID }, { mux, deps: { receipts } });
    expect(status).toBe(404);
    expect(body?.code).toBe("launch.pane_unknown");
    expect(mux.texts).toEqual([]);
    expect(receipts.get(ID)).toBeUndefined();
  });

  test("a multiplexer with no splitPane is 409 launch.place_unsupported before anything is touched", async () => {
    const mux = new SplitMux(["createSpace", "createTab", "renameTab"]);
    const { status, body } = await run({ shell: true, place: SPLIT_RIGHT }, { mux });
    expect(status).toBe(409);
    expect(body).toMatchObject({ code: "launch.place_unsupported", detail: { reason: "no_capability", capability: "splitPane" } });
    expect(mux.calls).toEqual([]);
  });

  test("the capability is checked before the anchor: a gone anchor on a machine that cannot split is 409, not 404", async () => {
    const mux = new SplitMux(["createSpace", "createTab", "renameTab"]);
    const { status, body } = await run({ shell: true, place: { ...SPLIT_RIGHT, anchorPaneId: "w3:p404" } }, { mux });
    expect(status).toBe(409);
    expect(body).toMatchObject({ code: "launch.place_unsupported", detail: { reason: "no_capability" } });
  });

  test("an adapter that answers unsupported anyway is launch.place_unsupported too", async () => {
    const mux = new SplitMux();
    mux.splitAnswer = muxUnsupported("splitPane", "no");
    const { status, body } = await run({ shell: true, place: SPLIT_RIGHT }, { mux });
    expect(status).toBe(409);
    expect(body).toMatchObject({ code: "launch.place_unsupported", detail: { reason: "no_capability", capability: "splitPane" } });
  });

  test("a split the multiplexer refuses is 409 pane.create_failed with its own sentence", async () => {
    const mux = new SplitMux();
    mux.splitAnswer = muxRefused("size or position no space for a new pane");
    const { status, body } = await run({ command: "htop", place: SPLIT_RIGHT }, { mux });
    expect(status).toBe(409);
    expect(body).toMatchObject({ ok: false, code: "pane.create_failed", detail: { reason: "size or position no space for a new pane" } });
    expect(mux.texts).toEqual([]);
  });

  test("a starter with a pane or a tab place is 409 no_terminal; with a space place it goes to the starter", async () => {
    const starterMux = new SplitMux(["starters", "splitPane"]);
    const split = await run({ starter: "s1", place: SPLIT_RIGHT }, { mux: starterMux });
    expect(split.status).toBe(409);
    expect(split.body).toMatchObject({ code: "launch.place_unsupported", detail: { reason: "no_terminal" } });
    const tab = await run({ starter: "s1", place: { kind: "tab", anchorPaneId: "w3:p1" } }, { mux: starterMux });
    expect(tab.body).toMatchObject({ code: "launch.place_unsupported", detail: { reason: "no_terminal" } });
    // No terminal is a fact about the start, so it comes before the anchor, a fact about the moment.
    const gone = await run({ starter: "s1", place: { kind: "tab", anchorPaneId: "w3:p404" } }, { mux: starterMux });
    expect(gone.body).toMatchObject({ code: "launch.place_unsupported", detail: { reason: "no_terminal" } });
    expect(starterMux.calls).toEqual([]);
    const spaced = await run({ starter: "s1", place: { kind: "space" } }, { mux: starterMux });
    expect(spaced.body?.code).not.toBe("launch.place_unsupported");
  });

  test("a split on a durable-style starter machine is no_terminal (a starter never has a terminal to split)", async () => {
    const starterMux = new SplitMux(["starters"]);
    const { status, body } = await run({ starter: "s1", place: SPLIT_RIGHT }, { mux: starterMux });
    expect(status).toBe(409);
    expect(body).toMatchObject({ code: "launch.place_unsupported", detail: { reason: "no_terminal" } });
    expect(body && "placed" in body).toBe(false);
  });
});

describe("a repeat of the requestId makes one pane", () => {
  test("the second request replays the first pane", async () => {
    const mux = new SplitMux();
    const receipts = memoryLaunchReceipts();
    const first = await run({ command: "htop", place: SPLIT_RIGHT, requestId: ID }, { mux, deps: { receipts } });
    const second = await run({ command: "htop", place: SPLIT_RIGHT, requestId: ID }, { mux, deps: { receipts } });
    expect(mux.splits).toHaveLength(1);
    expect(mux.texts).toHaveLength(1);
    expect(second.body).toMatchObject({ ok: true, replayed: true, pane: { paneId: first.body?.ok === true ? first.body.pane.paneId : "?" } });
    // The replay answers what the first run did.
    expect(second.body).toMatchObject({ placed: SPLIT_RIGHT });
  });

  test("a replay answers the FIRST run's placed, never a comparison with the new body", async () => {
    const mux = new SplitMux();
    const receipts = memoryLaunchReceipts();
    await run({ command: "htop", place: SPLIT_RIGHT, requestId: ID }, { mux, deps: { receipts } });
    const other = await run({ command: "htop", place: { ...SPLIT_RIGHT, direction: "down" }, requestId: ID }, { mux, deps: { receipts } });
    expect(other.body).toMatchObject({ ok: true, replayed: true, placed: SPLIT_RIGHT });
    expect(mux.splits).toHaveLength(1);
  });

  test("a second request while the first is in flight joins it", async () => {
    const mux = new SplitMux();
    let open = (): void => {};
    mux.gate = new Promise<void>((resolve) => {
      open = resolve;
    });
    const receipts = memoryLaunchReceipts();
    const first = run({ shell: true, place: SPLIT_RIGHT, requestId: ID }, { mux, deps: { receipts } });
    const second = run({ shell: true, place: SPLIT_RIGHT, requestId: ID }, { mux, deps: { receipts } });
    await Promise.resolve();
    open();
    const [a, b] = await Promise.all([first, second]);
    expect(mux.splits).toHaveLength(1);
    expect(a.body).toMatchObject({ ok: true, pane: { paneId: "w3:p11" } });
    expect(b.body).toMatchObject({ ok: true, replayed: true, pane: { paneId: "w3:p11" } });
  });
});

describe("the audit line of a split", () => {
  function lines(content: "preview" | "none") {
    const entries: Array<AuditEntry & { detail?: JsonObject }> = [];
    const audit = new AuditLog((line) => {
      // SAFETY: the appender is handed formatAuditLine's own output, so the parse round-trips an AuditEntry.
      entries.push(JSON.parse(line) as AuditEntry & { detail?: JsonObject });
    }, { content });
    return { audit, entries };
  }

  test("pane.launch with the placement, the side and the anchor, kept under COLLIE_AUDIT_CONTENT=none", async () => {
    const { audit, entries } = lines("none");
    await run({ command: "htop", place: { ...SPLIT_RIGHT, direction: "down" }, requestId: ID }, { audit });
    expect(entries).toHaveLength(1);
    const [entry] = entries;
    expect(entry?.action).toBe("pane.launch");
    expect(entry?.paneId).toBe("w3:p11");
    expect(entry?.detail).toMatchObject({ placement: "pane", direction: "down", anchorPaneId: "w3:p1", requestId: ID });
    // The line typed and the folder stay content, redacted as they are on every other launch line.
    expect(entry?.detail?.command).not.toBe("htop");
    expect(entry?.detail?.cwd).not.toBe("/home/op/anchor");
  });

  test("a shell split is pane.create", async () => {
    const { audit, entries } = lines("preview");
    await run({ shell: true, place: SPLIT_RIGHT }, { audit });
    expect(entries[0]?.action).toBe("pane.create");
    expect(entries[0]?.detail).toMatchObject({ placement: "pane", direction: "right", anchorPaneId: "w3:p1" });
  });

  test("a legacy tab keeps its line exactly: tab.launch with besidePaneId and no placement", async () => {
    const { audit, entries } = lines("preview");
    await run({ command: "htop", paneId: "w3:p1" }, { audit });
    expect(entries[0]?.action).toBe("tab.launch");
    expect(entries[0]?.detail?.besidePaneId).toBe("w3:p1");
    expect(entries[0]?.detail?.placement).toBeUndefined();
  });
});

describe("placed: every success says where the start landed, in the wire form of place", () => {
  test("on each kind from place", async () => {
    const split = await run({ shell: true, place: { ...SPLIT_RIGHT, direction: "down" } });
    expect(split.body).toMatchObject({ ok: true, placed: { kind: "pane", anchorPaneId: "w3:p1", direction: "down" } });
    const tab = await run({ shell: true, place: { kind: "tab", anchorPaneId: "w3:p1" } });
    expect(tab.body).toMatchObject({ ok: true, placed: { kind: "tab", anchorPaneId: "w3:p1" } });
    const spaced = await run({ shell: true, cwd: "/home/op/work", place: { kind: "space" } });
    expect(spaced.body).toMatchObject({ ok: true, placed: { kind: "space" } });
  });

  test("on the legacy paneId and on a body with no placement field", async () => {
    const legacy = await run({ command: "htop", paneId: "w3:p1" });
    expect(legacy.body).toMatchObject({ ok: true, placed: { kind: "tab", anchorPaneId: "w3:p1" } });
    const plain = await run({ command: "htop", cwd: "/home/op/work" });
    expect(plain.body).toMatchObject({ ok: true, placed: { kind: "space" } });
  });

  test("never on a refusal", async () => {
    const mux = new SplitMux();
    mux.splitAnswer = muxRefused("no space for a new pane");
    const { body } = await run({ shell: true, place: SPLIT_RIGHT }, { mux });
    expect(body && "placed" in body).toBe(false);
  });
});
