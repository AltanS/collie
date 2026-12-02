// The `mention` block of a harness profile (ADR 0203), kept beside profile.test.ts because that file sits
// at the test file size cap (scripts/test-file-size.test.ts).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { asJsonObject, parseJsonObject, type JsonObject, type JsonValue } from "../json";
import { loadProfiles, parseProfile, ProfileError } from "./profile";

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

// ADR 0203: how a harness reads a file reference, and what makes a send that ends on one safe.
describe("the mention block", () => {
  const block = { lead: "@", quote: null, end: "space", note: "Lab note." };

  it("omp ships it with the submit end, and no other profile names one yet", () => {
    expect(loadProfiles().get("omp")?.mention).toMatchObject({ lead: "@", quote: null, end: "submit" });
    for (const [id, profile] of loadProfiles()) {
      if (id === "omp") continue;
      expect(profile.mention, id).toBeUndefined();
    }
  });

  it("parses lead, quote, end and note", () => {
    expect(parseProfile(change(rawClaude(), ["mention"], block)).mention).toEqual({ lead: "@", quote: null, end: "space", note: "Lab note." });
    expect(parseProfile(change(rawClaude(), ["mention"], { ...block, lead: "@file:", quote: "double" })).mention).toMatchObject({ lead: "@file:", quote: "double" });
  });

  const cases: [string, JsonValue, string][] = [
    ["an empty lead", { ...block, lead: "" }, "mention.lead"],
    ["a lead with a space", { ...block, lead: "@ " }, "mention.lead"],
    ["a lead with a control character", { ...block, lead: "@\u001b" }, "mention.lead"],
    ["a lead with a quote", { ...block, lead: '@"' }, "mention.lead"],
    ["a long lead", { ...block, lead: "@abcdefgh" }, "mention.lead"],
    ["a quote word that is not double", { ...block, quote: "single" }, "mention.quote"],
    ["no quote at all", { lead: "@", end: "space", note: "x" }, "mention.quote"],
    ["an unknown end", { ...block, end: "escape" }, "mention.end"],
    ["the submit end on a harness whose submit key does not ignore a list", { ...block, end: "submit" }, "mention.end"],
    ["an empty note", { ...block, note: " " }, "mention.note"],
  ];
  for (const [name, value, path] of cases) {
    it(`refuses ${name}`, () => {
      expect(failure(change(rawClaude(), ["mention"], value)).path).toBe(path);
    });
  }

  it("the submit end parses where the popups block says the submit key ignores the list", () => {
    expect(parseProfile(change(rawOf("omp"), ["mention", "end"], "submit")).mention?.end).toBe("submit");
    expect(parseProfile(change(rawOf("omp"), ["mention", "end"], "space")).mention?.end).toBe("space");
  });
});
