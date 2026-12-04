import { describe, expect, it } from "vitest";

import {
  bucketOf,
  countAlerting,
  countBlocked,
  flipDir,
  hasReady,
  isBlockedOnYou,
  isErrorBlocked,
  isQuestion,
  isUnseen,
  shownStatus,
  triage,
  TRIAGE_STATUS,
  worstTriage,
  type TriageKey,
} from "./triage";
import type { AgentStatus, AgentView } from "./types";

function agent(
  paneId: string,
  status: AgentStatus,
  ts: { active?: number; seen?: number } = {},
): AgentView {
  return {
    paneId,
    workspaceId: "w0",
    workspaceLabel: "proj",
    workspaceNumber: 1,
    tabId: "w0:t1",
    agent: "claude",
    status,
    cwd: "/home/k/proj",
    focused: false,
    // Both optional: an absent key and an explicit `undefined` read the same to every consumer.
    lastActiveAt: ts.active,
    lastSeenAt: ts.seen,
  };
}

/** The section an agent landed in, by pane id. */
function sectionOf(sections: ReturnType<typeof triage>, paneId: string): TriageKey | undefined {
  return sections.find((s) => s.agents.some((a) => a.paneId === paneId))?.key;
}

const ids = (sections: ReturnType<typeof triage>, key: TriageKey) =>
  sections.find((s) => s.key === key)!.agents.map((a) => a.paneId);

describe("shownStatus", () => {
  it("keeps the done disc for a finished pane nobody opened yet", () => {
    expect(shownStatus(agent("p", "done", { active: 200, seen: 100 }))).toBe("done");
  });

  it("rests a done pane as idle once you have seen it", () => {
    expect(shownStatus(agent("p", "done", { active: 100, seen: 200 }))).toBe("idle");
  });

  it("passes idle, working and blocked through, seen or not", () => {
    expect(shownStatus(agent("p", "idle", { active: 100, seen: 200 }))).toBe("idle");
    expect(shownStatus(agent("p", "working", { active: 100, seen: 200 }))).toBe("working");
    expect(shownStatus(agent("p", "blocked", { active: 200, seen: 100 }))).toBe("blocked");
  });

  it("leaves a shell pane as it is", () => {
    expect(shownStatus({ ...agent("p", "done", { active: 100, seen: 200 }), kind: "shell" })).toBe("done");
  });
});

describe("a pane that stopped on an error (blockedBy, PR 787)", () => {
  const errored = (ts: { active?: number; seen?: number }): AgentView => ({ ...agent("e", "blocked", ts), blockedBy: "error" });

  it("needs you until you have seen it: the mark, the needs bucket and the count", () => {
    const fresh = errored({ active: 200, seen: 100 });
    expect(shownStatus(fresh)).toBe("blocked");
    expect(sectionOf(triage([fresh]), "e")).toBe("needs");
    expect(countBlocked([fresh])).toBe(1);
    expect(countAlerting([fresh], { blocked: true, done: false })).toBe(1);
    expect(worstTriage([fresh])).toBe("needs");
  });

  it("rests as idle once seen, as a finished pane does, and leaves every needs-you count", () => {
    const seen = errored({ active: 100, seen: 200 });
    expect(shownStatus(seen)).toBe("idle");
    expect(sectionOf(triage([seen]), "e")).toBe("recent");
    expect(countBlocked([seen])).toBe(0);
    expect(countAlerting([seen], { blocked: true, done: true })).toBe(0);
    expect(worstTriage([seen])).toBe("recent");
  });

  it("is no question; a plain blocked pane, also from an older machine, is one and never steps down", () => {
    const fresh = errored({ active: 200, seen: 100 });
    expect(isErrorBlocked(fresh)).toBe(true);
    expect(isQuestion(fresh)).toBe(false);
    const asking = agent("q", "blocked", { active: 100, seen: 200 });
    expect(isQuestion(asking)).toBe(true);
    expect(isErrorBlocked(asking)).toBe(false);
    expect(shownStatus(asking)).toBe("blocked");
    expect(countBlocked([asking])).toBe(1);
  });
});

