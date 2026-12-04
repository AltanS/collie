// `identity.viewerInFront` of a harness profile (bridge/surface/relay.ts, ADR 0206), kept beside
// profile.test.ts because that file sits at the test file size cap (scripts/test-file-size.test.ts).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { asJsonObject, parseJsonObject, type JsonObject, type JsonValue } from "../json";
import { parseProfile, ProfileError } from "./profile";

const PROFILES_DIR = join(import.meta.dirname, "profiles");
const VIEWER_IN_FRONT = ["identity", "viewerInFront"] as const;

function rawOf(id: string): JsonObject {
  const raw = parseJsonObject(readFileSync(join(PROFILES_DIR, `${id}.json`), "utf8"));
  if (raw === undefined) throw new Error(`${id}.json is not a JSON object`);
  return raw;
}

/** Set (or, with undefined, delete) the value at a path of keys inside a parsed profile. */
function change(raw: JsonObject, path: readonly string[], value: JsonValue | undefined): JsonObject {
  const copy: JsonObject = JSON.parse(JSON.stringify(raw));
  let node: JsonValue | undefined = copy;
  for (const key of path.slice(0, -1)) node = asJsonObject(node)?.[key];
  const last = path.at(-1)!;
  if (value === undefined) delete asJsonObject(node)![last];
  else asJsonObject(node)![last] = value;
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

describe("a viewer in front (identity.viewerInFront)", () => {
  it("claude declares the flag its session host names the viewer by; a profile that declares nothing has none", () => {
    expect(parseProfile(rawOf("claude")).identity.viewerInFront).toEqual({ hostFlag: "--spawned-by" });
    expect(parseProfile(rawOf("codex")).identity.viewerInFront).toBeUndefined();
    expect(parseProfile(change(rawOf("claude"), VIEWER_IN_FRONT, undefined)).identity.viewerInFront).toBeUndefined();
  });

  it("only an object with exactly one long flag is accepted: a boolean, another key, or a flag that is not a long one is named", () => {
    const claude = rawOf("claude");
    expect(failure(change(claude, VIEWER_IN_FRONT, true)).path).toBe("identity.viewerInFront");
    expect(failure(change(claude, VIEWER_IN_FRONT, false)).path).toBe("identity.viewerInFront");
    expect(failure(change(claude, VIEWER_IN_FRONT, "--spawned-by")).path).toBe("identity.viewerInFront");
    expect(failure(change(claude, VIEWER_IN_FRONT, {})).path).toBe("identity.viewerInFront.hostFlag");
    expect(failure(change(claude, VIEWER_IN_FRONT, { hostFlag: "--spawned-by", binary: "x" })).path).toBe("identity.viewerInFront.binary");
    for (const flag of ["", "spawned-by", "-s", "--", "--Spawned", "--spawned by", "--spawned=1", 7]) {
      expect(failure(change(claude, VIEWER_IN_FRONT, { hostFlag: flag })).path).toBe("identity.viewerInFront.hostFlag");
    }
  });
});
