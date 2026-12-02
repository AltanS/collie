import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { ActivityLedger } from "./activity.ts";
import {
  NotificationCoordinator,
  makeNotifySink,
  paneClears,
  paneTag,
  pushName,
  type HerdSummary,
  type NotifyClock,
  type NotifySink,
} from "./notifications.ts";
import { loadConfig } from "./config.ts";
import { paneTopic, Push, topicIsSendable, type PushMessage } from "./push.ts";
import type { AgentStatus, AgentView } from "./types.ts";

// The coordinator decides whether/when a blocked/done transition becomes a push, and collapses the
// herd into a single summary. We drive it with a fake clock (fire timers on demand) and a recording
// sink, so every debounce / coalesce / retract path is exercised purely — no Bun.serve, no web-push.

class FakeClock implements NotifyClock<number> {
  private readonly timers = new Map<number, () => void>();
  private next = 1;
  schedule(fn: () => void, _delayMs: number): number {
    const id = this.next++;
    this.timers.set(id, fn);
    return id;
  }
  cancel(handle: number): void {
    this.timers.delete(handle);
  }
  /** Fire every still-armed timer (a cancelled one was already removed). */
  fireAll(): void {
    const fns = [...this.timers.values()];
    this.timers.clear();
    for (const fn of fns) fn();
  }
  get armed(): number {
    return this.timers.size;
  }
}

type Event =
  | { kind: "render"; summary: HerdSummary }
  | { kind: "clear" }
  | { kind: "renderPane"; paneId: string; summary: HerdSummary }
  | { kind: "clearPane"; paneId: string };

class RecordingSink implements NotifySink {
  readonly events: Event[] = [];
  render(summary: HerdSummary): void {
    this.events.push({ kind: "render", summary });
  }
  clear(): void {
    this.events.push({ kind: "clear" });
  }
  renderPane(paneId: string, summary: HerdSummary): void {
    this.events.push({ kind: "renderPane", paneId, summary });
  }
  clearPane(paneId: string): void {
    this.events.push({ kind: "clearPane", paneId });
  }
  /** The most recently rendered summary, or undefined if the last event was a clear / none yet. */
  get last(): HerdSummary | undefined {
    const e = this.events.at(-1);
    return e?.kind === "render" ? e.summary : undefined;
  }
  get renders(): HerdSummary[] {
    return this.events.flatMap((e) => (e.kind === "render" ? [e.summary] : []));
  }
  get clears(): number {
    return this.events.filter((e) => e.kind === "clear").length;
  }
}

function agentNamed(paneId: string, name: string, status: AgentStatus, extra: Partial<AgentView> = {}): AgentView {
  return {
    paneId,
    workspaceId: "w1",
    workspaceLabel: "demo",
    workspaceNumber: 1,
    tabId: "w1:t1",
    agent: name,
    status,
    cwd: "/home/you/demo",
    focused: false,
    kind: "agent",
    ...extra,
  };
}
const agent = (paneId: string, status: AgentStatus) => agentNamed(paneId, "claude", status);

// `prefs` is a live, mutable object the injected `isNotifiable` reads on every call — so a test can
// flip a preference and call `coord.applyPrefs()` to exercise the runtime-change path. Defaults to
// both kinds enabled, matching the coordinator's old static {blocked,done} set (keeps the existing
// debounce/coalesce/retract suites unchanged).
function setup(prefs: { blocked: boolean; done: boolean; individual?: boolean } = { blocked: true, done: true }) {
  const clock = new FakeClock();
  const sink = new RecordingSink();
  const live = { individual: false, ...prefs };
  const isNotifiable = (s: AgentStatus): boolean =>
    s === "blocked" ? live.blocked : s === "done" ? live.done : false;
  const coord = new NotificationCoordinator(clock, sink, 30_000, isNotifiable, () => live.individual);
  return { clock, sink, coord, prefs: live };
}

describe("NotificationCoordinator — debounce", () => {
  test("does not render until the debounce window elapses, then renders once", () => {
    const { clock, sink, coord } = setup();
    coord.onTransition(agent("p1", "blocked"), "working", "blocked");
    expect(sink.events).toEqual([]); // armed, not yet fired
    clock.fireAll();
    expect(sink.last).toEqual({
      title: "claude needs you",
      titleCode: "agent.blocked",
      titleDetail: { agent: "claude" },
      body: "demo",
      paneId: "p1",
      renotify: true,
      badge: 1,
    });
  });

  test("cancels an alert that resolves before the window elapses (handled at the desk)", () => {
    const { clock, sink, coord } = setup();
    coord.onTransition(agent("p1", "blocked"), "working", "blocked");
    coord.onTransition(agent("p1", "working"), "blocked", "working"); // resolved quickly
    clock.fireAll();
    expect(sink.events).toEqual([]);
    expect(clock.armed).toBe(0);
  });

  test("'done' uses the 'is done' verb", () => {
    const { clock, sink, coord } = setup();
    coord.onTransition(agent("p1", "done"), "working", "done");
    clock.fireAll();
    expect(sink.last?.title).toBe("claude is done");
    expect(sink.last?.titleCode).toBe("agent.done");
  });
});

