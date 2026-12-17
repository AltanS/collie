import { describe, expect, it } from "vitest";

import { groupPanesByWorkspace, resolveIsolatedPrefKeys, workspaceGroupKey } from "./pane-groups";
import type { AgentView, ServerSummary, TabView, WorkspaceView } from "./types";

function pane(paneId: string, over: Partial<AgentView> = {}): AgentView {
  return {
    paneId,
    workspaceId: "w1",
    workspaceLabel: "collie-workspace",
    workspaceNumber: 1,
    tabId: "w1:t1",
    tabLabel: "UI work",
    agent: "claude",
    status: "idle",
    cwd: "/home/k/proj",
    focused: false,
    ...over,
  };
}

const labels = (gs: ReturnType<typeof groupPanesByWorkspace>) => gs.map((g) => g.label);
const ids = (gs: ReturnType<typeof groupPanesByWorkspace>) =>
  gs.map((g) => g.panes.map((p) => p.paneId));

describe("groupPanesByWorkspace — one group per workspace", () => {
  it("heads a group with the workspace's own name, never with its tab", () => {
    expect(labels(groupPanesByWorkspace([pane("p1")]))).toEqual(["collie-workspace"]);
  });

  it("falls back to the workspace id when the multiplexer gave it no name", () => {
    expect(labels(groupPanesByWorkspace([pane("p1", { workspaceLabel: "" })]))).toEqual(["w1"]);
  });

  it("keeps two tabs of one workspace in ONE group", () => {
    const groups = groupPanesByWorkspace([
      pane("a1", { tabId: "w1:t1", tabLabel: "UI work" }),
      pane("b1", { tabId: "w1:t2", tabLabel: "docs" }),
      pane("a2", { tabId: "w1:t1", tabLabel: "UI work" }),
    ]);
    expect(labels(groups)).toEqual(["collie-workspace"]);
    // Tab by tab, in the order the tabs were met — not in the order the panes arrived.
    expect(ids(groups)).toEqual([["a1", "a2", "b1"]]);
  });

  it("has no empty group and loses no pane", () => {
    const groups = groupPanesByWorkspace([
      pane("a"),
      pane("b", { workspaceId: "w2", workspaceNumber: 2, tabId: "w2:t1" }),
    ]);
    expect(groups.every((g) => g.panes.length > 0)).toBe(true);
    expect(groups.flatMap((g) => g.panes).length).toBe(2);
  });

  it("groups only what it was handed — a pulled-out pane is in neither a group nor a count", () => {
    // The dashboard withholds the rows it already listed on top; the count is what is left.
    const groups = groupPanesByWorkspace([pane("stays"), pane("also")]);
    expect(groups[0]!.panes).toHaveLength(2);
    expect(groupPanesByWorkspace([pane("stays")])[0]!.panes).toHaveLength(1);
  });
});

