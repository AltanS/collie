import { describe, expect, it } from "vitest";

import { paneRowKey } from "./hosts";
import { parentRowKey, startedByOf } from "./pane-tree";
import type { AgentView } from "./types";

// A parent on another machine (ADR 0204): the bridge names its host and session, always. Only the machine
// a request widened carries `session` on its rows, so the parent's row may carry none while the child's
// does. The app never builds the parent's address with the child's session.

function pane(paneId: string, over: Partial<AgentView> = {}): AgentView {
  return {
    paneId,
    workspaceId: "w1",
    workspaceLabel: "work",
    workspaceNumber: 1,
    tabId: "w1:t1",
    agent: "claude",
    status: "working",
    cwd: "/srv/work",
    focused: false,
    ...over,
  };
}

describe("the parent's address across machines", () => {
  const child = pane("w1:p1", { host: "box", session: "side", relation: { parent: { paneId: "w1:p1", host: "lead", session: "main" }, source: "tag" } });

  it("takes the session the bridge named, never the child's", () => {
    expect(parentRowKey(child)).toBe(paneRowKey({ host: "lead", session: "main", paneId: "w1:p1" }));
  });

  it("finds a parent row that carries no session (its machine was not widened) for the started-by line", () => {
    const parent = pane("w1:p1", { host: "lead" });
    expect(startedByOf(child, [parent, child])).toBe(parent);
  });

  it("finds a parent row that carries the named session, and not one in another session", () => {
    const parent = pane("w1:p1", { host: "lead", session: "main" });
    const other = pane("w1:p1", { host: "lead", session: "side" });
    expect(startedByOf(child, [other, parent, child])).toBe(parent);
    expect(startedByOf(child, [other, child])).toBeUndefined();
  });

  it("an older bridge that named the host alone still finds a parent row with no session", () => {
    const older = pane("w1:p2", { host: "box", relation: { parent: { paneId: "w1:p1", host: "lead" }, source: "tag" } });
    const parent = pane("w1:p1", { host: "lead" });
    expect(startedByOf(older, [parent, older])).toBe(parent);
  });
});
