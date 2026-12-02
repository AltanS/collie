import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

import {
  commonAncestor,
  cwdUnderRoot,
  isAbsoluteFolder,
  rootForPane,
  rootOfWorkspace,
  withinBound,
  workspaceRoot,
  type RootSnapshot,
  type WorkspaceRootInput,
} from "./changes-root.ts";
import { type ChangesScope, gitEnv } from "./changes.ts";
import { crewGate } from "./crew/peer-gate.ts";
import { hostFor, isInside } from "./host.ts";
import { paneChanges, workspaceChanges } from "./server.ts";
import type { AgentView, WorkspaceView } from "./types.ts";

const HOME = "/home/dev";

/** The scope a device WITHOUT the Files right reads under. */
const bounded = (home: string): ChangesScope => ({ home, privateFolders: [], wide: false });
/** The scope a device WITH the Files right (`device-read`) reads under. */
const wide = (home: string): ChangesScope => ({ home, privateFolders: [], wide: true });

// The rules as they stood before the Windows work, copied here so the rewrite is proven to answer a
// POSIX path the way the string version did, not only to pass the cases written after it.
const legacyNormalize = (path: string | undefined): string | null => {
  if (path === undefined) return null;
  const trimmed = path.trim();
  if (!trimmed.startsWith("/")) return null;
  const stripped = trimmed.replace(/\/+$/, "");
  return stripped === "" ? "/" : stripped;
};
const legacyCommonAncestor = (paths: readonly string[]): string | null => {
  if (paths.length === 0) return null;
  let parts = paths[0]!.split("/").filter(Boolean);
  for (const path of paths.slice(1)) {
    const other = path.split("/").filter(Boolean);
    let i = 0;
    while (i < parts.length && i < other.length && parts[i] === other[i]) i++;
    parts = parts.slice(0, i);
  }
  return `/${parts.join("/")}`;
};
const legacyWithinBound = (path: string, home: string): boolean => {
  if (path === "/") return false;
  const h = legacyNormalize(home);
  if (h === null || h === "/") return true;
  return path !== h && !h.startsWith(`${path}/`);
};
const legacyWorkspaceRoot = (input: Omit<WorkspaceRootInput, "host">): string | null => {
  const folder = legacyNormalize(input.folder);
  if (folder !== null && legacyWithinBound(folder, input.home)) return folder;
  const cwds = input.cwds.map(legacyNormalize).filter((c): c is string => c !== null);
  const common = legacyCommonAncestor(cwds);
  if (common !== null && legacyWithinBound(common, input.home)) return common;
  return null;
};

describe("the POSIX answers are the ones the string rules gave", () => {
  const folders = [
    "/", "/home", "/home/dev", "/home/dev/", "/home/dev/a", "/home/dev/a/b", "/home/devx", "/home/dev/ab",
    "/srv/app", "/srv/app/", "/tmp/x", "/opt", "/Home/Dev", "relative/dir", "", "   ", "./here",
  ];
  const homes = ["/home/dev", "/home/dev/", "/", "", "/root", "relative"];

  test("withinBound agrees on every folder against every home", () => {
    for (const home of homes) {
      for (const f of folders) {
        const path = legacyNormalize(f);
        if (path === null) continue;
        expect(withinBound(path, home, hostFor("linux"))).toBe(legacyWithinBound(path, home));
      }
    }
  });

  test("commonAncestor agrees on every pair and triple of folders", () => {
    const clean = folders.map(legacyNormalize).filter((f): f is string => f !== null);
    for (const a of clean) {
      for (const b of clean) {
        expect(commonAncestor([a, b], hostFor("linux"))).toBe(legacyCommonAncestor([a, b]));
        expect(commonAncestor([a, b, "/home/dev/a"], hostFor("linux"))).toBe(legacyCommonAncestor([a, b, "/home/dev/a"]));
      }
    }
    expect(commonAncestor([], hostFor("linux"))).toBeNull();
  });

  test("workspaceRoot agrees on every mux folder and pane set against every home", () => {
    const cwdSets = [[], ["/home/dev/a"], ["/home/dev/a", "/home/dev/b"], ["/srv/app", "/srv/other"], ["/home/dev/a/", "rel"]];
    for (const home of homes) {
      for (const folder of [undefined, ...folders]) {
        for (const cwds of cwdSets) {
          const input = { folder, cwds, home };
          expect(posixRoot(input)).toBe(legacyWorkspaceRoot(input));
        }
      }
    }
  });
});

