import { describe, expect, test } from "bun:test";

import { AGENT_ALIASES, KNOWN_HARNESS_NAMES } from "../journal/registry.ts";
import { registeredAgents } from "../../web/src/lib/harness/registry.ts";
import { findProfile, loadProfiles } from "../../web/src/lib/surface/profile.ts";
import { isMuxAgentName, isMuxTerminalAgentName, MUX_AGENT_NAMES, MUX_NAME_ONLY_AGENT_NAMES, MUX_PROFILE_ONLY_AGENT_NAMES, MUX_SCREENLESS_AGENT_NAMES } from "./agents.ts";
import { agentNameProblems } from "./conformance.ts";
import type { MuxPane } from "./types.ts";

// The agent-name rule (agents.ts), and the list it checks against. The web and bridge trees cannot
// import one another in production code, so this file imports across the boundary on purpose, as
// crew-level-contract.test.ts does: the list must be exactly what the two readers answer to.

describe("the contract's agent names are the names Collie's readers answer to", () => {
  const readers = () => new Set([...registeredAgents(), ...KNOWN_HARNESS_NAMES, ...Object.keys(AGENT_ALIASES)]);

  test("the list is the screen readers, the journal readers, the journal's aliases and the profile-only names", () => {
    expect([...MUX_AGENT_NAMES]).toEqual([...readers(), ...MUX_PROFILE_ONLY_AGENT_NAMES].toSorted());
  });

  test("a profile-only name has an input profile and no reader", () => {
    const names = readers();
    for (const name of MUX_PROFILE_ONLY_AGENT_NAMES) {
      expect(loadProfiles().has(name)).toBe(true);
      expect(names.has(name)).toBe(false);
    }
  });

  test("the name-only list is empty because Devin graduated to a screen reader with no input profile", () => {
    expect(MUX_NAME_ONLY_AGENT_NAMES).toEqual([]);
    expect(isMuxAgentName("devin")).toBe(true);
    expect(isMuxTerminalAgentName("devin")).toBe(true);
    expect(readers().has("devin")).toBe(true);
    expect(loadProfiles().has("devin")).toBe(false);
    expect(findProfile(loadProfiles(), "devin") ?? null).toBeNull();
    expect(MUX_PROFILE_ONLY_AGENT_NAMES).not.toContain("devin");
    expect(MUX_SCREENLESS_AGENT_NAMES).not.toContain("devin");
  });

  test("a name-only entry, when one exists, has no reader and no profile: a send to it stays blind", () => {
    const names = readers();
    const profiled = new Set([...loadProfiles().values()].flatMap((profile) => [profile.id, profile.identity.binary]));
    for (const name of MUX_NAME_ONLY_AGENT_NAMES) {
      expect(isMuxAgentName(name)).toBe(true);
      expect(isMuxTerminalAgentName(name)).toBe(true);
      expect(names.has(name)).toBe(false);
      expect(loadProfiles().has(name)).toBe(false);
      expect(profiled.has(name)).toBe(false);
      expect(findProfile(loadProfiles(), name) ?? null).toBeNull();
      expect(MUX_AGENT_NAMES).not.toContain(name);
      expect(MUX_PROFILE_ONLY_AGENT_NAMES).not.toContain(name);
      expect(MUX_SCREENLESS_AGENT_NAMES).not.toContain(name);
    }
  });

  test("every unread name in MUX_AGENT_NAMES is a profile-only name", () => {
    const names = readers();
    const unread = MUX_AGENT_NAMES.filter((name) => !names.has(name));
    expect(unread).toEqual([...MUX_PROFILE_ONLY_AGENT_NAMES].toSorted());
  });

  test("shell and every harness name pass; a multiplexer's own id does not", () => {
    expect(isMuxAgentName("shell")).toBe(true);
    expect(isMuxTerminalAgentName("shell")).toBe(false);
    for (const name of MUX_SCREENLESS_AGENT_NAMES) expect(isMuxTerminalAgentName(name)).toBe(false);
    for (const name of MUX_AGENT_NAMES) expect(isMuxAgentName(name)).toBe(true);
    for (const name of ["claude-code", "cursor-agent", "gemini-cli", "Claude", ""]) expect(isMuxAgentName(name)).toBe(false);
  });

  test("a screenless multiplexer's own name is accepted, and is not a reader's name", () => {
    for (const name of MUX_SCREENLESS_AGENT_NAMES) {
      expect(isMuxAgentName(name)).toBe(true);
      expect(MUX_AGENT_NAMES).not.toContain(name);
    }
  });
});

describe("the conformance check applies the rule", () => {
  const pane = (agent: string): MuxPane => ({
    paneId: `p-${agent || "empty"}`,
    spaceId: "s",
    spaceLabel: "s",
    spaceNumber: 1,
    tabId: "t",
    cwd: "",
    focused: false,
    alive: true,
    agent,
    status: agent === "shell" ? "unknown" : "idle",
  });

  test("a harness id from the multiplexer's own vocabulary is a problem", () => {
    expect(agentNameProblems([pane("claude-code")])).toEqual([
      `pane "p-claude-code" reports agent "claude-code", which is not an accepted Collie agent name (agents.ts)`,
    ]);
  });

  test("Collie's own names and a shell are not", () => {
    expect(agentNameProblems([pane("claude"), pane("pi"), pane("devin"), pane("shell")])).toEqual([]);
  });

  test("the older two rules still hold: not empty, lower-cased", () => {
    expect(agentNameProblems([pane(""), pane("Claude")])).toHaveLength(2);
  });
});