describe("isUnseen", () => {
  it("is true for any pane, a shell too, whose program rang the bell after it was last opened (ADR 0206)", () => {
    const shell: AgentView = { ...agent("s", "unknown", { active: 100, seen: 100 }), agent: "shell", kind: "shell", lastBellAt: 150 };
    expect(isUnseen(shell)).toBe(true);
    expect(isUnseen({ ...agent("w", "working", { active: 100, seen: 100 }), lastBellAt: 150 })).toBe(true);
    expect(isUnseen({ ...shell, lastSeenAt: 200 })).toBe(false);
    // An older bridge sends no seen time: the bell alone never marks.
    expect(isUnseen({ ...shell, lastSeenAt: undefined })).toBe(false);
  });

  it("is true for a done agent that finished after you last looked", () => {
    expect(isUnseen(agent("p", "done", { active: 200, seen: 100 }))).toBe(true);
  });

  it("is false once you've looked since it finished", () => {
    expect(isUnseen(agent("p", "done", { active: 100, seen: 200 }))).toBe(false);
  });

  it("is false at the exact tie — a look at the same ms counts as seen", () => {
    expect(isUnseen(agent("p", "done", { active: 100, seen: 100 }))).toBe(false);
  });

  it("recognises an idle completion from Herdr 0.9 without guessing on first sight", () => {
    expect(isUnseen(agent("p", "idle", { active: 200, seen: 100 }))).toBe(true);
    expect(isUnseen(agent("p", "idle", { active: 200, seen: 200 }))).toBe(false);
    expect(isUnseen(agent("p", "idle", { active: 200, seen: 300 }))).toBe(false);
    expect(isUnseen(agent("p", "idle"))).toBe(false);
  });

  it("never marks a bare shell as an unread completion", () => {
    expect(isUnseen({ ...agent("p", "idle", { active: 200, seen: 100 }), kind: "shell" })).toBe(false);
  });

  it("only ever applies to settled agents", () => {
    for (const s of ["working", "blocked", "unknown"] satisfies AgentStatus[]) {
      expect(isUnseen(agent("p", s, { active: 200, seen: 100 }))).toBe(false);
    }
  });

  it("is false when the bridge reports no timestamps", () => {
    expect(isUnseen(agent("p", "done"))).toBe(false);
  });

  it("suppresses unseen and rests done as idle for a quiet child (the bridge set quietWhenDone), while keeping blocked (ADR 0204)", () => {
    const childDone = { ...agent("c1", "done", { active: 300, seen: 100 }), quietWhenDone: true as const };
    const childIdle = { ...agent("c2", "idle", { active: 300, seen: 100 }), quietWhenDone: true as const };
    const childBlocked = { ...agent("c3", "blocked", { active: 300, seen: 100 }), quietWhenDone: true as const };
    expect(isUnseen(childDone)).toBe(false);
    expect(isUnseen(childIdle)).toBe(false);
    expect(shownStatus(childDone)).toBe("idle");
    expect(hasReady([childDone, childIdle])).toBe(false);
    expect(countAlerting([childDone, childBlocked], { blocked: true, done: true })).toBe(1);
    const sections = triage([childDone, childBlocked]);
    expect(sectionOf(sections, "c1")).toBe("recent");
    expect(sectionOf(sections, "c3")).toBe("needs");
  });
});

describe("triage — bucketing", () => {
  it("puts each agent in exactly one section, in the documented priority", () => {
    const s = triage([
      agent("blocked", "blocked", { active: 500, seen: 100 }),
      agent("unseen", "done", { active: 400, seen: 100 }),
      agent("working", "working", { active: 300, seen: 100 }),
      agent("seen-done", "done", { active: 100, seen: 400 }),
      agent("idle", "idle", { active: 100, seen: 200 }),
      agent("unseen-idle", "idle", { active: 300, seen: 200 }),
      agent("unknown", "unknown", { active: 100, seen: 200 }),
    ]);

    expect(sectionOf(s, "blocked")).toBe("needs");
    expect(sectionOf(s, "unseen")).toBe("ready");
    expect(sectionOf(s, "working")).toBe("working");
    expect(sectionOf(s, "seen-done")).toBe("recent");
    expect(sectionOf(s, "idle")).toBe("recent");
    expect(sectionOf(s, "unseen-idle")).toBe("ready");
    expect(sectionOf(s, "unknown")).toBe("recent");
  });

  it("blocked outranks unseen — an agent that blocked after finishing still needs you", () => {
    const s = triage([agent("p", "blocked", { active: 900, seen: 1 })]);
    expect(sectionOf(s, "p")).toBe("needs");
  });

  it("returns all four sections in fixed order, empty ones included", () => {
    const s = triage([]);
    expect(s.map((x) => x.key)).toEqual(["needs", "ready", "working", "recent"]);
    expect(s.every((x) => x.agents.length === 0)).toBe(true);
  });

  it("marks only Recent collapsible — an alert you can fold away is not an alert", () => {
    const s = triage([]);
    expect(s.filter((x) => x.collapsible).map((x) => x.key)).toEqual(["recent"]);
  });
});

