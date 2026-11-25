import { describe, expect, test } from "bun:test";

import { HerdrCoreMux } from "./mux/herdr-core/adapter.ts";
import { FakeHcCore } from "./mux/herdr-core/fake-core.ts";
import { StateEngine } from "./state-engine.ts";
import type { AgentStatus } from "./types.ts";

// The status record through the state engine (AgentView.programStatus): it rides beside the verdict and
// decides nothing. Neutral text only.

function rig() {
  const fake = new FakeHcCore();
  const engine = new StateEngine(new HerdrCoreMux(fake, "/home/dev"), 1500);
  const poll = () => engine["poll"]();
  const t1 = () => engine.current().agents.find((a) => a.paneId === "t1");
  return { fake, engine, poll, t1 };
}

describe("the status record in the state engine", () => {
  test("toView carries the record beside the verdict", async () => {
    const { fake, poll, t1 } = rig();
    fake.reportState("t1", "error", "claude-code", { msg: "lab error reason" });
    await poll();
    expect(t1()).toMatchObject({
      status: "blocked",
      blockedBy: "error",
      programStatus: { state: "error", app: "claude-code", msg: "lab error reason" },
    });
  });

  test("a screen ask removes blockedBy and keeps the record as the program sent it", async () => {
    const { fake, engine, poll, t1 } = rig();
    engine.liftScreenAsks((paneId) => paneId === "t1");
    fake.reportState("t1", "error", "claude-code", { msg: "lab error reason" });
    await poll();
    expect(t1()?.status).toBe("blocked");
    expect(t1()?.blockedBy).toBeUndefined();
    expect(t1()?.programStatus).toEqual({ state: "error", app: "claude-code", msg: "lab error reason" });
  });

  test("a record change alone fires no transition", async () => {
    const { fake, engine, poll, t1 } = rig();
    const moves: [AgentStatus, AgentStatus][] = [];
    fake.reportState("t1", "working", "claude-code", { progress: 10, msg: "step one" });
    await poll();
    engine.onTransition((_pane, from, to) => moves.push([from, to]));
    fake.reportState("t1", "working", "claude-code", { progress: 50, msg: "step two" });
    await poll();
    fake.reportState("t1", "working", "claude-code", { progress: 90, title: "a title" });
    await poll();
    expect(t1()?.programStatus).toEqual({ state: "working", app: "claude-code", progress: 90, title: "a title" });
    expect(moves).toEqual([]);
    // A move of the status word still is one.
    fake.reportState("t1", "idle", "claude-code");
    await poll();
    expect(moves).toEqual([["working", "idle"]]);
  });
});
