import { describe, expect, it } from "vitest";

import { countAlerting, isUnseen } from "./triage";
import type { AgentView } from "./types";

// The two client rules a second client copies until the bridge states one `attention` fact per row (M112), pinned
// here as `CONTRACT-707-788.md` writes them:
//   1. Unseen (the square, the "ready" bucket): not a shell, not `quietWhenDone`, `done` or `idle`, and
//      `lastActiveAt > lastSeenAt` (absent reads as 0). A hand-set mark (`manualUnseen`) IS unseen.
//   2. Alerting (the app badge): a pane that needs you (blocked) while that kind notifies, or an unseen one
//      while done notifies, and then never one with `manualUnseen`. A trick's page never counts.

function pane(over: Partial<AgentView>): AgentView {
  return {
    paneId: "w1:p1",
    workspaceId: "w1",
    workspaceLabel: "work",
    workspaceNumber: 1,
    tabId: "w1:t1",
    agent: "claude",
    status: "done",
    cwd: "/srv/work",
    focused: false,
    lastActiveAt: 2,
    lastSeenAt: 1,
    ...over,
  };
}

const ALL = { blocked: true, done: true };

describe("rule 1: unseen", () => {
  it("is a settled agent whose last change is newer than the last look", () => {
    expect(isUnseen(pane({}))).toBe(true);
    expect(isUnseen(pane({ status: "idle" }))).toBe(true);
    expect(isUnseen(pane({ lastActiveAt: 1, lastSeenAt: 1 }))).toBe(false);
    expect(isUnseen(pane({ lastActiveAt: undefined, lastSeenAt: undefined }))).toBe(false);
  });

  it("is never a working or blocked agent, a shell, or a quiet child; a hand-set mark is unseen", () => {
    expect(isUnseen(pane({ status: "working" }))).toBe(false);
    expect(isUnseen(pane({ status: "blocked" }))).toBe(false);
    expect(isUnseen(pane({ kind: "shell" }))).toBe(false);
    expect(isUnseen(pane({ quietWhenDone: true }))).toBe(false);
    expect(isUnseen(pane({ manualUnseen: true }))).toBe(true);
  });
});

describe("rule 2: alerting", () => {
  it("counts a blocked pane and an unseen one, each only while its kind notifies", () => {
    const rows = [pane({ paneId: "a", status: "blocked" }), pane({ paneId: "b" })];
    expect(countAlerting(rows, ALL)).toBe(2);
    expect(countAlerting(rows, { blocked: true, done: false })).toBe(1);
    expect(countAlerting(rows, { blocked: false, done: true })).toBe(1);
  });

  it("never counts a hand-set mark, a quiet child that finished, or a trick's page; a quiet child that is blocked counts", () => {
    expect(countAlerting([pane({ manualUnseen: true })], ALL)).toBe(0);
    expect(countAlerting([pane({ quietWhenDone: true })], ALL)).toBe(0);
    expect(countAlerting([pane({ quietWhenDone: true, status: "blocked" })], ALL)).toBe(1);
    expect(countAlerting([pane({ kind: "trick", status: "blocked" })], ALL)).toBe(0);
  });

  it("counts a pane stopped on an error only until it is seen", () => {
    expect(countAlerting([pane({ status: "blocked", blockedBy: "error" })], ALL)).toBe(1);
    expect(countAlerting([pane({ status: "blocked", blockedBy: "error", lastSeenAt: 3 })], ALL)).toBe(0);
  });
});
