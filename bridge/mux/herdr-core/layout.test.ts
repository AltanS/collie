import { describe, expect, test } from "bun:test";
import { sep } from "node:path";
import type { AgentStatus } from "../../types.ts";
import type { WireLayout, WireTerminal } from "./client.ts";
import { absoluteCwd, agentForApp, agentStatus, IMPLICIT_SPACE_ID, IMPLICIT_TAB_ID, isLocalAddress, toSnapshot } from "./layout.ts";

function terminal(over: Partial<WireTerminal> & { address: string }): WireTerminal {
  return {
    name: "",
    labels: {},
    state: "live",
    cwd: "/home/dev",
    cols: 80,
    rows: 24,
    title: "",
    status: null,
    foreground: { name: "bash", cwd: "/home/dev" },
    ...over,
  };
}

const LAYOUT: WireLayout = {
  spaces: [
    { id: "spA", name: "", folder: "/home/dev", tabs: [{ id: "tbA1", name: "" }, { id: "tbA2", name: "fix login" }, { id: "tbEmpty", name: "" }] },
    { id: "spB", name: "notes", folder: "/home/dev/notes", tabs: [{ id: "tbB1", name: "" }] },
  ],
};

const inSpace = (space: string, tab: string, where = ""): Record<string, string> =>
  where === "" ? { "herdr.space": space, "herdr.tab": tab } : { "herdr.space": space, "herdr.tab": tab, where };

