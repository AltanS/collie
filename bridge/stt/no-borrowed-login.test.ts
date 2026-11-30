import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

// Collie's speech uses no other vendor's login (ADR 0192). The Codex provider sent recordings to a
// private ChatGPT endpoint with a token borrowed from the operator's `codex` sign-in; it is gone, and
// this guard keeps that endpoint out of the shipped code. The needle is built from two halves so this
// file does not match itself, and test files are skipped so a test may still name what it refuses.

const REPO = join(import.meta.dir, "..", "..");
const NEEDLE = ["backend-api", "transcribe"].join("/");

/** Every non-test TypeScript file under one folder of the repository, as a path relative to it. */
function sourceFiles(folder: string): string[] {
  const root = join(REPO, folder);
  const entries = readdirSync(root, { recursive: true, withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile() && /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name))
    .map((entry) => relative(REPO, join(entry.parentPath, entry.name)));
}

describe("speech borrows no other vendor's login (ADR 0192)", () => {
  test("no shipped file under bridge/ or cli/ names the private ChatGPT transcription endpoint", () => {
    const files = [...sourceFiles("bridge"), ...sourceFiles("cli")];
    // The walk found the tree, so an empty list cannot pass by accident.
    expect(files).toContain(join("bridge", "stt", "config.ts"));
    expect(files.filter((file) => readFileSync(join(REPO, file), "utf8").includes(NEEDLE))).toEqual([]);
  });
});
