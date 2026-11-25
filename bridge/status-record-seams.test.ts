import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";

import { maskSnapshotTitles, maskTerminalTitle } from "./answer-mask.ts";
import { parsePeerSnapshot } from "./crew/merge.ts";
import { EventBus } from "./events/bus.ts";
import { attachSessionSource } from "./events/sources.ts";
import type { JsonObject } from "./json.ts";
import { localSnapshotView } from "./local-key.ts";
import { HerdrCoreMux } from "./mux/herdr-core/adapter.ts";
import { FakeHcCore } from "./mux/herdr-core/fake-core.ts";
import { StateEngine } from "./state-engine.ts";
import { asJsonObject, parseJsonObject } from "../web/src/lib/json.ts";

// The status record at the seams it crosses (AgentView.programStatus): the crew merge cleans a member's
// record again, the mask reaches its free text, the local key's view carries it, and its free text
// never reaches the event bus or a console line. Neutral text only. A key-shaped string is joined from
// two halves so the secret scan of the tree never meets one.

const SECRET = `sk-ant-api03-${"your-key-here-"}${"0".repeat(30)}`;
const REASON = "lab error reason, unique 7f3k";

function body(agents: readonly JsonObject[]): JsonObject {
  return { sessions: [{ name: "default", isPrimary: true }], agents: [...agents], shellPanes: [] };
}

function memberPane(extra: JsonObject): JsonObject {
  return { paneId: "t1", status: "blocked", workspaceNumber: 1, workspaceId: "s", workspaceLabel: "s", tabId: "x", agent: "claude", cwd: "/", focused: false, ...extra };
}

describe("the crew merge cleans a member's record again", () => {
  test("a member's record is cleaned by the lead's own rule", () => {
    const parsed = parsePeerSnapshot(body([memberPane({ programStatus: { state: "error", msg: "a‮b\u0007c", progress: 42, app: "claude-code", kind: "question", extra: "x" } })]));
    expect(parsed?.agents[0]?.programStatus).toEqual({ state: "error", msg: "ab c", progress: 40, app: "claude-code" });
  });

  test("a bad record is dropped, and an older member's pane has none", () => {
    const bad = parsePeerSnapshot(body([memberPane({ programStatus: "error" }), memberPane({ paneId: "t2", programStatus: { state: "nope" } })]));
    expect(bad?.agents.map((p) => p.programStatus)).toEqual([undefined, undefined]);
    expect(bad?.agents.every((p) => !("programStatus" in p))).toBe(true);
    const older = parsePeerSnapshot(body([memberPane({})]));
    expect(older?.agents[0] !== undefined && "programStatus" in older.agents[0]).toBe(false);
  });
});

describe("the mask reaches the record's free text", () => {
  test("redact masks msg and title, and leaves the words and the number", () => {
    const pane = { programStatus: { state: "error" as const, msg: `failed with ${SECRET}`, title: `t ${SECRET}`, progress: 40, app: "pi" } };
    const masked = maskTerminalTitle(pane).programStatus;
    expect(masked?.msg).not.toContain(SECRET);
    expect(masked?.title).not.toContain(SECRET);
    expect(masked).toMatchObject({ state: "error", progress: 40, app: "pi" });
    const snapshot = maskSnapshotTitles({ agents: [pane], shellPanes: [] });
    expect(JSON.stringify(snapshot)).not.toContain(SECRET);
  });
});

describe("the local key's view", () => {
  test("the local key's view carries the cleaned record, masked under redact", () => {
    const record = { msg: `failed with ${SECRET}`, app: "claude-code" };
    const masked = maskTerminalTitle({ paneId: "t1", status: "blocked", programStatus: { state: "error" as const, msg: record.msg, app: record.app, progress: 40 } });
    const wire = parseJsonObject(JSON.stringify({ agents: [{ ...masked, programStatus: { ...masked.programStatus, owner: "x" } }], shellPanes: [], sessions: [] }));
    if (wire === undefined) throw new Error("no body");
    const view = localSnapshotView(wire);
    const agents = view.agents;
    const first = Array.isArray(agents) ? asJsonObject(agents[0]) : undefined;
    const kept = first?.programStatus;
    expect(kept).toMatchObject({ state: "error", app: "claude-code", progress: 40 });
    expect(JSON.stringify(kept)).not.toContain(SECRET);
    expect(JSON.stringify(kept)).not.toContain("owner");
    // A record of the wrong type is left out.
    const odd = localSnapshotView({ agents: [{ paneId: "t1", programStatus: "error" }], shellPanes: [], sessions: [] });
    expect(odd.agents).toEqual([{ paneId: "t1" }]);
  });
});

describe("the record's free text never reaches the event bus or a console line", () => {
  const lines: string[] = [];
  const spies: ReturnType<typeof spyOn>[] = [];
  beforeEach(() => {
    lines.length = 0;
    for (const level of ["log", "warn", "error", "info", "debug"] as const) {
      spies.push(spyOn(console, level).mockImplementation((...args: unknown[]) => void lines.push(args.map(String).join(" "))));
    }
  });
  afterEach(() => {
    for (const spy of spies.splice(0)) spy.mockRestore();
  });

  test("a pane with a record publishes states only, and no line names its msg or title", async () => {
    const fake = new FakeHcCore();
    const engine = new StateEngine(new HerdrCoreMux(fake, "/home/dev"), 1500);
    const poll = () => engine["poll"]();
    const bus = new EventBus({ machine: () => "m_k3x9q2w7ab", bootId: "boot1", now: () => 0 });
    const head = bus.head();
    attachSessionSource({
      engine,
      muxSession: "default",
      machine: () => "m_k3x9q2w7ab",
      listed: () => true,
      instanceOf: () => "k3f9",
      publish: (input) => bus.publish(input),
    });
    fake.reportState("t1", "working", "claude-code", { msg: REASON, title: REASON, progress: 20 });
    await poll();
    fake.reportState("t1", "error", "claude-code", { msg: REASON, title: REASON });
    await poll();
    fake.reportState("t1", "blocked", "claude-code", { kind: "question", msg: REASON });
    await poll();
    const events = bus.since(head).events;
    expect(events.length).toBeGreaterThan(0);
    expect(JSON.stringify(events)).not.toContain(REASON);
    expect(lines.join("\n")).not.toContain(REASON);
    expect(engine.current().agents.find((a) => a.paneId === "t1")?.programStatus?.msg).toBe(REASON);
  });
});
