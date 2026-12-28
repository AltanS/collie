import { describe, expect, test } from "bun:test";
import type { WireTerminal } from "./client.ts";
import { parseTerminal } from "./client.ts";
import { toSnapshot } from "./layout.ts";

// The status record on a herdr-core pane (MuxPane.programStatus): the core's own OSC 7501 root record,
// cleaned, beside Collie's verdict. Neutral text only.

function terminal(over: Partial<WireTerminal>): WireTerminal {
  return {
    address: "t1",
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

function paneOf(t: WireTerminal) {
  const pane = toSnapshot([t], { spaces: [] }, "/home/dev").panes[0];
  if (pane === undefined) throw new Error("no pane");
  return pane;
}

describe("the herdr-core status record", () => {
  test("parseStatus reads msg, title and progress", () => {
    const read = parseTerminal({
      address: "t1",
      status: { state: "working", app: "claude-code", msg: "reading", title: "a task", progress: 42 },
    });
    expect(read.status).toEqual({ state: "working", app: "claude-code", kind: "", msg: "reading", title: "a task", progress: 42 });
    // What the core leaves out (an empty string, a null progress) is absent.
    const bare = parseTerminal({ address: "t1", status: { state: "idle", app: "pi", msg: "", progress: null } });
    expect(bare.status).toEqual({ state: "idle", app: "pi", kind: "" });
  });

  test("an error report fills the record with its reason and sets blockedBy", () => {
    const pane = paneOf(terminal({ status: { state: "error", app: "claude-code", kind: "", msg: "API Error: a lab reason" } }));
    expect(pane.status).toBe("blocked");
    expect(pane.blockedBy).toBe("error");
    expect(pane.programStatus).toEqual({ state: "error", app: "claude-code", msg: "API Error: a lab reason" });
  });

  test("a blocked report keeps its kind, and a working one its progress in steps of 10", () => {
    const blocked = paneOf(terminal({ status: { state: "blocked", app: "claude-code", kind: "question", msg: "a question" } }));
    expect(blocked.blockedBy).toBeUndefined();
    expect(blocked.programStatus).toEqual({ state: "blocked", kind: "question", app: "claude-code", msg: "a question" });
    const working = paneOf(terminal({ status: { state: "working", app: "codex", kind: "", progress: 42, title: "a‮task" } }));
    expect(working.programStatus).toEqual({ state: "working", app: "codex", progress: 40, title: "atask" });
  });

  test("a Devin report names the pane and keeps the program's own words", () => {
    const pane = paneOf(terminal({ status: { state: "done", app: "devin", kind: "", msg: "Devin finished" } }));
    expect(pane.agent).toBe("devin");
    expect(pane.status).toBe("done");
    expect(pane.programStatus).toEqual({ state: "done", app: "devin", msg: "Devin finished" });
  });

  test("a pane named from its process, a shell and a status the core cleared carry no record", () => {
    expect(paneOf(terminal({ status: null, foreground: { name: "claude", cwd: "/home/dev" } })).programStatus).toBeUndefined();
    expect(paneOf(terminal({ status: null })).programStatus).toBeUndefined();
    // A report of a program Collie does not know names a shell, which carries no record.
    expect(paneOf(terminal({ status: { state: "error", app: "some-other-tool", kind: "", msg: "x" } })).programStatus).toBeUndefined();
  });
});

// The Devin CLI (issue 969): a name with no reader and no profile (MUX_NAME_ONLY_AGENT_NAMES). The
// terminal is the one the issue shows, as `terminal.list` answered it.
describe("a Devin CLI terminal", () => {
  const WIRE = {
    address: "t2",
    name: "scratch",
    state: "live",
    status: { app: "devin", msg: "Devin finished", state: "done" },
    foreground: { argv: ["devin", "--permission-mode", "smart", "--model", "swe-2-1-high"], name: "devin", pid: 2527274 },
  };

  test("its report names it, with its state and its own words", () => {
    const pane = paneOf(parseTerminal(WIRE));
    expect(pane.agent).toBe("devin");
    expect(pane.status).toBe("done");
    expect(pane.programStatus).toEqual({ state: "done", app: "devin", msg: "Devin finished" });
    expect(pane.foregroundCommand).toBe("devin");
  });

  test.each([
    ["working", "working"],
    ["blocked", "blocked"],
    ["idle", "idle"],
    ["done", "done"],
  ] as const)("its %s state reads as %s", (state, status) => {
    const pane = paneOf(parseTerminal({ ...WIRE, status: { app: "devin", msg: "a word", state } }));
    expect([pane.agent, pane.status, pane.blockedBy]).toEqual(["devin", status, undefined]);
    expect(pane.programStatus).toEqual({ state, app: "devin", msg: "a word" });
  });

  test("an error report blocks it for a look, not an answer", () => {
    const pane = paneOf(parseTerminal({ ...WIRE, status: { app: "devin", msg: "out of credits", state: "error" } }));
    expect([pane.status, pane.blockedBy]).toEqual(["blocked", "error"]);
  });

  test("with no report the foreground process names it, with no status and no words", () => {
    for (const name of ["devin", "devin.exe"]) {
      const pane = paneOf(parseTerminal({ ...WIRE, status: null, foreground: { ...WIRE.foreground, name } }));
      expect([pane.agent, pane.status, pane.programStatus]).toEqual(["devin", "unknown", undefined]);
    }
  });
});
