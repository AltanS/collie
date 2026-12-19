import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { claudeJournal, ClaudeTranscriptSource } from "./claude.ts";

// Herdr can keep an agent_session id it restored from an earlier life of a pane and ignore the one a
// fresh start or `/clear` announces. Claude writes `<config dir>/sessions/<pid>.json` for every
// running process and keeps it current, so `reconcile` swaps the stale id for the live session the
// pane's folder holds — only when exactly one live process sits there.
describe("ClaudeTranscriptSource.reconcile", () => {
  const dirs: string[] = [];
  afterEach(async () => {
    for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true });
  });

  const CWD = "/home/you/proj";
  const STALE = "5efcda4f-009c-4e07-a87e-e9a199a4c795";
  const LIVE = "0fed4b19-108c-442a-b8b1-25bb6bf455f1";
  const OTHER = "d105bb92-1111-4222-8333-444455556666";
  const alive = (): boolean => true;

  /** A config dir with `projects/` (the root the adapter is given) and a `sessions/` of `files`. */
  async function configDir(files: Record<string, string>): Promise<string> {
    const base = await realpath(await mkdtemp(join(tmpdir(), "collie-claude-")));
    dirs.push(base);
    await mkdir(join(base, "projects"), { recursive: true });
    await mkdir(join(base, "sessions"), { recursive: true });
    for (const [name, text] of Object.entries(files)) await writeFile(join(base, "sessions", name), text);
    return join(base, "projects");
  }

  const row = (pid: number, sessionId: string, cwd = CWD): string => JSON.stringify({ pid, sessionId, cwd });
  const id = (value: string) => ({ kind: "id" as const, value });

  test("a stale reported id gives way to the one live session in the pane's cwd", async () => {
    const root = await configDir({ "4242.json": row(4242, LIVE) });
    const src = new ClaudeTranscriptSource(root, alive);
    expect(await src.reconcile(id(STALE), CWD)).toEqual(id(LIVE));
  });

  test("a reported id that is a live session in the cwd stands", async () => {
    const root = await configDir({ "1.json": row(1, LIVE), "2.json": row(2, OTHER) });
    const src = new ClaudeTranscriptSource(root, alive);
    expect(await src.reconcile(id(LIVE), CWD)).toEqual(id(LIVE));
  });

  test("two live sessions in the cwd are ambiguous, so the reported id stands", async () => {
    const root = await configDir({ "1.json": row(1, LIVE), "2.json": row(2, OTHER) });
    const src = new ClaudeTranscriptSource(root, alive);
    expect(await src.reconcile(id(STALE), CWD)).toEqual(id(STALE));
  });

  test("a session in another folder is not a match", async () => {
    const root = await configDir({ "1.json": row(1, LIVE, "/home/you/elsewhere") });
    const src = new ClaudeTranscriptSource(root, alive);
    expect(await src.reconcile(id(STALE), CWD)).toEqual(id(STALE));
  });

  test("a trailing slash on either side still names the same folder", async () => {
    const root = await configDir({ "1.json": row(1, LIVE, `${CWD}/`) });
    const src = new ClaudeTranscriptSource(root, alive);
    expect(await src.reconcile(id(STALE), CWD)).toEqual(id(LIVE));
  });

  test("a headless run in the same folder is not the pane's session", async () => {
    const headless = JSON.stringify({ pid: 1, sessionId: LIVE, cwd: CWD, kind: "sdk-cli" });
    const root = await configDir({ "1.json": headless });
    const src = new ClaudeTranscriptSource(root, alive);
    expect(await src.reconcile(id(STALE), CWD)).toEqual(id(STALE));
  });

  test("an interactive row is a match", async () => {
    const interactive = JSON.stringify({ pid: 1, sessionId: LIVE, cwd: CWD, kind: "interactive" });
    const root = await configDir({ "1.json": interactive });
    const src = new ClaudeTranscriptSource(root, alive);
    expect(await src.reconcile(id(STALE), CWD)).toEqual(id(LIVE));
  });

  test("a row whose process is gone is ignored", async () => {
    const root = await configDir({ "1.json": row(1, LIVE) });
    const src = new ClaudeTranscriptSource(root, () => false);
    expect(await src.reconcile(id(STALE), CWD)).toEqual(id(STALE));
  });

  test("a missing sessions dir leaves the reported id alone", async () => {
    const root = join(await realpath(await mkdtemp(join(tmpdir(), "collie-claude-"))), "projects");
    dirs.push(join(root, ".."));
    const src = new ClaudeTranscriptSource(root, alive);
    expect(await src.reconcile(id(STALE), CWD)).toEqual(id(STALE));
  });

  test("malformed, oversized and non-json rows are skipped without throwing", async () => {
    const root = await configDir({
      "1.json": "not json",
      "2.json": JSON.stringify({ pid: 2, sessionId: "not-a-uuid", cwd: CWD }),
      "3.json": JSON.stringify({ pid: "3", sessionId: LIVE, cwd: CWD }),
      "4.json": JSON.stringify({ pid: 4, sessionId: LIVE }),
      "5.json": JSON.stringify([1, 2]),
      "6.json": ` ${"x".repeat(70 * 1024)}`,
      "notes.txt": row(7, LIVE),
    });
    const src = new ClaudeTranscriptSource(root, alive);
    expect(await src.reconcile(id(STALE), CWD)).toEqual(id(STALE));
  });

  test("a path-kind ref passes through untouched", async () => {
    const root = await configDir({ "1.json": row(1, LIVE) });
    const src = new ClaudeTranscriptSource(root, alive);
    const ref = { kind: "path" as const, value: "/x/y.jsonl" };
    expect(await src.reconcile(ref, CWD)).toEqual(ref);
  });

  test("each config dir's sessions are searched, so a second profile can supply the live id", async () => {
    const first = await configDir({});
    const second = await configDir({ "9.json": row(9, LIVE) });
    const src = new ClaudeTranscriptSource([first, second], alive);
    expect(await src.reconcile(id(STALE), CWD)).toEqual(id(LIVE));
  });

  test("the claude adapter wires reconcile to its source", async () => {
    const root = await configDir({ "1.json": row(1, LIVE) });
    const adapter = claudeJournal(root);
    expect(adapter.reconcile).toBeDefined();
  });
});