// These rules mean POSIX paths, so they pin a POSIX host: the default is the machine's own flavour, which
// on Windows reads `/home/dev/...` as a drive-relative path.
const posixRoot = (input: Omit<WorkspaceRootInput, "host">): string | null =>
  workspaceRoot({ ...input, host: hostFor("linux") });

describe("workspaceRoot — which folder a workspace's Changes list reads", () => {
  test("the mux's own folder wins (herdr worktree checkout, tmux session_path)", () => {
    expect(
      posixRoot({
        folder: "/home/dev/projects/collie-workspace",
        cwds: ["/home/dev/projects/collie-workspace/experiments/session-stream"],
        home: HOME,
      }),
    ).toBe("/home/dev/projects/collie-workspace");
  });

  test("without one, the deepest common ancestor of the panes' cwds", () => {
    expect(
      posixRoot({
        cwds: [
          "/home/dev/projects/collie-workspace",
          "/home/dev/projects/collie-workspace/experiments/session-stream",
          "/home/dev/projects/collie-workspace/collie/web",
        ],
        home: HOME,
      }),
    ).toBe("/home/dev/projects/collie-workspace");
    // A shared name prefix is not a shared folder.
    expect(posixRoot({ cwds: ["/home/dev/projects/ab/x", "/home/dev/projects/abc/y"], home: HOME })).toBe(
      "/home/dev/projects",
    );
    // One pane: its own folder.
    expect(posixRoot({ cwds: ["/home/dev/projects/one/"], home: HOME })).toBe("/home/dev/projects/one");
  });

  test("blank and relative cwds are ignored", () => {
    expect(posixRoot({ cwds: ["", "  ", "relative/x", "/home/dev/p/a"], home: HOME })).toBe("/home/dev/p/a");
    expect(posixRoot({ cwds: ["", "  "], home: HOME })).toBeNull();
    expect(posixRoot({ folder: "", cwds: [], home: HOME })).toBeNull();
  });

  test("never `/`, never home itself, never above home", () => {
    expect(posixRoot({ cwds: ["/home/dev/a", "/srv/b"], home: HOME })).toBeNull();
    expect(posixRoot({ cwds: ["/home/dev/a", "/home/dev/b"], home: HOME })).toBeNull();
    expect(posixRoot({ cwds: ["/home/dev/a", "/home/other"], home: HOME })).toBeNull();
    expect(posixRoot({ cwds: ["/home/dev"], home: `${HOME}/` })).toBeNull();
  });

  test("a mux folder out of bounds (a tmux session started in ~) falls through to the panes", () => {
    expect(posixRoot({ folder: HOME, cwds: ["/home/dev/p/a", "/home/dev/p/b"], home: HOME })).toBe("/home/dev/p");
    expect(posixRoot({ folder: "/", cwds: [], home: HOME })).toBeNull();
  });

  test("a folder outside home is fine", () => {
    expect(posixRoot({ cwds: ["/srv/app/a", "/srv/app/b"], home: HOME })).toBe("/srv/app");
    expect(withinBound("/tmp/x", HOME, hostFor("linux"))).toBe(true);
  });

  test("commonAncestor", () => {
    expect(commonAncestor([], hostFor("linux"))).toBeNull();
    expect(commonAncestor(["/a/b/c", "/a/b"], hostFor("linux"))).toBe("/a/b");
    expect(commonAncestor(["/a", "/b"], hostFor("linux"))).toBe("/");
  });
});