describe("groupPanesByWorkspace — the order", () => {
  it("runs by workspace number, whatever order the workspaces arrived in", () => {
    const groups = groupPanesByWorkspace([
      pane("c", { workspaceId: "w3", workspaceLabel: "three", workspaceNumber: 3, tabId: "w3:t1" }),
      pane("a", { workspaceId: "w1", workspaceLabel: "one", workspaceNumber: 1, tabId: "w1:t1" }),
      pane("b", { workspaceId: "w2", workspaceLabel: "two", workspaceNumber: 2, tabId: "w2:t1" }),
    ]);
    expect(labels(groups)).toEqual(["one", "two", "three"]);
  });

  it("keeps a machine's workspaces together, in the order the bridge sent the machines", () => {
    // Both machines number from 1, so a sort on the number alone would interleave them.
    const groups = groupPanesByWorkspace([
      pane("lead2", { host: "lodge", workspaceId: "w2", workspaceLabel: "lodge-two", workspaceNumber: 2 }),
      pane("peer1", { host: "attic", workspaceId: "w1", workspaceLabel: "attic-one", workspaceNumber: 1 }),
      pane("lead1", { host: "lodge", workspaceId: "w1", workspaceLabel: "lodge-one", workspaceNumber: 1 }),
    ]);
    expect(labels(groups)).toEqual(["lodge-one", "lodge-two", "attic-one"]);
  });

  it("runs the tabs inside a workspace in the order the bridge sent them", () => {
    const groups = groupPanesByWorkspace([
      pane("second", { tabId: "w1:t2", tabLabel: "docs" }),
      pane("first", { tabId: "w1:t1", tabLabel: "UI work" }),
    ]);
    expect(ids(groups)).toEqual([["second", "first"]]);
  });

  it("keeps the bridge's order inside a tab, and never sorts by a clock", () => {
    const groups = groupPanesByWorkspace([
      pane("p3", { lastActiveAt: 1 }),
      pane("p1", { lastActiveAt: 900 }),
      pane("p2", { lastActiveAt: 500 }),
    ]);
    expect(ids(groups)).toEqual([["p3", "p1", "p2"]]);
  });

  it("is stable — the same lists twice give the same groups in the same order", () => {
    const herd = [pane("a"), pane("b", { tabId: "w1:t2", tabLabel: "docs" })];
    expect(groupPanesByWorkspace(herd).map((g) => g.key)).toEqual(
      groupPanesByWorkspace(herd).map((g) => g.key),
    );
  });
});

describe("groupPanesByWorkspace — shells", () => {
  it("puts a shell after its OWN tab's agents, not at the end of the workspace", () => {
    const groups = groupPanesByWorkspace(
      [pane("a1"), pane("a2", { tabId: "w1:t2", tabLabel: "docs" })],
      [pane("sh", { kind: "shell", agent: "shell" })],
    );
    expect(ids(groups)).toEqual([["a1", "sh", "a2"]]);
  });

  it("opens a group for a workspace that holds only shells", () => {
    const groups = groupPanesByWorkspace(
      [],
      [pane("sh", { kind: "shell", workspaceLabel: "logs-box", tabLabel: "logs" })],
    );
    expect(labels(groups)).toEqual(["logs-box"]);
  });

  it("takes no shells at all without complaint", () => {
    expect(groupPanesByWorkspace([pane("a")])).toHaveLength(1);
    expect(groupPanesByWorkspace([], [])).toEqual([]);
  });
});

describe("workspaceGroupKey — a workspace id is not an address on its own", () => {
  it("tells two machines' identically numbered workspaces apart", () => {
    expect(workspaceGroupKey(pane("p", { host: "lodge" }))).not.toBe(
      workspaceGroupKey(pane("p", { host: "attic" })),
    );
  });

  it("tells two sessions' identically numbered workspaces apart", () => {
    expect(workspaceGroupKey(pane("p", { session: "a" }))).not.toBe(
      workspaceGroupKey(pane("p", { session: "b" })),
    );
  });

  it("keeps two machines' same-numbered workspaces in two groups", () => {
    const groups = groupPanesByWorkspace([
      pane("p", { host: "lodge", workspaceLabel: "lodge-proj" }),
      pane("p", { host: "attic", workspaceLabel: "attic-proj" }),
    ]);
    expect(groups).toHaveLength(2);
  });

  it("ignores the tab — one workspace is one key however many tabs it has", () => {
    expect(workspaceGroupKey(pane("p", { tabId: "w1:t9" }))).toBe(workspaceGroupKey(pane("p")));
  });

  it("degrades to the bare ids when nothing is tagged", () => {
    expect(workspaceGroupKey(pane("p"))).toBe("\u0000\u0000w1");
  });
});

function space(workspaceId: string, over: Partial<WorkspaceView> = {}): WorkspaceView {
  return {
    workspaceId,
    number: 1,
    label: workspaceId,
    focused: false,
    activeTabId: `${workspaceId}:t1`,
    tabCount: 1,
    paneCount: 1,
    ...over,
  };
}

