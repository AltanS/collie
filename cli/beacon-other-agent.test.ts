import { describe, expect, test } from "bun:test";

import type { Environment } from "./context.ts";
import { agentProcessOf, type BeaconEmitDeps, cmdBeaconEmit, isOtherAgent, type ProcessInfo } from "./beacon.ts";
import { context, fakeFiles } from "./fakes.ts";
import { cmdBeaconHold, type HoldDeps } from "./hold.ts";
import { EXIT } from "./io.ts";

// Another agent that runs Claude Code's hooks (issue 969). The Devin CLI imports the hooks of
// `~/.claude/settings.json` by default, so Collie's own hook runs under it, and everything the hook
// writes says `harness: "claude"`. Such a run must write nothing, and no real Claude may lose a hook.

const PID = 4242;
const SESSION = "ff2dd3c2-e3d5-40db-9474-eea02e606c6c";
const TMUX: Environment = { TMUX_PANE: "%7", TMUX: "/tmp/tmux-1000/default,3311,0" };
const STAT = `${String(PID)} (x) S 4200 ${Array.from({ length: 17 }, (_v, i) => i).join(" ")} 987654 0 0`;

/** A fake process table, pid to {comm, ppid}; a pid not in it cannot be read. */
function table(rows: Record<number, ProcessInfo>): (pid: number) => ProcessInfo | null {
  return (pid) => rows[pid] ?? null;
}

describe("which process ran the hook", () => {
  test("the name comes with the pid, past the shells a hook runs through", () => {
    const read = table({ 100: { comm: "dash", ppid: 90 }, 90: { comm: "bash", ppid: 50 }, 50: { comm: "devin", ppid: 10 } });
    expect(agentProcessOf(100, read)).toEqual({ pid: 50, comm: "devin" });
    expect(agentProcessOf(50, read)).toEqual({ pid: 50, comm: "devin" });
  });

  test("a process that cannot be read has no name, and so has one past the last hop", () => {
    expect(agentProcessOf(100, () => null)).toEqual({ pid: 100, comm: null });
    expect(agentProcessOf(100, table({ 100: { comm: "sh", ppid: 50 } }))).toEqual({ pid: 50, comm: null });
    const deep = table({ 100: { comm: "sh", ppid: 90 }, 90: { comm: "sh", ppid: 80 }, 80: { comm: "sh", ppid: 70 }, 70: { comm: "devin", ppid: 10 } });
    expect(agentProcessOf(100, deep)).toEqual({ pid: 70, comm: null });
  });

  test("a real Claude that another agent started in a shell is Claude: no further ancestor counts", () => {
    for (const outer of ["devin", "agy", "omp"]) {
      const read = table({
        100: { comm: "sh", ppid: 50 },
        50: { comm: "claude", ppid: 40 },
        40: { comm: "bash", ppid: 30 },
        30: { comm: outer, ppid: 10 },
      });
      const agent = agentProcessOf(100, read);
      expect(agent).toEqual({ pid: 50, comm: "claude" });
      expect(isOtherAgent(agent.comm)).toBe(false);
    }
  });
});

describe("isOtherAgent", () => {
  test("an agent Collie knows by another name, by its pane name or its binary", () => {
    for (const comm of ["devin", "Devin", ".devin-wrapped", ".devin-wrapped_", "codex", "omp", "cursor-agent", "kiro-cli"]) {
      expect(`${comm} ${String(isOtherAgent(comm))}`).toBe(`${comm} true`);
    }
  });

  test("Claude, its wrappers, a runtime, a shell and an unknown name are not another agent", () => {
    for (const comm of ["claude", ".claude-wrapped", "claude-danger", "2.1.358", "node", "bun", "nix", "env", "sh", "bash", "timeout", "devin-notes", ""]) {
      expect(`${comm} ${String(isOtherAgent(comm))}`).toBe(`${comm} false`);
    }
    expect(isOtherAgent(null)).toBe(false);
    expect(isOtherAgent(undefined)).toBe(false);
  });
});

describe("the hooks under another agent", () => {
  function emitDeps(comm: string | null | undefined, event: string) {
    const files = fakeFiles({ [`/proc/${String(PID)}/stat`]: STAT });
    let reads = 0;
    const deps: BeaconEmitDeps = {
      ctx: context(TMUX),
      files,
      readStdin: () => {
        reads += 1;
        return Promise.resolve(JSON.stringify({ session_id: SESSION, cwd: "/work", hook_event_name: event, source: "startup" }));
      },
      agentPid: PID,
      now: () => 1_700_000_000_000,
      uid: 1000,
      pidProbe: { platform: "linux" },
    };
    return { deps: comm === undefined ? deps : { ...deps, agentComm: comm }, files, reads: () => reads };
  }
  const written = (files: ReturnType<typeof fakeFiles>): string[] => [...files.entries.keys()].filter((path) => !path.startsWith("/proc/"));

  test("beacon emit under devin reads nothing, writes nothing and exits 0, on every event", async () => {
    for (const event of ["SessionStart", "UserPromptSubmit", "PostToolUse", "Stop", "SessionEnd"]) {
      const run = emitDeps("devin", event);
      expect(await cmdBeaconEmit(run.deps)).toBe(EXIT.OK);
      expect(written(run.files)).toEqual([]);
      expect(run.reads()).toBe(0);
    }
  });

  test("beacon emit under Claude, a runtime or an unknown process writes the beacon as before", async () => {
    for (const comm of ["claude", ".claude-wrapped", "node", "2.1.358", null, undefined]) {
      const run = emitDeps(comm, "SessionStart");
      expect(await cmdBeaconEmit(run.deps)).toBe(EXIT.OK);
      expect(written(run.files).filter((path) => path.includes("/beacons/") && path.endsWith(".json"))).toHaveLength(1);
    }
  });

  test("beacon hold under devin holds nothing and tells no bridge; under claude it goes on", async () => {
    const hold = async (comm: string): Promise<string[]> => {
      const calls: string[] = [];
      const deps: HoldDeps = {
        ctx: context(TMUX),
        files: fakeFiles({}),
        readStdin: () => {
          calls.push("stdin");
          return Promise.resolve(JSON.stringify({ session_id: SESSION, hook_event_name: "PermissionRequest", tool_name: "Bash", tool_input: {} }));
        },
        agentPid: PID,
        agentComm: comm,
        pidProbe: { platform: "linux" },
        sockets: () => {
          calls.push("sockets");
          return [];
        },
        connect: () => Promise.resolve(null),
        print: () => {
          calls.push("print");
          return Promise.resolve();
        },
      };
      expect(await cmdBeaconHold(deps)).toBe(EXIT.OK);
      return calls;
    };
    expect(await hold("devin")).toEqual([]);
    expect(await hold("claude")).toEqual(["stdin", "sockets"]);
  });
});