describe("rootForPane — a workspace root as one pane sees it (#509)", () => {
  const linux = hostFor("linux");
  const win = hostFor("win32");

  test("a pane at or below the root keeps it; anywhere else discards it", () => {
    expect(rootForPane("/home/dev/ws", "/home/dev/ws", linux)).toBe("/home/dev/ws");
    expect(rootForPane("/home/dev/ws", "/home/dev/ws/one/deep/", linux)).toBe("/home/dev/ws");
    expect(rootForPane("/home/dev/ws", "/private/tmp/scratch", linux)).toBeNull();
    expect(rootForPane("/home/dev/ws", "/home/dev/other", linux)).toBeNull();
    // A shared name prefix is not inside, and a folder above the root is outside it too.
    expect(rootForPane("/home/dev/ws", "/home/dev/ws-two", linux)).toBeNull();
    expect(rootForPane("/home/dev/ws", "/home/dev", linux)).toBeNull();
  });

  test("an unknown cwd cannot discard a root; no root stays no root", () => {
    expect(rootForPane("/home/dev/ws", "", linux)).toBe("/home/dev/ws");
    expect(rootForPane("/home/dev/ws", "  ", linux)).toBe("/home/dev/ws");
    expect(rootForPane("/home/dev/ws", "relative/x", linux)).toBe("/home/dev/ws");
    expect(rootForPane(null, "/home/dev/ws/one", linux)).toBeNull();
  });

  test("on Windows paths: case and slash spellings are inside, another drive is not", () => {
    expect(rootForPane("C:\\Users\\pat\\ws", "c:/users/PAT/Ws/one", win)).toBe("C:\\Users\\pat\\ws");
    expect(rootForPane("C:\\Users\\pat\\ws", "D:\\scratch", win)).toBeNull();
    expect(rootForPane("C:\\Users\\pat\\ws", "", win)).toBe("C:\\Users\\pat\\ws");
  });
});

// ── The same rules on Windows paths, pinned with path.win32 so Linux CI runs them ───────────────