describe("groupPanesByWorkspace — linked worktrees (issue #587)", () => {
  const REPO = "/repo/membero";
  const root = space("w1", { number: 1, label: "membero", repoRoot: REPO, isWorktree: false });
  const wt = space("w2", { number: 2, label: "lucky-meadow-d1ec", repoRoot: REPO, isWorktree: true });
  const other = space("w3", { number: 3, label: "collie" });

  it("folds a linked worktree's panes under its open root workspace, after the root's own panes", () => {
    const groups = groupPanesByWorkspace(
      [
        pane("wt-pane", { workspaceId: "w2", workspaceLabel: "lucky-meadow-d1ec", workspaceNumber: 2, tabId: "w2:t1" }),
        pane("root-pane", { workspaceId: "w1", workspaceLabel: "membero", workspaceNumber: 1, tabId: "w1:t1" }),
        pane("other-pane", { workspaceId: "w3", workspaceLabel: "collie", workspaceNumber: 3, tabId: "w3:t1" }),
      ],
      [pane("wt-shell", { workspaceId: "w2", workspaceLabel: "lucky-meadow-d1ec", workspaceNumber: 2, tabId: "w2:t1", kind: "shell", agent: "shell" })],
      { order: "fixed", workspaces: [root, wt, other] },
    );
    expect(labels(groups)).toEqual(["membero", "collie"]);
    expect(groups[0]!.key).toBe("\u0000\u0000w1");
    expect(ids(groups)).toEqual([["root-pane", "wt-pane", "wt-shell"], ["other-pane"]]);
  });

  it("heads the group with the open root workspace even when only its worktree has panes", () => {
    const groups = groupPanesByWorkspace(
      [pane("wt-pane", { workspaceId: "w2", workspaceLabel: "lucky-meadow-d1ec", workspaceNumber: 2, tabId: "w2:t1" })],
      [],
      { order: "fixed", workspaces: [root, wt] },
    );
    expect(labels(groups)).toEqual(["membero"]);
    expect(groups[0]!.key).toBe("\u0000\u0000w1");
    expect(ids(groups)).toEqual([["wt-pane"]]);
  });

  it("keeps an orphan worktree as its own group when its repo root is not open", () => {
    const groups = groupPanesByWorkspace(
      [pane("wt-pane", { workspaceId: "w2", workspaceLabel: "lucky-meadow-d1ec", workspaceNumber: 2, tabId: "w2:t1" })],
      [],
      { order: "fixed", workspaces: [wt, other] },
    );
    expect(labels(groups)).toEqual(["lucky-meadow-d1ec"]);
    expect(groups[0]!.key).toBe("\u0000\u0000w2");
  });

  // Issue #666: the slug alone names no project, so a group that did not fold says `repo › slug`.
  it("heads an unfolded worktree group `repo › slug`, and leaves its label and key alone", () => {
    const groups = groupPanesByWorkspace(
      [pane("wt-pane", { workspaceId: "w2", workspaceLabel: "lucky-meadow-d1ec", workspaceNumber: 2, tabId: "w2:t1" })],
      [],
      { order: "fixed", workspaces: [wt, other] },
    );
    expect(groups[0]!.heading).toBe("membero › lucky-meadow-d1ec");
    expect(groups[0]!.label).toBe("lucky-meadow-d1ec");
    expect(groups[0]!.key).toBe("\u0000\u0000w2");
  });

  it("gives no heading to a folded group, a root checkout, or a list given no workspaces", () => {
    const wtPane = pane("wt-pane", { workspaceId: "w2", workspaceLabel: "lucky-meadow-d1ec", workspaceNumber: 2, tabId: "w2:t1" });
    const rootPane = pane("root-pane", { workspaceId: "w1", workspaceLabel: "membero", workspaceNumber: 1, tabId: "w1:t1" });
    expect(groupPanesByWorkspace([wtPane], [], { order: "fixed", workspaces: [root, wt] })[0]!.heading).toBeUndefined();
    expect(groupPanesByWorkspace([rootPane], [], { order: "fixed", workspaces: [root, wt] })[0]!.heading).toBeUndefined();
    expect(groupPanesByWorkspace([wtPane], [], { order: "fixed" })[0]!.heading).toBeUndefined();
  });

  it("never folds a worktree into another machine's root checkout", () => {
    const groups = groupPanesByWorkspace(
      [
        pane("lead-root", { host: "lodge", workspaceId: "w1", workspaceLabel: "membero", workspaceNumber: 1 }),
        pane("peer-wt", { host: "attic", workspaceId: "w2", workspaceLabel: "lucky-meadow-d1ec", workspaceNumber: 2 }),
      ],
      [],
      {
        order: "fixed",
        workspaces: [
          { ...root, host: "lodge" },
          { ...wt, host: "attic" },
        ],
      },
    );
    expect(labels(groups)).toEqual(["membero", "lucky-meadow-d1ec"]);
  });

  it("pulls the root group up to its worktree's position when the worktree has a lower workspace number", () => {
    const childFirst = space("w1", { number: 1, label: "lucky-meadow-d1ec", repoRoot: REPO, isWorktree: true });
    const middle = space("w2", { number: 2, label: "collie" });
    const rootLater = space("w3", { number: 3, label: "membero", repoRoot: REPO, isWorktree: false });
    const groups = groupPanesByWorkspace(
      [
        pane("wt-pane", { workspaceId: "w1", workspaceLabel: "lucky-meadow-d1ec", workspaceNumber: 1, tabId: "w1:t1" }),
        pane("other-pane", { workspaceId: "w2", workspaceLabel: "collie", workspaceNumber: 2, tabId: "w2:t1" }),
        pane("root-pane", { workspaceId: "w3", workspaceLabel: "membero", workspaceNumber: 3, tabId: "w3:t1" }),
      ],
      [],
      { order: "fixed", workspaces: [childFirst, middle, rootLater] },
    );
    expect(labels(groups)).toEqual(["membero", "collie"]);
    expect(ids(groups)).toEqual([["root-pane", "wt-pane"], ["other-pane"]]);
  });

  it("pulls the root group up even when the earlier linked worktree has no panes of its own", () => {
    const emptyEarlyWorktree = space("w1", { number: 1, label: "lucky-meadow-d1ec", repoRoot: REPO, isWorktree: true, paneCount: 0 });
    const middle = space("w2", { number: 2, label: "collie" });
    const rootLater = space("w3", { number: 3, label: "membero", repoRoot: REPO, isWorktree: false });
    const groups = groupPanesByWorkspace(
      [
        pane("other-pane", { workspaceId: "w2", workspaceLabel: "collie", workspaceNumber: 2, tabId: "w2:t1" }),
        pane("root-pane", { workspaceId: "w3", workspaceLabel: "membero", workspaceNumber: 3, tabId: "w3:t1" }),
      ],
      [],
      { order: "fixed", workspaces: [emptyEarlyWorktree, middle, rootLater] },
    );
    expect(labels(groups)).toEqual(["membero", "collie"]);
  });

  it("never folds another session's pane in a widened (?all=1) snapshot even when workspaceId and label match", () => {
    const groups = groupPanesByWorkspace(
      [
        pane("primary-wt", {
          session: "default",
          workspaceId: "w2",
          workspaceLabel: "lucky-meadow-d1ec",
          workspaceNumber: 2,
          tabId: "w2:t1",
        }),
        pane("other-session-same-id-and-name", {
          session: "secondary",
          workspaceId: "w2",
          workspaceLabel: "lucky-meadow-d1ec",
          workspaceNumber: 2,
          tabId: "w2:t1",
        }),
      ],
      [],
      {
        order: "fixed",
        workspaces: [root, wt],
        sessions: [
          { name: "default", isPrimary: true, reachable: true, agents: 1, working: 0, blocked: 0 },
          { name: "secondary", isPrimary: false, reachable: true, agents: 1, working: 0, blocked: 0 },
        ],
      },
    );
    expect(groups.map((g) => ({ key: g.key, label: g.label, panes: g.panes.map((p) => p.paneId) }))).toEqual([
      { key: "\u0000default\u0000w1", label: "membero", panes: ["primary-wt"] },
      { key: "\u0000secondary\u0000w2", label: "lucky-meadow-d1ec", panes: ["other-session-same-id-and-name"] },
    ]);
  });

  it("never applies a crew peer's primary workspace metadata to that peer's secondary session (narrow or wide)", () => {
    const servers = [
      { id: "lodge", name: "lodge", isLead: true, reachable: true, protocol: "ok" as const, lastSeenAt: 1_000 },
      { id: "attic", name: "attic", isLead: false, reachable: true, protocol: "ok" as const, lastSeenAt: 1_000 },
    ];
    const sessions = [
      { host: "attic", name: "default", isPrimary: true, reachable: true, agents: 1, working: 0, blocked: 0 },
      { host: "attic", name: "secondary", isPrimary: false, reachable: true, agents: 1, working: 0, blocked: 0 },
    ];
    const peerWorkspaces = [
      { ...root, host: "attic" },
      { ...wt, host: "attic" },
    ];
    // Narrow view at ?h=attic&s=secondary: narrowPeerBody stripped `session`, so the pane is untagged,
    // but it belongs to `secondary` while `peerWorkspaces` came from `default` (SWEEP_VIEW).
    const narrow = groupPanesByWorkspace(
      [pane("peer-sec-narrow", { host: "attic", workspaceId: "w2", workspaceLabel: "unrelated-b", workspaceNumber: 2 })],
      [],
      {
        order: "fixed",
        servers,
        sessions,
        workspaces: peerWorkspaces,
        scope: { host: "attic", session: "secondary" },
      },
    );
    expect(narrow.map((g) => ({ key: g.key, label: g.label }))).toEqual([
      { key: "attic\u0000\u0000w2", label: "unrelated-b" },
    ]);
    // Wide view at ?h=attic&s=secondary&all=1: `default` folds under `w1`, `secondary` stays `w2`.
    const wide = groupPanesByWorkspace(
      [
        pane("peer-def-wide", {
          host: "attic",
          session: "default",
          workspaceId: "w2",
          workspaceLabel: "lucky-meadow-d1ec",
          workspaceNumber: 2,
        }),
        pane("peer-sec-wide", {
          host: "attic",
          session: "secondary",
          workspaceId: "w2",
          workspaceLabel: "unrelated-b",
          workspaceNumber: 2,
        }),
      ],
      [],
      {
        order: "fixed",
        servers,
        sessions,
        workspaces: peerWorkspaces,
        scope: { host: "attic", session: "secondary" },
      },
    );
    expect(wide.map((g) => ({ key: g.key, label: g.label, panes: g.panes.map((p) => p.paneId) }))).toEqual([
      { key: "attic\u0000default\u0000w1", label: "membero", panes: ["peer-def-wide"] },
      { key: "attic\u0000secondary\u0000w2", label: "unrelated-b", panes: ["peer-sec-wide"] },
    ]);
  });
});