// Herdr 0.9, tmux and zellij report a finished turn as `idle`, never `done` (issue #345), so the
// coordinator reads working → idle as the completion. The `setup` isNotifiable above is faithful to
// the real one: blocked and done only, never idle.
describe("NotificationCoordinator — working → idle is a completion (#345)", () => {
  test("pushes once with the 'is done' wording after the debounce", () => {
    const { clock, sink, coord } = setup();
    coord.onTransition(agent("p1", "idle"), "working", "idle");
    expect(sink.events).toEqual([]); // armed, not yet fired
    clock.fireAll();
    expect(sink.renders).toHaveLength(1);
    expect(sink.last).toEqual({
      title: "claude is done",
      titleCode: "agent.done",
      titleDetail: { agent: "claude" },
      body: "demo",
      paneId: "p1",
      renotify: true,
      badge: 1,
    });
  });

  test("blocked → idle stays a resolve: nothing pushed, the delivered alert retracted", () => {
    const { clock, sink, coord } = setup();
    coord.onTransition(agent("p1", "blocked"), "working", "blocked");
    clock.fireAll();
    coord.onTransition(agent("p1", "idle"), "blocked", "idle"); // the operator answered the prompt
    expect(clock.armed).toBe(0);
    clock.fireAll();
    expect(sink.renders).toHaveLength(1); // only the original blocked alert
    expect(sink.events.at(-1)).toEqual({ kind: "clear" });
  });

  test("blocked → idle with nothing outstanding pushes nothing", () => {
    const { clock, sink, coord } = setup();
    coord.onTransition(agent("p1", "idle"), "blocked", "idle");
    expect(clock.armed).toBe(0);
    expect(sink.events).toEqual([]);
  });

  test("working → idle → working inside the debounce sends nothing", () => {
    const { clock, sink, coord } = setup();
    coord.onTransition(agent("p1", "idle"), "working", "idle");
    coord.onTransition(agent("p1", "working"), "idle", "working");
    expect(clock.armed).toBe(0);
    clock.fireAll();
    expect(sink.events).toEqual([]);
  });

  test("a later done → idle retracts the alert and never pushes twice", () => {
    const { clock, sink, coord } = setup();
    coord.onTransition(agent("p1", "idle"), "working", "idle");
    clock.fireAll();
    coord.onTransition(agent("p1", "idle"), "done", "idle");
    clock.fireAll();
    expect(sink.renders).toHaveLength(1);
  });

  test("an idle that did not come from working (unknown → idle) stays a resolve", () => {
    const { clock, sink, coord } = setup();
    coord.onTransition(agent("p1", "idle"), "unknown", "idle");
    expect(clock.armed).toBe(0);
    expect(sink.events).toEqual([]);
  });

  test("with the Finished pref off, working → idle sends nothing", () => {
    const { clock, sink, coord } = setup({ blocked: true, done: false });
    coord.onTransition(agent("p1", "idle"), "working", "idle");
    expect(clock.armed).toBe(0);
    clock.fireAll();
    expect(sink.events).toEqual([]);
  });
});

describe("NotificationCoordinator — coalescing", () => {
  test("two outstanding agents collapse into one digest that buzzes, named by their pane", () => {
    const { clock, sink, coord } = setup();
    coord.onTransition(agentNamed("p1", "claude", "blocked", { paneLabel: "api" }), "working", "blocked");
    coord.onTransition(agentNamed("p2", "codex", "blocked", { paneLabel: "web" }), "working", "blocked");
    clock.fireAll();
    // p1 renders as a single, then p2 promotes it to a digest — each pane named by the push name rule
    // (notifications.ts § pushName), not by agent kind (issue #215: several panes of the same kind would
    // otherwise repeat the same word).
    expect(sink.renders.at(-1)).toEqual({
      title: "2 agents need you",
      titleCode: "herd.blocked",
      titleDetail: { count: 2 },
      body: "api, web",
      paneId: undefined,
      renotify: true,
      badge: 2,
    });
  });

  test("a mixed blocked+done herd reads as 'need attention'", () => {
    const { clock, sink, coord } = setup();
    coord.onTransition(agentNamed("p1", "claude", "blocked"), "working", "blocked");
    coord.onTransition(agentNamed("p2", "codex", "done"), "working", "done");
    clock.fireAll();
    expect(sink.last?.title).toBe("2 agents need attention");
    expect(sink.last?.titleCode).toBe("herd.mixed");
    expect(sink.last?.titleDetail).toEqual({ count: 2 });
  });

  test("a digest counts every alert it holds for the badge, the finished ones too", () => {
    const { clock, sink, coord } = setup();
    coord.onTransition(agentNamed("p1", "claude", "blocked"), "working", "blocked");
    coord.onTransition(agentNamed("p2", "codex", "idle"), "working", "idle");
    clock.fireAll();
    expect(sink.last).toMatchObject({ titleCode: "herd.mixed", badge: 2 });
  });

  test("resolving one of two falls back to the named single, silently", () => {
    const { clock, sink, coord } = setup();
    coord.onTransition(agentNamed("p1", "claude", "blocked"), "working", "blocked");
    coord.onTransition(agentNamed("p2", "codex", "blocked"), "working", "blocked");
    clock.fireAll();
    coord.onTransition(agentNamed("p2", "codex", "idle"), "blocked", "idle"); // codex handled
    expect(sink.last).toEqual({
      title: "claude needs you",
      titleCode: "agent.blocked",
      titleDetail: { agent: "claude" },
      body: "demo",
      paneId: "p1",
      renotify: false, // a retraction update must not re-buzz
      badge: 1,
    });
  });
});

describe("the body a single alert carries — the pane's PLACE, and nothing else", () => {
  test("a named tab joins its space with the crumb", () => {
    const { clock, sink, coord } = setup();
    coord.onTransition(agentNamed("p1", "claude", "blocked", { tabLabel: "UI work" }), "working", "blocked");
    clock.fireAll();
    expect(sink.last?.body).toBe("demo › UI work");
  });

  test("an unnamed tab leaves the space alone — the bridge already dropped its positional label", () => {
    const { clock, sink, coord } = setup();
    coord.onTransition(agent("p1", "blocked"), "working", "blocked");
    clock.fireAll();
    expect(sink.last?.body).toBe("demo");
  });

  test("the cwd never reaches a push", () => {
    const { clock, sink, coord } = setup();
    coord.onTransition(
      agentNamed("p1", "claude", "blocked", { cwd: "/home/you/secrets" }),
      "working",
      "blocked",
    );
    clock.fireAll();
    expect(sink.last?.body).not.toContain("/home/you");
  });
});

describe("an ask's push words (durable/ask-push.ts)", () => {
  const durable = (status: AgentStatus, paneId = "p1") => agentNamed(paneId, "durable", status, { paneLabel: "Triage" });

  test("the program's title follows the pane's push name and carries no code; its line is the body", () => {
    const { clock, sink, coord } = setup();
    coord.onTransition(durable("blocked"), "working", "blocked", "ask", { title: "Needs a yes", line: "One line." });
    clock.fireAll();
    expect(sink.last?.title).toBe("Triage: Needs a yes");
    expect(sink.last?.titleCode).toBeUndefined();
    expect(sink.last?.titleDetail).toBeUndefined();
    expect(sink.last?.body).toBe("One line.");
  });

  test("with no words the push is the generic one, as before", () => {
    const { clock, sink, coord } = setup();
    coord.onTransition(durable("blocked"), "working", "blocked", "ask");
    clock.fireAll();
    expect(sink.last).toMatchObject({ title: "Permission needed in Triage", titleCode: "ask.permission", body: "demo" });
  });

  test("words never touch a push that is not an ask's, and a digest ignores them", () => {
    const { clock, sink, coord } = setup();
    coord.onTransition(agent("p1", "blocked"), "working", "blocked", undefined, { title: "ignored" });
    clock.fireAll();
    expect(sink.last?.title).toBe("claude needs you");
    coord.onTransition(durable("blocked", "p2"), "working", "blocked", "ask", { title: "Needs a yes" });
    clock.fireAll();
    expect(sink.last?.titleCode).toBe("herd.blocked");
    expect(sink.last?.title).toBe("2 agents need you");
  });

  test("the sink leaves the code out of the message when the title is the program's", () => {
    const sent: PushMessage[] = [];
    const sink = makeNotifySink({ send: (m) => void sent.push(m) }, { isMuted: () => false }, "herd");
    sink.render({ title: "Triage: Needs a yes", body: "One line.", renotify: true, badge: 1 });
    expect(sent[0]).toMatchObject({ title: "Triage: Needs a yes", body: "One line." });
    expect(sent[0]).not.toHaveProperty("titleCode");
  });
});

