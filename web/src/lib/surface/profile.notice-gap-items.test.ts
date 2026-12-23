// The `idle.noticeGapItems` block of a harness profile: the items a gap row is made of, which a narrow
// pane may cut short with "…". Kept beside profile.test.ts because that file sits near the test file
// size cap (scripts/test-file-size.test.ts).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { asJsonObject, parseJsonObject, type JsonObject, type JsonValue } from "../json";
import { parseProfile, ProfileError } from "./profile";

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

const ITEMS = ["idle", "noticeGapItems"];

describe("parseProfile reads idle.noticeGapItems", () => {
  it("reads Claude's gap items: the idle /clear hint and the update row's four wordings", () => {
    expect(parseProfile(rawOf("claude")).idle.noticeGapItems).toEqual([
      { stem: "new task?", rest: " /clear to save {n} tokens" },
      { stem: "✔ Update", rest: " installed · Restart to update" },
      { stem: "✔ Update", rest: " installed · Restart to apply" },
      { stem: "✔ Update", rest: " installed · /restart to apply" },
      { stem: "✔ Update", rest: " installed · restart to apply" },
    ]);
  });

  it("leaves the field out for a profile that names none", () => {
    expect(parseProfile(rawOf("opencode")).idle.noticeGapItems).toBeUndefined();
  });

  it("names the failing field", () => {
    const claude = rawOf("claude");
    const cases: [(string | number)[], JsonValue, string][] = [
      [ITEMS, "no list", "idle.noticeGapItems"],
      [[...ITEMS, 0], "no object", "idle.noticeGapItems[0]"],
      [[...ITEMS, 0, "stem"], "", "idle.noticeGapItems[0].stem"],
      [[...ITEMS, 0, "stem"], "   ", "idle.noticeGapItems[0].stem"],
      [[...ITEMS, 0, "stem"], "new task…", "idle.noticeGapItems[0].stem"],
      [[...ITEMS, 0, "stem"], "{n} tokens", "idle.noticeGapItems[0].stem"],
      [[...ITEMS, 0, "rest"], 3, "idle.noticeGapItems[0].rest"],
      [[...ITEMS, 0, "rest"], " to save {x} tokens", "idle.noticeGapItems[0].rest"],
      [[...ITEMS, 0, "rest"], " to save… tokens", "idle.noticeGapItems[0].rest"],
      // A stem short enough to stand for a key, or one that prints a key, would let a cut key row pass as a gap.
      [[...ITEMS, 0, "stem"], "1: Ye", "idle.noticeGapItems[0].stem"],
      [[...ITEMS, 0, "stem"], "Yes", "idle.noticeGapItems[0].stem"],
      [[...ITEMS, 0, "stem"], "Press y: to go", "idle.noticeGapItems[0].stem"],
      [[...ITEMS, 0, "rest"], " now · 1: Yes", "idle.noticeGapItems[0].rest"],
    ];
    for (const [path, value, field] of cases) {
      expect(failure(change(claude, path, value)).path, JSON.stringify(value)).toBe(field);
    }
  });
});