describe("groupPanesByWorkspace — a repo opened twice (issue #743)", () => {
  const REPO = "/repo/membero";
  const rootA = space("w1", { number: 1, label: "membero-a", repoRoot: REPO, isWorktree: false });
  const rootB = space("w2", { number: 2, label: "membero-b", repoRoot: REPO, isWorktree: false });
  const wt = space("w3", { number: 3, label: "lucky-meadow-d1ec", repoRoot: REPO, isWorktree: true });
  const wtPane = pane("wt-pane", { workspaceId: "w3", workspaceLabel: "lucky-meadow-d1ec", workspaceNumber: 3, tabId: "w3:t1" });
  const aPane = pane("a-pane", { workspaceId: "w1", workspaceLabel: "membero-a", workspaceNumber: 1, tabId: "w1:t1" });
  const bPane = pane("b-pane", { workspaceId: "w2", workspaceLabel: "membero-b", workspaceNumber: 2, tabId: "w2:t1" });

  it("folds nothing with two roots, whatever order they arrive in", () => {
    for (const workspaces of [[rootA, rootB, wt], [wt, rootB, rootA]]) {
      const groups = groupPanesByWorkspace([wtPane, aPane, bPane], [], { order: "fixed", workspaces });
      expect(labels(groups)).toEqual(["membero-a", "membero-b", "lucky-meadow-d1ec"]);
      expect(ids(groups)).toEqual([["a-pane"], ["b-pane"], ["wt-pane"]]);
    }
  });

  it("still folds under the one root when the repo is opened once", () => {
    const groups = groupPanesByWorkspace([wtPane, aPane], [], { order: "fixed", workspaces: [rootA, wt] });
    expect(labels(groups)).toEqual(["membero-a"]);
    expect(ids(groups)).toEqual([["a-pane", "wt-pane"]]);
  });

  it("does not fold across machines that hold the same path", () => {
    const lodgeRoot = { ...rootA, host: "lodge" };
    const atticWt = { ...wt, host: "attic" };
    const groups = groupPanesByWorkspace(
      [pane("attic-wt", { host: "attic", workspaceId: "w3", workspaceLabel: "lucky-meadow-d1ec", workspaceNumber: 3, tabId: "w3:t1" })],
      [],
      { order: "fixed", workspaces: [lodgeRoot, atticWt] },
    );
    expect(labels(groups)).toEqual(["lucky-meadow-d1ec"]);
  });

  it("does not promote an isolate key to a root when there are two", () => {
    const key = `\u0000\u0000${wt.label}`;
    expect(resolveIsolatedPrefKeys([key], { workspaces: [rootA, rootB, wt] })).toEqual([key]);
    expect(resolveIsolatedPrefKeys([key], { workspaces: [rootA, wt] })).toEqual([
      `\u0000\u0000${rootA.label}`,
    ]);
  });
});

