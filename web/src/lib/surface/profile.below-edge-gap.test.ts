// `idle.volatile.below.edgeGap`: blank rows under the bottom edge over a named footer run (issue 885).
// Only the Claude profile sets it; it needs the named footer rows.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { asJsonObject, parseJsonObject, type JsonObject } from "../json";
import { loadProfiles, parseProfile, ProfileError } from "./profile";

const PROFILES_DIR = join(import.meta.dirname, "profiles");

function rawClaudeBelow(edit: (below: JsonObject) => void): JsonObject {
  const raw = parseJsonObject(readFileSync(join(PROFILES_DIR, "claude.json"), "utf8"));
  if (raw === undefined) throw new Error("claude.json is not a JSON object");
  const below = asJsonObject(asJsonObject(asJsonObject(raw.idle)?.volatile)?.below);
  if (below === undefined) throw new Error("claude.json has no idle.volatile.below");
  edit(below);
  return raw;
}

function failurePath(raw: JsonObject): string {
  try {
    parseProfile(raw);
  } catch (error) {
    if (error instanceof ProfileError) return error.path;
    throw error;
  }
  throw new Error("the profile parsed");
}

describe("idle.volatile.below.edgeGap", () => {
  it("is set in the Claude profile only, one row", () => {
    const setting = [...loadProfiles().values()].filter((profile) => profile.idle.volatile.below.edgeGap !== undefined).map((profile) => profile.id);
    expect(setting).toEqual(["claude"]);
    expect(loadProfiles().get("claude")?.idle.volatile.below.edgeGap?.rows).toBe(1);
  });

  it("names Claude's mode row and no statusline, popup or dialog row", () => {
    const gap = loadProfiles().get("claude")!.idle.volatile.below.edgeGap!;
    const matches = (row: string): boolean => new RegExp(gap.statusRow, "u").test(row);
    expect(matches("  ⏸ manual mode on · ↓ to manage")).toBe(true);
    expect(matches("  ⏵⏵ bypass permissions on (shift+tab to cycle) · ← 4 agents")).toBe(true);
    expect(matches("  ? for shortcuts")).toBe(true);
    expect(matches("  ⏸ manual mode on · ? for shortcuts · ↓ to manage")).toBe(true);
    expect(matches("  ⏵⏵ auto mode on (shift+tab to cycle) · 2 shells · /tasks to see subagents")).toBe(true);
    // The panel focused or an agent picked: the keys go to the panel, so these are no mode row.
    expect(matches("  ↑/↓ to select")).toBe(false);
    expect(matches("  enter to view · x to stop · ctrl+x ctrl+k to stop all agents")).toBe(false);
    expect(matches("  ⏸ manual mode on · enter to view")).toBe(false);
    expect(matches("  CTX:8% [model] ~/project")).toBe(false);
    expect(matches(" ❯ 1. Yes")).toBe(false);
    expect(matches("  ❯ /help                Show help and available commands")).toBe(false);
    expect(matches("  Enter to confirm · Esc to cancel")).toBe(false);
  });

  it("is absent from the parsed profile when the file leaves it out", () => {
    expect(parseProfile(rawClaudeBelow((below) => delete below.edgeGap)).idle.volatile.below.edgeGap).toBeUndefined();
  });

  it("takes one or two rows and refuses more", () => {
    expect(parseProfile(rawClaudeBelow((below) => (below.edgeGap = { rows: 2, statusRow: "^x$" }))).idle.volatile.below.edgeGap?.rows).toBe(2);
    expect(failurePath(rawClaudeBelow((below) => (below.edgeGap = { rows: 3, statusRow: "^x$" })))).toBe("idle.volatile.below.edgeGap.rows");
  });

  it("refuses no rows, a pattern that matches a blank row, and a gap with no named footer rows", () => {
    expect(failurePath(rawClaudeBelow((below) => (below.edgeGap = { rows: 0, statusRow: "^x$" })))).toBe("idle.volatile.below.edgeGap.rows");
    expect(failurePath(rawClaudeBelow((below) => (below.edgeGap = { rows: 1, statusRow: ".*" })))).toBe("idle.volatile.below.edgeGap.statusRow");
    expect(failurePath(rawClaudeBelow((below) => delete below.footerRows))).toBe("idle.volatile.below.edgeGap");
  });
});
