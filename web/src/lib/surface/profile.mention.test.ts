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

// ADR 0203, ADR 0208: what a harness's own pick writes (`lead`), the sign that opens its file list (`opens`), and
// what makes a send that ends on a word starting with that sign safe (`end`).
describe("the mention block", () => {
  const block = { lead: "@", opens: "@", quote: null, end: "space", note: "Lab note." };

  it("the shipped blocks: omp ends on its submit key, Claude Code, agy and Codex on a space; Codex writes a plain path and opens its list on @", () => {
    const shipped = Object.fromEntries([...loadProfiles()].filter(([, profile]) => profile.mention !== undefined).map(([id, profile]) => [id, profile.mention]));
    expect(Object.keys(shipped).toSorted()).toEqual(["agy", "claude", "codex", "omp"]);
    expect(shipped.omp).toMatchObject({ lead: "@", opens: "@", quote: null, end: "submit" });
    expect(shipped.claude).toMatchObject({ lead: "@", opens: "@", quote: "double", end: "space" });
    expect(shipped.agy).toMatchObject({ lead: "@", opens: "@", quote: null, end: "space" });
    expect(shipped.codex).toMatchObject({ lead: "", opens: "@", quote: "double", end: "space" });
  });

  it("parses lead, opens, quote, end and note", () => {
    expect(parseProfile(change(rawClaude(), ["mention"], block)).mention).toEqual({ lead: "@", opens: "@", quote: null, end: "space", note: "Lab note." });
    expect(parseProfile(change(rawClaude(), ["mention"], { ...block, lead: "@file:", quote: "double" })).mention).toMatchObject({ lead: "@file:", opens: "@", quote: "double" });
  });

  it("an empty lead is a plain path, with any end; opens stays the list's sign (ADR 0208)", () => {
    expect(parseProfile(change(rawClaude(), ["mention"], { ...block, lead: "", quote: "double" })).mention).toMatchObject({ lead: "", opens: "@", end: "space" });
    expect(parseProfile(change(rawOf("omp"), ["mention", "lead"], "")).mention).toMatchObject({ lead: "", opens: "@", end: "submit" });
  });

  it("counts code points, not UTF-16 units: eight signs outside the basic plane pass, nine do not", () => {
    const eight = "\u{1F4CE}".repeat(8);
    expect(eight.length).toBe(16);
    expect(parseProfile(change(rawClaude(), ["mention"], { ...block, lead: eight, opens: eight })).mention).toMatchObject({ lead: eight, opens: eight });
    expect(failure(change(rawClaude(), ["mention"], { ...block, lead: `${eight}\u{1F4CE}` })).path).toBe("mention.lead");
    expect(failure(change(rawClaude(), ["mention"], { ...block, opens: `${eight}\u{1F4CE}` })).path).toBe("mention.opens");
  });

  const cases: [string, JsonValue, string][] = [
    ["the none end, which is gone", { ...block, end: "none" }, "mention.end"],
    ["a lead that is no string", { ...block, lead: 1 }, "mention.lead"],
    ["a lead with a space", { ...block, lead: "@ " }, "mention.lead"],
    ["a lead with a control character", { ...block, lead: "@\u001b" }, "mention.lead"],
    ["a lead with a line separator", { ...block, lead: "@\u2028" }, "mention.lead"],
    ["a lead with a paragraph separator", { ...block, lead: "@\u2029" }, "mention.lead"],
    ["a lead with a quote", { ...block, lead: '@"' }, "mention.lead"],
    ["a long lead", { ...block, lead: "@abcdefgh" }, "mention.lead"],
    ["no opens", { lead: "@", quote: null, end: "space", note: "x" }, "mention.opens"],
    ["an empty opens", { ...block, opens: "" }, "mention.opens"],
    ["an opens with a space", { ...block, opens: "@ " }, "mention.opens"],
    ["an opens with a paragraph separator", { ...block, opens: "\u2029" }, "mention.opens"],
    ["an opens with a quote", { ...block, opens: '"' }, "mention.opens"],
    ["a long opens", { ...block, opens: "@abcdefgh" }, "mention.opens"],
    ["a quote word that is not double", { ...block, quote: "single" }, "mention.quote"],
    ["no quote at all", { lead: "@", opens: "@", end: "space", note: "x" }, "mention.quote"],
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