describe("what a blocked pane waits on, in the agent's words (push_words, ADR 0186)", () => {
  function setupWords(words: Record<string, { title?: string; line?: string }>) {
    const clock = new FakeClock();
    const sink = new RecordingSink();
    const asked: string[] = [];
    const coord = new NotificationCoordinator(clock, sink, 30_000, (s) => s === "blocked" || s === "done", () => false, (paneId) => {
      asked.push(paneId);
      return words[paneId];
    });
    return { clock, sink, coord, asked };
  }
  const named = (paneId: string, status: AgentStatus) => agentNamed(paneId, "claude", status, { paneLabel: "api" });

  test("the words follow the pane's push name and carry no code; the line is the body", () => {
    const { clock, sink, coord } = setupWords({ p1: { title: "Run the database migrations", line: "bun run db:migrate" } });
    coord.onTransition(named("p1", "blocked"), "working", "blocked");
    clock.fireAll();
    expect(sink.last).toMatchObject({ title: "api: Run the database migrations", body: "bun run db:migrate" });
    expect(sink.last?.titleCode).toBeUndefined();
  });

  test("they are asked for when the alert fires, after the debounce, not when the pane turns blocked", () => {
    const { clock, coord, asked } = setupWords({});
    coord.onTransition(named("p1", "blocked"), "working", "blocked");
    expect(asked).toEqual([]);
    clock.fireAll();
    expect(asked).toEqual(["p1"]);
  });

  test("a title alone keeps the place as the body; no words keep the generic push", () => {
    const { clock, sink, coord } = setupWords({ p1: { title: "Which branch should I deploy?" } });
    coord.onTransition(named("p1", "blocked"), "working", "blocked");
    clock.fireAll();
    expect(sink.last).toMatchObject({ title: "api: Which branch should I deploy?", body: "demo" });
    const other = setupWords({});
    other.coord.onTransition(named("p2", "blocked"), "working", "blocked");
    other.clock.fireAll();
    expect(other.sink.last).toMatchObject({ title: "claude needs you", titleCode: "agent.blocked", body: "demo" });
  });

  test("a finished pane, an ask and a digest are not asked and do not change", () => {
    const { clock, sink, coord, asked } = setupWords({ p1: { title: "ignored" }, p2: { title: "ignored" } });
    coord.onTransition(named("p1", "working"), "working", "done");
    clock.fireAll();
    expect(sink.last?.title).toBe("claude is done");
    coord.onTransition(agentNamed("p2", "durable", "blocked", { paneLabel: "Triage" }), "working", "blocked", "ask");
    clock.fireAll();
    expect(asked).toEqual([]);
    expect(sink.last?.titleCode).toBe("herd.mixed");
  });

  test("control and direction characters are stripped from the words", () => {
    const { clock, sink, coord } = setupWords({ p1: { title: "Run‮ it\u0007", line: "a\u0000b" } });
    coord.onTransition(named("p1", "blocked"), "working", "blocked");
    clock.fireAll();
    expect(sink.last).toMatchObject({ title: "api: Run it", body: "ab" });
  });
});

describe("NotificationCoordinator — multi-agent digest labels (#215)", () => {
  test("several panes of the SAME agent kind are told apart by their pane label", () => {
    const { clock, sink, coord } = setup();
    coord.onTransition(agentNamed("p1", "claude", "blocked", { paneLabel: "frontend" }), "working", "blocked");
    coord.onTransition(agentNamed("p2", "claude", "blocked", { paneLabel: "backend" }), "working", "blocked");
    coord.onTransition(agentNamed("p3", "claude", "blocked", { paneLabel: "docs" }), "working", "blocked");
    clock.fireAll();
    // Before the fix this was "claude, claude, claude" — indistinguishable, per issue #215.
    expect(sink.last?.body).toBe("frontend, backend, docs");
  });

  // M46: a program writes its own terminal title, so a push never names a pane by it, not even as a
  // fallback. With no label of the operator's, the harness word does, and the collision rule adds
  // the place.
  test("a program title never names a pane in a push; with no label the harness word does", () => {
    const { clock, sink, coord } = setup();
    coord.onTransition(
      agentNamed("p1", "claude", "blocked", { terminalTitle: "~/work/.env", workspaceLabel: "left" }),
      "working",
      "blocked",
    );
    coord.onTransition(
      agentNamed("p2", "claude", "blocked", { terminalTitle: "deploy --token x", workspaceLabel: "right" }),
      "working",
      "blocked",
    );
    clock.fireAll();
    expect(sink.last?.body).toBe("claude · left, claude · right");
  });

  test("no label: a shell pane is 'shell', and a stale or fresh title changes nothing", () => {
    const { clock, sink, coord } = setup();
    coord.onTransition(
      agentNamed("p1", "shell", "blocked", { kind: "shell", terminalTitle: "vim secrets.txt" }),
      "working",
      "blocked",
    );
    coord.onTransition(
      agentNamed("p2", "codex", "blocked", { terminalTitle: "old", terminalTitleStale: true }),
      "working",
      "blocked",
    );
    clock.fireAll();
    expect(sink.last?.body).toBe("shell, codex");
  });

  test("the operator's own names still lead: a session name and a one-pane tab's name", () => {
    const { clock, sink, coord } = setup();
    coord.onTransition(
      agentNamed("p1", "claude", "blocked", { sessionName: "refactor", terminalTitle: "t1" }),
      "working",
      "blocked",
    );
    coord.onTransition(
      agentNamed("p2", "codex", "blocked", { soleTabName: "Ui fixes", terminalTitle: "t2" }),
      "working",
      "blocked",
    );
    clock.fireAll();
    expect(sink.last?.body).toBe("refactor, Ui fixes");
  });

  test("a name shared by two panes gains its PLACE as a suffix", () => {
    const { clock, sink, coord } = setup();
    coord.onTransition(
      agentNamed("p1", "claude", "blocked", { paneLabel: "api", workspaceLabel: "left" }),
      "working",
      "blocked",
    );
    coord.onTransition(
      agentNamed("p2", "claude", "blocked", { paneLabel: "api", workspaceLabel: "right" }),
      "working",
      "blocked",
    );
    clock.fireAll();
    expect(sink.last?.body).toBe("api · left, api · right");
  });

  test("a third, uniquely-labelled pane is left alone while the other two are disambiguated", () => {
    const { clock, sink, coord } = setup();
    coord.onTransition(
      agentNamed("p1", "claude", "blocked", { paneLabel: "api", workspaceLabel: "left" }),
      "working",
      "blocked",
    );
    coord.onTransition(
      agentNamed("p2", "claude", "blocked", { paneLabel: "api", workspaceLabel: "right" }),
      "working",
      "blocked",
    );
    coord.onTransition(agentNamed("p3", "codex", "blocked", { paneLabel: "docs" }), "working", "blocked");
    clock.fireAll();
    expect(sink.last?.body).toBe("api · left, api · right, docs");
  });

  test("a name AND place collision is left as a duplicate — keep it simple", () => {
    const { clock, sink, coord } = setup();
    coord.onTransition(agentNamed("p1", "claude", "blocked", { paneLabel: "api" }), "working", "blocked");
    coord.onTransition(agentNamed("p2", "codex", "blocked", { paneLabel: "api" }), "working", "blocked");
    clock.fireAll();
    // Same name AND same place: disambiguation can't tell them apart, so both show as "api · demo"
    // rather than trying a third key.
    expect(sink.last?.body).toBe("api · demo, api · demo");
  });

  test("the single-agent path is unchanged by a pane label", () => {
    const { clock, sink, coord } = setup();
    coord.onTransition(agentNamed("p1", "claude", "blocked", { paneLabel: "frontend" }), "working", "blocked");
    clock.fireAll();
    expect(sink.last).toEqual({
      title: "claude needs you",
      titleCode: "agent.blocked",
      titleDetail: { agent: "claude" },
      body: "demo",
      paneId: "p1",
      renotify: true,
      badge: 1,
    });
  });
});