// A tab moved in Herdr keeps its creation `number`; only the tab list's own order changes (issue #850).
describe("groupPanesByWorkspace — tabs run in the multiplexer's tab order", () => {
  const tab = (tabId: string, number: number, over: Partial<TabView> = {}): TabView => ({
    tabId,
    workspaceId: "w1",
    number,
    label: tabId,
    focused: false,
    paneCount: 1,
    ...over,
  });
  const onTab = (paneId: string, tabId: string, over: Partial<AgentView> = {}) => pane(paneId, { tabId, ...over });

  it("follows the list, not the numbers, after a tab was moved", () => {
    // Created as 1, 2, 3; the person moved the third tab to the front, then the first to the end.
    const tabs = [tab("w1:t3", 3), tab("w1:t2", 2), tab("w1:t1", 1)];
    const groups = groupPanesByWorkspace(
      [onTab("a", "w1:t1"), onTab("b", "w1:t2"), onTab("c", "w1:t3")],
      [],
      { order: "fixed", tabs },
    );
    expect(ids(groups)).toEqual([["c", "b", "a"]]);
  });

  it("is the same whatever order the panes arrive in", () => {
    const tabs = [tab("w1:t3", 3), tab("w1:t2", 2), tab("w1:t1", 1)];
    const groups = groupPanesByWorkspace(
      [onTab("c", "w1:t3"), onTab("a", "w1:t1"), onTab("b", "w1:t2")],
      [],
      { order: "fixed", tabs },
    );
    expect(ids(groups)).toEqual([["c", "b", "a"]]);
  });

  it("puts a tab that is not in the list after the known ones", () => {
    const tabs = [tab("w1:t2", 2), tab("w1:t1", 1)];
    const groups = groupPanesByWorkspace(
      [onTab("gone", "w1:t0"), onTab("a", "w1:t1"), onTab("b", "w1:t2")],
      [],
      { order: "fixed", tabs },
    );
    expect(ids(groups)).toEqual([["b", "a", "gone"]]);
  });

  it("keeps the arrival order of tabs when no tab list is given", () => {
    const groups = groupPanesByWorkspace([onTab("a", "w1:t2"), onTab("b", "w1:t1")], [], { order: "fixed" });
    expect(ids(groups)).toEqual([["a", "b"]]);
  });

  it("keeps each machine's own order when two machines share tab ids", () => {
    // Both machines name their tabs w1:t1 .. w1:t3. The lead's list is first, the peer's follows.
    const tabs = [
      tab("w1:t2", 2, { host: "lead" }),
      tab("w1:t1", 1, { host: "lead" }),
      tab("w1:t3", 3, { host: "lead" }),
      tab("w1:t1", 1, { host: "peer" }),
      tab("w1:t3", 3, { host: "peer" }),
      tab("w1:t2", 2, { host: "peer" }),
    ];
    const panes = ["lead", "peer"].flatMap((host) =>
      ["w1:t1", "w1:t2", "w1:t3"].map((tabId) => onTab(`${host}-${tabId}`, tabId, { host })),
    );
    const servers: ServerSummary[] = [
      { id: "lead", name: "lead", isLead: true, reachable: true, protocol: "ok", lastSeenAt: 0 },
      { id: "peer", name: "peer", isLead: false, reachable: true, protocol: "ok", lastSeenAt: 0 },
    ];
    const groups = groupPanesByWorkspace(panes, [], { order: "fixed", tabs, servers });
    expect(ids(groups)).toEqual([
      ["lead-w1:t2", "lead-w1:t1", "lead-w1:t3"],
      ["peer-w1:t1", "peer-w1:t3", "peer-w1:t2"],
    ]);
  });

  it("leaves the order \"bridge\" as the lists arrived, whatever the tab list says", () => {
    const tabs = [tab("w1:t3", 3), tab("w1:t2", 2), tab("w1:t1", 1)];
    const groups = groupPanesByWorkspace(
      [onTab("a", "w1:t1"), onTab("b", "w1:t2"), onTab("c", "w1:t3")],
      [],
      { order: "bridge", tabs },
    );
    expect(ids(groups)).toEqual([["a", "b", "c"]]);
  });

  it("keeps widened sessions grouped and scopes fixed tab order to the session owning tabs", () => {
    const servers: ServerSummary[] = [
      { id: "lead", name: "lead", isLead: true, reachable: true, protocol: "ok", lastSeenAt: 0 },
    ];
    const sessions = [
      { host: "lead", name: "main", isPrimary: true, reachable: true, agents: 3, working: 0, blocked: 0 },
      { host: "lead", name: "aux", isPrimary: false, reachable: true, agents: 2, working: 0, blocked: 0 },
    ];
    // `tabs` belongs to `main` only (w1:t2 before w1:t1). `aux` reuses the same tab ids in opposite order.
    const tabs = [
      tab("w1:t2", 2, { host: "lead" }),
      tab("w1:t1", 1, { host: "lead" }),
    ];
    const panes = [
      onTab("m-w1-t1", "w1:t1", { host: "lead", session: "main", workspaceId: "w1", workspaceNumber: 1, workspaceLabel: "main-w1" }),
      onTab("m-w1-t2", "w1:t2", { host: "lead", session: "main", workspaceId: "w1", workspaceNumber: 1, workspaceLabel: "main-w1" }),
      onTab("m-w2-t1", "w2:t1", { host: "lead", session: "main", workspaceId: "w2", workspaceNumber: 2, workspaceLabel: "main-w2" }),
      onTab("a-w1-t1", "w1:t1", { host: "lead", session: "aux", workspaceId: "w1", workspaceNumber: 1, workspaceLabel: "aux-w1" }),
      onTab("a-w1-t2", "w1:t2", { host: "lead", session: "aux", workspaceId: "w1", workspaceNumber: 1, workspaceLabel: "aux-w1" }),
    ];
    const groups = groupPanesByWorkspace(panes, [], { order: "fixed", tabs, servers, sessions, scope: {} });
    // `main`'s workspaces stay grouped before `aux`'s, and `aux` keeps arrival tab order instead of inheriting `main`'s `tabs`.
    expect(labels(groups)).toEqual(["main-w1", "main-w2", "aux-w1"]);
    expect(ids(groups)).toEqual([["m-w1-t2", "m-w1-t1"], ["m-w2-t1"], ["a-w1-t1", "a-w1-t2"]]);

    // When `sessions` is omitted, widened sessions keep their bridge arrival order (`main` before `aux`, not alphabetical).
    const withoutSessions = groupPanesByWorkspace(panes, [], { order: "fixed", servers });
    expect(labels(withoutSessions)).toEqual(["main-w1", "main-w2", "aux-w1"]);
  });

  it("uses ServerSummary.topologySession so a peer's fetched secondary tabs rank secondary panes only", () => {
    const servers: ServerSummary[] = [
      { id: "lodge", name: "lodge", isLead: true, reachable: true, protocol: "ok", lastSeenAt: 0 },
      { id: "attic", name: "attic", isLead: false, reachable: true, protocol: "ok", topologySession: "secondary", lastSeenAt: 0 },
    ];
    const sessions = [
      { host: "attic", name: "primary", isPrimary: true, reachable: true, agents: 2, working: 0, blocked: 0 },
      { host: "attic", name: "secondary", isPrimary: false, reachable: true, agents: 2, working: 0, blocked: 0 },
    ];
    // Lead fetched `secondary`'s topology: w1:t2 before w1:t1.
    const tabs = [
      tab("w1:t2", 2, { host: "attic" }),
      tab("w1:t1", 1, { host: "attic" }),
    ];
    // Narrow view `?h=attic&s=secondary`: agent in t1, shell in t2 — secondary tabs must rank t2 before t1.
    const narrow = groupPanesByWorkspace(
      [onTab("sec-agent", "w1:t1", { host: "attic", workspaceLabel: "sec" })],
      [onTab("sec-shell", "w1:t2", { host: "attic", kind: "shell", agent: "shell", workspaceLabel: "sec" })],
      { order: "fixed", tabs, servers, sessions, scope: { host: "attic", session: "secondary" } },
    );
    expect(ids(narrow)).toEqual([["sec-shell", "sec-agent"]]);

    // Wide view `?h=attic&s=secondary&all=1`: `secondary` uses `tabs` (`[t2, t1]`), while `primary` keeps arrival (`[t1, t2]`).
    const wide = groupPanesByWorkspace(
      [
        onTab("pri-t1", "w1:t1", { host: "attic", session: "primary", workspaceLabel: "pri" }),
        onTab("pri-t2", "w1:t2", { host: "attic", session: "primary", workspaceLabel: "pri" }),
        onTab("sec-t1", "w1:t1", { host: "attic", session: "secondary", workspaceLabel: "sec" }),
        onTab("sec-t2", "w1:t2", { host: "attic", session: "secondary", workspaceLabel: "sec" }),
      ],
      [],
      { order: "fixed", tabs, servers, sessions, scope: { host: "attic", session: "secondary" } },
    );
    expect(labels(wide)).toEqual(["pri", "sec"]);
    expect(ids(wide)).toEqual([["pri-t1", "pri-t2"], ["sec-t2", "sec-t1"]]);
  });
});