describe("the root rules on Windows paths (path.win32)", () => {
  const host = hostFor("win32");
  const WIN_HOME = "C:\\Users\\pat";

  test("a drive-letter or UNC path is absolute; a relative or blank one is not", () => {
    expect(isAbsoluteFolder("C:\\Users\\pat\\repo", host)).toBe(true);
    expect(isAbsoluteFolder("c:/Users/pat", host)).toBe(true);
    expect(isAbsoluteFolder("\\\\srv\\share\\x", host)).toBe(true);
    expect(isAbsoluteFolder("repo\\sub", host)).toBe(false);
    expect(isAbsoluteFolder("C:repo", host)).toBe(false);
    expect(isAbsoluteFolder("  ", host)).toBe(false);
  });

  test("isInside: the folder itself and below, never a sibling that shares a name prefix", () => {
    const inside = (folder: string, parent: string) => isInside(host, folder, parent);
    expect(inside("C:\\Users\\pat\\repo", "C:\\Users\\pat\\repo")).toBe(true);
    expect(inside("C:\\Users\\pat\\repo\\sub\\deep", "C:\\Users\\pat\\repo")).toBe(true);
    expect(inside("C:\\Users\\pat\\repo2", "C:\\Users\\pat\\repo")).toBe(false);
    expect(inside("C:\\Users\\pat", "C:\\Users\\pat\\repo")).toBe(false);
    // Case, slash direction and the `\\?\` prefix are spellings, not places.
    expect(inside("c:/users/PAT/Repo/sub", "C:\\Users\\pat\\repo")).toBe(true);
    expect(inside("\\\\?\\C:\\Users\\pat\\repo\\sub", "C:\\Users\\pat\\repo")).toBe(true);
    expect(inside("\\\\?\\UNC\\srv\\share\\a\\b", "\\\\srv\\share\\a")).toBe(true);
    // Another drive or another share is never inside, even with the same folder names.
    expect(inside("D:\\Users\\pat\\repo", "C:\\Users\\pat\\repo")).toBe(false);
    expect(inside("\\\\srv\\other\\a", "\\\\srv\\share\\a")).toBe(false);
  });

  test("a folder inside home, outside home, or on another drive is within the bound", () => {
    expect(withinBound("C:\\Users\\pat\\repo", WIN_HOME, host)).toBe(true);
    expect(withinBound("D:\\work\\repo", WIN_HOME, host)).toBe(true);
    expect(withinBound("C:\\srv\\app", WIN_HOME, host)).toBe(true);
    expect(withinBound("\\\\srv\\share\\repo", WIN_HOME, host)).toBe(true);
  });

  test("a drive root, home itself and every folder above home are not, whatever the case", () => {
    expect(withinBound("C:\\", WIN_HOME, host)).toBe(false);
    expect(withinBound("D:\\", WIN_HOME, host)).toBe(false);
    expect(withinBound("\\\\srv\\share\\", WIN_HOME, host)).toBe(false);
    expect(withinBound("C:\\Users", WIN_HOME, host)).toBe(false);
    expect(withinBound("C:\\Users\\pat", WIN_HOME, host)).toBe(false);
    expect(withinBound("c:\\users\\PAT", WIN_HOME, host)).toBe(false);
    expect(withinBound("C:\\Users\\pat", "c:/users/pat/", host)).toBe(false);
    expect(withinBound("\\\\?\\C:\\Users\\pat", WIN_HOME, host)).toBe(false);
    // A home that is a drive root bounds nothing.
    expect(withinBound("D:\\work", "C:\\", host)).toBe(true);
  });

  test("commonAncestor keeps the first spelling, folds case, and finds nothing across drives", () => {
    expect(commonAncestor(["C:\\Users\\pat\\repo", "C:\\Users\\pat\\repo\\sub"], host)).toBe("C:\\Users\\pat\\repo");
    // A shared name prefix is not a shared folder.
    expect(commonAncestor(["C:\\Users\\pat\\repo", "C:\\Users\\pat\\repo2"], host)).toBe("C:\\Users\\pat");
    expect(commonAncestor(["C:\\Users\\pat\\Repo", "c:/users/pat/repo/sub"], host)).toBe("C:\\Users\\pat\\Repo");
    expect(commonAncestor(["C:\\a", "C:\\b"], host)).toBe("C:\\");
    expect(commonAncestor(["C:\\Users\\pat\\repo", "D:\\Users\\pat\\repo"], host)).toBeNull();
    expect(commonAncestor(["C:\\Users\\pat\\repo", "\\\\srv\\share\\repo"], host)).toBeNull();
    expect(commonAncestor([], host)).toBeNull();
  });

  test("workspaceRoot: the mux folder, else the panes' common folder, bounded by home", () => {
    const root = (input: { folder?: string; cwds: string[] }) => workspaceRoot({ ...input, home: WIN_HOME, host });
    expect(root({ folder: "C:\\Users\\pat\\ws\\", cwds: ["C:\\Users\\pat\\ws\\one"] })).toBe("C:\\Users\\pat\\ws");
    expect(root({ cwds: ["C:\\Users\\pat\\ws\\one", "C:\\Users\\pat\\ws\\two\\src"] })).toBe("C:\\Users\\pat\\ws");
    expect(root({ cwds: ["", "relative\\x", "D:\\work\\a"] })).toBe("D:\\work\\a");
    // Out of bounds: home itself (any case), a drive root, panes that only share the drive.
    expect(root({ folder: "c:\\users\\pat", cwds: ["C:\\Users\\pat\\p\\a", "C:\\Users\\pat\\p\\b"] })).toBe(
      "C:\\Users\\pat\\p",
    );
    expect(root({ cwds: ["C:\\Users\\pat\\a", "C:\\Users\\pat\\b"] })).toBeNull();
    expect(root({ cwds: ["C:\\Users\\pat\\a", "C:\\other"] })).toBeNull();
    expect(root({ cwds: ["C:\\work\\a", "D:\\work\\a"] })).toBeNull();
    expect(root({ folder: "C:\\", cwds: [] })).toBeNull();
  });

  test("workspaceRoot returns one spelling of a folder, the host's own, whichever the input used", () => {
    const root = (input: { folder?: string; cwds: string[] }) => workspaceRoot({ ...input, home: WIN_HOME, host });
    expect(root({ folder: "C:/Users/pat/ws" , cwds: [] })).toBe("C:\\Users\\pat\\ws");
    expect(root({ folder: "C:\\Users\\pat\\ws", cwds: [] })).toBe("C:\\Users\\pat\\ws");
    expect(root({ folder: "\\\\?\\C:\\Users\\pat\\ws", cwds: [] })).toBe("C:\\Users\\pat\\ws");
    expect(root({ folder: "//srv/share/ws/", cwds: [] })).toBe("\\\\srv\\share\\ws");
    // The pane folders, mixed spellings of one place, meet at one native folder.
    expect(root({ cwds: ["C:/Users/pat/ws/one", "C:\\Users\\pat\\ws\\two"] })).toBe("C:\\Users\\pat\\ws");
    expect(root({ cwds: ["D:/work/a"] })).toBe("D:\\work\\a");
  });

  test("path.posix pinned on any host keeps the POSIX answers", () => {
    const pinned = { host: hostFor("linux") };
    expect(workspaceRoot({ cwds: ["/srv/app/a", "/srv/app/b"], home: HOME, ...pinned })).toBe("/srv/app");
    expect(workspaceRoot({ cwds: ["C:\\x"], home: HOME, ...pinned })).toBeNull();
    expect(isInside(pinned.host, "/a/B", "/a/b")).toBe(false);
  });
});

// ── The two routes, over a fake snapshot and real git ───────────────────────────────────────────