describe("NotificationCoordinator — retraction", () => {
  test("clears the herd once the last outstanding agent resolves", () => {
    const { clock, sink, coord } = setup();
    coord.onTransition(agent("p1", "blocked"), "working", "blocked");
    clock.fireAll();
    coord.onTransition(agent("p1", "idle"), "blocked", "idle");
    expect(sink.events.at(-1)).toEqual({ kind: "clear" });
  });

  test("clears the herd when the pane disappears", () => {
    const { clock, sink, coord } = setup();
    coord.onTransition(agent("p1", "blocked"), "working", "blocked");
    clock.fireAll();
    coord.onRemove("p1");
    expect(sink.events.at(-1)).toEqual({ kind: "clear" });
  });

  test("removal before delivery cancels without rendering or clearing", () => {
    const { clock, sink, coord } = setup();
    coord.onTransition(agent("p1", "blocked"), "working", "blocked");
    coord.onRemove("p1");
    clock.fireAll();
    expect(sink.events).toEqual([]);
  });

  test("a second resolution does not emit a second clear", () => {
    const { clock, sink, coord } = setup();
    coord.onTransition(agent("p1", "blocked"), "working", "blocked");
    clock.fireAll();
    coord.onTransition(agent("p1", "idle"), "blocked", "idle");
    coord.onTransition(agent("p1", "working"), "idle", "working");
    expect(sink.clears).toBe(1);
  });
});

describe("NotificationCoordinator — a finished pane you opened", () => {
  test("retracts its alert, silently, and leaves a blocked one", () => {
    const { clock, sink, coord } = setup();
    coord.onTransition(agent("p1", "blocked"), "working", "blocked");
    coord.onTransition(agent("p2", "idle"), "working", "idle");
    clock.fireAll();
    coord.retractSeen([
      { paneId: "p1", lastActiveAt: 10, lastSeenAt: 20 },
      { paneId: "p2", lastActiveAt: 10, lastSeenAt: 20 },
    ]);
    expect(sink.last).toMatchObject({ paneId: "p1", renotify: false, badge: 1 });
  });

  test("retracts the alert of a pane that stopped on an error, as for a finished one, and still pushes it first (PR 787)", () => {
    const { clock, sink, coord } = setup();
    coord.onTransition(agentNamed("p1", "claude", "blocked", { blockedBy: "error" }), "working", "blocked");
    clock.fireAll();
    expect(sink.last).toMatchObject({ paneId: "p1", title: "claude needs you", renotify: true, badge: 1 });
    coord.retractSeen([{ paneId: "p1", lastActiveAt: 20, lastSeenAt: 10 }]);
    expect(sink.last).toMatchObject({ paneId: "p1" });
    coord.retractSeen([{ paneId: "p1", lastActiveAt: 10, lastSeenAt: 20 }]);
    expect(sink.events.at(-1)).toEqual({ kind: "clear" });
  });

  test("clears the herd when it was the last alert, and cancels one still in its window", () => {
    const { clock, sink, coord } = setup();
    coord.onTransition(agent("p1", "done"), "working", "done");
    clock.fireAll();
    coord.onTransition(agent("p2", "done"), "working", "done");
    coord.retractSeen([
      { paneId: "p1", lastActiveAt: 10, lastSeenAt: 10 },
      { paneId: "p2", lastActiveAt: 10, lastSeenAt: 10 },
    ]);
    clock.fireAll();
    expect(sink.events.at(-1)).toEqual({ kind: "clear" });
  });

  test("a pane that finished, was opened, then finished again raises a fresh alert", () => {
    const { clock, sink, coord } = setup();
    // First finish, delivered.
    coord.onTransition(agent("p1", "done"), "working", "done");
    clock.fireAll();
    expect(sink.last).toMatchObject({ paneId: "p1", renotify: true, badge: 1 });
    // Opened: the alert is retracted and the herd cleared.
    coord.retractSeen([{ paneId: "p1", lastActiveAt: 10, lastSeenAt: 20 }]);
    expect(sink.events.at(-1)).toEqual({ kind: "clear" });
    const afterRetract = sink.events.length;
    // The pane works again and finishes again; the debounce runs. Its newer activity outranks the open.
    coord.onTransition(agent("p1", "working"), "done", "working");
    coord.retractSeen([{ paneId: "p1", lastActiveAt: 25, lastSeenAt: 20 }]);
    coord.onTransition(agent("p1", "done"), "working", "done");
    coord.retractSeen([{ paneId: "p1", lastActiveAt: 30, lastSeenAt: 20 }]);
    clock.fireAll();
    expect(sink.events).toHaveLength(afterRetract + 1);
    expect(sink.last).toMatchObject({ paneId: "p1", renotify: true, badge: 1 });
    // And opening it again retracts that one too.
    coord.retractSeen([{ paneId: "p1", lastActiveAt: 30, lastSeenAt: 40 }]);
    expect(sink.events.at(-1)).toEqual({ kind: "clear" });
  });

  test("an old open does not retract a pane that finishes again while the new alert debounces", () => {
    const { clock, sink, coord } = setup();
    coord.onTransition(agent("p1", "done"), "working", "done");
    clock.fireAll();
    coord.retractSeen([{ paneId: "p1", lastActiveAt: 10, lastSeenAt: 20 }]);
    // The next finish is still in its window, and the poll's stamps show it newer than the last open.
    coord.onTransition(agent("p1", "done"), "working", "done");
    coord.retractSeen([{ paneId: "p1", lastActiveAt: 30, lastSeenAt: 20 }]);
    expect(clock.armed).toBe(1);
    clock.fireAll();
    expect(sink.last).toMatchObject({ paneId: "p1", renotify: true });
    expect(sink.events.at(-1)).not.toEqual({ kind: "clear" });
  });

  test("keeps it while unread, or when a timestamp is missing", () => {
    const { clock, sink, coord } = setup();
    coord.onTransition(agent("p1", "done"), "working", "done");
    clock.fireAll();
    coord.retractSeen([{ paneId: "p1", lastActiveAt: 20, lastSeenAt: 10 }]);
    coord.retractSeen([{ paneId: "p1", lastActiveAt: 20 }]);
    expect(sink.events).toHaveLength(1);
  });
});

