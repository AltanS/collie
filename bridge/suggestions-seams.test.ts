import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { maskSnapshotTitles, maskTerminalTitle } from "./answer-mask.ts";
import { parsePeerSnapshot } from "./crew/merge.ts";
import { EventBus } from "./events/bus.ts";
import { attachSessionSource } from "./events/sources.ts";
import type { JsonObject } from "./json.ts";
import { localSnapshotView } from "./local-key.ts";
import { HerdrMux } from "./mux/herdr/adapter.ts";
import type { HerdrClient } from "./mux/herdr/client.ts";
import type { MuxAdapter } from "./mux/types.ts";
import { StateEngine } from "./state-engine.ts";
import { toPaneWire } from "./types.ts";
import { parseJsonObject } from "../web/src/lib/json.ts";
import type { AgentStatus, AgentView, Suggestion } from "./types.ts";

// The agent's suggested prompts at the seams they cross (AgentView.suggestions, ADR 0200): the crew merge
// reads a member's list again, the mask reaches its text, the local key's view and a `see` token never
// carry it, and its text never reaches the event bus, a console line or any file that has no business
// with it. Neutral text only. A key-shaped string is joined from two halves so the secret scan of the
// tree never meets one.

const SECRET = `sk-ant-api03-${"your-key-here-"}${"0".repeat(30)}`;
const WORDS = "lab suggestion words, unique 4q8w";

function body(agents: readonly JsonObject[]): JsonObject {
  return { sessions: [{ name: "default", isPrimary: true }], agents: [...agents], shellPanes: [] };
}

function memberPane(extra: JsonObject): JsonObject {
  return { paneId: "t1", status: "idle", workspaceNumber: 1, workspaceId: "s", workspaceLabel: "s", tabId: "x", agent: "claude", cwd: "/", focused: false, ...extra };
}

describe("the crew merge reads a member's list again", () => {
  test("a member's list is cleaned by the lead's own rule", () => {
    const parsed = parsePeerSnapshot(body([memberPane({ suggestions: [{ text: "run\u0007 the\ntests", source: "tag" }, { text: "fix it", source: "ghost", extra: "x" }] })]));
    expect(parsed?.agents[0]?.suggestions).toEqual([
      { text: "run the tests", source: "tag" },
      { text: "fix it", source: "ghost" },
    ]);
  });

  test("more than three, a repeat, a wrong source and a wrong shape are cut", () => {
    const many = ["a", "b", "c", "d"].map((text) => ({ text, source: "tag" }));
    expect(parsePeerSnapshot(body([memberPane({ suggestions: many })]))?.agents[0]?.suggestions?.map((s) => s.text)).toEqual(["a", "b", "c"]);
    const odd = parsePeerSnapshot(body([memberPane({ suggestions: ["run it", { text: "x", source: "voice" }, { text: "a", source: "tag" }, { text: "a", source: "tag" }] })]));
    expect(odd?.agents[0]?.suggestions).toEqual([{ text: "a", source: "tag" }]);
  });

  test("a list that is not a list is dropped, and an older member's pane has none", () => {
    const bad = parsePeerSnapshot(body([memberPane({ suggestions: "run it" }), memberPane({ paneId: "t2", suggestions: { text: "a", source: "tag" } }), memberPane({ paneId: "t3", suggestions: [] })]));
    expect(bad?.agents.every((p) => !("suggestions" in p))).toBe(true);
    const older = parsePeerSnapshot(body([memberPane({})]));
    expect(older?.agents[0] !== undefined && "suggestions" in older.agents[0]).toBe(false);
  });

  test("a member's list for an agent that has not settled is dropped", () => {
    const parsed = parsePeerSnapshot(body([memberPane({ status: "working", suggestions: [{ text: "a", source: "tag" }] }), memberPane({ paneId: "t2", status: "done", suggestions: [{ text: "a", source: "tag" }] })]));
    expect(parsed?.agents.map((p) => p.suggestions !== undefined)).toEqual([false, true]);
  });
});

describe("the mask reaches the list", () => {
  const list: Suggestion[] = [
    { text: `export TOKEN=${SECRET}`, source: "tag" },
    { text: "run the tests", source: "tag" },
    { text: "fix it", source: "ghost" },
  ];

  test("a suggestion the mask would change is dropped, and the others stay in order", () => {
    const masked = maskTerminalTitle({ suggestions: list }).suggestions;
    expect(masked).toEqual([list[1]!, list[2]!]);
    expect(JSON.stringify(masked)).not.toContain(SECRET);
  });

  test("a pane left with none loses the key", () => {
    const pane = maskTerminalTitle({ paneId: "t1", suggestions: [list[0]!] });
    expect("suggestions" in pane).toBe(false);
    expect(pane.paneId).toBe("t1");
  });

  test("the lead's merged snapshot is masked on the same rule, members' panes too", () => {
    const snapshot = maskSnapshotTitles({ agents: [{ paneId: "t1", suggestions: list }], shellPanes: [] });
    expect(snapshot.agents[0]?.suggestions).toEqual([list[1]!, list[2]!]);
    expect(JSON.stringify(snapshot)).not.toContain(SECRET);
  });

  test("a pane with no list is untouched", () => {
    const pane = { paneId: "t1", terminalTitle: "build" };
    expect(maskTerminalTitle(pane)).toEqual(pane);
  });
});