function pane(paneId: string, workspaceId: string, cwd: string): AgentView {
  // SAFETY: the Changes routes read `paneId`, `workspaceId` and `cwd` off a view and nothing else.
  return { paneId, workspaceId, cwd } as AgentView;
}

function space(workspaceId: string, label: string, folder?: string): WorkspaceView {
  const view: WorkspaceView = {
    workspaceId,
    number: 1,
    label,
    focused: false,
    activeTabId: "",
    tabCount: 1,
    paneCount: 1,
  };
  if (folder !== undefined) view.folder = folder;
  return view;
}

function git(cwd: string, ...args: string[]) {
  const run = Bun.spawnSync(
    ["git", "-c", "user.name=t", "-c", "user.email=t@t", "-c", "init.defaultBranch=main", ...args],
    { cwd, env: gitEnv(process.env), stdout: "pipe", stderr: "pipe" },
  );
  if (run.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${run.stderr.toString()}`);
}

describe("GET /api/pane/:id/changes and /api/workspace/:id/changes", () => {
  let home: string;
  let ws: string;
  let scratch: string;
  let elsewhere: string;
  let snap: RootSnapshot;
  const engine = { current: () => snap };
  const req = new Request("http://x/");
  const at = (q = "") => new URL(`http://x/api/x/changes${q}`);

  beforeAll(() => {
    home = mkdtempSync(join(tmpdir(), "collie-changes-root-"));
    // A workspace folder holding two repos; one pane sits deep in a subfolder of the first.
    ws = join(home, "projects", "ws");
    for (const name of ["one", "two"]) {
      const dir = join(ws, name);
      mkdirSync(join(dir, "deep", "er"), { recursive: true });
      git(dir, "init", "-q");
      writeFileSync(join(dir, "a.txt"), "a\n");
      git(dir, "add", "-A");
      git(dir, "commit", "-q", "-m", "init");
      writeFileSync(join(dir, "a.txt"), `${name} change\n`);
    }
    // #509: a pane in the same workspace can sit OUTSIDE that folder — in a plain scratch folder
    // with no repo, or in a different repo altogether.
    scratch = join(home, "scratch");
    mkdirSync(scratch, { recursive: true });
    writeFileSync(join(scratch, "notes.txt"), "no repo here\n");
    elsewhere = join(home, "elsewhere");
    mkdirSync(elsewhere, { recursive: true });
    git(elsewhere, "init", "-q");
    writeFileSync(join(elsewhere, "a.txt"), "a\n");
    git(elsewhere, "add", "-A");
    git(elsewhere, "commit", "-q", "-m", "init");
    writeFileSync(join(elsewhere, "a.txt"), "elsewhere change\n");
    snap = {
      agents: [pane("w1:p1", "w1", join(ws, "one", "deep", "er"))],
      shellPanes: [pane("w1:p2", "w1", join(ws, "two")), pane("w2:p1", "w2", home)],
      workspaces: [space("w1", "ws"), space("w2", "home")],
    };
  });
  afterAll(() => rmSync(home, { recursive: true, force: true }));

  test("a pane in a subfolder shows the whole workspace, and every pane the same list", async () => {
    const a = await (await paneChanges(engine, "w1:p1", at(), req, bounded(home))).json();
    const b = await (await paneChanges(engine, "w1:p2", at(), req, bounded(home))).json();
    expect(a).toMatchObject({ paneId: "w1:p1", workspaceId: "w1", workspaceLabel: "ws", available: true });
    expect(a.repos.map((r: { relPath: string }) => r.relPath).toSorted()).toEqual(["one", "two"]);
    // The list is the same; only the mark of the asking pane's own repo differs.
    expect(a.paneRepo).toBe("one");
    expect(b.paneRepo).toBe("two");
    expect({ ...b, paneId: "w1:p1", paneRepo: "one" }).toEqual(a);
  });

  test("the workspace route answers the same list, and its diff form", async () => {
    const byPane = await (await paneChanges(engine, "w1:p1", at(), req, bounded(home))).json();
    const byWs = await (await workspaceChanges(engine, "w1", at(), req, bounded(home))).json();
    const { paneId: _paneId, paneRepo: _paneRepo, ...rest } = byPane;
    expect(byWs).toEqual(rest);
    const diff = await (await workspaceChanges(engine, "w1", at("?repo=two&path=a.txt"), req, bounded(home))).json();
    expect(diff).toMatchObject({ workspaceId: "w1", workspaceLabel: "ws", available: true, repo: "two" });
    expect(diff.diff).toContain("+two change");
  });

  test("both routes answer the commit view with ?view=commit", async () => {
    const byWs = await (await workspaceChanges(engine, "w1", at("?view=commit&repo=two"), req, bounded(home))).json();
    expect(byWs).toMatchObject({ workspaceId: "w1", workspaceLabel: "ws", available: true, repo: "two" });
    expect(byWs.commit.subject).toBe("init");
    expect(byWs.files.map((f: { path: string }) => f.path)).toEqual(["a.txt"]);
    const byPane = await (await paneChanges(engine, "w1:p1", at("?view=commit&repo=two&path=a.txt"), req, bounded(home))).json();
    expect(byPane).toMatchObject({ paneId: "w1:p1", available: true, repo: "two", path: "a.txt", hash: byWs.commit.hash });
    const unlisted = await (await paneChanges(engine, "w1:p1", at("?view=commit&repo=two&path=b.txt"), req, bounded(home))).json();
    expect(unlisted).toMatchObject({ available: false, reason: "unknown-path" });
  });

  test("the mux folder is preferred over the panes' common folder", async () => {
    const saved = snap;
    snap = { ...snap, workspaces: [space("w1", "ws", join(ws, "two")), space("w2", "home")] };
    const res = await (await workspaceChanges(engine, "w1", at(), req, bounded(home))).json();
    snap = saved;
    expect(res.repos.map((r: { relPath: string }) => r.relPath)).toEqual(["."]);
    expect(basename(res.root)).toBe("two");
  });

  test("a pane outside the workspace folder shows its own folder, never the workspace repo (#509)", async () => {
    // The same workspace folder under a linked name: a different spelling, not a different place.
    const wsLink = join(home, "ws-link");
    symlinkSync(ws, wsLink, "dir");
    const saved = snap;
    snap = {
      agents: [
        pane("w1:p1", "w1", join(ws, "one")),
        pane("w1:p3", "w1", scratch),
        pane("w1:p4", "w1", elsewhere),
        pane("w1:p5", "w1", join(wsLink, "one")),
        pane("w1:p6", "w1", home),
      ],
      shellPanes: [],
      workspaces: [space("w1", "ws", ws), space("w2", "home")],
    };
    const inside = await (await paneChanges(engine, "w1:p1", at(), req, bounded(home))).json();
    const outside = await (await paneChanges(engine, "w1:p3", at(), req, bounded(home))).json();
    const outsideDiff = await (await paneChanges(engine, "w1:p3", at("?repo=one&path=a.txt"), req, bounded(home))).json();
    const other = await (await paneChanges(engine, "w1:p4", at(), req, bounded(home))).json();
    const linked = await (await paneChanges(engine, "w1:p5", at(), req, bounded(home))).json();
    const parked = await (await paneChanges(engine, "w1:p6", at(), req, bounded(home))).json();
    const byWs = await (await workspaceChanges(engine, "w1", at(), req, bounded(home))).json();
    snap = saved;
    // A pane inside the workspace folder keeps the workspace picture (ADR 0065).
    expect(inside.repos.map((r: { relPath: string }) => r.relPath).toSorted()).toEqual(["one", "two"]);
    // The scratch pane's own folder holds no repo: an empty list under its own root, not the
    // workspace's repos, and no diff out of them either.
    expect(outside).toMatchObject({ paneId: "w1:p3", workspaceId: "w1", available: true, repos: [] });
    expect(basename(outside.root)).toBe("scratch");
    expect(outside.paneRepo).toBeUndefined();
    expect(outsideDiff.available).toBe(false);
    // A pane in a different repo shows THAT repo.
    expect(other.repos.map((r: { relPath: string }) => r.relPath)).toEqual(["."]);
    expect(basename(other.root)).toBe("elsewhere");
    expect(other.paneRepo).toBe(".");
    // A pane inside the workspace folder under a linked spelling keeps the workspace picture.
    expect(linked.repos.map((r: { relPath: string }) => r.relPath).toSorted()).toEqual(["one", "two"]);
    // A pane parked in home itself is outside the root and too wide to scan: it says so.
    expect(parked).toMatchObject({ paneId: "w1:p6", available: false, reason: "no-folder" });
    // The workspace route is untouched: asked by workspace, it still reads the workspace folder.
    expect(byWs.repos.map((r: { relPath: string }) => r.relPath).toSorted()).toEqual(["one", "two"]);
  });

  test("at home: the pane route falls back to the pane's folder, the workspace route says no-folder", async () => {
    const byWs = await (await workspaceChanges(engine, "w2", at(), req, wide(home))).json();
    expect(byWs).toEqual({ workspaceId: "w2", workspaceLabel: "home", available: false, reason: "no-folder" });
    expect(rootOfWorkspace(snap, "w2", home)?.root).toBeNull();
    // For a device with the Files right (ADR 0150).
    const byPane = await (await paneChanges(engine, "w2:p1", at(), req, wide(home))).json();
    expect(byPane).toMatchObject({ paneId: "w2:p1", workspaceId: "w2", available: true });
  });

  test("at home: a device without the Files right gets no-folder, on every form of the pane route", async () => {
    const noFolder = { paneId: "w2:p1", workspaceId: "w2", workspaceLabel: "home", available: false, reason: "no-folder" };
    for (const q of ["", "?repo=.&path=a.txt", "?view=commit&repo=.", "?view=commit&repo=.&path=a.txt"]) {
      const res = await (await paneChanges(engine, "w2:p1", at(q), req, bounded(home))).json();
      expect({ q, res }).toEqual({ q, res: noFolder });
    }
  });

  test("a workspace folder that is a link to home is no-folder, with or without the Files right", async () => {
    const link = join(home, "projects", "home-link");
    symlinkSync(home, link, "dir");
    const saved = snap;
    snap = { agents: [pane("w3:p1", "w3", link)], shellPanes: [], workspaces: [space("w3", "linked", link)] };
    const byWs = await (await workspaceChanges(engine, "w3", at(), req, bounded(home))).json();
    const byPane = await (await paneChanges(engine, "w3:p1", at(), req, bounded(home))).json();
    const withRight = await (await workspaceChanges(engine, "w3", at(), req, wide(home))).json();
    snap = saved;
    expect(byWs).toEqual({ workspaceId: "w3", workspaceLabel: "linked", available: false, reason: "no-folder" });
    expect(byPane).toMatchObject({ paneId: "w3:p1", available: false, reason: "no-folder" });
    expect(withRight).toEqual({ workspaceId: "w3", workspaceLabel: "linked", available: false, reason: "no-folder" });
  });

  test("on a crew member, the member's own device policy decides, as for the Files route", async () => {
    // The member's caller gate is `crewGate`, over the device the lead forwarded (`X-Crew-Device`).
    const member = { deviceHeader: "x-device-id", deviceAllowlist: ["phone"] };
    const scopeFor = (device: string | null): ChangesScope => ({ home, privateFolders: [], wide: crewGate("device-read", member, device).ok });
    const tablet = await (await paneChanges(engine, "w2:p1", at(), req, scopeFor("tablet"))).json();
    const unnamed = await (await paneChanges(engine, "w2:p1", at(), req, scopeFor(null))).json();
    const phone = await (await paneChanges(engine, "w2:p1", at(), req, scopeFor("phone"))).json();
    expect(tablet).toMatchObject({ available: false, reason: "no-folder" });
    expect(unnamed).toMatchObject({ available: false, reason: "no-folder" });
    expect(phone).toMatchObject({ available: true });
    // A member with no device gate of its own lets every device read, as Files does there.
    const open = await (await paneChanges(engine, "w2:p1", at(), req, { home, privateFolders: [], wide: crewGate("device-read", { deviceHeader: "", deviceAllowlist: [] }, null).ok })).json();
    expect(open).toMatchObject({ available: true });
  });

  test("an unknown id is an ordinary answer", async () => {
    expect(await (await paneChanges(engine, "nope", at(), req, bounded(home))).json()).toEqual({
      paneId: "nope",
      available: false,
      reason: "no-pane",
    });
    expect(await (await workspaceChanges(engine, "nope", at("?repo=.&path=a"), req, bounded(home))).json()).toEqual({
      workspaceId: "nope",
      available: false,
      reason: "no-workspace",
    });
  });
});