describe("NotificationCoordinator — type preferences", () => {
  test("with default prefs (done off), a done transition never pushes — even after the window", () => {
    const { clock, sink, coord } = setup({ blocked: true, done: false });
    coord.onTransition(agent("p1", "done"), "working", "done");
    expect(clock.armed).toBe(0); // a disabled kind isn't even debounced
    clock.fireAll();
    expect(sink.events).toEqual([]);
  });

  test("with done enabled, a done transition pushes after the window", () => {
    const { clock, sink, coord } = setup({ blocked: false, done: true });
    coord.onTransition(agent("p1", "done"), "working", "done");
    expect(sink.events).toEqual([]); // still debouncing
    clock.fireAll();
    expect(sink.last?.title).toBe("claude is done");
  });

  test("a child the multiplexer recorded (quietWhenDone) pushes no done, retracts a prior blocked, and still pushes blocked (ADR 0204)", () => {
    const { clock, sink, coord } = setup({ blocked: true, done: true });
    const childDone = { ...agent("t2", "done"), quietWhenDone: true as const };
    const childIdle = { ...agent("t2", "idle"), quietWhenDone: true as const };
    const childBlocked = { ...agent("t2", "blocked"), quietWhenDone: true as const };

    coord.onTransition(childDone, "working", "done");
    coord.onTransition(childIdle, "working", "idle");
    clock.fireAll();
    expect(sink.events).toEqual([]);

    coord.onTransition(childBlocked, "working", "blocked");
    clock.fireAll();
    expect(sink.last?.title).toBe("claude needs you");

    coord.onTransition(childDone, "blocked", "done");
    clock.fireAll();
    expect(sink.events.at(-1)).toEqual({ kind: "clear" });
  });

  test("with blocked disabled, a blocked transition doesn't push", () => {
    const { clock, sink, coord } = setup({ blocked: false, done: true });
    coord.onTransition(agent("p1", "blocked"), "working", "blocked");
    expect(clock.armed).toBe(0);
    clock.fireAll();
    expect(sink.events).toEqual([]);
  });

  test("disabling a kind at runtime retracts an already-outstanding alert of that kind", () => {
    const { clock, sink, coord, prefs } = setup({ blocked: true, done: true });
    coord.onTransition(agent("p1", "done"), "working", "done");
    clock.fireAll();
    expect(sink.last?.title).toBe("claude is done"); // delivered
    prefs.done = false; // preference changes at runtime…
    coord.applyPrefs(); // …and the API hook re-evaluates the herd
    expect(sink.events.at(-1)).toEqual({ kind: "clear" }); // the done alert is retracted
  });

  test("disabling a kind at runtime cancels a still-pending alert of that kind", () => {
    const { clock, sink, coord, prefs } = setup({ blocked: true, done: true });
    coord.onTransition(agent("p1", "done"), "working", "done"); // debouncing, not yet delivered
    expect(clock.armed).toBe(1);
    prefs.done = false;
    coord.applyPrefs();
    expect(clock.armed).toBe(0); // timer cancelled
    clock.fireAll();
    expect(sink.events).toEqual([]); // nothing was ever shown
  });

  test("a blocked alert is retracted when the agent finishes and done-pushes are off", () => {
    const { clock, sink, coord } = setup({ blocked: true, done: false });
    coord.onTransition(agent("p1", "blocked"), "working", "blocked");
    clock.fireAll();
    expect(sink.last?.title).toBe("claude needs you");
    // The agent completes, but done pushes are disabled — so this is a non-notifiable transition
    // that resolves (retracts) the outstanding blocked alert rather than replacing it.
    coord.onTransition(agent("p1", "done"), "blocked", "done");
    expect(sink.events.at(-1)).toEqual({ kind: "clear" });
  });
});

describe("makeNotifySink", () => {
  const summary: HerdSummary = {
    title: "claude needs you",
    titleCode: "agent.blocked",
    titleDetail: { agent: "claude" },
    body: "demo",
    paneId: "p1",
    renotify: true,
    badge: 1,
  };
  class RecordingPush {
    readonly sent: PushMessage[] = [];
    send(msg: PushMessage): void {
      this.sent.push(msg);
    }
  }

  test("render maps the summary onto a single herd-tagged push", () => {
    const push = new RecordingPush();
    makeNotifySink(push, { isMuted: () => false }, "collie:herd").render(summary);
    expect(push.sent).toEqual([
      {
        title: "claude needs you",
        titleCode: "agent.blocked",
        titleDetail: { agent: "claude" },
        body: "demo",
        tag: "collie:herd",
        paneId: "p1",
        renotify: true,
        badge: 1,
      },
    ]);
  });

  test("clear maps to a clear push on the herd tag", () => {
    const push = new RecordingPush();
    makeNotifySink(push, { isMuted: () => false }, "collie:herd").clear();
    expect(push.sent).toEqual([{ type: "clear", tag: "collie:herd" }]);
  });

  test("an active snooze suppresses both render and clear", () => {
    const push = new RecordingPush();
    const sink = makeNotifySink(push, { isMuted: () => true }, "collie:herd");
    sink.render(summary);
    sink.clear();
    expect(push.sent).toEqual([]);
  });
});

