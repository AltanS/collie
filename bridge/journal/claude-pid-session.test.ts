import { describe, expect, test } from "bun:test";
import { join } from "node:path";

import {
  CLAUDE_PANE_DISAGREE_RECHECK_MS,
  CLAUDE_PANE_RECHECK_MS,
  CLAUDE_PID_FILE_MAX_BYTES,
  ClaudePaneSessions,
  claudeConfigDirs,
  claudePaneSessions,
  foregroundLeader,
  parseProcGroup,
  pidFileSession,
  type ClaudePaneSessionSeams,
} from "./claude-pid-session.ts";

// A Herdr pane's Claude session, checked against the pane's own Claude process (the child `claude -p`
// case). Every read is a seam: no `/proc`, no Claude config folder, no socket.

const PARENT = "11111111-1111-4111-8111-111111111111";
const CHILD = "22222222-2222-4222-8222-222222222222";
const DIR = "/fake/claude-config";

/** A `/proc/<pid>/stat` line with its group (field 5) and start (field 22). The name holds `) (`. */
function statLine(pid: number, group: number, start: number): string {
  const after = ["S", "1", String(group), String(group), "34816", String(group), "0", "0", "0", "0", "0", "5", "3", "0", "0", "20", "0", "12", "0", String(start)];
  return `${String(pid)} (cla) (ude) ${after.join(" ")} 0 0`;
}

function pidFile(fields: Record<string, string | number>): string {
  return JSON.stringify({ cwd: "/fake/work", version: "2.1.332", kind: "interactive", startedAt: 1, ...fields });
}

interface World {
  pids: number[] | undefined;
  stats: Map<number, string>;
  files: Map<string, string>;
  clock: number;
  foregroundReads: number;
  fileReads: string[];
}

function world(): World {
  return {
    // The parent leads its group (4000); the child `claude -p` (4100) is in the same group.
    pids: [4000, 4050, 4100],
    stats: new Map([
      [4000, statLine(4000, 4000, 777)],
      [4050, statLine(4050, 4000, 790)],
      [4100, statLine(4100, 4000, 800)],
    ]),
    files: new Map([
      [`${DIR}:4000`, pidFile({ pid: 4000, sessionId: PARENT, procStart: "777" })],
      [`${DIR}:4100`, pidFile({ pid: 4100, sessionId: CHILD, procStart: "800" })],
    ]),
    clock: 1_000_000,
    foregroundReads: 0,
    fileReads: [],
  };
}

function seams(w: World): ClaudePaneSessionSeams {
  return {
    foregroundPids: async () => {
      w.foregroundReads += 1;
      return w.pids;
    },
    procStat: (pid) => w.stats.get(pid) ?? null,
    readPidFile: async (dir, pid) => {
      w.fileReads.push(`${dir}:${String(pid)}`);
      return w.files.get(`${dir}:${String(pid)}`) ?? null;
    },
    dirs: () => [DIR],
    now: () => w.clock,
  };
}

