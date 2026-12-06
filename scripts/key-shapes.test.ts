// A real API key never goes into a tracked file, not into `.env.example`, a doc or a test. Use a
// placeholder such as `sk-or-v1-your-key-here`. This test lists the tracked files with `git ls-files`
// and fails, naming the file and the line, when one holds a string in the shape of a real key. It
// never prints the string itself: a failure message that quoted the key would copy it into a CI log.
//
// The patterns are the ones the providers in use here document: an OpenRouter key, an Anthropic key,
// a GitHub classic and a fine-grained token, an AWS access key id and a Slack token. A placeholder is
// shorter than the real form, so it passes. A key inside a longer run of the same characters (a
// base64 blob, a hash) is not a key either, so each pattern is anchored on both ends.
//
// This file holds no string that matches: every sample below is joined at run time, from halves.
//
// What it does not look at: a binary file (a NUL byte in its first 8 KB) and a file over 2 MB, which
// hold images, fonts, recordings and archives, not keys written by hand. Nothing else is skipped.

import { describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { lstatSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "..");
const MAX_BYTES = 2 * 1024 * 1024;

// Samples are built at run time, so this file never holds a key-shaped string.
const hex = (n: number) => "ab".repeat(n / 2);
const glue = (...parts: string[]) => parts.join("");

// One entry per kind of key. `(?<![A-Za-z0-9])` and `(?![A-Za-z0-9])` keep a hit from being the middle of a longer token.
const KEY_KINDS = [
  { name: "OpenRouter key", pattern: /(?<![A-Za-z0-9])sk-or-v1-[0-9a-f]{64}(?![A-Za-z0-9])/, sample: glue("sk-or-", "v1-", hex(64)) },
  { name: "Anthropic key", pattern: /(?<![A-Za-z0-9])sk-ant-[A-Za-z0-9_-]{32,}/, sample: glue("sk-", "ant-", "api03-", "Ab1_".repeat(12)) },
  { name: "GitHub token", pattern: /(?<![A-Za-z0-9])ghp_[A-Za-z0-9]{36}(?![A-Za-z0-9])/, sample: glue("gh", "p_", "aB3".repeat(12)) },
  { name: "GitHub fine-grained token", pattern: /(?<![A-Za-z0-9])github_pat_[A-Za-z0-9_]{30,}/, sample: glue("github", "_pat_", "Ab1_".repeat(10)) },
  { name: "AWS access key id", pattern: /(?<![A-Za-z0-9])AKIA[0-9A-Z]{16}(?![A-Za-z0-9])/, sample: glue("AK", "IA", "ABCD1234".repeat(2)) },
  { name: "Slack token", pattern: /(?<![A-Za-z0-9])xox[bap]-[0-9A-Za-z-]{24,}/, sample: glue("xo", "xb-", "1234567890-".repeat(2), "AbCdEfGhIjKl") },
] as const;

const [OPENROUTER, , GITHUB, , AWS] = KEY_KINDS;

/** The 1-based numbers of the lines of `text` that hold a key. */
export function keyLines(text: string): number[] {
  const lines: number[] = [];
  text.split("\n").forEach((line, index) => {
    if (KEY_KINDS.some((kind) => kind.pattern.test(line))) lines.push(index + 1);
  });
  return lines;
}

function trackedFiles(): string[] {
  const out = execFileSync("git", ["ls-files", "-z"], { cwd: ROOT, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  return out.split("\0").filter((file) => file !== "");
}

/** The text of a tracked file, or null for a binary file, a file over 2 MB, and anything that is not a plain file. */
function readText(file: string): string | null {
  const path = join(ROOT, file);
  // A tracked symlink, a submodule folder or a file the working tree deleted is not a plain file to read.
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (stat === undefined || !stat.isFile() || stat.size > MAX_BYTES) return null;
  const bytes = readFileSync(path);
  if (bytes.subarray(0, 8000).includes(0)) return null;
  return bytes.toString("latin1");
}

function inGit(): boolean {
  try {
    return execFileSync("git", ["rev-parse", "--is-inside-work-tree"], { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim() === "true";
  } catch {
    return false;
  }
}

describe("the key patterns", () => {
  for (const kind of KEY_KINDS) {
    test(`${kind.name}: a sample matches, alone and inside a line`, () => {
      expect(keyLines(kind.sample)).toEqual([1]);
      expect(keyLines(`first line\nKEY="${kind.sample}"\nlast line`)).toEqual([2]);
    });
  }

  test("no sample matches another kind's pattern", () => {
    for (const kind of KEY_KINDS) {
      const others = KEY_KINDS.filter((other) => other.name !== kind.name);
      expect(others.filter((other) => other.pattern.test(kind.sample)).map((other) => other.name)).toEqual([]);
    }
  });

  test("a placeholder passes", () => {
    // Each is plainly a placeholder, so none needs splitting.
    const placeholders = [
      "sk-or-v1-your-key-here",
      "sk-or-v1-00000000",
      "sk-ant-your-key-here",
      "ghp_your-token-here",
      "github_pat_your-token-here",
      "AKIAEXAMPLE",
      "xoxb-your-token-here",
    ];
    for (const placeholder of placeholders) expect(keyLines(placeholder)).toEqual([]);
  });

  test("a key inside a longer run of the same characters is not a key", () => {
    expect(keyLines("QQ" + AWS.sample)).toEqual([]);
    expect(keyLines(AWS.sample + "Z")).toEqual([]);
    expect(keyLines(OPENROUTER.sample + "f")).toEqual([]);
    expect(keyLines(GITHUB.sample + "x")).toEqual([]);
  });
});

describe.skipIf(!inGit())("keys in tracked files", () => {
  test("no tracked text file holds a string in the form of a real API key", () => {
    const hits: string[] = [];
    let read = 0;
    for (const file of trackedFiles()) {
      const text = readText(file);
      if (text === null) continue;
      read += 1;
      for (const line of keyLines(text)) hits.push(`${file}:${String(line)}`);
    }
    // A scan that read nothing would pass for the wrong reason.
    expect(read).toBeGreaterThan(1000);
    // File and line only, never the string. Rotate the key, then replace it with a placeholder.
    expect(hits).toEqual([]);
  });
});