describe("NotificationCoordinator — one notification per agent", () => {
  const individual = { blocked: true, done: true, individual: true };

  test("two blocked panes give two separate renders, never a digest", () => {
    const { clock, sink, coord } = setup(individual);
    coord.onTransition(agent("p1", "blocked"), "working", "blocked");
    coord.onTransition(agentNamed("p2", "codex", "blocked"), "working", "blocked");
    clock.fireAll();
    expect(sink.renders).toEqual([]);
    const panes = sink.events.flatMap((e) => (e.kind === "renderPane" ? [e] : []));
    expect(panes.map((e) => e.paneId)).toEqual(["p1", "p2"]);
    expect(panes.map((e) => e.summary.title)).toEqual(["claude needs you", "codex needs you"]);
    expect(panes.every((e) => e.summary.renotify && e.summary.badge === 1)).toBe(true);
    expect(panes.map((e) => e.summary.paneId)).toEqual(["p1", "p2"]);
    expect(panes[0]!.summary.body).toBe("demo");
  });

  test("a done pane reads 'is done' in its own notification", () => {
    const { clock, sink, coord } = setup(individual);
    coord.onTransition(agent("p1", "done"), "working", "done");
    clock.fireAll();
    expect(sink.events.at(-1)).toMatchObject({ kind: "renderPane", paneId: "p1", summary: { title: "claude is done" } });
  });

  test("resolving one pane closes that pane only and renders nothing else", () => {
    const { clock, sink, coord } = setup(individual);
    coord.onTransition(agent("p1", "blocked"), "working", "blocked");
    coord.onTransition(agent("p2", "blocked"), "working", "blocked");
    clock.fireAll();
    const before = sink.events.length;
    coord.onTransition(agent("p1", "working"), "blocked", "working");
    expect(sink.events.slice(before)).toEqual([{ kind: "clearPane", paneId: "p1" }]);
  });

  test("the debounce still holds: a pane that resolves inside the window sends nothing", () => {
    const { clock, sink, coord } = setup(individual);
    coord.onTransition(agent("p1", "blocked"), "working", "blocked");
    coord.onTransition(agent("p1", "working"), "blocked", "working");
    clock.fireAll();
    expect(sink.events).toEqual([]);
  });

  test("a vanished pane and an opened finished pane each close their own notification", () => {
    const { clock, sink, coord } = setup(individual);
    coord.onTransition(agent("p1", "blocked"), "working", "blocked");
    coord.onTransition(agent("p2", "done"), "working", "done");
    clock.fireAll();
    coord.onRemove("p1");
    coord.retractSeen([{ paneId: "p2", lastActiveAt: 1, lastSeenAt: 2 }]);
    expect(sink.events.slice(2)).toEqual([
      { kind: "clearPane", paneId: "p1" },
      { kind: "clearPane", paneId: "p2" },
    ]);
  });

  test("disabling a kind retracts its panes one by one", () => {
    const { clock, sink, coord, prefs } = setup(individual);
    coord.onTransition(agent("p1", "blocked"), "working", "blocked");
    coord.onTransition(agent("p2", "done"), "working", "done");
    clock.fireAll();
    prefs.done = false;
    coord.applyPrefs();
    expect(sink.events.slice(2)).toEqual([{ kind: "clearPane", paneId: "p2" }]);
  });

  test("clearAll closes every pane's notification and never the summary slot", () => {
    const { clock, sink, coord } = setup(individual);
    coord.onTransition(agent("p1", "blocked"), "working", "blocked");
    coord.onTransition(agent("p2", "blocked"), "working", "blocked");
    clock.fireAll();
    coord.clearAll();
    expect(sink.events.slice(2)).toEqual([
      { kind: "clearPane", paneId: "p1" },
      { kind: "clearPane", paneId: "p2" },
    ]);
    expect(sink.clears).toBe(0);
  });

  test("switching the preference on moves the summary to one notification per pane, silently", () => {
    const { clock, sink, coord, prefs } = setup();
    coord.onTransition(agent("p1", "blocked"), "working", "blocked");
    coord.onTransition(agent("p2", "blocked"), "working", "blocked");
    clock.fireAll();
    prefs.individual = true;
    coord.applyPrefs();
    expect(sink.events.slice(2).map((e) => e.kind)).toEqual(["clear", "renderPane", "renderPane"]);
    const panes = sink.events.flatMap((e) => (e.kind === "renderPane" ? [e] : []));
    expect(panes.every((e) => !e.summary.renotify)).toBe(true);
  });

  test("switching it off closes the panes and brings the summary back, silently", () => {
    const { clock, sink, coord, prefs } = setup(individual);
    coord.onTransition(agent("p1", "blocked"), "working", "blocked");
    coord.onTransition(agent("p2", "blocked"), "working", "blocked");
    clock.fireAll();
    prefs.individual = false;
    coord.applyPrefs();
    expect(sink.events.slice(2).map((e) => e.kind)).toEqual(["clearPane", "clearPane", "render"]);
    expect(sink.last).toMatchObject({ title: "2 agents need you", renotify: false, badge: 2 });
  });

  test("summary mode is unchanged: no pane event is ever sent", () => {
    const { clock, sink, coord } = setup();
    coord.onTransition(agent("p1", "blocked"), "working", "blocked");
    coord.onTransition(agent("p2", "blocked"), "working", "blocked");
    clock.fireAll();
    coord.onRemove("p1");
    coord.onRemove("p2");
    expect(sink.events.map((e) => e.kind)).toEqual(["render", "render", "render", "clear"]);
  });

  test("outstandingPaneIds lists the panes with an alert on screen", () => {
    const { clock, coord } = setup(individual);
    coord.onTransition(agent("p1", "blocked"), "working", "blocked");
    expect(coord.outstandingPaneIds()).toEqual([]);
    clock.fireAll();
    expect(coord.outstandingPaneIds()).toEqual(["p1"]);
  });
});