describe("which session a Claude pane shows", () => {
  test("Herdr names the child's session: the pane's own process names the parent's, and it wins", async () => {
    const w = world();
    expect(await new ClaudePaneSessions(seams(w)).sessionOf("p1", CHILD)).toBe(PARENT);
    // Only the leader's file is read, never the child's.
    expect(w.fileReads).toEqual([`${DIR}:4000`]);
  });

  test("both name the same session: Herdr's id stands", async () => {
    expect(await new ClaudePaneSessions(seams(world())).sessionOf("p1", PARENT)).toBeNull();
  });

  test("no pid file: Herdr's id stands", async () => {
    const w = world();
    w.files.clear();
    expect(await new ClaudePaneSessions(seams(w)).sessionOf("p1", CHILD)).toBeNull();
  });

  test.each([
    ["not JSON", "{not json"],
    ["a JSON list", "[]"],
    ["no sessionId", pidFile({ pid: 4000, procStart: "777" })],
    ["a sessionId that is no uuid", pidFile({ pid: 4000, sessionId: "../../etc", procStart: "777" })],
    ["another pid inside", pidFile({ pid: 4001, sessionId: PARENT, procStart: "777" })],
    ["the pid as text", pidFile({ pid: "4000", sessionId: PARENT, procStart: "777" })],
    ["no procStart (an older Claude)", pidFile({ pid: 4000, sessionId: PARENT })],
    ["oversize", pidFile({ pid: 4000, sessionId: PARENT, procStart: "777", pad: "x".repeat(CLAUDE_PID_FILE_MAX_BYTES) })],
  ])("a pid file with %s: Herdr's id stands", async (_label, text) => {
    const w = world();
    w.files.set(`${DIR}:4000`, text);
    expect(await new ClaudePaneSessions(seams(w)).sessionOf("p1", CHILD)).toBeNull();
  });

  test("a reused pid (the file's start is not the process's): Herdr's id stands", async () => {
    const w = world();
    w.stats.set(4000, statLine(4000, 4000, 9_999));
    expect(await new ClaudePaneSessions(seams(w)).sessionOf("p1", CHILD)).toBeNull();
  });

  test("a numeric procStart that matches is accepted", async () => {
    const w = world();
    w.files.set(`${DIR}:4000`, pidFile({ pid: 4000, sessionId: PARENT, procStart: 777 }));
    expect(await new ClaudePaneSessions(seams(w)).sessionOf("p1", CHILD)).toBe(PARENT);
  });

  test("no group leader in the foreground (a wrapper that does not exec, a failed read): Herdr's id stands", async () => {
    const w = world();
    w.stats.delete(4000);
    expect(await new ClaudePaneSessions(seams(w)).sessionOf("p1", CHILD)).toBeNull();
    const none = world();
    none.pids = undefined;
    expect(await new ClaudePaneSessions(seams(none)).sessionOf("p1", CHILD)).toBeNull();
  });

  test("the second config folder is tried when the first holds no file", async () => {
    const w = world();
    const s = { ...seams(w), dirs: () => ["/fake/other", DIR] };
    expect(await new ClaudePaneSessions(s).sessionOf("p1", CHILD)).toBe(PARENT);
    expect(w.fileReads).toEqual(["/fake/other:4000", `${DIR}:4000`]);
  });

  test("a reading that never answers keeps Herdr's id for that call", async () => {
    const s: ClaudePaneSessionSeams = { ...seams(world()), foregroundPids: () => new Promise(() => undefined) };
    expect(await new ClaudePaneSessions(s).sessionOf("p1", CHILD)).toBeNull();
  });
});