describe("triage — ordering: a bucket keeps the order it was sent", () => {
  // The bridge sends ONE stable order (status, then space, then tab, then the pane's position in its
  // tab — bridge/state-engine.ts), and this module no longer sorts inside a bucket. A row therefore
  // only moves when it changes bucket, so the list you reach for holds still under your thumb.
  it("does not re-order an attention section by activity", () => {
    const s = triage([
      agent("old", "blocked", { active: 100, seen: 0 }),
      agent("new", "blocked", { active: 900, seen: 0 }),
      agent("mid", "blocked", { active: 500, seen: 0 }),
    ]);
    expect(ids(s, "needs")).toEqual(["old", "new", "mid"]);
  });

  it("does not re-order Ready by when each agent finished", () => {
    const s = triage([
      agent("a", "done", { active: 100, seen: 1 }),
      agent("b", "done", { active: 900, seen: 1 }),
    ]);
    expect(ids(s, "ready")).toEqual(["a", "b"]);
  });

  it("does not re-order Recent by when you last used it", () => {
    const s = triage([
      agent("stale", "idle", { active: 1, seen: 100 }),
      agent("fresh", "idle", { active: 1, seen: 900 }),
      agent("mid", "idle", { active: 1, seen: 500 }),
    ]);
    expect(ids(s, "recent")).toEqual(["stale", "fresh", "mid"]);
  });

  it("still lets the operator's toggle reverse Recent — that one is asked for, not decided", () => {
    const herd = [
      agent("stale", "idle", { active: 1, seen: 100 }),
      agent("fresh", "idle", { active: 1, seen: 900 }),
      agent("mid", "idle", { active: 1, seen: 500 }),
    ];
    expect(ids(triage(herd, "oldest"), "recent")).toEqual(["mid", "fresh", "stale"]);
  });

  it("the direction toggle does NOT reach the pinned sections", () => {
    const herd = [
      agent("old", "blocked", { active: 100, seen: 0 }),
      agent("new", "blocked", { active: 900, seen: 0 }),
      agent("w-old", "working", { active: 100, seen: 0 }),
      agent("w-new", "working", { active: 900, seen: 0 }),
      agent("r-old", "done", { active: 900, seen: 1 }),
      agent("r-new", "done", { active: 950, seen: 1 }),
    ];
    for (const dir of ["newest", "oldest"] as const) {
      const s = triage(herd, dir);
      expect(ids(s, "needs")).toEqual(["old", "new"]);
      expect(ids(s, "working")).toEqual(["w-old", "w-new"]);
      expect(ids(s, "ready")).toEqual(["r-old", "r-new"]);
    }
  });
});

describe("triage — an older bridge that reports no timestamps", () => {
  const herd = [
    agent("b1", "blocked"),
    agent("b2", "blocked"),
    agent("w1", "working"),
    agent("i1", "idle"),
    agent("d1", "done"),
  ];

  it("leaves Ready·unseen empty rather than guessing", () => {
    expect(ids(triage(herd), "ready")).toEqual([]);
  });

  it("preserves the order the bridge sent, because the sort is stable", () => {
    const s = triage(herd);
    expect(ids(s, "needs")).toEqual(["b1", "b2"]);
    expect(ids(s, "working")).toEqual(["w1"]);
    expect(ids(s, "recent")).toEqual(["i1", "d1"]);
  });

  it("still buckets by status, so the dashboard is coherent", () => {
    const s = triage(herd);
    expect(sectionOf(s, "b1")).toBe("needs");
    expect(sectionOf(s, "w1")).toBe("working");
    expect(sectionOf(s, "d1")).toBe("recent");
  });

  it("does not mutate the input array", () => {
    const input = [agent("z", "idle", { seen: 1 }), agent("a", "idle", { seen: 9 })];
    const before = input.map((a) => a.paneId);
    triage(input);
    expect(input.map((a) => a.paneId)).toEqual(before);
  });
});

describe("flipDir", () => {
  it("round-trips", () => {
    expect(flipDir("newest")).toBe("oldest");
    expect(flipDir("oldest")).toBe("newest");
  });
});

