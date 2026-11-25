import { describe, expect, test } from "bun:test";

import { RexMux } from "./adapter.ts";
import { FakeRex } from "./fixture.ts";

// The status record on a rex pane (MuxPane.programStatus), and `error` as blocked plus `blockedBy`. The
// record shapes are the ones a rex server answered on 2026-11-25, with neutral text.

async function agentPane(fake: FakeRex) {
  const adapter = new RexMux(fake);
  const snapshot = await adapter.snapshot();
  const pane = snapshot.panes.find((p) => p.agent === "claude");
  if (pane === undefined) throw new Error("no agent pane");
  return { adapter, pane };
}

describe("the rex status record", () => {
  test("an error record is blocked with blockedBy error and carries the record", async () => {
    const fake = new FakeRex();
    const { adapter, pane: before } = await agentPane(fake);
    fake.reportStatus(before.paneId, { state: "error", app: "claude-code", msg: "lab error reason" });
    const after = await adapter.snapshot();
    const pane = after.panes.find((p) => p.paneId === before.paneId);
    expect(pane?.status).toBe("blocked");
    expect(pane?.blockedBy).toBe("error");
    expect(pane?.programStatus).toEqual({ state: "error", app: "claude-code", msg: "lab error reason" });
  });

  test("a blocked record keeps its kind and asks; a working one carries progress and title", async () => {
    const fake = new FakeRex();
    const { adapter, pane: before } = await agentPane(fake);
    fake.reportStatus(before.paneId, { state: "blocked", kind: "question", app: "claude-code", msg: "lab question" });
    const asked = await adapter.snapshot();
    const blocked = asked.panes.find((p) => p.paneId === before.paneId);
    expect(blocked?.status).toBe("blocked");
    expect(blocked?.blockedBy).toBeUndefined();
    expect(blocked?.programStatus).toEqual({ state: "blocked", kind: "question", app: "claude-code", msg: "lab question" });
    fake.reportStatus(before.paneId, { state: "working", app: "claude-code", progress: 42, title: "lab title", msg: "lab working" });
    const busy = await adapter.snapshot();
    expect(busy.panes.find((p) => p.paneId === before.paneId)?.programStatus).toEqual({
      state: "working",
      app: "claude-code",
      progress: 40,
      title: "lab title",
      msg: "lab working",
    });
  });

  test("a record the login shell wrote still gives nothing", async () => {
    const fake = new FakeRex();
    const { adapter, pane: before } = await agentPane(fake);
    fake.forgeStatusFromShell(before.paneId, "error", "claude-code");
    const after = await adapter.snapshot();
    const pane = after.panes.find((p) => p.paneId === before.paneId);
    expect(pane?.agent).toBe("shell");
    expect(pane?.blockedBy).toBeUndefined();
    expect(pane?.programStatus).toBeUndefined();
  });

  test("a pane with no record carries none", async () => {
    const fake = new FakeRex();
    const adapter = new RexMux(fake);
    const snapshot = await adapter.snapshot();
    for (const pane of snapshot.panes.filter((p) => p.agent === "shell")) expect(pane.programStatus).toBeUndefined();
  });
});