// A diff is file content, and file content is where a key sits. The mask the mirror wears
// (bridge/redact.ts) runs on every diff the Changes routes serve, gated by `cfg.redact` as the mirror
// is. Placeholder secrets only.
describe("Changes diffs are masked like the mirror", () => {
  let home: string;
  let repo: string;
  let snap: RootSnapshot;
  const engine = { current: () => snap };
  const req = new Request("http://x/");
  const at = (q = "") => new URL(`http://x/api/x/changes${q}`);
  const OLD = "password=placeholder1234";
  const NEW = "api_key: placeholder5678";

  beforeAll(() => {
    home = mkdtempSync(join(tmpdir(), "collie-changes-mask-"));
    repo = join(home, "projects", "app");
    mkdirSync(repo, { recursive: true });
    git(repo, "init", "-q");
    writeFileSync(join(repo, "settings.env"), `${OLD}\n`);
    git(repo, "add", "-A");
    git(repo, "commit", "-q", "-m", "init");
    writeFileSync(join(repo, "settings.env"), `${NEW}\n`);
    snap = {
      agents: [pane("w1:p1", "w1", repo)],
      shellPanes: [],
      workspaces: [space("w1", "app", repo)],
    };
  });
  afterAll(() => rmSync(home, { recursive: true, force: true }));

  test("a working-tree diff hides both values, keeps the names, and keeps every line", async () => {
    const masked = await (await workspaceChanges(engine, "w1", at("?repo=.&path=settings.env"), req, bounded(home), true)).json();
    expect(masked.available).toBe(true);
    expect(masked.diff).not.toContain("placeholder1234");
    expect(masked.diff).not.toContain("placeholder5678");
    expect(masked.diff).toContain("-password=•");
    expect(masked.diff).toContain("+api_key: •");
    const plain = await (await workspaceChanges(engine, "w1", at("?repo=.&path=settings.env"), req, bounded(home), false)).json();
    expect(plain.diff).toContain(OLD);
    expect(plain.diff).toContain(NEW);
    // Same lines, same widths: the mask is a character-for-character replacement.
    expect(masked.diff.split("\n").map((l: string) => l.length)).toEqual(plain.diff.split("\n").map((l: string) => l.length));
  });

  test("the pane route and the commit view are masked the same way", async () => {
    const byPane = await (await paneChanges(engine, "w1:p1", at("?repo=.&path=settings.env"), req, bounded(home), true)).json();
    expect(byPane.diff).not.toContain("placeholder5678");
    const commit = await (await paneChanges(engine, "w1:p1", at("?view=commit&repo=.&path=settings.env"), req, bounded(home), true)).json();
    expect(commit.available).toBe(true);
    expect(commit.diff).toContain("+password=•");
    expect(commit.diff).not.toContain("placeholder1234");
    const plain = await (await paneChanges(engine, "w1:p1", at("?view=commit&repo=.&path=settings.env"), req, bounded(home), false)).json();
    expect(plain.diff).toContain(OLD);
  });

  test("the mask is on when a caller names no setting", async () => {
    const byDefault = await (await workspaceChanges(engine, "w1", at("?repo=.&path=settings.env"), req, bounded(home))).json();
    expect(byDefault.diff).not.toContain("placeholder5678");
  });
});