describe("the herdr-core snapshot mapping", () => {
  test("labels place a terminal; the document names and orders spaces and tabs", () => {
    const snapshot = toSnapshot(
      [
        terminal({ address: "t3", labels: inSpace("spB", "tbB1") }),
        terminal({ address: "t1", labels: inSpace("spA", "tbA1", "collie-workspace / 1"), foreground: { name: "bash", cwd: "/home/dev/collie-workspace" } }),
        terminal({ address: "t2", labels: inSpace("spA", "tbA2", "collie-workspace / fix login") }),
      ],
      LAYOUT,
      "/home/dev",
    );
    expect(snapshot.spaces.map((s) => [s.spaceId, s.label, s.number, s.tabCount, s.paneCount])).toEqual([
      ["spA", "collie-workspace", 1, 2, 2],
      ["spB", "notes", 2, 1, 1],
    ]);
    // The empty tab is left out, so the counts are counts of what the snapshot carries.
    expect(snapshot.tabs.map((t) => [t.tabId, t.label, t.number, t.paneCount])).toEqual([
      ["tbA1", "1", 1, 1],
      ["tbA2", "fix login", 2, 1],
      ["tbB1", "1", 1, 1],
    ]);
    const t2 = snapshot.panes.find((pane) => pane.paneId === "t2");
    expect(t2?.tabLabel).toBe("fix login");
    expect(t2?.tabNamed).toBe(true);
    const t1 = snapshot.panes.find((pane) => pane.paneId === "t1");
    expect(t1?.tabLabel).toBeUndefined();
    expect(t1?.cwd).toBe("/home/dev/collie-workspace");
    expect(snapshot.spaces[0]?.folder).toBe("/home/dev");
  });

  test("an unnamed space without a `where` label is named after its first terminal's folder, `~` at home", () => {
    const named = toSnapshot([terminal({ address: "t1", labels: inSpace("spA", "tbA1"), foreground: { name: "bash", cwd: "/home/dev/repo" } })], LAYOUT, "/home/dev");
    expect(named.spaces[0]?.label).toBe("repo");
    const home = toSnapshot([terminal({ address: "t1", labels: inSpace("spA", "tbA1") })], LAYOUT, "/home/dev");
    expect(home.spaces[0]?.label).toBe("~");
    const win = toSnapshot([terminal({ address: "t1", labels: inSpace("spA", "tbA1"), foreground: { name: "pi.exe", cwd: "C:\\data\\dev\\" } })], LAYOUT, "C:\\Users\\dev");
    expect(win.spaces[0]?.label).toBe("dev");
    expect(win.panes[0]?.agent).toBe("pi");
  });

  test("ids the document does not know become a space and a tab after the known ones", () => {
    const snapshot = toSnapshot(
      [terminal({ address: "t9", labels: inSpace("spNew", "tbNew") }), terminal({ address: "t1", labels: inSpace("spB", "tbB1") })],
      LAYOUT,
      "/home/dev",
    );
    expect(snapshot.spaces.map((s) => s.spaceId)).toEqual(["spB", "spNew"]);
    expect(snapshot.tabs.map((t) => t.tabId)).toEqual(["tbB1", "tbNew"]);
  });

  test("a terminal herdr-app does not show sits in one implicit space with one tab, also with no document", () => {
    const snapshot = toSnapshot([terminal({ address: "t1" }), terminal({ address: "t2", labels: { "herdr.space": "spA" } })], null, "/home/dev");
    expect(snapshot.spaces).toHaveLength(1);
    expect(snapshot.spaces[0]?.spaceId).toBe(IMPLICIT_SPACE_ID);
    expect(snapshot.spaces[0]?.label).toBe(IMPLICIT_SPACE_ID);
    expect(snapshot.tabs.map((t) => t.tabId)).toEqual([IMPLICIT_TAB_ID]);
    expect(snapshot.panes.map((p) => [p.paneId, p.tabId])).toEqual([
      ["t1", IMPLICIT_TAB_ID],
      ["t2", IMPLICIT_TAB_ID],
    ]);
  });

  test("only live local terminals are panes: another machine's and a finished one are dropped", () => {
    const snapshot = toSnapshot(
      [terminal({ address: "t1" }), terminal({ address: "box/t1" }), terminal({ address: "t2", state: "finished" })],
      null,
      "/home/dev",
    );
    expect(snapshot.panes.map((p) => p.paneId)).toEqual(["t1"]);
    expect(isLocalAddress("t7")).toBe(true);
    expect(isLocalAddress("box/t7")).toBe(false);
    expect(isLocalAddress("")).toBe(false);
  });

  test("the agent comes from the program's own report, and from the foreground process when there is none", () => {
    const snapshot = toSnapshot(
      [
        terminal({ address: "t1", status: { state: "blocked", app: "claude-code", kind: "permission" }, foreground: { name: "claude", cwd: "/x" } }),
        terminal({ address: "t2", status: null, foreground: { name: "claude", cwd: "/x" } }),
        terminal({ address: "t3", status: { state: "working", app: "some-other-tool", kind: "" } }),
        terminal({ address: "t4", status: { state: "error", app: "codex", kind: "" } }),
        terminal({ address: "t5", status: null, foreground: { name: "omp", cwd: "/x" } }),
        terminal({ address: "t6", status: null, foreground: { name: "zsh", cwd: "/x" } }),
        terminal({ address: "t7", status: { state: "idle", app: "codex", kind: "" }, foreground: { name: "omp", cwd: "/x" } }),
        terminal({ address: "t8", status: { state: "idle", app: "some-other-tool", kind: "" }, foreground: { name: "omp", cwd: "/x" } }),
        terminal({ address: "t9", status: { state: "idle", app: "", kind: "" }, foreground: { name: "omp", cwd: "/x" } }),
        terminal({ address: "t10", status: { state: "working", app: "devin", kind: "" }, foreground: { name: "devin", cwd: "/x" } }),
        terminal({ address: "t11", status: null, foreground: { name: "devin", cwd: "/x" } }),
      ],
      null,
      "/home/dev",
    );
    const rows = snapshot.panes.map((p) => [p.paneId, p.agent, p.status, p.foregroundCommand]);
    expect(rows).toEqual([
      ["t1", "claude", "blocked", "claude"],
      ["t2", "claude", "unknown", "claude"],
      ["t3", "shell", "unknown", "bash"],
      ["t4", "codex", "blocked", "bash"],
      ["t5", "omp", "unknown", "omp"],
      ["t6", "shell", "unknown", "zsh"],
      ["t7", "codex", "idle", "omp"],
      ["t8", "shell", "unknown", "omp"],
      ["t9", "omp", "unknown", "omp"],
      ["t10", "devin", "working", "devin"],
      ["t11", "devin", "unknown", "devin"],
    ]);
  });

  test("the start name is the pane's label, a printed title is its terminal title, a shell locator is dropped", () => {
    const snapshot = toSnapshot(
      [
        terminal({ address: "t1", name: "review", title: "✳ Reviewing the diff" }),
        terminal({ address: "t2", title: "dev@lodge:~/projects/x" }),
      ],
      null,
      "/home/dev",
    );
    expect(snapshot.panes[0]?.paneLabel).toBe("review");
    expect(snapshot.panes[0]?.terminalTitle).toBe("Reviewing the diff");
    expect(snapshot.panes[1]?.paneLabel).toBeUndefined();
    expect(snapshot.panes[1]?.terminalTitle).toBeUndefined();
  });

  test("nothing is focused: the core has no focus", () => {
    const snapshot = toSnapshot([terminal({ address: "t1", labels: inSpace("spA", "tbA1") })], LAYOUT, "/home/dev");
    expect(snapshot.panes.every((p) => !p.focused)).toBe(true);
    expect(snapshot.spaces.every((s) => !s.focused)).toBe(true);
    expect(snapshot.tabs.every((t) => !t.focused)).toBe(true);
  });

  test("an unlabelled child terminal joins its live ancestor's space and tab as unpaned", () => {
    const snapshot = toSnapshot(
      [
        terminal({ address: "t1", labels: inSpace("spA", "tbA2", "collie-workspace / fix login") }),
        terminal({ address: "t2", name: "audit-auth", parent: "t1" }),
        terminal({ address: "t3", name: "nested", parent: "t2" }),
      ],
      LAYOUT,
      "/home/dev",
    );
    expect(snapshot.spaces.map((s) => [s.spaceId, s.paneCount])).toEqual([["spA", 3]]);
    expect(snapshot.tabs.map((t) => [t.tabId, t.paneCount])).toEqual([["tbA2", 3]]);
    const t2 = snapshot.panes.find((p) => p.paneId === "t2");
    const t3 = snapshot.panes.find((p) => p.paneId === "t3");
    expect(t2).toMatchObject({ spaceId: "spA", tabId: "tbA2", muxParent: "t1", unpaned: true });
    expect(t3).toMatchObject({ spaceId: "spA", tabId: "tbA2", muxParent: "t2", unpaned: true });
  });

  test("an unlabelled child under an unlabelled parent in the implicit space is still unpaned", () => {
    const snapshot = toSnapshot(
      [
        terminal({ address: "t1", name: "root" }),
        terminal({ address: "t2", name: "worker", parent: "t1" }),
      ],
      null,
      "/home/dev",
    );
    const t1 = snapshot.panes.find((p) => p.paneId === "t1");
    const t2 = snapshot.panes.find((p) => p.paneId === "t2");
    expect(t1?.unpaned).toBeUndefined();
    expect(t2).toMatchObject({ spaceId: "herdr-core", tabId: "herdr-core.1", muxParent: "t1", unpaned: true });
  });

  test("a kept child with its own space and tab labels keeps its place and is not marked unpaned", () => {
    const snapshot = toSnapshot(
      [
        terminal({ address: "t1", labels: inSpace("spA", "tbA1") }),
        terminal({ address: "t2", labels: inSpace("spB", "tbB1"), parent: "t1" }),
      ],
      LAYOUT,
      "/home/dev",
    );
    const t2 = snapshot.panes.find((p) => p.paneId === "t2");
    expect(t2?.spaceId).toBe("spB");
    expect(t2?.tabId).toBe("tbB1");
    expect(t2?.muxParent).toBe("t1");
    expect(t2?.unpaned).toBeUndefined();
  });

  test("exited, remote, missing and cyclic parents are omitted so orphans stay top-level", () => {
    const snapshot = toSnapshot(
      [
        terminal({ address: "tDead", state: "finished", labels: inSpace("spA", "tbA1") }),
        terminal({ address: "tOrphanDead", parent: "tDead" }),
        terminal({ address: "tOrphanRemote", parent: "box/t1" }),
        terminal({ address: "tOrphanMissing", parent: "t99" }),
        terminal({ address: "tSelf", parent: "tSelf" }),
        terminal({ address: "tCycleA", parent: "tCycleB" }),
        terminal({ address: "tCycleB", parent: "tCycleA" }),
      ],
      LAYOUT,
      "/home/dev",
    );
    for (const p of snapshot.panes) {
      expect(p.muxParent).toBeUndefined();
      expect(p.unpaned).toBeUndefined();
      expect(p.spaceId).toBe(IMPLICIT_SPACE_ID);
    }
  });
});

