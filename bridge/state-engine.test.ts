import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ActivityLedger } from "./activity.ts";
import { trackActivity } from "./activity-tracking.ts";

import {
  ATTENTION_WINDOW_MS,
  HOT_POLLS,
  StateEngine,
  terminalTitleIsStale,
  type EngineSnapshot,
  type ArgvNameProbe,
} from "./state-engine.ts";
import { HerdrMux } from "./mux/herdr/adapter.ts";
import { HerdrCoreMux } from "./mux/herdr-core/adapter.ts";
import { FakeHcCore } from "./mux/herdr-core/fake-core.ts";
import type { HerdrClient, PaneRead } from "./mux/herdr/client.ts";
import { muxOk, muxUnreachable } from "./mux/types.ts";
import type { MuxAdapter, MuxOutcome, MuxPane, MuxTab } from "./mux/types.ts";
import type { ForegroundProcess } from "./journal/types.ts";
import { toPaneWire } from "./types.ts";
import type { AgentStatus } from "./types.ts";

// HerdrClient carries private socket fields, so no fake can ever *be* one structurally — every fake
// here implements only the handful of read methods the engine actually calls. This is the one place
// that gap is bridged: `Partial<HerdrClient>` keeps the compiler checking each method's signature
// against the real client (a renamed or re-typed method still breaks these tests), and only the
// "the rest is never reached" step is asserted.
//
// The engine talks the mux port, so the fake socket client is wrapped in the REAL Herdr adapter —
// the wire→port mapping the engine's views are built out of is exercised here rather than mocked.
function asMux(fake: Partial<HerdrClient>): MuxAdapter {
  // SAFETY: a StateEngine poll only ever reaches sessionSnapshot / listWorkspaces / listPanes /
  // listTabs, plus readPane for a claude pane's session-name scrape (whose failure the engine
  // already treats as "keep the cached name"). Nothing these tests drive reaches any other member,
  // so the missing ones are unobservable.
  // A poll never asks for the session list, so an empty one is unobservable here.
  return new HerdrMux(fake as HerdrClient, () => []);
}

// The state engine polls the multiplexer, shapes the snapshot, and fires status transitions (which
// drive push notifications). We exercise it with a fake whose returned panes change between polls.

interface FakePane {
  pane_id: string;
  terminal_id: string;
  workspace_id: string;
  tab_id: string;
  focused: boolean;
  cwd: string;
  agent?: string | null;
  agent_status: AgentStatus;
  label?: string | null;
  revision: number;
  agent_session?: { source?: string; agent?: string; kind?: string; value?: string } | null;
  scroll?: {
    offset_from_bottom: number;
    max_offset_from_bottom: number;
    viewport_rows: number;
  } | null;
  tokens?: Record<string, string> | null;
}

function pane(
  id: string,
  ws: string,
  status: AgentStatus,
  agent: string | null,
  label?: string | null,
): FakePane {
  const p: FakePane = {
    pane_id: id,
    terminal_id: "term",
    workspace_id: ws,
    tab_id: `${ws}:t1`,
    focused: false,
    cwd: "/home/you/demo",
    agent,
    agent_status: status,
    revision: 0,
  };
  // `label` is omitted entirely unless the caller passed one — absent and null are different cases
  // on the wire, and several tests assert on the key's absence.
  if (label !== undefined) p.label = label;
  return p;
}

interface FakeWorkspace {
  workspace_id: string;
  number: number;
  label: string;
  focused: boolean;
  pane_count: number;
  tab_count: number;
  active_tab_id: string;
  agent_status: AgentStatus;
}

interface FakeTab {
  tab_id: string;
  workspace_id: string;
  number: number;
  label: string;
  focused: boolean;
  pane_count: number;
  agent_status: AgentStatus;
}

const ws = (id: string, number: number): FakeWorkspace => ({
  workspace_id: id,
  number,
  label: id,
  focused: false,
  pane_count: 1,
  tab_count: 1,
  active_tab_id: `${id}:t1`,
  agent_status: "idle",
});

class FakeHerdr {
  panes: FakePane[] = [];
  workspaces = [ws("w1", 1), ws("w2", 2)];
  tabs: FakeTab[] = [
    {
      tab_id: "w1:t1",
      workspace_id: "w1",
      number: 1,
      label: "1",
      focused: false,
      pane_count: 1,
      agent_status: "idle",
    },
  ];
  // The default path (herdr ≥ 0.7.2): one snapshot call carries workspaces + panes + tabs.
  sessionSnapshot() {
    return Promise.resolve({
      version: "0.7.2",
      protocol: 16,
      workspaces: this.workspaces,
      tabs: this.tabs,
      panes: this.panes,
    });
  }
  listWorkspaces() {
    return Promise.resolve(this.workspaces);
  }
  listPanes() {
    return Promise.resolve(this.panes);
  }
  listTabs() {
    return Promise.resolve(this.tabs);
  }
}

function makeEngine() {
  const herdr = new FakeHerdr();
  const engine = new StateEngine(asMux(herdr), 1500);
  const transitions: Array<{ pane: string; from: AgentStatus; to: AgentStatus }> = [];
  engine.onTransition((a, from, to) => transitions.push({ pane: a.paneId, from, to }));
  const removed: string[] = [];
  engine.onRemove((paneId) => removed.push(paneId));
  const poll = () => engine["poll"]();
  return { herdr, engine, transitions, removed, poll };
}

describe("StateEngine — transition detection", () => {
  test("does not fire a transition on the first sighting of a pane", async () => {
    const { herdr, transitions, poll } = makeEngine();
    herdr.panes = [pane("w1:p1", "w1", "blocked", "claude")];
    await poll();
    expect(transitions).toEqual([]);
  });

  test("fires when an agent's status changes between polls", async () => {
    const { herdr, transitions, poll } = makeEngine();
    herdr.panes = [pane("w1:p1", "w1", "working", "claude")];
    await poll(); // first sighting — suppressed
    herdr.panes = [pane("w1:p1", "w1", "blocked", "claude")];
    await poll();
    expect(transitions).toEqual([{ pane: "w1:p1", from: "working", to: "blocked" }]);
  });

  test("prunes a vanished pane so its return is a fresh first sighting", async () => {
    const { herdr, transitions, poll } = makeEngine();
    herdr.panes = [pane("w1:p1", "w1", "blocked", "claude")];
    await poll(); // first sighting
    herdr.panes = []; // pane closed
    await poll(); // pruned from prevStatus
    herdr.panes = [pane("w1:p1", "w1", "blocked", "claude")];
    await poll(); // reappears — must be treated as new, not a transition
    expect(transitions).toEqual([]);
  });
});

// M78 spec 07: herdr-core reports pi `working` while pi's question waits. The screen's ask wins.
describe("StateEngine — the screen's ask wins for blocked", () => {
  test("a pane the mux calls working is blocked while its screen shows an ask, and the push sees the transition", async () => {
    const { herdr, engine, transitions, poll } = makeEngine();
    const asking = new Set<string>();
    engine.liftScreenAsks((paneId) => asking.has(paneId));
    herdr.panes = [pane("w1:p1", "w1", "working", "pi")];
    await poll(); // first sighting
    asking.add("w1:p1");
    await poll();
    expect(engine.current().agents[0]!.status).toBe("blocked");
    expect(transitions).toEqual([{ pane: "w1:p1", from: "working", to: "blocked" }]);
    asking.delete("w1:p1");
    await poll();
    expect(engine.current().agents[0]!.status).toBe("working");
    expect(transitions.at(-1)).toEqual({ pane: "w1:p1", from: "blocked", to: "working" });
  });

  test("only raises: idle and done lift to blocked, blocked stays, and no ask leaves every status as reported", async () => {
    const { herdr, engine, poll } = makeEngine();
    engine.liftScreenAsks((paneId) => paneId !== "w1:p4");
    herdr.panes = [pane("w1:p1", "w1", "idle", "pi"), pane("w1:p2", "w1", "done", "pi"), pane("w1:p3", "w1", "blocked", "pi"), pane("w1:p4", "w1", "working", "pi")];
    await poll();
    expect(engine.current().agents.map((a) => a.status)).toEqual(["blocked", "blocked", "blocked", "working"]);
  });

  test("a pane blocked by an error is a question once its screen shows an ask: the error's mark goes (PR 787)", async () => {
    const fake = new FakeHcCore();
    const engine = new StateEngine(new HerdrCoreMux(fake, "/home/dev"), 1500);
    const poll = () => engine["poll"]();
    const asking = new Set<string>();
    engine.liftScreenAsks((paneId) => asking.has(paneId));
    const t1 = () => engine.current().agents.find((a) => a.paneId === "t1");
    fake.reportState("t1", "error");
    await poll();
    expect(t1()).toMatchObject({ status: "blocked", blockedBy: "error" });
    asking.add("t1");
    await poll();
    expect(t1()?.status).toBe("blocked");
    expect(t1()?.blockedBy).toBeUndefined();
    asking.delete("t1");
    await poll();
    expect(t1()).toMatchObject({ status: "blocked", blockedBy: "error" });
    // The next status the agent reports replaces it.
    fake.reportState("t1", "working");
    await poll();
    expect(t1()?.status).toBe("working");
    expect(t1()?.blockedBy).toBeUndefined();
  });

  test("with no screen reader wired the mux status stands", async () => {
    const { herdr, engine, poll } = makeEngine();
    herdr.panes = [pane("w1:p1", "w1", "working", "pi")];
    await poll();
    expect(engine.current().agents[0]!.status).toBe("working");
  });
});