describe("makeNotifySink — one notification per agent", () => {
  const summary: HerdSummary = {
    title: "claude needs you",
    titleCode: "agent.blocked",
    titleDetail: { agent: "claude" },
    body: "demo",
    paneId: "p1",
    renotify: true,
    badge: 1,
  };
  const send = (fn: (sink: ReturnType<typeof makeNotifySink>) => void, muted = false) => {
    const sent: PushMessage[] = [];
    fn(makeNotifySink({ send: (m) => void sent.push(m) }, { isMuted: () => muted }, "collie:herd:work", { session: "work" }));
    return sent;
  };

  test("renderPane tags the pane under its slot and gives it a topic of its own", () => {
    const [msg, ...rest] = send((s) => s.renderPane("w1:p1", summary));
    expect(rest).toEqual([]);
    expect(msg).toMatchObject({ tag: "collie:herd:work:w1:p1", paneId: "p1", session: "work", renotify: true, badge: 1 });
    expect(msg!.topic).toBe(paneTopic("collie:herd:work:w1:p1"));
  });

  test("two panes get distinct tags and distinct topics", () => {
    const [a, b] = send((s) => {
      s.renderPane("p1", summary);
      s.renderPane("p2", { ...summary, paneId: "p2" });
    });
    expect(a!.tag).not.toBe(b!.tag);
    expect(a!.topic).not.toBe(b!.topic);
  });

  test("clearPane clears that pane's tag, on the topic its alert used", () => {
    const sent = send((s) => {
      s.renderPane("p1", summary);
      s.clearPane("p1");
    });
    expect(sent[1]).toEqual({ type: "clear", tag: "collie:herd:work:p1", topic: sent[0]!.topic });
  });

  test("an active snooze suppresses both", () => {
    expect(send((s) => (s.renderPane("p1", summary), s.clearPane("p1")), true)).toEqual([]);
  });

  test("paneClears names one clear per pane, for the snooze route", () => {
    expect(paneClears("collie:herd", ["p1", "p2"])).toEqual([
      { type: "clear", tag: paneTag("collie:herd", "p1"), topic: paneTopic("collie:herd:p1") },
      { type: "clear", tag: paneTag("collie:herd", "p2"), topic: paneTopic("collie:herd:p2") },
    ]);
  });
});

describe("paneTopic", () => {
  test("starts with herd-, uses the base64url alphabet and stays a topic every push service takes", () => {
    for (const tag of ["collie:herd:p1", "collie:herd@laptop:w1:p9", `collie:herd:${"x".repeat(300)}`, ""]) {
      const topic = paneTopic(tag);
      expect(topic).toMatch(/^herd-[A-Za-z0-9_-]+$/);
      expect(topic.length).toBeLessThanOrEqual(32);
      expect(topicIsSendable(topic)).toBe(true);
    }
  });

  test("is stable for a tag and differs between tags", () => {
    expect(paneTopic("collie:herd:p1")).toBe(paneTopic("collie:herd:p1"));
    expect(paneTopic("collie:herd:p1")).not.toBe(paneTopic("collie:herd:p2"));
    expect(paneTopic("collie:herd:p1")).not.toBe("collie-herd");
  });
});

describe("NotificationCoordinator — Bidi and C0/C1 control character stripping", () => {
  test("removes embedded bidi and control characters from pane labels and places", () => {
    const { clock, sink, coord } = setup();
    coord.onTransition(
      agentNamed("p1", "claude", "blocked", {
        paneLabel: "Auth\u{202E}cod.exe\u{202C}\u{0007} review",
        workspaceLabel: "demo\u{202E}ws\u{202C}",
        tabLabel: "UI\u{2066}tab\u{2069}\u{009B}",
      }),
      "working",
      "blocked",
    );
    clock.fireAll();
    expect(sink.last?.body).toBe("demows › UItab");

    coord.onTransition(
      agentNamed("p2", "codex", "blocked", {
        paneLabel: "Web\u{202D}app\u{202C}",
      }),
      "working",
      "blocked",
    );
    clock.fireAll();
    expect(sink.last?.body).toBe("Authcod.exe review, Webapp");
  });

  test("strips bidi and control characters from ask push words", () => {
    const { clock, sink, coord } = setup();
    coord.onTransition(
      agentNamed("p1", "durable", "blocked", { paneLabel: "Triage\u{202E}" }),
      "working",
      "blocked",
      "ask",
      { title: "Run \u{202E}exe.sh\u{202C}", line: "Line \u{0007}one" },
    );
    clock.fireAll();
    expect(sink.last?.title).toBe("Triage: Run exe.sh");
    expect(sink.last?.body).toBe("Line one");
  });
});

// ── The ten-session case, through the real Push (1.27.1) ─────────────────────────────────────────
// "One notification per agent" made each agent its own render and its own clear. With ten sessions
// those clears are what spent Chrome's silent-push budget. Each session's coordinator still retracts
// its own pane; the device gets them as one push.
describe("one notification per agent — ten sessions retracting at once", () => {
  test("ten coordinators clearing in one tick reach each device as ONE clear naming all ten slots", async () => {
    const sent: { endpoint: string; body: { type?: string; tags?: string[] } }[] = [];
    const push = new Push({ ...loadConfig(), stateDir: "/nonexistent" }, (s, payload) => {
      sent.push({ endpoint: s.endpoint, body: JSON.parse(payload) });
      return Promise.resolve();
    });
    push["_enabled"] = true;
    for (const endpoint of ["phone", "laptop"]) push["subs"].set(endpoint, { endpoint, keys: { p256dh: "p", auth: "a" } });
    const coords = Array.from({ length: 10 }, (_, i) => {
      const clock = new FakeClock();
      const sink = makeNotifySink(push, { isMuted: () => false }, `collie:herd:s${i}`, { session: `s${i}` });
      const coord = new NotificationCoordinator(clock, sink, 0, (s) => s === "blocked", () => true);
      coord.onTransition(agent("p1", "blocked"), "working", "blocked");
      clock.fireAll();
      return coord;
    });
    await Bun.sleep(0);
    expect(sent.filter((x) => x.body.type === undefined)).toHaveLength(20);
    sent.length = 0;
    for (const coord of coords) coord.onTransition(agent("p1", "working"), "blocked", "working");
    await Bun.sleep(0);
    expect(sent).toHaveLength(2);
    for (const { body } of sent) {
      expect(body.type).toBe("clear");
      expect(body.tags).toEqual(Array.from({ length: 10 }, (_, i) => paneTag(`collie:herd:s${i}`, "p1")));
    }
  });
});