describe("status and app words", () => {
  test.each<[string, AgentStatus]>([
    ["idle", "idle"],
    ["working", "working"],
    ["blocked", "blocked"],
    ["done", "done"],
    ["error", "blocked"],
    ["", "unknown"],
  ])("%s reads as %s", (word, collie) => {
    expect(agentStatus(word)).toBe(collie);
  });

  test.each([
    ["claude-code", "claude"],
    ["Claude-Code", "claude"],
    ["codex", "codex"],
    ["pi", "pi"],
    ["cursor-agent", "cursor"],
    ["devin", "devin"],
    ["Devin", "devin"],
    ["gemini-cli", null],
    ["", null],
  ])("app %s is agent %s", (app, agent) => {
    expect(agentForApp(app)).toBe(agent);
  });
});

describe("absoluteCwd", () => {
  const home = "/home/dev";
  test("an absolute path stays", () => {
    expect(absoluteCwd("/abs/dir", home)).toBe("/abs/dir");
  });
  test.if(sep === "\\")("a Windows drive path stays on Windows", () => {
    expect(absoluteCwd("C:\\x", "C:\\Users\\dev")).toBe("C:\\x");
    expect(absoluteCwd("C:/x", "C:\\Users\\dev")).toBe("C:/x");
  });
  test("~ and ~/x take the home folder", () => {
    expect(absoluteCwd("~", home)).toBe(home);
    expect(absoluteCwd("~/x", `${home}/`)).toBe("/home/dev/x");
  });
  test("relative, ~user, empty and an unknown home are unknown", () => {
    expect(absoluteCwd("rel/dir", home)).toBe("");
    expect(absoluteCwd("~bob/x", home)).toBe("");
    expect(absoluteCwd("", home)).toBe("");
    expect(absoluteCwd("~/x", "")).toBe("");
  });
});

describe("whether a space has a name of its own (M98)", () => {
  const namedBy = (terminals: Parameters<typeof toSnapshot>[0]) => Object.fromEntries(toSnapshot(terminals, LAYOUT, "/home/dev").panes.map((pane) => [pane.paneId, pane.spaceNamed]));

  test("only a space the layout document names is named", () => {
    expect(namedBy([terminal({ address: "t1", labels: inSpace("spB", "tbB1") })])).toEqual({ t1: true });
  });

  test("a space named after a `where` label or a folder is not named", () => {
    expect(
      namedBy([
        terminal({ address: "t1", labels: inSpace("spA", "tbA1", "collie-workspace / 1") }),
        terminal({ address: "t2", labels: inSpace("spA", "tbA1"), foreground: { name: "bash", cwd: "/home/dev/repo" } }),
      ]),
    ).toEqual({ t1: false, t2: false });
  });

  test("a space the document does not know is not named, and neither is the implicit one", () => {
    expect(namedBy([terminal({ address: "t1", labels: inSpace("spZ", "tbZ", "elsewhere / 1") }), terminal({ address: "t2", labels: {} })])).toEqual({ t1: false, t2: false });
  });
});