describe("the local key and a see token", () => {
  test("the local key's view never carries the list", () => {
    const pane: AgentView = {
      paneId: "t1",
      workspaceId: "w1",
      workspaceLabel: "one",
      workspaceNumber: 1,
      tabId: "w1:t1",
      agent: "claude",
      status: "idle",
      cwd: "/x",
      focused: false,
      suggestions: [{ text: WORDS, source: "tag" }],
    };
    const wire = parseJsonObject(JSON.stringify({ agents: [toPaneWire(pane, () => false)], shellPanes: [], sessions: [] }));
    if (wire === undefined) throw new Error("no body");
    // The planted words are on the wire, so the check below is not vacuous.
    expect(JSON.stringify(wire)).toContain(WORDS);
    const view = localSnapshotView(wire);
    expect(JSON.stringify(view)).not.toContain(WORDS);
    expect(JSON.stringify(view)).not.toContain("suggestions");
  });
});

/** A fake Herdr socket client with one agent pane that published a tag; the real adapter wraps it. */
class FakeHerdr {
  status: AgentStatus = "idle";
  sessionSnapshot() {
    const pane = { pane_id: "w1:p1", terminal_id: "term", workspace_id: "w1", tab_id: "w1:t1", focused: false, cwd: "/home/you/demo", agent: "claude", agent_status: this.status, revision: 0, tokens: { suggestion_1: WORDS } };
    const workspaces = [{ workspace_id: "w1", number: 1, label: "w1", focused: false, pane_count: 1, tab_count: 1, active_tab_id: "w1:t1", agent_status: this.status }];
    const tabs = [{ tab_id: "w1:t1", workspace_id: "w1", number: 1, label: "1", focused: false, pane_count: 1, agent_status: this.status }];
    return Promise.resolve({ version: "0.7.2", protocol: 16, workspaces, tabs, panes: [pane] });
  }
}

function asMux(fake: Partial<HerdrClient>): MuxAdapter {
  // SAFETY: a poll reaches only the snapshot call this fake answers; no other client member is touched.
  return new HerdrMux(fake as HerdrClient, () => []);
}

describe("the text never reaches the event bus or a console line", () => {
  const lines: string[] = [];
  const spies: ReturnType<typeof spyOn>[] = [];
  beforeEach(() => {
    lines.length = 0;
    for (const level of ["log", "warn", "error", "info", "debug"] as const) {
      spies.push(spyOn(console, level).mockImplementation((...args: unknown[]) => void lines.push(args.map(String).join(" "))));
    }
  });
  afterEach(() => {
    for (const spy of spies.splice(0)) spy.mockRestore();
  });

  test("a pane with a list publishes states only, and no line names its words", async () => {
    const fake = new FakeHerdr();
    const engine = new StateEngine(asMux(fake), 1500);
    const bus = new EventBus({ machine: () => "m_k3x9q2w7ab", bootId: "boot1", now: () => 0 });
    const head = bus.head();
    attachSessionSource({ engine, muxSession: "default", machine: () => "m_k3x9q2w7ab", listed: () => true, instanceOf: () => "k3f9", publish: (input) => bus.publish(input) });
    engine.readScreenGhosts(() => WORDS);
    engine.onTransition(() => {});
    await engine["poll"]();
    // The words are on the view (the tag and the same ghost are one entry), so the checks below are not vacuous.
    expect(engine.current().agents[0]?.suggestions).toEqual([{ text: WORDS, source: "tag" }]);
    // A second poll with a changed status makes the engine publish.
    fake.status = "working";
    await engine["poll"]();
    expect(engine.current().agents[0]?.suggestions).toBeUndefined();
    const events = bus.since(head).events;
    expect(events.length).toBeGreaterThan(0);
    expect(JSON.stringify(events)).not.toContain(WORDS);
    expect(lines.join("\n")).not.toContain(WORDS);
  });
});

// The text is program text that goes to the snapshot and the crew body only. Every other module that names
// the field is one of the places below; a new one fails this test until someone looks at it (the push
// payload, the audit log, a receipt, a trouble row and the install ping live in none of them).
describe("who names the field", () => {
  const ALLOWED = new Set([
    "answer-mask.ts",
    "agent-skills.ts", // the word, in an unrelated sentence about search suggestions
    "api/pane-reach.ts", // the field's row in the reach table (ADR 0206): `read`, as every client had it
    "crew/lead.ts",
    "crew/merge.ts",
    "crew/peer-client.ts",
    "crew/router.ts",
    "mux/herdr/adapter.ts",
    "mux/herdr/client.ts",
    "mux/types.ts",
    "server.ts",
    "state-engine.ts",
    "suggestions.ts",
    "surface/shadow.ts",
    "types.ts",
  ]);

  function sources(dir: string, prefix = ""): string[] {
    const out: string[] = [];
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === "node_modules" || entry.name === "fixtures") continue;
      if (entry.isDirectory()) out.push(...sources(join(dir, entry.name), `${prefix}${entry.name}/`));
      else if (entry.name.endsWith(".ts") && !entry.name.includes(".test.") && !entry.name.includes(".rig.")) out.push(`${prefix}${entry.name}`);
    }
    return out;
  }

  test("only the places that carry or settle it", () => {
    const named = sources(import.meta.dir).filter((file) => /\bsuggestions\b/u.test(readFileSync(join(import.meta.dir, file), "utf8")));
    expect(named.filter((file) => !ALLOWED.has(file))).toEqual([]);
  });
});