describe("StateEngine — activity ledger binding", () => {
  test("seeds idle agents, tracks completions, and resets unread activity on agent exit", async () => {
    const { herdr, engine, poll } = makeEngine();
    const dir = mkdtempSync(join(tmpdir(), "collie-activity-lifecycle-"));
    let now = 100;
    const activity = new ActivityLedger({ stateDir: dir }, () => now);
    trackActivity(engine, activity, "default");
    try {
      herdr.panes = [pane("w1:p1", "w1", "idle", "pi")];
      await poll();
      expect(activity.get("default", "w1:p1")).toEqual({ activeAt: 100, seenAt: 100 });
      now = 200;
      herdr.panes = [pane("w1:p1", "w1", "working", "pi")];
      await poll();
      now = 300;
      herdr.panes = [pane("w1:p1", "w1", "idle", "pi")];
      await poll();
      expect(activity.get("default", "w1:p1")).toEqual({ activeAt: 300, seenAt: 100 });
      now = 400;
      activity.noteSeen("default", "w1:p1");
      expect(activity.get("default", "w1:p1")).toEqual({ activeAt: 300, seenAt: 400 });

      now = 500;
      herdr.panes = [pane("w1:p1", "w1", "working", "pi")];
      await poll();
      now = 600;
      herdr.panes = [pane("w1:p1", "w1", "unknown", null)];
      await poll();
      expect(activity.get("default", "w1:p1")).toEqual({ activeAt: 600, seenAt: 600 });
      now = 700;
      herdr.panes = [pane("w1:p1", "w1", "idle", "pi")];
      await poll();
      expect(activity.get("default", "w1:p1")).toEqual({ activeAt: 600, seenAt: 600 });

      herdr.panes = [];
      await poll();
      expect(activity.get("default", "w1:p1")).toBeUndefined();
    } finally {
      activity.stop();
      engine.stop();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  // A settled pane is only "new work" when a turn ended. Herdr's own TUI moves a pane from `done`
  // to `idle` when the operator acknowledges it there, and flicker gives `unknown → idle`; neither
  // may re-mark a pane Collie already showed as seen.
  test("only a turn that ends bumps activity for a settled pane", async () => {
    const { herdr, engine, poll } = makeEngine();
    const dir = mkdtempSync(join(tmpdir(), "collie-activity-settled-"));
    let now = 100;
    const activity = new ActivityLedger({ stateDir: dir }, () => now);
    trackActivity(engine, activity, "default");
    const step = async (at: number, status: AgentStatus) => {
      now = at;
      herdr.panes = [pane("w1:p1", "w1", status, "pi")];
      await poll();
    };
    try {
      // (a) working → done bumps; the operator reads it; done → idle must not bump it back.
      await step(100, "working");
      await step(200, "done");
      expect(activity.get("default", "w1:p1")).toEqual({ activeAt: 200, seenAt: 100 });
      now = 300;
      activity.noteSeen("default", "w1:p1");
      await step(400, "idle");
      expect(activity.get("default", "w1:p1")).toEqual({ activeAt: 200, seenAt: 300 });

      // idle → idle is not a transition at all, so nothing moves.
      await step(450, "idle");
      expect(activity.get("default", "w1:p1")).toEqual({ activeAt: 200, seenAt: 300 });

      // (b) idle → unknown bumps (a Working-side change), unknown → idle does not.
      await step(500, "unknown");
      expect(activity.get("default", "w1:p1")).toEqual({ activeAt: 500, seenAt: 300 });
      await step(600, "idle");
      expect(activity.get("default", "w1:p1")).toEqual({ activeAt: 500, seenAt: 300 });

      // (c) working → idle is a turn ending, so it still bumps.
      await step(700, "working");
      await step(800, "idle");
      expect(activity.get("default", "w1:p1")).toEqual({ activeAt: 800, seenAt: 300 });

      // (d) idle → blocked still bumps: the row's "since" counts from this clock.
      await step(900, "blocked");
      expect(activity.get("default", "w1:p1")).toEqual({ activeAt: 900, seenAt: 300 });
    } finally {
      activity.stop();
      engine.stop();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("StateEngine — removal events", () => {
  test("fires onRemove when a previously-seen agent pane vanishes", async () => {
    const { herdr, removed, poll } = makeEngine();
    herdr.panes = [pane("w1:p1", "w1", "blocked", "claude")];
    await poll(); // first sighting — now tracked
    herdr.panes = []; // pane closed
    await poll();
    expect(removed).toEqual(["w1:p1"]);
  });

  test("does not fire onRemove while a pane persists or merely changes status", async () => {
    const { herdr, removed, poll } = makeEngine();
    herdr.panes = [pane("w1:p1", "w1", "working", "claude")];
    await poll();
    herdr.panes = [pane("w1:p1", "w1", "blocked", "claude")]; // status change, still present
    await poll();
    expect(removed).toEqual([]);
  });

  test("does not fire onRemove for a vanished bare shell pane (never tracked)", async () => {
    const { herdr, removed, poll } = makeEngine();
    herdr.panes = [pane("w1:p2", "w1", "unknown", null)]; // shell pane, no agent
    await poll();
    herdr.panes = [];
    await poll();
    expect(removed).toEqual([]);
  });
});

describe("StateEngine — in-flight guard", () => {
  // A Herdr whose snapshot call hangs until released, so we can catch a second tick landing mid-poll.
  class GatedHerdr {
    starts = 0;
    private open: () => void = () => {};
    private readonly gate = new Promise<void>((resolve) => (this.open = resolve));
    constructor(private readonly panes: FakePane[]) {}
    release() {
      this.open();
    }
    async sessionSnapshot() {
      this.starts++;
      await this.gate;
      return { version: "0.7.2", protocol: 16, workspaces: [ws("w1", 1)], tabs: [], panes: this.panes };
    }
  }

  test("skips a tick while the previous poll is still in flight", async () => {
    const herdr = new GatedHerdr([pane("w1:p1", "w1", "idle", "claude")]);
    const engine = new StateEngine(asMux(herdr), 1500);
    const poll = () => engine["poll"]();

    const first = poll(); // starts the poll, hangs on the gate
    await poll(); // second tick — must early-return, not start a second poll
    expect(herdr.starts).toBe(1);

    herdr.release();
    await first;
    expect(herdr.starts).toBe(1);
  });
});

describe("StateEngine — snapshot shaping", () => {
  test("preserves the tab order reported by Herdr", async () => {
    const { herdr, engine, poll } = makeEngine();
    herdr.tabs = [
      { ...herdr.tabs[0]!, tab_id: "w1:t2", number: 2, label: "second" },
      { ...herdr.tabs[0]!, tab_id: "w1:t1", number: 1, label: "first" },
    ];

    await poll();

    expect(engine.current().tabs.map((tab) => tab.tabId)).toEqual(["w1:t2", "w1:t1"]);
  });

  test("splits agent panes from bare shell panes", async () => {
    const { herdr, engine, poll } = makeEngine();
    herdr.panes = [pane("w1:p1", "w1", "idle", "claude"), pane("w1:p2", "w1", "unknown", null)];
    await poll();
    const snap = engine.current();
    expect(snap.agents.map((a) => a.paneId)).toEqual(["w1:p1"]);
    expect(snap.shellPanes.map((a) => a.paneId)).toEqual(["w1:p2"]);
    expect(snap.shellPanes[0]!.agent).toBe("shell");
    expect(snap.bridge).toBe("connected");
  });

  test("threads a pane label through to the view when set, on agents and shells alike", async () => {
    const { herdr, engine, poll } = makeEngine();
    herdr.panes = [
      pane("w1:p1", "w1", "idle", "claude", "deploy"),
      pane("w1:p2", "w1", "unknown", null, "logs"),
    ];
    await poll();
    const snap = engine.current();
    expect(snap.agents[0]!.paneLabel).toBe("deploy");
    expect(snap.shellPanes[0]!.paneLabel).toBe("logs");
  });

  test("leaves paneLabel absent when the pane has no label (or a null/empty one)", async () => {
    const { herdr, engine, poll } = makeEngine();
    herdr.panes = [
      pane("w1:p1", "w1", "idle", "claude"), // no label field at all
      pane("w1:p2", "w1", "idle", "codex", null), // explicitly null
      pane("w1:p3", "w1", "idle", "codex", ""), // empty string → treated as unset
    ];
    await poll();
    for (const a of engine.current().agents) {
      expect(a.paneLabel).toBeUndefined();
      expect("paneLabel" in a).toBe(false);
    }
  });

  test("threads the agent's suggested prompts through to the view as tags, in order, without the token names", async () => {
    const { herdr, engine, poll } = makeEngine();
    herdr.panes = [
      {
        ...pane("w1:p1", "w1", "idle", "claude"),
        tokens: { task: "setup-herdr", suggestion_2: "Rewrite it", suggestion_1: "run the tests" },
      },
    ];
    await poll();
    const view = engine.current().agents[0]!;
    expect(view.suggestions).toEqual([
      { text: "run the tests", source: "tag" },
      { text: "Rewrite it", source: "tag" },
    ]);
    // The pane's other tokens stay behind the adapter: no field carries them.
    expect(JSON.stringify(view)).not.toContain("setup-herdr");
    expect(JSON.stringify(view)).not.toContain("suggestion_1");
  });

  test("leaves suggestions absent when the pane has no tokens, empty ones, or only others", async () => {
    const { herdr, engine, poll } = makeEngine();
    herdr.panes = [
      pane("w1:p1", "w1", "idle", "claude"), // no tokens field at all
      { ...pane("w1:p2", "w1", "idle", "claude"), tokens: null },
      { ...pane("w1:p3", "w1", "idle", "claude"), tokens: {} },
      { ...pane("w1:p4", "w1", "idle", "claude"), tokens: { task: "x", suggestion_1: "  " } },
    ];
    await poll();
    const agents = engine.current().agents;
    expect(agents).toHaveLength(4);
    for (const a of agents) expect("suggestions" in a).toBe(false);
  });

  // The gate lives in the bridge (ADR 0200): a list belongs to the turn that ended, so a client never
  // needs the status to know it is stale.
  test("drops the list unless the agent is idle or done", async () => {
    const { herdr, engine, poll } = makeEngine();
    const tokens = { suggestion_1: "run the tests" };
    herdr.panes = [
      { ...pane("w1:p1", "w1", "idle", "claude"), tokens },
      { ...pane("w1:p2", "w1", "done", "claude"), tokens },
      { ...pane("w1:p3", "w1", "working", "claude"), tokens },
      { ...pane("w1:p4", "w1", "blocked", "claude"), tokens },
      { ...pane("w1:p5", "w1", "unknown", "claude"), tokens },
    ];
    await poll();
    const shown = new Map(engine.current().agents.map((a) => [a.paneId, a.suggestions !== undefined]));
    expect(Object.fromEntries(shown)).toEqual({ "w1:p1": true, "w1:p2": true, "w1:p3": false, "w1:p4": false, "w1:p5": false });
  });

  test("a pane whose screen shows an ask is blocked, so its list goes", async () => {
    const { herdr, engine, poll } = makeEngine();
    herdr.panes = [{ ...pane("w1:p1", "w1", "idle", "claude"), tokens: { suggestion_1: "run the tests" } }];
    engine.liftScreenAsks((paneId) => paneId === "w1:p1");
    await poll();
    const view = engine.current().agents[0]!;
    expect(view.status).toBe("blocked");
    expect("suggestions" in view).toBe(false);
  });

  test("adds the harness's own suggestion from the screen read, after the tags, and never twice", async () => {
    const { herdr, engine, poll } = makeEngine();
    herdr.panes = [
      { ...pane("w1:p1", "w1", "idle", "claude"), tokens: { suggestion_1: "run the tests" } },
      pane("w1:p2", "w1", "idle", "claude"),
      { ...pane("w1:p3", "w1", "idle", "claude"), tokens: { suggestion_1: "fix it" } },
      pane("w1:p4", "w1", "working", "claude"),
    ];
    engine.readScreenGhosts((paneId) => (paneId === "w1:p5" ? null : "fix it"));
    await poll();
    const byId = new Map(engine.current().agents.map((a) => [a.paneId, a.suggestions]));
    expect(byId.get("w1:p1")).toEqual([
      { text: "run the tests", source: "tag" },
      { text: "fix it", source: "ghost" },
    ]);
    expect(byId.get("w1:p2")).toEqual([{ text: "fix it", source: "ghost" }]);
    // The same words as a tag: one entry, and it keeps the tag's source.
    expect(byId.get("w1:p3")).toEqual([{ text: "fix it", source: "tag" }]);
    // A working agent shows no ghost of its last turn.
    expect(byId.get("w1:p4")).toBeUndefined();
  });

  test("three tags leave no room for the ghost", async () => {
    const { herdr, engine, poll } = makeEngine();
    herdr.panes = [{ ...pane("w1:p1", "w1", "idle", "claude"), tokens: { suggestion_1: "a", suggestion_2: "b", suggestion_3: "c" } }];
    engine.readScreenGhosts(() => "d");
    await poll();
    expect(engine.current().agents[0]!.suggestions?.map((s) => s.text)).toEqual(["a", "b", "c"]);
  });

  test("a bare shell pane carries no suggestions, tokens or not", async () => {
    const { herdr, engine, poll } = makeEngine();
    herdr.panes = [{ ...pane("w1:p1", "w1", "idle", null), tokens: { suggestion_1: "run the tests" } }];
    engine.readScreenGhosts(() => "fix it");
    await poll();
    const snap = engine.current();
    for (const p of [...snap.agents, ...snap.shellPanes]) expect("suggestions" in p).toBe(false);
  });

  test("sorts agents by workspace number, never by status (ADR 0063)", async () => {
    // This used to assert urgency first (`w1:p1`, `w2:p2`, `w2:p1`). The blocked pane led only because
    // it was blocked, so it would have moved the moment it resumed. Within w2 the listing's own order
    // holds: the idle pane was listed first and stays first, though the working one outranks it.
    const { herdr, engine, poll } = makeEngine();
    herdr.panes = [
      pane("w2:p1", "w2", "idle", "claude"),
      pane("w1:p1", "w1", "blocked", "codex"),
      pane("w2:p2", "w2", "working", "claude"),
    ];
    await poll();
    expect(engine.current().agents.map((a) => a.paneId)).toEqual(["w1:p1", "w2:p1", "w2:p2"]);
  });

  test("marks the bridge disconnected when a poll throws", async () => {
    const { herdr, engine, poll } = makeEngine();
    herdr.panes = [pane("w1:p1", "w1", "idle", "claude")];
    await poll();
    expect(engine.current().bridge).toBe("connected");
    herdr.sessionSnapshot = () => Promise.reject(new Error("socket down"));
    await poll();
    expect(engine.current().bridge).toBe("disconnected");
    expect(engine.current().muxFault).toBeUndefined();
  });

  test("names a refused token while the mux is down for it, and drops the name on the next good read", async () => {
    const { herdr, engine, poll } = makeEngine();
    herdr.panes = [pane("w1:p1", "w1", "idle", "claude")];
    const good = herdr.sessionSnapshot.bind(herdr);
    herdr.sessionSnapshot = () => Promise.reject(new Error("token-refused: the durable agent answered 401"));
    await poll();
    expect([engine.current().bridge, engine.current().muxFault]).toEqual(["disconnected", "token-refused"]);
    herdr.sessionSnapshot = good;
    await poll();
    expect(engine.current().bridge).toBe("connected");
    expect("muxFault" in engine.current()).toBe(false);
  });
});

// ── ONE STABLE ORDER, AND IT IS THE MULTIPLEXER'S ────────────────────────────
// Space, then tab, then the pane's own position in that tab — each read off the arrangement the mux
// reported. Nothing sorts by pane id any more: an id is opaque (identity rule 1), so alphabetical
// order over ids put `%10` before `%2` and `pN` before `pC`, and two panes side by side on the desk
// reached the phone in an order the desk never showed.
describe("StateEngine — the order panes arrive in", () => {
  function muxPane(fields: Partial<MuxPane> & { paneId: string }): MuxPane {
    return {
      spaceId: "w1",
      spaceLabel: "collie",
      spaceNumber: 1,
      tabId: "w1:t1",
      cwd: "/home/dev/collie",
      focused: false,
      alive: true,
      agent: "claude",
      status: "idle",
      ...fields,
    };
  }
  const muxTab = (tabId: string): MuxTab => ({
    tabId,
    spaceId: "w1",
    number: 1,
    label: "1",
    focused: false,
    paneCount: 2,
  });

  function engineOf(panes: readonly MuxPane[], tabs: readonly MuxTab[]): StateEngine {
    // SAFETY: a poll over this herd reaches `snapshot()` and the session-name scrape's guard, and
    // nothing else — every pane here is idle, so no read is issued. The members left off are
    // unobservable in this test.
    const stub: Partial<MuxAdapter> = {
      reachable: () => Promise.resolve(true),
      snapshot: () => Promise.resolve({ panes, spaces: [], tabs }),
    };
    // SAFETY: see above — every member this poll can reach is present on `stub`.
    return new StateEngine(stub as MuxAdapter, 1500);
  }

  test("keeps each tab's panes in the mux's own order, not in pane-id order", async () => {
    // `pN` sorts before `pC` alphabetically and after it positionally. The mux's array is the truth.
    const engine = engineOf(
      [muxPane({ paneId: "pC" }), muxPane({ paneId: "pN" }), muxPane({ paneId: "pA" })],
      [muxTab("w1:t1")],
    );
    await engine["poll"]();
    expect(engine.current().agents.map((a) => a.paneId)).toEqual(["pC", "pN", "pA"]);
  });

  test("orders tabs by their place in the mux's tab array, whatever their ids read like", async () => {
    const engine = engineOf(
      [
        muxPane({ paneId: "p1", tabId: "w1:t9" }),
        muxPane({ paneId: "p2", tabId: "w1:t2" }),
      ],
      [muxTab("w1:t9"), muxTab("w1:t2")],
    );
    await engine["poll"]();
    expect(engine.current().agents.map((a) => a.paneId)).toEqual(["p1", "p2"]);
  });

  test("status never orders — a blocked pane keeps its place (ADR 0063)", async () => {
    // The opposite of what this test asserted before: a blocked pane used to lead wherever it sat, so
    // it jumped to the top when it blocked and back when it resumed, on every surface that kept the
    // bridge's order. Urgency is a mark the phone paints, never a position.
    const engine = engineOf(
      [muxPane({ paneId: "p1" }), muxPane({ paneId: "p2", status: "blocked" })],
      [muxTab("w1:t1")],
    );
    await engine["poll"]();
    expect(engine.current().agents.map((a) => a.paneId)).toEqual(["p1", "p2"]);
  });

  test("a status flip between two polls leaves the order exactly as it was", async () => {
    const panes: MuxPane[] = [
      muxPane({ paneId: "p1", status: "idle" }),
      muxPane({ paneId: "p2", tabId: "w1:t2", status: "done" }),
      muxPane({ paneId: "p3", tabId: "w1:t2", status: "idle" }),
      muxPane({ paneId: "p4", spaceId: "w2", spaceNumber: 2, tabId: "w2:t1", status: "idle" }),
    ];
    const engine = engineOf(panes, [muxTab("w1:t1"), muxTab("w1:t2"), muxTab("w2:t1")]);
    await engine["poll"]();
    const before = engine.current().agents.map((a) => [a.paneId, a.tabPosition]);
    expect(before).toEqual([["p1", 0], ["p2", 0], ["p3", 1], ["p4", 0]]);

    panes[3] = { ...panes[3]!, status: "blocked" };
    panes[0] = { ...panes[0]!, status: "done" };
    panes[2] = { ...panes[2]!, status: "blocked" };
    await engine["poll"]();
    expect(engine.current().agents.map((a) => [a.paneId, a.tabPosition])).toEqual(before);
    expect(engine.current().agents.map((a) => a.status)).toEqual(["done", "done", "blocked", "blocked"]);
  });

  test("a pane whose tab the listing does not hold sorts LAST, never ahead of a placed one", async () => {
    const engine = engineOf(
      [muxPane({ paneId: "fresh", tabId: "w1:t-new" }), muxPane({ paneId: "placed" })],
      [muxTab("w1:t1")],
    );
    await engine["poll"]();
    expect(engine.current().agents.map((a) => a.paneId)).toEqual(["placed", "fresh"]);
  });

  test("bare shells take the same order", async () => {
    const engine = engineOf(
      [
        muxPane({ paneId: "pC", agent: "shell", status: "unknown" }),
        muxPane({ paneId: "pA", agent: "shell", status: "unknown" }),
      ],
      [muxTab("w1:t1")],
    );
    await engine["poll"]();
    expect(engine.current().shellPanes.map((a) => a.paneId)).toEqual(["pC", "pA"]);
  });
});

describe("StateEngine — snapshot vs legacy path", () => {
  const drivePoll = (engine: StateEngine) =>
    engine["poll"]();

  const snap = (panes: FakePane[]) => ({
    version: "0.7.2",
    protocol: 16,
    workspaces: [ws("w1", 1)],
    tabs: [],
    panes,
  });

  test("polls via session.snapshot and never touches the list calls when supported", async () => {
    let listCalls = 0;
    const herdr = {
      sessionSnapshot: () => Promise.resolve(snap([pane("w1:p1", "w1", "idle", "claude")])),
      listWorkspaces: () => ((listCalls++), Promise.resolve([])),
      listPanes: () => ((listCalls++), Promise.resolve([])),
      listTabs: () => ((listCalls++), Promise.resolve([])),
    };
    const engine = new StateEngine(asMux(herdr), 1500);
    await drivePoll(engine);
    expect(listCalls).toBe(0);
    expect(engine.current().agents.map((a) => a.paneId)).toEqual(["w1:p1"]);
    expect(engine.current().bridge).toBe("connected");
  });

  test("an unknown-variant error falls through to list calls in the SAME tick, then never retries snapshot", async () => {
    let snapCalls = 0;
    let listCalls = 0;
    const herdr = {
      sessionSnapshot: () => {
        snapCalls++;
        return Promise.reject(
          new Error(
            "herdr session.snapshot: invalid_request: invalid request: unknown variant `session.snapshot`, expected one of `ping`",
          ),
        );
      },
      listWorkspaces: () => ((listCalls++), Promise.resolve([ws("w1", 1)])),
      listPanes: () => Promise.resolve([pane("w1:p1", "w1", "idle", "claude")]),
      listTabs: () => Promise.resolve([]),
    };
    const engine = new StateEngine(asMux(herdr), 1500);
    await drivePoll(engine);
    // Same-tick fallback: one snapshot attempt, then the list path, connected with real data.
    expect(snapCalls).toBe(1);
    expect(listCalls).toBe(1);
    expect(engine.current().bridge).toBe("connected");
    expect(engine.current().agents.map((a) => a.paneId)).toEqual(["w1:p1"]);
    // Permanent: the next tick goes straight to the list path, no wasted snapshot probe.
    await drivePoll(engine);
    expect(snapCalls).toBe(1);
    expect(listCalls).toBe(2);
  });

  test("a transient snapshot error does NOT fall back and keeps trying snapshot", async () => {
    let snapCalls = 0;
    let listCalls = 0;
    const herdr = {
      sessionSnapshot: () => {
        snapCalls++;
        return Promise.reject(new Error("herdr session.snapshot: timed out after 5000ms"));
      },
      listWorkspaces: () => ((listCalls++), Promise.resolve([])),
      listPanes: () => Promise.resolve([]),
      listTabs: () => Promise.resolve([]),
    };
    const engine = new StateEngine(asMux(herdr), 1500);
    await drivePoll(engine);
    expect(snapCalls).toBe(1);
    expect(listCalls).toBe(0); // no fallback on a transient error
    expect(engine.current().bridge).toBe("disconnected");
    await drivePoll(engine);
    expect(snapCalls).toBe(2); // still on the snapshot path
    expect(listCalls).toBe(0);
  });
});

describe("StateEngine — session name enrichment", () => {
  // A named claude input box: the rule above the ❯ prompt carries the /rename session name. The box
  // is a whole input frame (top edge, prompt, bottom edge), the shape the frame module finds.
  const named = (name: string) => [`──────── ${name} ──`, "❯ ", "────────────────"].join("\n");
  // An unnamed input box (plain rule) — no session name to extract.
  const plainBox = ["────────────────", "❯ ", "────────────────"].join("\n");

  // A fake herdr that also serves per-pane text, so enrichSessionNames has something to read. The
  // production StateEngine short-circuits when `readPane` is absent (the other fakes here omit it),
  // which is exactly why those tests are unaffected by the enrichment step.
  class NameHerdr {
    panes: FakePane[] = [];
    texts = new Map<string, string>();
    // Every readPane call, verbatim. This read is only harmless because of WHICH source it asks for
    // and how few lines it wants; a fake that swallowed those arguments would let that regress with
    // every test still green.
    reads: Array<Parameters<HerdrClient["readPane"]>> = [];
    sessionSnapshot() {
      return Promise.resolve({ version: "0.7.2", protocol: 16, workspaces: [ws("w1", 1)], tabs: [], panes: this.panes });
    }
    // Panes whose read rejects, as a socket error mid-read would.
    failing = new Set<string>();
    readPane(...args: Parameters<HerdrClient["readPane"]>): Promise<PaneRead> {
      const [paneId] = args;
      this.reads.push(args);
      if (this.failing.has(paneId)) return Promise.reject(new Error("read failed"));
      return Promise.resolve({ pane_id: paneId, text: this.texts.get(paneId) ?? "", truncated: false, revision: 0 });
    }
  }

  function makeNameEngine() {
    const herdr = new NameHerdr();
    const engine = new StateEngine(asMux(herdr), 1500);
    const poll = () => engine["poll"]();
    const agent = (id: string) => engine.current().agents.find((a) => a.paneId === id)!;
    return { herdr, engine, poll, agent };
  }

  function makeTitledEngine(titles: Record<string, { person?: string; agent?: string }>) {
    const herdr = new NameHerdr();
    const engine = new StateEngine(asMux(herdr), 1500, { titles: (a) => titles[a.paneId] });
    const poll = () => engine["poll"]();
    const agent = (id: string) => engine.current().agents.find((a) => a.paneId === id)!;
    return { herdr, poll, agent };
  }

  test("the journal's names win: the person's name is sessionName and the agent's title is agentTitle", async () => {
    const { herdr, poll, agent } = makeTitledEngine({ "w1:p1": { person: "migrate lodge", agent: "Lodge migration" }, "w1:p2": { agent: "Colour prompt" } });
    herdr.panes = [pane("w1:p1", "w1", "idle", "claude"), pane("w1:p2", "w1", "idle", "opencode")];
    herdr.texts.set("w1:p1", named("screen-name"));
    await poll();
    expect(agent("w1:p1").sessionName).toBe("migrate lodge");
    expect(agent("w1:p1").agentTitle).toBe("Lodge migration");
    expect(agent("w1:p2").agentTitle).toBe("Colour prompt");
    expect("sessionName" in agent("w1:p2")).toBe(false);
    // A pane the journal named spends no screen read on a name.
    expect(herdr.reads.some(([id]) => id === "w1:p1")).toBe(false);
  });

  test("the screen read stays the fallback while the journal names no person, and the agent's title still rides", async () => {
    const { herdr, poll, agent } = makeTitledEngine({ "w1:p1": { agent: "Lodge migration" } });
    herdr.panes = [pane("w1:p1", "w1", "idle", "claude")];
    herdr.texts.set("w1:p1", named("screen-name"));
    await poll();
    expect(agent("w1:p1").sessionName).toBe("screen-name");
    expect(agent("w1:p1").agentTitle).toBe("Lodge migration");
  });

  // The same engine on a multiplexer that hands out plain text, as the Herdr core does: every grid
  // it reads carries `unstyled` and no colour escape. Only the flag and the text differ from the
  // styled engine above.
  function makeCoreEngine(titles: Record<string, { person?: string; agent?: string }>) {
    const herdr = new NameHerdr();
    const mux = asMux(herdr);
    const readGrid = mux.readGrid.bind(mux);
    mux.readGrid = async (id, req) => {
      const res = await readGrid(id, req);
      return res.ok ? { ok: true, value: { ...res.value, unstyled: true } } : res;
    };
    const engine = new StateEngine(mux, 1500, { titles: (a) => titles[a.paneId] });
    const poll = () => engine["poll"]();
    const agent = (id: string) => engine.current().agents.find((a) => a.paneId === id)!;
    return { herdr, poll, agent };
  }
  const sessionRef = (value: string) => ({ source: "hook", agent: "claude", kind: "id", value });

  test("core pane with no session ref: the name on the screen shows, as before pull request 849", async () => {
    const { herdr, poll, agent } = makeCoreEngine({});
    herdr.panes = [pane("w1:p1", "w1", "idle", "claude")];
    herdr.texts.set("w1:p1", named("my-rename"));
    await poll();
    expect(agent("w1:p1").sessionName).toBe("my-rename");
  });

  test("core pane with no session ref and no title tracker: the name on the screen shows", async () => {
    const herdr = new NameHerdr();
    const mux = asMux(herdr);
    const readGrid = mux.readGrid.bind(mux);
    mux.readGrid = async (id, req) => {
      const res = await readGrid(id, req);
      return res.ok ? { ok: true, value: { ...res.value, unstyled: true } } : res;
    };
    const engine = new StateEngine(mux, 1500);
    const p = pane("w1:p1", "w1", "idle", "claude");
    p.agent_session = sessionRef("sess-1");
    herdr.panes = [p];
    herdr.texts.set("w1:p1", named("my-rename"));
    await engine["poll"]();
    // Nothing can answer from a journal here, so the screen stays the only source.
    expect(engine.current().agents.find((a) => a.paneId === "w1:p1")!.sessionName).toBe("my-rename");
  });

  test("core pane with a session ref: the journal's name shows, not the screen's", async () => {
    const { herdr, poll, agent } = makeCoreEngine({ "w1:p1": { person: "journal-name", agent: "Refactor cache layer" } });
    const p = pane("w1:p1", "w1", "idle", "claude");
    p.agent_session = sessionRef("sess-1");
    herdr.panes = [p];
    herdr.texts.set("w1:p1", named("screen-name"));
    await poll();
    expect(agent("w1:p1").sessionName).toBe("journal-name");
    expect(agent("w1:p1").agentTitle).toBe("Refactor cache layer");
  });

  test("core pane with a session ref and a journal that holds no name: a mode badge on the screen shows no name", async () => {
    const { herdr, poll, agent } = makeCoreEngine({ "w1:p1": { agent: "Refactor cache layer" } });
    const p = pane("w1:p1", "w1", "idle", "claude");
    p.agent_session = sessionRef("sess-1");
    herdr.panes = [p];
    herdr.texts.set("w1:p1", named("ultracode"));
    await poll();
    expect("sessionName" in agent("w1:p1")).toBe(false);
    expect(agent("w1:p1").agentTitle).toBe("Refactor cache layer");
  });

  test("core pane with a session ref: a real /rename called ultracode in the journal still shows", async () => {
    const { herdr, poll, agent } = makeCoreEngine({ "w1:p1": { person: "ultracode", agent: "Refactor cache layer" } });
    const p = pane("w1:p1", "w1", "idle", "claude");
    p.agent_session = sessionRef("sess-1");
    herdr.panes = [p];
    herdr.texts.set("w1:p1", named("ultracode"));
    await poll();
    expect(agent("w1:p1").sessionName).toBe("ultracode");
  });

  test("core pane that learns its session ref after a bridge restart: the screen name shows first, then goes, then the journal's name shows", async () => {
    const titles: Record<string, { person?: string; agent?: string }> = {};
    const { herdr, poll, agent } = makeCoreEngine(titles);
    const p = pane("w1:p1", "w1", "idle", "claude");
    p.revision = 5;
    herdr.panes = [p];
    herdr.texts.set("w1:p1", named("ultracode"));
    await poll();
    // Before the ref: the old behaviour, a badge may show as the name.
    expect(agent("w1:p1").sessionName).toBe("ultracode");

    // The ref arrives at the same revision. The cached screen name must not outlive it.
    p.agent_session = sessionRef("sess-1");
    titles["w1:p1"] = { agent: "Refactor cache layer" };
    await poll();
    expect("sessionName" in agent("w1:p1")).toBe(false);
    expect(agent("w1:p1").agentTitle).toBe("Refactor cache layer");

    // The journal later holds the person's name: it shows.
    titles["w1:p1"] = { person: "real-name", agent: "Refactor cache layer" };
    p.revision = 6;
    await poll();
    expect(agent("w1:p1").sessionName).toBe("real-name");
  });

  test("core pane: a journal name that is cleared does not bring back an earlier screen name", async () => {
    const titles: Record<string, { person?: string; agent?: string }> = {};
    const { herdr, poll, agent } = makeCoreEngine(titles);
    const p = pane("w1:p1", "w1", "idle", "claude");
    p.revision = 1;
    herdr.panes = [p];
    herdr.texts.set("w1:p1", named("stale-screen"));
    await poll();
    expect(agent("w1:p1").sessionName).toBe("stale-screen");

    p.agent_session = sessionRef("sess-1");
    titles["w1:p1"] = { person: "renamed" };
    p.revision = 2;
    await poll();
    expect(agent("w1:p1").sessionName).toBe("renamed");

    titles["w1:p1"] = {};
    p.revision = 3;
    await poll();
    expect("sessionName" in agent("w1:p1")).toBe(false);
  });

  test("core pane that switches session ref at the same revision drops the earlier session's screen name", async () => {
    const titles: Record<string, { person?: string; agent?: string }> = {};
    const { herdr, poll, agent } = makeCoreEngine(titles);
    const p = pane("w1:p1", "w1", "idle", "claude");
    p.revision = 5;
    herdr.panes = [p];
    herdr.texts.set("w1:p1", named("old-name"));
    await poll();
    expect(agent("w1:p1").sessionName).toBe("old-name");

    p.agent_session = sessionRef("sess-2");
    await poll();
    expect("sessionName" in agent("w1:p1")).toBe(false);
  });

  test("styled multiplexer with a session ref: a default-colour /rename on the screen still shows when the journal names no person", async () => {
    const { herdr, poll, agent } = makeTitledEngine({ "w1:p1": { agent: "Lodge migration" } });
    const p = pane("w1:p1", "w1", "idle", "claude");
    p.agent_session = sessionRef("sess-1");
    herdr.panes = [p];
    herdr.texts.set("w1:p1", [`\u001b[0m──────── screen-name ─`, "❯ ", "────────────────"].join("\n"));
    await poll();
    expect(agent("w1:p1").sessionName).toBe("screen-name");
  });

  test("styled multiplexer: the screen name shows with no ref, with a ref and no person in the journal, and with no tracker at all", async () => {
    // No ref and no journal.
    const a = makeTitledEngine({});
    a.herdr.panes = [pane("w1:p1", "w1", "idle", "claude")];
    a.herdr.texts.set("w1:p1", named("screen-name"));
    await a.poll();
    expect(a.agent("w1:p1").sessionName).toBe("screen-name");

    // A ref and a journal that holds only the agent's title: the screen read is not skipped.
    const b = makeTitledEngine({ "w1:p1": { agent: "Lodge migration" } });
    const pb = pane("w1:p1", "w1", "idle", "claude");
    pb.agent_session = sessionRef("sess-1");
    b.herdr.panes = [pb];
    b.herdr.texts.set("w1:p1", named("screen-name"));
    await b.poll();
    expect(b.agent("w1:p1").sessionName).toBe("screen-name");
    expect(b.agent("w1:p1").agentTitle).toBe("Lodge migration");

    // No tracker wired at all.
    const c = makeNameEngine();
    const pc = pane("w1:p1", "w1", "idle", "claude");
    pc.agent_session = sessionRef("sess-1");
    c.herdr.panes = [pc];
    c.herdr.texts.set("w1:p1", named("screen-name"));
    await c.poll();
    expect(c.agent("w1:p1").sessionName).toBe("screen-name");
  });

  test("styled multiplexer: the journal's name wins and a ref attached at the same revision changes nothing it shows", async () => {
    const titles: Record<string, { person?: string; agent?: string }> = {};
    const { herdr, poll, agent } = makeTitledEngine(titles);
    const p = pane("w1:p1", "w1", "idle", "claude");
    p.revision = 5;
    herdr.panes = [p];
    herdr.texts.set("w1:p1", named("screen-name"));
    await poll();
    expect(agent("w1:p1").sessionName).toBe("screen-name");

    p.agent_session = sessionRef("sess-1");
    titles["w1:p1"] = { person: "journal-name" };
    await poll();
    expect(agent("w1:p1").sessionName).toBe("journal-name");

    // The journal later holds no person: the screen name is read again, as it was before.
    titles["w1:p1"] = {};
    p.revision = 6;
    await poll();
    expect(agent("w1:p1").sessionName).toBe("screen-name");
  });

  test("threads a claude pane's /rename session name onto the view — claude-only", async () => {
    const { herdr, poll, agent } = makeNameEngine();
    herdr.panes = [pane("w1:p1", "w1", "idle", "claude"), pane("w1:p2", "w1", "idle", "codex")];
    herdr.texts.set("w1:p1", named("my-feature"));
    herdr.texts.set("w1:p2", named("ignored")); // codex is never read, so never named
    await poll();
    expect(agent("w1:p1").sessionName).toBe("my-feature");
    expect(agent("w1:p2").sessionName).toBeUndefined();
  });

  // The push names its pane from what the listener is handed (see the transition loop in poll).
  test("a transition listener sees the pane's session name", async () => {
    const { herdr, engine, poll } = makeNameEngine();
    const seen: Array<string | undefined> = [];
    engine.onTransition((a) => seen.push(a.sessionName));
    herdr.panes = [pane("w1:p1", "w1", "working", "claude")];
    herdr.texts.set("w1:p1", named("lss-port"));
    await poll(); // first sighting: learns the name, fires nothing
    herdr.panes = [pane("w1:p1", "w1", "done", "claude")];
    await poll();
    expect(seen).toEqual(["lss-port"]);
  });

  test("a transition listener sees a session name first read on the same poll", async () => {
    const { herdr, engine, poll } = makeNameEngine();
    const seen: Array<string | undefined> = [];
    engine.onTransition((a) => seen.push(a.sessionName));
    herdr.panes = [{ ...pane("w1:p1", "w1", "working", "claude"), revision: 1 }];
    herdr.texts.set("w1:p1", plainBox);
    await poll();
    herdr.panes = [{ ...pane("w1:p1", "w1", "done", "claude"), revision: 2 }];
    herdr.texts.set("w1:p1", named("lss-port"));
    await poll();
    expect(seen).toEqual(["lss-port"]);
  });

  test("a transition still fires when the session-name read fails", async () => {
    const { herdr, engine, poll } = makeNameEngine();
    const seen: Array<string | undefined> = [];
    engine.onTransition((a) => seen.push(a.sessionName));
    herdr.panes = [{ ...pane("w1:p1", "w1", "working", "claude"), revision: 1 }];
    herdr.texts.set("w1:p1", named("lss-port"));
    await poll();
    herdr.panes = [{ ...pane("w1:p1", "w1", "done", "claude"), revision: 2 }];
    herdr.failing.add("w1:p1");
    await poll();
    expect(herdr.reads).toHaveLength(2); // the second poll did read, and the read failed
    expect(seen).toEqual(["lss-port"]); // the last-known name, and the transition was not lost
  });

  // The scroll-jump guard. A `recent` read that wants more rows than the pane shows makes Herdr
  // harvest the pages above it, and on a full-screen agent that means scrolling the operator's pane
  // up and back — once per poll, per idle claude pane. Nothing in the types stops the source from
  // drifting back, and CI can't see the symptom: it only shows on a real terminal.
  test("reads the visible grid, never recent", async () => {
    const { herdr, poll } = makeNameEngine();
    herdr.panes = [pane("w1:p1", "w1", "idle", "claude")];
    herdr.texts.set("w1:p1", named("pinned"));
    await poll();
    // The count is not the safety-critical half — `visible` clamps to the viewport however large it
    // is — so it is pinned only to keep the whole call in one assertion. Change it freely, here too.
    // `ansi`, because colour tells a name from a mode badge; it is also the format that never makes
    // Herdr harvest scrollback (see readPane in server.ts).
    expect(herdr.reads).toEqual([["w1:p1", "visible", 40, "ansi"]]);
  });

  test("forgets the name once the input box shows a plain rule again", async () => {
    const { herdr, poll, agent } = makeNameEngine();
    herdr.panes = [{ ...pane("w1:p1", "w1", "idle", "claude"), revision: 1 }];
    herdr.texts.set("w1:p1", named("ultracode"));
    await poll();
    herdr.panes = [{ ...pane("w1:p1", "w1", "idle", "claude"), revision: 2 }];
    herdr.texts.set("w1:p1", plainBox);
    await poll();
    expect(agent("w1:p1").sessionName).toBeUndefined();
  });

  test("leaves sessionName absent for an unnamed claude session (plain rule)", async () => {
    const { herdr, poll, agent } = makeNameEngine();
    herdr.panes = [pane("w1:p1", "w1", "idle", "claude")];
    herdr.texts.set("w1:p1", plainBox);
    await poll();
    expect(agent("w1:p1").sessionName).toBeUndefined();
    expect("sessionName" in agent("w1:p1")).toBe(false);
  });

  test("keeps the last-known name when a later poll can't see the input box (sticky)", async () => {
    const { herdr, poll, agent } = makeNameEngine();
    herdr.panes = [pane("w1:p1", "w1", "idle", "claude")];
    herdr.texts.set("w1:p1", named("kept"));
    await poll(); // learns it
    herdr.texts.set("w1:p1", "● Working…\n  ⎿  no input box in view"); // extractor → undefined
    await poll();
    expect(agent("w1:p1").sessionName).toBe("kept");
  });

  test("drops the cached name when the pane vanishes, so a reused id starts clean", async () => {
    const { herdr, poll, agent } = makeNameEngine();
    herdr.panes = [pane("w1:p1", "w1", "idle", "claude")];
    herdr.texts.set("w1:p1", named("old"));
    await poll(); // cached
    herdr.panes = [];
    await poll(); // pane gone → cache pruned
    herdr.panes = [pane("w1:p1", "w1", "idle", "claude")];
    herdr.texts.set("w1:p1", plainBox); // reappears, now unnamed
    await poll();
    expect(agent("w1:p1").sessionName).toBeUndefined();
  });

  test("a failing pane read never blanks the name or fails the poll", async () => {
    const { herdr, engine, poll, agent } = makeNameEngine();
    herdr.panes = [pane("w1:p1", "w1", "idle", "claude")];
    herdr.texts.set("w1:p1", named("safe"));
    await poll();
    herdr.readPane = () => Promise.reject(new Error("read down"));
    await poll();
    expect(agent("w1:p1").sessionName).toBe("safe"); // last-known kept
    expect(engine.current().bridge).toBe("connected"); // the poll itself still succeeded
  });

  // THE READ FOLLOWS THE REVISION (#189).
  //
  // The scrape costs one socket read per claude pane per poll, so a herd of idle agents pays for a
  // screen nobody changed. Herdr stamps every pane with a content revision, and the engine reads
  // again only when that number moves. The tests above all leave `revision` at 0, which is exactly
  // the skip path — these three pin the whole rule, so neither half can rot unseen.
  const atRevision = (p: FakePane, revision: number): FakePane => ({ ...p, revision });

  test("re-reads a claude pane whose revision moved, and the new name lands on the view", async () => {
    const { herdr, poll, agent } = makeNameEngine();
    herdr.panes = [atRevision(pane("w1:p1", "w1", "idle", "claude"), 7)];
    herdr.texts.set("w1:p1", named("first"));
    await poll();
    herdr.panes = [atRevision(pane("w1:p1", "w1", "idle", "claude"), 8)]; // the screen changed
    herdr.texts.set("w1:p1", named("second"));
    await poll();
    expect(herdr.reads.length).toBe(2);
    expect(agent("w1:p1").sessionName).toBe("second");
  });

  test("skips the read entirely while the revision stands still", async () => {
    const { herdr, poll, agent } = makeNameEngine();
    herdr.panes = [atRevision(pane("w1:p1", "w1", "idle", "claude"), 7)];
    herdr.texts.set("w1:p1", named("first"));
    await poll();
    // A name the second poll would pick up — if it read at all. It must not.
    herdr.texts.set("w1:p1", named("never-seen"));
    await poll();
    expect(herdr.reads.length).toBe(1);
    expect(agent("w1:p1").sessionName).toBe("first");
  });

  // tmux and zellij hand over no per-pane revision, so their panes have nothing to compare and must
  // keep the old behaviour: read every poll. This one goes through the mux port directly — the
  // Herdr wire type always carries a revision, so a pane without one cannot come from that adapter.
  test("reads a pane that carries no revision on every poll (tmux, zellij)", async () => {
    const claudePane: MuxPane = {
      paneId: "%1",
      spaceId: "$0",
      spaceLabel: "collie",
      spaceNumber: 1,
      tabId: "@0",
      cwd: "/home/you/demo",
      focused: false,
      alive: true,
      agent: "claude",
      status: "idle",
    };
    let reads = 0;
    // SAFETY: this poll reaches `snapshot()` and the session-name `readGrid`, and nothing else.
    const stub: Partial<MuxAdapter> = {
      reachable: () => Promise.resolve(true),
      snapshot: () => Promise.resolve({ panes: [claudePane], spaces: [], tabs: [] }),
      readGrid: (paneId: string) => {
        reads++;
        return Promise.resolve(muxOk({ paneId, text: named("unstamped"), truncated: false, revision: 0 }));
      },
    };
    // SAFETY: see above — every member this poll can reach is present on `stub`.
    const engine = new StateEngine(stub as MuxAdapter, 1500);
    await engine["poll"]();
    await engine["poll"]();
    expect(reads).toBe(2);
    expect(engine.current().agents[0]!.sessionName).toBe("unstamped");
  });
});

// Muse names its sessions in its own journal, never on the screen, so the engine reads them
// through the injected probe (bridge/journal/muse.ts) instead of the grid — and feeds them into
// the same sticky cache as Claude's, with the same say-nothing/sticky contract. These tests drive
// the engine side with a probe stub; the probe itself is pinned against real logs in muse.test.ts.
describe("StateEngine — muse session names", () => {
  const musePane: MuxPane = {
    paneId: "w1:p9",
    spaceId: "w1",
    spaceLabel: "demo",
    spaceNumber: 1,
    tabId: "w1:t1",
    cwd: "/home/you/demo",
    focused: false,
    alive: true,
    agent: "muse",
    status: "idle",
    revision: 1,
  };

  function makeMuseEngine(
    probe: ArgvNameProbe,
    panes: MuxPane[] = [musePane],
    foreground: () => MuxOutcome<readonly ForegroundProcess[]> = () =>
      muxOk([{ argv: ["muse", "resume", "some-uuid"] }]),
  ) {
    let processReads = 0;
    // SAFETY: this poll reaches `snapshot()` and `foregroundProcesses`, and nothing else.
    const stub: Partial<MuxAdapter> = {
      reachable: () => Promise.resolve(true),
      snapshot: () => Promise.resolve({ panes, spaces: [], tabs: [] }),
      foregroundProcesses: () => {
        processReads++;
        return Promise.resolve(foreground());
      },
    };
    // SAFETY: see above — every member this poll can reach is present on `stub`.
    const engine = new StateEngine(stub as MuxAdapter, 1500, { argvNames: { muse: probe } });
    const poll = () => engine["poll"]();
    const agent = () => engine.current().agents[0]!;
    return { engine, poll, agent, processReads: () => processReads };
  }

  test("a named muse session names the pane", async () => {
    const { poll, agent } = makeMuseEngine(() => Promise.resolve("landing-page"));
    await poll();
    expect(agent().sessionName).toBe("landing-page");
  });

  test("an unnamed muse session leaves sessionName absent entirely", async () => {
    const { poll, agent } = makeMuseEngine(() => Promise.resolve(null));
    await poll();
    expect(agent().sessionName).toBeUndefined();
    expect("sessionName" in agent()).toBe(false);
  });

  test("the probe gets the foreground argv when the pane reports no session", async () => {
    let seen: unknown;
    const { poll, processReads } = makeMuseEngine((_ref, processes) => {
      seen = processes;
      return Promise.resolve(null);
    });
    await poll();
    expect(processReads()).toBe(1);
    expect(seen).toEqual([{ argv: ["muse", "resume", "some-uuid"] }]);
  });

  test("a pane that already reports its session costs no foreground read", async () => {
    const reported: MuxPane = {
      ...musePane,
      agentSession: { kind: "id", value: "01a0a28c-ba4b-76f2-a3d8-637a1b190f6a" },
    };
    let seenRef: unknown;
    const { poll, agent, processReads } = makeMuseEngine((ref) => {
      seenRef = ref;
      return Promise.resolve("by-ref");
    }, [reported]);
    await poll();
    expect(processReads()).toBe(0);
    expect(seenRef).toEqual({ kind: "id", value: "01a0a28c-ba4b-76f2-a3d8-637a1b190f6a" });
    expect(agent().sessionName).toBe("by-ref");
  });

  test("say-nothing keeps the last-known name; a later unnamed answer drops it", async () => {
    let answer: string | null | undefined = "kept";
    const panes: MuxPane[] = [{ ...musePane }];
    const { poll, agent } = makeMuseEngine(() => Promise.resolve(answer), panes);
    await poll();
    expect(agent().sessionName).toBe("kept");
    answer = undefined; // binding unreadable this poll — sticky wins
    panes[0] = { ...musePane, revision: 2 };
    await poll();
    expect(agent().sessionName).toBe("kept");
    answer = null; // the exact session is unnamed now — the old name goes
    panes[0] = { ...musePane, revision: 3 };
    await poll();
    expect(agent().sessionName).toBeUndefined();
    expect("sessionName" in agent()).toBe(false);
  });

  // `muse resume <named>`, quit, then a bare `muse` in the same pane: the new session binds by
  // nothing, so the probe says nothing, and the old session's name must not stay on the pane.
  test("a name leaves with its session: a pane that can no longer be bound drops it", async () => {
    let answer: string | null | undefined = "landing-page";
    let argv = ["muse", "resume", "some-uuid"];
    const panes: MuxPane[] = [{ ...musePane }];
    const { poll, agent } = makeMuseEngine(() => Promise.resolve(answer), panes, () => muxOk([{ argv }]));
    await poll();
    expect(agent().sessionName).toBe("landing-page");
    answer = undefined;
    argv = ["muse"];
    panes[0] = { ...musePane, revision: 2 };
    await poll();
    expect(agent().sessionName).toBeUndefined();
    expect("sessionName" in agent()).toBe(false);
  });

  test("a foreground read that fails keeps the name: the binding is unknown, not lost", async () => {
    let answer: string | null | undefined = "landing-page";
    let read: MuxOutcome<readonly ForegroundProcess[]> = muxOk([{ argv: ["muse", "resume", "some-uuid"] }]);
    const panes: MuxPane[] = [{ ...musePane }];
    const { poll, agent } = makeMuseEngine(() => Promise.resolve(answer), panes, () => read);
    await poll();
    expect(agent().sessionName).toBe("landing-page");
    answer = undefined;
    read = muxUnreachable("socket closed");
    panes[0] = { ...musePane, revision: 2 };
    await poll();
    expect(agent().sessionName).toBe("landing-page");
  });

  test("a rename lands when the revision moves", async () => {
    let answer: string | null | undefined = "first";
    const panes: MuxPane[] = [{ ...musePane }];
    const { poll, agent } = makeMuseEngine(() => Promise.resolve(answer), panes);
    await poll();
    expect(agent().sessionName).toBe("first");
    answer = "second";
    panes[0] = { ...musePane, revision: 2 };
    await poll();
    expect(agent().sessionName).toBe("second");
  });

  test("with no probe wired, a muse pane is untouched and its argv is never read", async () => {
    let processReads = 0;
    // SAFETY: this poll reaches `snapshot()` only.
    const stub: Partial<MuxAdapter> = {
      reachable: () => Promise.resolve(true),
      snapshot: () => Promise.resolve({ panes: [musePane], spaces: [], tabs: [] }),
      foregroundProcesses: () => {
        processReads++;
        return Promise.resolve(muxOk([]));
      },
    };
    // SAFETY: see above — every member this poll can reach is present on `stub`.
    const engine = new StateEngine(stub as MuxAdapter, 1500);
    await engine["poll"]();
    expect(processReads).toBe(0);
    expect("sessionName" in engine.current().agents[0]!).toBe(false);
  });
});

describe("StateEngine — poke / cadence / onUpdate", () => {
  test("onUpdate fires with the fresh snapshot after a successful poll, but not after a failed one", async () => {
    const { herdr, engine, poll } = makeEngine();
    const updates: EngineSnapshot[] = [];
    engine.onUpdate((s) => updates.push(s));
    herdr.panes = [pane("w1:p1", "w1", "idle", "claude")];
    await poll();
    expect(updates.length).toBe(1);
    expect(updates[0]!.agents.map((a) => a.paneId)).toEqual(["w1:p1"]);
    herdr.sessionSnapshot = () => Promise.reject(new Error("down"));
    await poll();
    expect(updates.length).toBe(1); // failed poll does not notify
  });

  // A snapshot call gated on a manual release, so a poke can land while a poll is in flight.
  class GatedSnapshot {
    calls = 0;
    readonly panes: FakePane[] = [];
    private open: () => void = () => {};
    private readonly gate = new Promise<void>((resolve) => (this.open = resolve));
    release() {
      this.open();
    }
    async sessionSnapshot() {
      this.calls++;
      await this.gate;
      return { version: "0.7.2", protocol: 16, workspaces: [ws("w1", 1)], tabs: [], panes: this.panes };
    }
  }

  test("pokeNow queues exactly one follow-up poll when one is already in flight", async () => {
    const herdr = new GatedSnapshot();
    const engine = new StateEngine(asMux(herdr), 1500);
    // Mark started without the interval firing: drive polls by hand.
    engine["started"] = true;
    const poll = () => engine["poll"]();

    const first = poll(); // calls=1, hangs on the gate
    engine.pokeNow(); // in-flight → queue one follow-up
    engine.pokeNow(); // coalesced into the same single follow-up
    herdr.release();
    await first;
    await Promise.resolve(); // let the drained follow-up poll settle
    await Promise.resolve();
    expect(herdr.calls).toBe(2); // initial + one follow-up, not three
    engine["started"] = false;
  });

  test("pokeNow is a no-op once stopped", async () => {
    const herdr = new GatedSnapshot();
    const engine = new StateEngine(asMux(herdr), 1500);
    engine.pokeNow(); // never started → no-op
    expect(herdr.calls).toBe(0);
  });

  test("setCadence re-arms the interval only when started and changed", async () => {
    const { herdr, engine, poll } = makeEngine();
    const cadence = () => engine["cadenceMs"];
    const timer = () => engine["timer"];

    engine.setCadence(9000); // not started → no-op
    expect(cadence()).toBe(1500);

    // Connect first: a relax ordered before the engine has ever connected is PARKED, not applied
    // (pinned by its own test below), so re-arming has to be asked of a connected engine. This poll
    // runs BEFORE start(), whose own first poll would otherwise still be in flight and make this
    // one a no-op against the in-flight guard.
    herdr.panes = [pane("w1:p1", "w1", "idle", "claude")];
    await poll();

    engine.start();
    expect(cadence()).toBe(1500);
    const before = timer();
    engine.setCadence(1500); // unchanged → no re-arm
    expect(timer()).toBe(before);
    engine.setCadence(12_000); // changed → re-arm
    expect(cadence()).toBe(12_000);
    expect(timer()).not.toBe(before);
    engine.stop();
  });

  // Relaxing is earned by a connected poll, never granted on the event watch's ack. The ack proves
  // a census answered; it does not prove `snapshot()` succeeded. Relaxing on it alone left a cold
  // start's missed first poll standing for a whole idle interval — 13.1 s, measured on zellij.
  test("a relax ordered before the first connected poll is parked until one lands", async () => {
    const { herdr, engine, poll } = makeEngine();
    const cadence = () => engine["cadenceMs"];
    engine["started"] = true;
    engine.setCadence(12_000); // never connected → parked; the fast cadence keeps retrying
    expect(cadence()).toBe(1500);
    herdr.panes = [pane("w1:p1", "w1", "idle", "claude")];
    await poll();
    expect(cadence()).toBe(12_000); // the first connected poll earns it
    engine.stop();
  });

  test("a tighten while a relax is parked discards the parked relax", async () => {
    const { engine, poll } = makeEngine();
    const cadence = () => engine["cadenceMs"];
    engine["started"] = true;
    engine.setCadence(12_000); // parked
    engine.setCadence(1500); // the watch flapped down → fast wins, and the parked relax dies
    await poll();
    expect(cadence()).toBe(1500); // connecting must NOT resurrect it
    engine.stop();
  });
});

// onTick backs the crew's peer sweep (CREW_PROTOCOL.md §10.1: "the peer sweep is a part of the
// existing poll, not a second timer"). Unlike onUpdate it must fire on BOTH outcomes — a lead whose
// own Herdr socket is down must still sweep its peers, so a local outage can never mask a peer's.
describe("StateEngine — onTick", () => {
  test("fires after a successful poll", async () => {
    const { herdr, engine, poll } = makeEngine();
    let calls = 0;
    engine.onTick(() => calls++);
    herdr.panes = [pane("w1:p1", "w1", "idle", "claude")];
    await poll();
    expect(calls).toBe(1);
  });

  test("fires after a FAILED poll too — a down local Herdr must not stall the peer sweep", async () => {
    const { herdr, engine, poll } = makeEngine();
    let calls = 0;
    engine.onTick(() => calls++);
    herdr.sessionSnapshot = () => Promise.reject(new Error("down"));
    herdr.listWorkspaces = () => Promise.reject(new Error("down"));
    await poll();
    expect(calls).toBe(1);
  });

  test("the unsubscribe function returned by onTick stops further calls", async () => {
    const { engine, poll } = makeEngine();
    let calls = 0;
    const unsubscribe = engine.onTick(() => calls++);
    await poll();
    expect(calls).toBe(1);
    unsubscribe();
    await poll();
    expect(calls).toBe(1); // unchanged — the listener no longer fires
  });

  test("a listener that throws does not break the poll loop: polling continues and other listeners still fire", async () => {
    const { herdr, engine, poll } = makeEngine();
    let otherCalls = 0;
    engine.onTick(() => {
      throw new Error("boom");
    });
    engine.onTick(() => otherCalls++);
    herdr.panes = [pane("w1:p1", "w1", "idle", "claude")];
    await poll();
    expect(otherCalls).toBe(1);
    // The poll loop itself is unharmed: a second poll still completes and updates the snapshot.
    await poll();
    expect(otherCalls).toBe(2);
    expect(engine.current().agents.map((a) => a.paneId)).toEqual(["w1:p1"]);
  });

  test("zero listeners is a no-op — a solo instance registers none, and polling behaves exactly as before", async () => {
    const { herdr, engine, poll, transitions } = makeEngine();
    herdr.panes = [pane("w1:p1", "w1", "working", "claude")];
    await poll();
    herdr.panes = [pane("w1:p1", "w1", "blocked", "claude")];
    await poll();
    expect(transitions).toEqual([{ pane: "w1:p1", from: "working", to: "blocked" }]);
    expect(engine.current().bridge).toBe("connected");
  });
});

// The two capability fields the pane detail view gates on. Both come straight off Herdr's pane
// record, and both must stay ABSENT rather than defaulting when the server doesn't report them —
// an older Herdr should read as "unknown", not as "zero scrollback" or "no transcript".
describe("StateEngine — pane capability fields", () => {
  test("keeps an id-kind agent session (claude, codex)", async () => {
    const { herdr, engine, poll } = makeEngine();
    const p = pane("w1:p1", "w1", "idle", "claude");
    p.agent_session = { source: "herdr:claude", agent: "claude", kind: "id", value: "abc-123" };
    herdr.panes = [p];
    await poll();
    expect(engine.current().agents[0]!.agentSession).toEqual({ kind: "id", value: "abc-123" });
  });

  // The regression that kept pi journal-less: pi's herdr integration reports `agent_session_path`
  // in preference to an id, and this mapper used to keep ONLY kind "id" — so a pi pane arrived with
  // no session at all and its history could never be offered. Which kinds are meaningful is the
  // journal adapter's call now, not this function's.
  test("keeps a path-kind agent session (pi)", async () => {
    const { herdr, engine, poll } = makeEngine();
    const p = pane("w1:p1", "w1", "idle", "pi");
    p.agent_session = {
      source: "herdr:pi",
      agent: "pi",
      kind: "path",
      value: "/home/you/.pi/agent/sessions/--repo--/2026-07-29T10-00-00-000Z_abc.jsonl",
    };
    herdr.panes = [p];
    await poll();
    expect(engine.current().agents[0]!.agentSession).toEqual({
      kind: "path",
      value: "/home/you/.pi/agent/sessions/--repo--/2026-07-29T10-00-00-000Z_abc.jsonl",
    });
  });

  // Live-observed on a demo pane: Herdr keeps reporting the LAST session announced for a pane, so
  // relaunching it as a different harness leaves the previous agent's ref behind — a pane running
  // `pi` still advertised a `herdr:claude` id. Routing by pane agent would then hand pi's adapter a
  // Claude uuid.
  test("drops a session ref left behind by a different harness", async () => {
    const { herdr, engine, poll } = makeEngine();
    const p = pane("w1:p1", "w1", "idle", "pi");
    p.agent_session = { source: "herdr:claude", agent: "claude", kind: "id", value: "abc-123" };
    herdr.panes = [p];
    await poll();
    expect(engine.current().agents[0]!.agentSession).toBeUndefined();
  });

  test("keeps a ref from an older Herdr that reports no owning agent", async () => {
    const { herdr, engine, poll } = makeEngine();
    const p = pane("w1:p1", "w1", "idle", "claude");
    p.agent_session = { kind: "id", value: "abc-123" };
    herdr.panes = [p];
    await poll();
    expect(engine.current().agents[0]!.agentSession).toEqual({ kind: "id", value: "abc-123" });
  });

  test.each([
    ["an unrecognised session kind", { kind: "name", value: "my-session" }],
    ["a session with no value", { kind: "id" }],
    ["a session with an empty value", { kind: "id", value: "" }],
    ["no agent_session at all", undefined],
  ])("omits the session for %s", async (_label, session) => {
    const { herdr, engine, poll } = makeEngine();
    const p = pane("w1:p1", "w1", "idle", "claude");
    if (session) p.agent_session = session;
    herdr.panes = [p];
    await poll();
    expect(engine.current().agents[0]!.agentSession).toBeUndefined();
  });

  test("readableLines is scrollback depth PLUS the viewport (what a recent read can return)", async () => {
    const { herdr, engine, poll } = makeEngine();
    const p = pane("w1:p1", "w1", "idle", "claude");
    p.scroll = { offset_from_bottom: 0, max_offset_from_bottom: 6895, viewport_rows: 51 };
    herdr.panes = [p];
    await poll();
    expect(engine.current().agents[0]!.readableLines).toBe(6946);
  });

  test("an alt-screen pane reports just its viewport — the case that has no scrollback at all", async () => {
    const { herdr, engine, poll } = makeEngine();
    const p = pane("w1:p1", "w1", "idle", "claude");
    p.scroll = { offset_from_bottom: 0, max_offset_from_bottom: 0, viewport_rows: 51 };
    herdr.panes = [p];
    await poll();
    expect(engine.current().agents[0]!.readableLines).toBe(51);
  });

  test("fullScreen rides to the wire only for the pane whose multiplexer said it", async () => {
    const { herdr, engine, poll } = makeEngine();
    herdr.panes = ["w1:p1", "w1:p2"].map((id) => {
      const p = pane(id, "w1", "unknown", null);
      p.scroll = { offset_from_bottom: 0, max_offset_from_bottom: 0, viewport_rows: 3 };
      return p;
    });
    Object.assign(herdr, {
      processInfo: async (paneId: string) => ({
        pane_id: paneId,
        shell_pid: 5,
        foreground_process_group_id: paneId === "w1:p1" ? 9 : 5,
      }),
      readPane: async (paneId: string) => ({ pane_id: paneId, text: "top\nmiddle\nfoot", truncated: false, revision: 1 }),
    });
    await poll();
    const wire = engine.current().shellPanes.map((view) => toPaneWire(view, () => false));
    expect(wire.map((view) => [view.paneId, Object.hasOwn(view, "fullScreen"), view.fullScreen])).toEqual([
      ["w1:p1", true, true],
      ["w1:p2", false, undefined],
    ]);
  });

  test("omits readableLines when the server doesn't report scroll (older Herdr)", async () => {
    const { herdr, engine, poll } = makeEngine();
    herdr.panes = [pane("w1:p1", "w1", "idle", "claude")];
    await poll();
    expect(engine.current().agents[0]!.readableLines).toBeUndefined();
  });
});

// A TITLE OUTLIVES THE PROGRAM THAT WROTE IT (MUX_CONTRACT.md § traps).
//
// Live-observed on tmux: pane %3 was running a bare `bash`, and its title still read
// `✳ waiting for soak time - server performance` — the OSC title of a Claude that had exited hours
// earlier. tmux keeps a pane's title after the program goes away, so the two raw facts the adapter
// reports only mean something TOGETHER, which is what this rule reads. It marks; it never deletes.
describe("terminalTitleIsStale", () => {
  function muxPane(fields: Partial<MuxPane>): MuxPane {
    return {
      paneId: "%3",
      spaceId: "$0",
      spaceLabel: "collie",
      spaceNumber: 1,
      tabId: "@0",
      cwd: "/home/dev/collie",
      focused: false,
      alive: true,
      agent: "shell",
      status: "unknown",
      ...fields,
    };
  }

  test("a shell under a title the shell did not write is stale", () => {
    const left = muxPane({ foregroundCommand: "bash", terminalTitle: "✳ waiting for soak time" });
    expect(terminalTitleIsStale(left)).toBe(true);
  });

  test.each(["bash", "zsh", "fish", "sh", "dash", "nu", "pwsh", "/usr/bin/zsh", "BASH"])(
    "%s counts as a shell",
    (command) => {
      expect(terminalTitleIsStale(muxPane({ foregroundCommand: command, terminalTitle: "a task" }))).toBe(true);
    },
  );

  test("a program still running under its own title is not stale", () => {
    const live = muxPane({ foregroundCommand: "claude", terminalTitle: "✳ waiting for soak time" });
    expect(terminalTitleIsStale(live)).toBe(false);
  });

  test("a shell that titles the pane after itself is describing the present", () => {
    expect(terminalTitleIsStale(muxPane({ foregroundCommand: "bash", terminalTitle: "bash" }))).toBe(false);
  });

  test.each([
    ["no title", { foregroundCommand: "bash" }],
    ["an empty title", { foregroundCommand: "bash", terminalTitle: "   " }],
    // Herdr reports no foreground command at all, so no Herdr pane is ever marked stale: there is
    // nothing to read the emptiness as, and guessing would put a mark on a live agent's own title.
    ["no foreground command", { terminalTitle: "✳ waiting for soak time" }],
  ])("%s is never stale", (_label, fields) => {
    expect(terminalTitleIsStale(muxPane(fields))).toBe(false);
  });

  /** A multiplexer that reports exactly the panes it is handed. */
  function muxOf(panes: readonly MuxPane[]): MuxAdapter {
    // SAFETY: a poll over a herd of bare SHELLS reaches `snapshot()` and nothing else — the
    // session-name scrape runs only for a claude pane, and none of these is one. The members left
    // off are unobservable here.
    const stub: Partial<MuxAdapter> = {
      reachable: () => Promise.resolve(true),
      snapshot: () => Promise.resolve({ panes, spaces: [], tabs: [] }),
    };
    // SAFETY: see above — every member this poll can reach is present on `stub`.
    return stub as MuxAdapter;
  }

  test("the mark reaches the view, and the title goes on the wire through the one normalizer", async () => {
    const stale = muxPane({ foregroundCommand: "bash", terminalTitle: "✳ waiting for soak time" });
    const engine = new StateEngine(muxOf([stale]), 1500);
    await engine["poll"]();
    const view = engine.current().shellPanes[0]!;
    // The spinner glyph goes on every multiplexer now (session-title.ts); the stale check read the raw title.
    expect(view.terminalTitle).toBe("waiting for soak time");
    expect(view.terminalTitleStale).toBe(true);
  });

  test("a live program's title reaches the view with the flag ABSENT, not false", async () => {
    const live = muxPane({ foregroundCommand: "claude", terminalTitle: "✳ waiting for soak time" });
    const engine = new StateEngine(muxOf([live]), 1500);
    await engine["poll"]();
    const view = engine.current().shellPanes[0]!;
    // The spinner glyph goes on every multiplexer now (session-title.ts); the stale check read the raw title.
    expect(view.terminalTitle).toBe("waiting for soak time");
    // Absent, exactly as every other optional field on the wire is when it has nothing to say.
    expect("terminalTitleStale" in view).toBe(false);
  });
});

// A DURABLE PANE'S SUBTITLE AND BADGE reach the view, and a pane without them gains no key (WIRE.md 7.11).
describe("StateEngine: subtitle and badge", () => {
  function durablePane(fields: Partial<MuxPane>): MuxPane {
    return {
      paneId: "conv-01",
      spaceId: "ws",
      spaceLabel: "Triage",
      spaceNumber: 1,
      tabId: "ws:inbox",
      cwd: "/srv/triage",
      focused: false,
      alive: true,
      agent: "durable",
      status: "idle",
      ...fields,
    };
  }

  async function viewsOf(panes: readonly MuxPane[]) {
    const stub: Partial<MuxAdapter> = {
      reachable: () => Promise.resolve(true),
      snapshot: () => Promise.resolve({ panes, spaces: [], tabs: [] }),
    };
    // SAFETY: a poll of panes that name no Claude session reaches `snapshot()` and `reachable()` and
    // nothing else, and the stub has both.
    const engine = new StateEngine(stub as MuxAdapter, 1500);
    await engine["poll"]();
    return engine.current();
  }

  test("the subtitle and the badge ride onto the view", async () => {
    const now = await viewsOf([
      durablePane({ subtitle: "a customer cannot log in", badge: { count: 2 } }),
      durablePane({ paneId: "conv-02", badge: { text: "new" } }),
    ]);
    const all = [...now.agents, ...now.shellPanes];
    expect(all.find((v) => v.paneId === "conv-01")?.subtitle).toBe("a customer cannot log in");
    expect(all.find((v) => v.paneId === "conv-01")?.badge).toEqual({ count: 2 });
    expect(all.find((v) => v.paneId === "conv-02")?.badge).toEqual({ text: "new" });
  });

  test("progress rides onto the view too", async () => {
    const now = await viewsOf([durablePane({ status: "working", progress: { kind: "percent", value: 30 } })]);
    expect([...now.agents, ...now.shellPanes][0]?.progress).toEqual({ kind: "percent", value: 30 });
  });

  test("a pane without them gains neither key", async () => {
    const now = await viewsOf([durablePane({})]);
    const view = [...now.agents, ...now.shellPanes][0]!;
    expect("subtitle" in view).toBe(false);
    expect("badge" in view).toBe(false);
    expect("progress" in view).toBe(false);
  });
});

// ATTENTION — the one fact the bridge knows and the multiplexer cannot: is somebody looking?
//
// It is read by a censusing adapter's watch (mux/types.ts § MuxWatchOptions.attention), so getting
// it wrong is not visible as a failure: it is visible as a phone that feels slow, or as a host
// spending a process every 1.5 s for nobody. Both directions are pinned here.
describe("StateEngine — attention", () => {
  const NOW = 1_700_000_000_000;

  test("a bridge nobody has read is idle — a restart must not spend a fast census on an empty room", () => {
    const { engine } = makeEngine();
    expect(engine.attention(NOW)).toBe("idle");
  });

  test("a read makes it watched, and it stays watched for the whole window", () => {
    const { engine } = makeEngine();
    engine.noteAttention(NOW);
    expect(engine.attention(NOW)).toBe("watched");
    expect(engine.attention(NOW + ATTENTION_WINDOW_MS)).toBe("watched");
  });

  test("one millisecond past the window it is idle again", () => {
    const { engine } = makeEngine();
    engine.noteAttention(NOW);
    expect(engine.attention(NOW + ATTENTION_WINDOW_MS + 1)).toBe("idle");
  });

  test("a later read extends it — a phone polling every four seconds never flickers", () => {
    const { engine } = makeEngine();
    engine.noteAttention(NOW);
    engine.noteAttention(NOW + 4000);
    expect(engine.attention(NOW + ATTENTION_WINDOW_MS + 1)).toBe("watched");
  });
});

// THE PANE A DEAD AGENT LEFT BEHIND (M11/03) — a shell to the operator, a journal key to the bridge.
//
// The decorator stops naming an agent the moment its beacon expires, and hands the pane the harness
// that wrote the ref instead (`MuxPane.sessionAgent`). Two things have to hold at this layer: the
// pane sorts as a SHELL, and neither the ref nor its harness reaches the wire — a History affordance
// on a pane the herd calls a shell is the same ghost in a smaller shape.
describe("StateEngine — an expired agent's pane", () => {
  const deadAgentPane: MuxPane = {
    paneId: "%9",
    spaceId: "$0",
    spaceLabel: "collie",
    spaceNumber: 1,
    tabId: "@0",
    cwd: "/home/dev/collie",
    focused: false,
    alive: true,
    // What the decorator leaves: no agent, no status claim.
    agent: "shell",
    status: "unknown",
    agentSession: { kind: "id", value: "abc-123" },
    sessionAgent: "claude",
  };

  /** A multiplexer reporting exactly that one pane. */
  function engineOver(only: MuxPane): StateEngine {
    const stub: Partial<MuxAdapter> = {
      reachable: () => Promise.resolve(true),
      snapshot: () => Promise.resolve({ panes: [only], spaces: [], tabs: [] }),
    };
    // SAFETY: a poll over a herd of one SHELL reaches `reachable()` and `snapshot()` and nothing
    // else — the session-name scrape runs for claude panes only, and this pane names no agent at
    // all. Every member left off `stub` is unobservable here.
    return new StateEngine(stub as MuxAdapter, 1500);
  }

  test("it is listed as a shell, not as an agent of unknown status", async () => {
    const engine = engineOver(deadAgentPane);
    await engine["poll"]();
    const snap = engine.current();
    expect(snap.agents).toEqual([]);
    expect(snap.shellPanes.map((view) => view.paneId)).toEqual(["%9"]);
    expect(snap.shellPanes[0]!.kind).toBe("shell");
  });

  test("its journal key survives the poll, server-side", async () => {
    const engine = engineOver(deadAgentPane);
    await engine["poll"]();
    const view = engine.current().shellPanes[0]!;
    expect(view.agentSession).toEqual({ kind: "id", value: "abc-123" });
    expect(view.sessionAgent).toBe("claude");
  });

  test("and reaches the wire as a plain shell pane — no key, no History affordance", async () => {
    const engine = engineOver(deadAgentPane);
    await engine["poll"]();
    // `hasJournal` is the real registry's shape — it knows claude and nothing else — so the flag
    // would light if the strip keyed off the DEAD agent's harness instead of the pane's own.
    // Membership asked with `hasOwn`: an absent key, not an undefined value.
    const wire = toPaneWire(engine.current().shellPanes[0]!, (agent) => agent === "claude");
    expect(Object.hasOwn(wire, "agentSession")).toBe(false);
    expect(Object.hasOwn(wire, "sessionAgent")).toBe(false);
    expect(wire.hasSession).toBeUndefined();
  });
});

// A one-pane tab the operator NAMED gives the pane its name (pane-name.ts § soleTabName); the bridge
// decides, because only the adapter knows a chosen label (`MuxPane.tabNamed`) from a positional one.
describe("soleTabName and tabPosition", () => {
  test("a named tab holding one pane names it; a positional or shared tab does not", async () => {
    const { herdr, engine, poll } = makeEngine();
    herdr.panes = [
      { ...pane("p1", "w1", "idle", "claude"), tab_id: "w1:t1" },
      { ...pane("p2", "w1", "idle", "claude"), tab_id: "w1:t2" },
      { ...pane("p3", "w1", "idle", "claude"), tab_id: "w1:t2" },
      { ...pane("p4", "w1", "idle", "claude"), tab_id: "w1:t3" },
    ];
    herdr.tabs = [
      { tab_id: "w1:t1", workspace_id: "w1", number: 1, label: "Ui fixes", focused: false, pane_count: 1, agent_status: "idle" },
      { tab_id: "w1:t2", workspace_id: "w1", number: 2, label: "work", focused: false, pane_count: 2, agent_status: "idle" },
      { tab_id: "w1:t3", workspace_id: "w1", number: 3, label: "3", focused: false, pane_count: 1, agent_status: "idle" },
    ];
    await poll();
    const byId = new Map(engine.current().agents.map((a) => [a.paneId, a]));
    expect(byId.get("p1")?.soleTabName).toBe("Ui fixes");
    expect(byId.get("p2")?.soleTabName).toBeUndefined();
    expect(byId.get("p4")?.soleTabName).toBeUndefined();
    // Position inside the tab follows the listing, not the id.
    expect(byId.get("p2")?.tabPosition).toBe(0);
    expect(byId.get("p3")?.tabPosition).toBe(1);
    expect(byId.get("p1")?.tabPosition).toBe(0);
  });

  test("an unpaned child carries its mux relation and unpaned, and does not strip its parent's soleTabName", async () => {
    const parent: MuxPane = {
      paneId: "t1",
      spaceId: "spA",
      spaceLabel: "collie",
      spaceNumber: 1,
      tabId: "tbA1",
      tabLabel: "Ui fixes",
      tabNamed: true,
      cwd: "/home/dev/collie",
      focused: false,
      alive: true,
      agent: "codex",
      status: "idle",
    };
    const child: MuxPane = {
      ...parent,
      paneId: "t2",
      paneLabel: "audit-auth",
      muxParent: "t1",
      unpaned: true,
    };
    const stub: Partial<MuxAdapter> = {
      reachable: () => Promise.resolve(true),
      snapshot: () =>
        Promise.resolve({
          panes: [parent, child],
          spaces: [{ spaceId: "spA", number: 1, label: "collie", focused: false, activeTabId: "tbA1", tabCount: 1, paneCount: 2 }],
          tabs: [{ tabId: "tbA1", spaceId: "spA", number: 1, label: "Ui fixes", focused: false, paneCount: 2 }],
        }),
    };
    // SAFETY: codex panes never trigger the Claude viewport scrape or Muse probe.
    const engine = new StateEngine(stub as MuxAdapter, 1500);
    await engine["poll"]();
    const byId = new Map(engine.current().agents.map((a) => [a.paneId, a]));
    expect(byId.get("t1")?.soleTabName).toBe("Ui fixes");
    expect(byId.get("t1")?.relation).toBeUndefined();
    expect(byId.get("t2")?.relation).toEqual({ parent: { paneId: "t1" }, source: "mux" });
    expect(byId.get("t2")?.quietWhenDone).toBe(true);
    expect(byId.get("t2")?.unpaned).toBe(true);
    expect(byId.get("t2")?.soleTabName).toBeUndefined();
  });
});

// Whether the space's label is a name of its own rides only when it differs from the default
// (`workspaceLabel !== workspaceId`), so a pane whose adapter agrees with the default is byte-identical (M98).
describe("workspaceNamed", () => {
  test("the adapter's word rides only when it differs from the default", async () => {
    const { herdr, engine, poll } = makeEngine();
    herdr.workspaces = [{ ...ws("w1", 1), label: "api" }, ws("w2", 2), { ...ws("w3", 3), label: "" }];
    herdr.panes = [pane("p1", "w1", "idle", "claude"), pane("p2", "w2", "idle", "claude"), pane("p3", "w3", "idle", "claude")];
    await poll();
    const byId = new Map(engine.current().agents.map((a) => [a.paneId, a]));
    // A label of its own, and an id for a label: the adapter agrees with the default, so nothing rides.
    expect(Object.hasOwn(byId.get("p1") ?? {}, "workspaceNamed")).toBe(false);
    expect(Object.hasOwn(byId.get("p2") ?? {}, "workspaceNamed")).toBe(false);
    // An empty label is not an id, yet no name either: the adapter's `false` rides.
    expect(byId.get("p3")?.workspaceNamed).toBe(false);
  });
});

// The hot intent (state-engine.ts § noteInput, § noteNewAgents). Herdr announces nothing when an
// agent reports its session, so a bridge relaxed to its idle cadence saw a fresh pi or Claude session
// only on the next 12 s tick. Two intents now tighten the ONE interval for a bounded count of polls:
// an input written to a pane, and a pane that has just become an agent with no session yet.
describe("StateEngine: the hot intent", () => {
  const IDLE = 12_000;
  const session = { source: "herdr:pi", agent: "pi", kind: "path", value: "/s/pi.jsonl" };

  // A connected, started engine relaxed by a healthy watch, with no interval left running.
  async function relaxedEngine(panes: FakePane[] = []) {
    const made = makeEngine();
    made.herdr.panes = panes;
    made.engine["started"] = true;
    await made.poll();
    made.engine.setCadence(IDLE);
    return { ...made, cadence: () => made.engine["cadenceMs"] };
  }

  test("an input tightens the cadence at once and relaxes after HOT_POLLS polls", async () => {
    const { engine, poll, cadence } = await relaxedEngine([pane("w1:p1", "w1", "idle", "codex")]);
    expect(cadence()).toBe(IDLE);
    engine.noteInput();
    expect(engine.hot()).toBe(true);
    expect(cadence()).toBe(1500);
    for (let i = 1; i < HOT_POLLS; i++) {
      await poll();
      expect(cadence()).toBe(1500);
    }
    await poll();
    expect(engine.hot()).toBe(false);
    expect(cadence()).toBe(IDLE);
    engine.stop();
  });

  test("a second input restarts the spell rather than stacking it", async () => {
    const { engine, poll } = await relaxedEngine();
    engine.noteInput();
    for (let i = 0; i < HOT_POLLS - 1; i++) await poll();
    engine.noteInput();
    for (let i = 0; i < HOT_POLLS - 1; i++) await poll();
    expect(engine.hot()).toBe(true);
    await poll();
    expect(engine.hot()).toBe(false);
    engine.stop();
  });

  test("an input on a stopped engine does nothing", () => {
    const { engine } = makeEngine();
    engine.noteInput();
    expect(engine.hot()).toBe(false);
    expect(engine["timer"]).toBeNull();
  });

  test("a hot spell never slows a watch that is down: the fast cadence stays the fast cadence", async () => {
    const { engine, poll, cadence } = await relaxedEngine();
    engine.setCadence(1500); // the watch went down
    engine.noteInput();
    expect(cadence()).toBe(1500);
    for (let i = 0; i < HOT_POLLS; i++) await poll();
    expect(cadence()).toBe(1500);
    engine.stop();
  });

  test("a pane that turns into an agent with no session holds the engine hot until its session is seen", async () => {
    const { herdr, engine, poll, cadence } = await relaxedEngine([pane("w1:p1", "w1", "idle", null)]);
    herdr.panes = [pane("w1:p1", "w1", "unknown", "pi")]; // the shell became pi; no session yet
    await poll();
    expect(engine.hot()).toBe(true);
    expect(cadence()).toBe(1500);
    await poll(); // still no session: the hold stays
    expect(engine.hot()).toBe(true);
    herdr.panes = [{ ...pane("w1:p1", "w1", "idle", "pi"), agent_session: session }];
    await poll(); // the EVENT: the session is seen, and the hold ends on it, not on a count
    expect(engine.hot()).toBe(false);
    expect(cadence()).toBe(IDLE);
    engine.stop();
  });

  test("a session that never comes spends the hold to its end, and no further", async () => {
    const { herdr, engine, poll, cadence } = await relaxedEngine();
    herdr.panes = [pane("w1:p1", "w1", "unknown", "codex")]; // Codex names its session on the first prompt
    await poll();
    for (let i = 0; i < HOT_POLLS - 1; i++) {
      await poll();
      expect(engine.hot()).toBe(true);
    }
    await poll();
    expect(engine.hot()).toBe(false);
    expect(cadence()).toBe(IDLE);
    engine.stop();
  });

  test("a pane closed while it waits ends its hold", async () => {
    const { herdr, engine, poll } = await relaxedEngine();
    herdr.panes = [pane("w1:p1", "w1", "unknown", "pi")];
    await poll();
    expect(engine.hot()).toBe(true);
    herdr.panes = [];
    await poll();
    expect(engine.hot()).toBe(false);
    engine.stop();
  });

  test("agents already there at the first poll, or that name a session at once, hold nothing", async () => {
    const first = makeEngine();
    first.herdr.panes = [pane("w1:p1", "w1", "idle", "pi"), pane("w1:p2", "w1", "idle", "codex")];
    first.engine["started"] = true;
    await first.poll(); // a bridge that just came up: these panes are not new
    expect(first.engine.hot()).toBe(false);
    first.engine.stop();

    const { herdr, engine, poll } = await relaxedEngine();
    herdr.panes = [
      { ...pane("w1:p1", "w1", "idle", "claude"), agent_session: { source: "herdr:claude", agent: "claude", kind: "id", value: "c1" } },
    ];
    await poll();
    expect(engine.hot()).toBe(false);
    engine.stop();
  });

  test("a failed poll spends a poll of every hold but ends none of them on missing panes", async () => {
    const { herdr, engine, poll } = await relaxedEngine();
    herdr.panes = [pane("w1:p1", "w1", "unknown", "pi")];
    await poll();
    const ok = herdr.sessionSnapshot.bind(herdr);
    herdr.sessionSnapshot = () => Promise.reject(new Error("down"));
    await poll();
    expect(engine.hot()).toBe(true); // a dead multiplexer proves nothing about the pane
    herdr.sessionSnapshot = ok;
    for (let i = 0; i < HOT_POLLS - 2; i++) await poll();
    expect(engine.hot()).toBe(true);
    await poll();
    expect(engine.hot()).toBe(false); // ...but it still decays: the failed poll counted
    engine.stop();
  });
});

// .adr/0178 (supersedes 0177): no check runs after a turn, so nothing lifts a pane any more. A session whose
// turn ended reads as its multiplexer says, at once: idle after its stop.
describe("StateEngine — a session reads idle after its stop", () => {
  test("working, then idle at the stop, with one transition and no lift", async () => {
    const { herdr, engine, transitions, poll } = makeEngine();
    herdr.panes = [pane("w1:p1", "w1", "working", "claude")];
    await poll();
    herdr.panes = [pane("w1:p1", "w1", "idle", "claude")];
    await poll();
    expect(engine.current().agents[0]!.status).toBe("idle");
    expect(transitions.filter((t) => t.pane === "w1:p1")).toEqual([{ pane: "w1:p1", from: "working", to: "idle" }]);
    expect("liftChecks" in engine).toBe(false);
  });
});