describe("how often a pane is read", () => {
  test("agreement: the foreground and the file are read again only after the interval", async () => {
    const w = world();
    const book = new ClaudePaneSessions(seams(w));
    await book.sessionOf("p1", PARENT);
    w.clock += CLAUDE_PANE_RECHECK_MS - 1;
    await book.sessionOf("p1", PARENT);
    expect(w.foregroundReads).toBe(1);
    expect(w.fileReads.length).toBe(1);
    w.clock += 1;
    await book.sessionOf("p1", PARENT);
    expect(w.foregroundReads).toBe(2);
    expect(w.fileReads.length).toBe(2);
  });

  test("a new id from Herdr is checked at once", async () => {
    const w = world();
    const book = new ClaudePaneSessions(seams(w));
    expect(await book.sessionOf("p1", PARENT)).toBeNull();
    expect(await book.sessionOf("p1", CHILD)).toBe(PARENT);
    expect(w.foregroundReads).toBe(2);
  });

  test("disagreement: the file alone is read again sooner, the foreground at the interval", async () => {
    const w = world();
    const book = new ClaudePaneSessions(seams(w));
    expect(await book.sessionOf("p1", CHILD)).toBe(PARENT);
    w.clock += CLAUDE_PANE_DISAGREE_RECHECK_MS - 1;
    expect(await book.sessionOf("p1", CHILD)).toBe(PARENT);
    expect(w.fileReads.length).toBe(1);
    w.clock += 1;
    // The parent ran /clear and its file caught up with Herdr: Herdr's id stands again.
    w.files.set(`${DIR}:4000`, pidFile({ pid: 4000, sessionId: CHILD, procStart: "777" }));
    expect(await book.sessionOf("p1", CHILD)).toBeNull();
    expect(w.fileReads.length).toBe(2);
    expect(w.foregroundReads).toBe(1);
  });

  test("a new agent process is seen at the interval, and its own file is read", async () => {
    const w = world();
    const book = new ClaudePaneSessions(seams(w));
    expect(await book.sessionOf("p1", CHILD)).toBe(PARENT);
    w.pids = [5000];
    w.stats.set(5000, statLine(5000, 5000, 900));
    w.files.set(`${DIR}:5000`, pidFile({ pid: 5000, sessionId: CHILD, procStart: "900" }));
    w.clock += CLAUDE_PANE_RECHECK_MS;
    expect(await book.sessionOf("p1", CHILD)).toBeNull();
    expect(w.fileReads.at(-1)).toBe(`${DIR}:5000`);
  });

  test("a pane the snapshot no longer lists is forgotten", async () => {
    const w = world();
    const book = new ClaudePaneSessions(seams(w));
    await book.sessionOf("p1", PARENT);
    book.retain(new Set(["p2"]));
    await book.sessionOf("p1", PARENT);
    expect(w.foregroundReads).toBe(2);
  });
});

describe("the parts", () => {
  test("the group is field 5, read after the last bracket of the name", () => {
    expect(parseProcGroup(statLine(42, 40, 1))).toBe(40);
    expect(parseProcGroup("no bracket here")).toBeNull();
  });

  test("the leader is the one foreground pid that leads its group", () => {
    const stats = new Map([
      [1, statLine(1, 1, 10)],
      [2, statLine(2, 1, 11)],
    ]);
    expect(foregroundLeader([2, 1], (pid) => stats.get(pid) ?? null)).toEqual({ pid: 1, start: 10 });
    expect(foregroundLeader([2], (pid) => stats.get(pid) ?? null)).toBeNull();
    expect(foregroundLeader([0, -1, 1.5, Number.MAX_SAFE_INTEGER], () => statLine(1, 1, 1))).toBeNull();
  });

  test("a pid file is matched on pid, start and a uuid", () => {
    const agent = { pid: 4000, start: 777 };
    expect(pidFileSession(pidFile({ pid: 4000, sessionId: PARENT.toUpperCase(), procStart: "777" }), agent)).toBe(PARENT);
    expect(pidFileSession(pidFile({ pid: 4000, sessionId: PARENT, procStart: "778" }), agent)).toBeNull();
  });

  test("the config folders: CLAUDE_CONFIG_DIR, else ~/.claude, then each projects root's parent", () => {
    // Built with the host's own path rules: on Windows `join` writes back slashes.
    const home = join("/home/u", ".claude");
    expect(claudeConfigDirs({}, "/home/u")).toEqual([home]);
    expect(claudeConfigDirs({ CLAUDE_CONFIG_DIR: "/srv/c" }, "/home/u")).toEqual([join("/srv/c", ".")]);
    const roots = `${join(home, "projects")}, ${join("/srv/w", "projects")},${join("/srv/odd")}`;
    expect(claudeConfigDirs({ COLLIE_TRANSCRIPT_ROOT: roots }, "/home/u")).toEqual([home, join("/srv/w")]);
  });

  test("a host with no /proc gets no checker", () => {
    expect(claudePaneSessions(async () => [], "darwin")).toBeUndefined();
    expect(claudePaneSessions(async () => [], "win32")).toBeUndefined();
  });
});