// ADR 0203: the pane's folder under its Files root, the listing's `cwdDir`.
describe("cwdUnderRoot", () => {
  const linux = hostFor("linux");
  const win = hostFor("win32");

  test("a folder under the root is its path, the root itself is empty, a folder outside is null", () => {
    expect(cwdUnderRoot("/srv/app", "/srv/app/web/src", linux)).toBe("web/src");
    expect(cwdUnderRoot("/srv/app/", "/srv/app", linux)).toBe("");
    expect(cwdUnderRoot("/srv/app", "/srv/apple", linux)).toBeNull();
    expect(cwdUnderRoot("/srv/app", "/tmp", linux)).toBeNull();
  });

  test("a relative or blank cwd, and a path through .git, give no folder", () => {
    expect(cwdUnderRoot("/srv/app", "web", linux)).toBeNull();
    expect(cwdUnderRoot("/srv/app", " ", linux)).toBeNull();
    expect(cwdUnderRoot("/srv/app", "/srv/app/.git/hooks", linux)).toBeNull();
    expect(cwdUnderRoot("/srv/app", "/srv/app/.GIT", linux)).toBeNull();
  });

  test("on Windows the names fold and the path uses forward slashes", () => {
    expect(cwdUnderRoot("C:\\Users\\Pat\\app", "c:\\users\\pat\\app\\Web\\Src", win)).toBe("Web/Src");
    expect(cwdUnderRoot("C:\\Users\\Pat\\app", "D:\\app", win)).toBeNull();
  });
});
