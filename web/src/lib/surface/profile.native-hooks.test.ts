// The `nativeHooks` block of the Codex profile (ADR 0197), kept beside profile.test.ts because that file sits
// at the test file size cap (scripts/test-file-size.test.ts).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { asJsonObject, parseJsonObject, type JsonObject, type JsonValue } from "../json";
import { nativeHookEvents, parseProfile, ProfileError } from "./profile";

const PROFILES_DIR = join(import.meta.dirname, "profiles");

function rawOf(id: string): JsonObject {
  const raw = parseJsonObject(readFileSync(join(PROFILES_DIR, `${id}.json`), "utf8"));
  if (raw === undefined) throw new Error(`${id}.json is not a JSON object`);
  return raw;
}

/** Set (or, with undefined, delete) the value at a path of keys inside a parsed profile. */
function change(raw: JsonObject, path: readonly (string | number)[], value: JsonValue | undefined): JsonObject {
  const copy: JsonObject = JSON.parse(JSON.stringify(raw));
  let node: JsonValue | undefined = copy;
  for (const key of path.slice(0, -1)) {
    node = Array.isArray(node) ? node[Number(key)] : asJsonObject(node)?.[String(key)];
  }
  const last = path.at(-1)!;
  if (Array.isArray(node)) node[Number(last)] = value ?? null;
  else if (value === undefined) delete asJsonObject(node)![String(last)];
  else asJsonObject(node)![String(last)] = value;
  return copy;
}

/** The error a bad file raises, so a test can read the path. */
function failure(raw: JsonValue): ProfileError {
  try {
    parseProfile(raw);
  } catch (error) {
    if (error instanceof ProfileError) return error;
    throw error;
  }
  throw new Error("parseProfile accepted a bad profile");
}

const rawClaude = (): JsonObject => rawOf("claude");
const rawCodex = (): JsonObject => rawOf("codex");

describe("the codex profile's native hooks (ADR 0197)", () => {
  it("codex: ships the four events the native install writes, with their seconds and statuses", () => {
    const codex = parseProfile(rawCodex());
    // The native hooks (`collie hooks install codex --native`): the four events `beacon codex-hook` keeps.
    expect(codex.edges?.events).toMatchObject({ SessionStart: "start", UserPromptSubmit: "prompt", Stop: "stop", SessionEnd: "end" });
    expect(codex.hold).toBeUndefined();
    // The events `collie hooks install codex --native` writes (ADR 0197), their seconds, and the status each says.
    expect(codex.nativeHooks).toEqual({ SessionStart: 10, UserPromptSubmit: 10, Stop: 10, SessionEnd: 3 });
    expect(nativeHookEvents(codex).map((row) => [row.event, row.kind, row.status])).toEqual([
      ["SessionStart", "start", "idle"],
      ["UserPromptSubmit", "prompt", "working"],
      ["Stop", "stop", "idle"],
      ["SessionEnd", "end", "idle"],
    ]);
  });

  it("codex: a native hook must be an edge of a turn kind, with whole seconds from 1 to 60", () => {
    // The notify event is a stop edge, but it is no hooks.json event: it stays out because the block omits it.
    expect(nativeHookEvents(parseProfile(rawCodex())).map((row) => row.event)).not.toContain("agent-turn-complete");
    expect(failure(change(rawCodex(), ["nativeHooks", "PreToolUse"], 10)).path).toBe("nativeHooks.PreToolUse");
    expect(failure(change(rawCodex(), ["nativeHooks", "Stop"], 0)).path).toBe("nativeHooks.Stop");
    expect(failure(change(rawCodex(), ["nativeHooks", "Stop"], 1.5)).path).toBe("nativeHooks.Stop");
    expect(failure(change(rawCodex(), ["nativeHooks", "Stop"], 61)).path).toBe("nativeHooks.Stop");
    expect(failure(change(rawCodex(), ["nativeHooks"], {})).path).toBe("nativeHooks");
    expect(failure(change(rawCodex(), ["edges", "events", "Stop"], "reread")).path).toBe("nativeHooks.Stop");
    expect(parseProfile(rawClaude()).nativeHooks).toBeUndefined();
    expect(nativeHookEvents(parseProfile(rawClaude()))).toEqual([]);
  });

});