// ── Clear all (`POST /api/notifications/clear`) ───────────────────────────────────────────────────
// One tap is what opening every pane does: every pane seen, every finished alert retracted the way any
// retraction goes, a blocked alert kept. The route that composes it is in notifications-clear-route.test.ts.
describe("clear all — the coordinator's half", () => {
  test("retracts every finished alert, shown or still debouncing, and keeps the blocked one", () => {
    const { clock, sink, coord } = setup();
    coord.onTransition(agent("p1", "blocked"), "working", "blocked");
    coord.onTransition(agent("p2", "done"), "working", "done");
    clock.fireAll();
    coord.onTransition(agent("p3", "done"), "working", "done"); // still in its window
    coord.onTransition(agent("p4", "blocked"), "working", "blocked"); // still in its window
    expect(clock.armed).toBe(2);
    coord.retractFinished();
    // The finished one in its window never fires; the blocked one in its window still does.
    expect(clock.armed).toBe(1);
    expect(sink.last).toMatchObject({ paneId: "p1", renotify: false, badge: 1 });
    expect(coord.outstandingPaneIds()).toEqual(["p1"]);
    clock.fireAll();
    expect(coord.outstandingPaneIds()).toEqual(["p1", "p4"]);
  });

  test("a blocked alert whose pane finished inside the debounce goes with the pending finish", () => {
    const { clock, sink, coord } = setup();
    coord.onTransition(agent("p1", "blocked"), "working", "blocked");
    clock.fireAll();
    // Answered and finished, but the done alert is still in its window: the pane's latest status is done.
    coord.onTransition(agent("p1", "done"), "blocked", "done");
    expect(clock.armed).toBe(1);
    coord.retractFinished();
    expect(clock.armed).toBe(0);
    expect(coord.outstandingPaneIds()).toEqual([]);
    expect(sink.events.at(-1)).toEqual({ kind: "clear" });
  });

  test("a finished pane that is blocked again inside the debounce keeps its blocked timer", () => {
    const { clock, sink, coord } = setup();
    coord.onTransition(agent("p1", "done"), "working", "done");
    clock.fireAll();
    coord.onTransition(agent("p1", "blocked"), "done", "blocked");
    coord.retractFinished();
    expect(clock.armed).toBe(1);
    clock.fireAll();
    expect(sink.last).toMatchObject({ paneId: "p1", renotify: true });
    expect(coord.outstandingPaneIds()).toEqual(["p1"]);
  });

  test("closes the summary when only finished alerts were out, and does nothing when none were", () => {
    const { clock, sink, coord } = setup();
    coord.retractFinished();
    expect(sink.events).toEqual([]);
    coord.onTransition(agent("p1", "done"), "working", "done");
    clock.fireAll();
    coord.retractFinished();
    expect(sink.events.at(-1)).toEqual({ kind: "clear" });
  });

  test("one notification per agent: closes each finished pane's own and leaves the blocked pane's", () => {
    const { clock, sink, coord } = setup({ blocked: true, done: true, individual: true });
    coord.onTransition(agent("p1", "blocked"), "working", "blocked");
    coord.onTransition(agent("p2", "done"), "working", "done");
    coord.onTransition(agent("p3", "done"), "working", "done");
    clock.fireAll();
    const before = sink.events.length;
    coord.retractFinished();
    expect(sink.events.slice(before)).toEqual([
      { kind: "clearPane", paneId: "p2" },
      { kind: "clearPane", paneId: "p3" },
    ]);
    expect(coord.outstandingPaneIds()).toEqual(["p1"]);
  });
});

describe("clear all — the seen ledger", () => {
  test("marks every pane of the session seen, leaves when each last moved, and survives a reload", async () => {
    const dir = mkdtempSync(join(tmpdir(), "collie-clear-seen-"));
    let now = 100;
    const activity = new ActivityLedger({ stateDir: dir }, () => now);
    try {
      activity.ensure("default", "w1:p1");
      activity.ensure("default", "w1:p2");
      activity.ensure("work", "w2:p1");
      now = 200;
      activity.noteActive("default", "w1:p2");
      now = 300;
      expect(activity.noteAllSeen("default")).toEqual(["w1:p1", "w1:p2"]);
      expect(activity.get("default", "w1:p1")).toEqual({ activeAt: 100, seenAt: 300 });
      expect(activity.get("default", "w1:p2")).toEqual({ activeAt: 200, seenAt: 300 });
      // Another session is its own key, stamped only when its own target is.
      expect(activity.get("work", "w2:p1")).toEqual({ activeAt: 100, seenAt: 100 });
      // A session with no panes is not created.
      expect(activity.noteAllSeen("gone")).toEqual([]);
      expect(activity.snapshot()).not.toHaveProperty("gone");

      // The stamps are written like any other seen (ADR 0003), so a restart keeps the dots cleared.
      await activity.flush();
      const reloaded = new ActivityLedger({ stateDir: dir }, () => now);
      await reloaded.load();
      expect(reloaded.get("default", "w1:p2")).toEqual({ activeAt: 200, seenAt: 300 });
      expect(reloaded.get("work", "w2:p1")).toEqual({ activeAt: 100, seenAt: 100 });
      reloaded.stop();
    } finally {
      activity.stop();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("pushName — the given name, never the terminal title", () => {
  const base = { agent: "claude", kind: "agent" as const };

  test("names a pane by the agent's own session title when nobody set a name (2026-11-13)", () => {
    expect(pushName({ ...base, agentTitle: "Lodge Silverblue to NixOS migration", terminalTitle: "Reviewing the diff" })).toBe(
      "Lodge Silverblue to NixOS migration",
    );
  });

  test("keeps the order of the one name rule: Collie rename, person's name, tab, agent's title", () => {
    const all = { ...base, paneLabel: "release", sessionName: "migrate", agentTitle: "Auto title", soleTabName: "work" };
    expect(pushName(all)).toBe("release");
    expect(pushName({ ...all, paneLabel: undefined })).toBe("migrate");
    expect(pushName({ ...all, paneLabel: undefined, sessionName: undefined })).toBe("work");
    expect(pushName({ ...all, paneLabel: undefined, sessionName: undefined, soleTabName: undefined })).toBe("Auto title");
  });

  test("never falls back to the terminal title, and strips control and bidi characters", () => {
    expect(pushName({ ...base, terminalTitle: "cat ~/.ssh/id_ed25519" })).toBe("claude");
    expect(pushName({ ...base, agentTitle: "‮evil‬ title" })).toBe("evil title");
  });
});
