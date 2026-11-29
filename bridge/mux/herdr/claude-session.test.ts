import { describe, expect, test } from "bun:test";

import { ClaudePaneSessions, type ClaudePaneSessionSeams } from "../../journal/claude-pid-session.ts";
import { HerdrMux } from "./adapter.ts";
import type { WireSnapshot } from "./client.ts";
import { FakeHerdr } from "./fixture.ts";

// The Herdr adapter hands a Claude pane the session its own process names (journal/claude-pid-session.ts),
// and leaves every other pane exactly as Herdr reported it.

const PARENT = "11111111-1111-4111-8111-111111111111";
const CHILD = "22222222-2222-4222-8222-222222222222";

function statLine(pid: number, start: number): string {
  const after = ["S", "1", String(pid), String(pid), "0", String(pid), "0", "0", "0", "0", "0", "0", "0", "0", "0", "20", "0", "1", "0", String(start)];
  return `${String(pid)} (claude) ${after.join(" ")}`;
}

/** The fixture's world, with the agent pane's Herdr id set to CHILD and a codex pane beside it. */
class SwappedHerdr extends FakeHerdr {
  override async sessionSnapshot(): Promise<WireSnapshot> {
    const snapshot = await super.sessionSnapshot();
    return {
      ...snapshot,
      panes: snapshot.panes.map((pane, index) => {
        if (pane.agent === "claude") return Object.assign({}, pane, { agent_session: { source: "claude", agent: "claude", kind: "id", value: CHILD } });
        if (index === snapshot.panes.length - 1) return Object.assign({}, pane, { agent: "codex", agent_session: { source: "codex", agent: "codex", kind: "id", value: CHILD } });
        return pane;
      }),
    };
  }
}

function book(asked: string[]): ClaudePaneSessions {
  const seams: ClaudePaneSessionSeams = {
    foregroundPids: async (paneId) => {
      asked.push(paneId);
      return [4000];
    },
    procStat: (pid) => (pid === 4000 ? statLine(4000, 777) : null),
    readPidFile: async (_dir, pid) => (pid === 4000 ? JSON.stringify({ pid: 4000, sessionId: PARENT, procStart: "777" }) : null),
    dirs: () => ["/fake/claude-config"],
    now: () => 0,
  };
  return new ClaudePaneSessions(seams);
}

describe("a Herdr pane's Claude session", () => {
  test("Herdr's id from a child `claude -p` gives way to the one the pane's own process names", async () => {
    const asked: string[] = [];
    const { panes } = await new HerdrMux(new SwappedHerdr(), () => [], Date.now, book(asked)).snapshot();
    const claude = panes.find((pane) => pane.agent === "claude");
    expect(claude?.agentSession).toEqual({ kind: "id", value: PARENT });
    // Only the Claude pane is asked about; a codex pane and the shells never are, and keep Herdr's word.
    expect(asked).toEqual([claude?.paneId ?? "missing"]);
    expect(panes.find((pane) => pane.agent === "codex")?.agentSession).toEqual({ kind: "id", value: CHILD });
  });

  test("with no checker (every host but Linux, every older fake) Herdr's id stands", async () => {
    const { panes } = await new HerdrMux(new SwappedHerdr(), () => []).snapshot();
    expect(panes.find((pane) => pane.agent === "claude")?.agentSession).toEqual({ kind: "id", value: CHILD });
  });
});