describe("worstTriage — what a tab or space chip advertises", () => {
  it("reports the most urgent thing inside, not the first", () => {
    expect(worstTriage([agent("a", "idle", { seen: 5 }), agent("b", "blocked")])).toBe("needs");
    expect(worstTriage([agent("a", "idle", { seen: 5 }), agent("b", "working")])).toBe("working");
  });

  it("ranks blocked over ready over working over the rest", () => {
    const blocked = agent("x", "blocked");
    const ready = agent("y", "done", { active: 9, seen: 1 });
    const working = agent("z", "working");
    const idle = agent("i", "idle", { seen: 5 });
    expect(worstTriage([idle, working, ready, blocked])).toBe("needs");
    expect(worstTriage([idle, working, ready])).toBe("ready");
    expect(worstTriage([idle, working])).toBe("working");
    expect(worstTriage([idle])).toBe("recent");
  });

  it("is null for a container with no agents — that is NOT the same as idle", () => {
    // An empty tab has nothing to report; a resting dot would claim otherwise.
    expect(worstTriage([])).toBeNull();
  });

  it("agrees with triage() about which bucket an agent is in", () => {
    const herd = [
      agent("b", "blocked"),
      agent("r", "done", { active: 9, seen: 1 }),
      agent("w", "working"),
      agent("i", "idle", { seen: 5 }),
    ];
    for (const a of herd) {
      const section = triage([a]).find((s) => s.agents.length > 0)!;
      expect(worstTriage([a])).toBe(section.key);
    }
  });
});

describe("TRIAGE_STATUS", () => {
  it("maps every bucket to the status whose colour it should borrow", () => {
    expect(TRIAGE_STATUS).toEqual({
      needs: "blocked",
      ready: "done",
      working: "working",
      recent: "idle",
    });
  });
});

describe("countBlocked and hasReady — the Focus tab's two marks (ADR 0066)", () => {
  const herd = [
    agent("b1", "blocked"),
    agent("b2", "blocked"),
    agent("u1", "done", { active: 2, seen: 1 }),
    agent("w1", "working"),
    agent("s1", "idle", { active: 1, seen: 2 }),
  ];

  it("counts only the panes blocked on you, never the finished and unseen ones", () => {
    expect(countBlocked(herd)).toBe(2);
    expect(countBlocked([agent("u1", "done", { active: 2, seen: 1 })])).toBe(0);
    expect(countBlocked([])).toBe(0);
  });

  it("isBlockedOnYou is the blocked bucket alone, the one countBlocked counts", () => {
    expect(herd.filter(isBlockedOnYou).map((a) => a.paneId)).toEqual(["b1", "b2"]);
    expect(herd.filter(isBlockedOnYou)).toHaveLength(countBlocked(herd));
    expect(isBlockedOnYou(agent("u1", "done", { active: 2, seen: 1 }))).toBe(false);
  });

  it("reports a finished and unseen pane, and nothing else, as ready", () => {
    expect(hasReady(herd)).toBe(true);
    expect(hasReady([agent("b1", "blocked"), agent("w1", "working")])).toBe(false);
    // Seen since it settled: not ready any more.
    expect(hasReady([agent("s1", "done", { active: 1, seen: 2 })])).toBe(false);
    expect(hasReady([])).toBe(false);
  });
});

describe("countAlerting — the installed app's icon count", () => {
  const herd = [
    agent("b1", "blocked"),
    agent("u1", "done", { active: 2, seen: 1 }),
    agent("u2", "idle", { active: 2, seen: 1 }),
    agent("w1", "working"),
    agent("s1", "done", { active: 1, seen: 2 }),
  ];

  it("counts the finished panes you have not opened only while finished panes notify", () => {
    expect(countAlerting(herd, { blocked: true, done: true })).toBe(3);
    expect(countAlerting(herd, { blocked: true, done: false })).toBe(1);
    expect(countAlerting(herd, { blocked: false, done: true })).toBe(2);
    expect(countAlerting([], { blocked: true, done: true })).toBe(0);
  });

  it("never counts a manually marked-unseen pane in the app icon badge even when it sits in Ready · unseen", () => {
    const manualDone = { ...agent("m1", "done", { active: 2, seen: 1 }), manualUnseen: true };
    const manualIdle = { ...agent("m2", "idle", { active: 2, seen: 1 }), manualUnseen: true };
    expect(isUnseen(manualDone)).toBe(true);
    expect(bucketOf(manualDone)).toBe("ready");
    expect(bucketOf(manualIdle)).toBe("ready");
    expect(countAlerting([...herd, manualDone, manualIdle], { blocked: true, done: true })).toBe(3);
    expect(countAlerting([manualDone, manualIdle], { blocked: true, done: true })).toBe(0);
  });
});
