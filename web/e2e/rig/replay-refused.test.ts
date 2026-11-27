// A refused recording (the recorder's personal-name guard, replay/stub.ts `refuse`): the case fails, nothing of it
// stays on disk, the refusal is kept in a log no run overwrites, and a clean recording is written as before.
// The "personal" word here is made up. A real user or host name never appears in this file.
import { mkdtempSync, readFileSync, readdirSync, rmSync, existsSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { costLines } from "./replay/report";
import { refusalMessage, startStub, type Stub, type StubStats } from "./replay/stub";
import type { TierPlan } from "./replay/tier";

const MADE_UP = "pondwordxyz";
const PLAN: TierPlan = { harness: "pi", leg: "solo", version: "1.3.0", tier: "live", record: true, reason: "r", model: "m", skill: "s" };

const piBody = (prompt: string): string => JSON.stringify({ model: "anthropic/claude-haiku-4.5", stream: true, system: "you are pi", tools: [{ name: "read" }], messages: [{ role: "user", content: [{ type: "text", text: prompt }] }] });
const delta = (text: string): string => JSON.stringify({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text } });

/** A local stand-in for OpenRouter: one stream, all events at once. */
async function fakeUpstream(): Promise<{ server: Server; origin: string }> {
  const server = createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.end(`event: content_block_delta\ndata: ${delta("hello")}\n\nevent: message_stop\ndata: {"type":"message_stop"}\n\n`);
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", () => done()));
  // SAFETY: a TCP listener's address() is an AddressInfo once `listen` has called back.
  return { server, origin: `http://127.0.0.1:${String((server.address() as AddressInfo).port)}` };
}

describe("a refused recording", () => {
  const cleanups: (() => Promise<void> | void)[] = [];
  afterEach(async () => {
    vi.useRealTimers();
    for (const fn of cleanups.splice(0).toReversed()) await fn();
  });

  async function setup(): Promise<{ root: string; refusedLog: string; origin: string }> {
    const root = mkdtempSync(join(tmpdir(), "refused-stub-"));
    const fake = await fakeUpstream();
    cleanups.push(() => rmSync(root, { recursive: true, force: true }));
    cleanups.push(() => new Promise<void>((done) => fake.server.close(() => done())));
    return { root, refusedLog: join(root, "kept", "refused-recordings.log"), origin: fake.origin };
  }

  const dirOf = (root: string): string => join(root, "pi", "1.3.0");
  const treeOf = (root: string): Record<string, string> => (existsSync(dirOf(root)) ? Object.fromEntries(readdirSync(dirOf(root)).map((name) => [name, readFileSync(join(dirOf(root), name), "utf8")])) : {});
  // SAFETY: meta.json is the stub's own JSON.stringify of a CassetteMeta (stub.ts writeMeta).
  const casesOf = (root: string): string[] => (JSON.parse(readFileSync(join(dirOf(root), "meta.json"), "utf8")) as { legs: { solo: { cases: string[] } } }).legs.solo.cases;

  /** A record run: each case asks once per prompt and gets its verdict; returns the stats before the stub closes. */
  async function run(env: { root: string; refusedLog: string; origin: string }, cases: Record<string, { prompts: string[]; verdict: string }>, log: string[] = []): Promise<StubStats> {
    const stub: Stub = await startStub({ root: env.root, leg: "solo", plans: { pi: PLAN }, literals: [], upstream: env.origin, refusedLog: env.refusedLog, personal: [MADE_UP], log: (line) => log.push(line) });
    for (const [caseId, { prompts, verdict }] of Object.entries(cases)) {
      stub.setCase(caseId);
      for (const prompt of prompts) await (await fetch(`http://127.0.0.1:${String(stub.port)}/pi-lead/api/v1/messages`, { method: "POST", headers: { "content-type": "application/json" }, body: piBody(prompt) })).text();
      await fetch(`http://127.0.0.1:${String(stub.port)}/_rig/verdict`, { method: "POST", body: JSON.stringify({ case: caseId, verdict }) });
    }
    // SAFETY: the stub's own JSON.stringify(stats()).
    const stats = (await (await fetch(`http://127.0.0.1:${String(stub.port)}/_rig/stats`)).json()) as StubStats;
    await stub.close();
    return stats;
  }

  it("a refused write fails the case and names the guard, not the value", async () => {
    const env = await setup();
    const log: string[] = [];
    const stats = await run(env, { "pi.a": { prompts: [`say hello to ${MADE_UP} now`], verdict: "fail" } }, log);
    // The stats carry the note the leg turns into a failed case (leg.ts stubMismatches).
    expect(stats.refused).toHaveLength(1);
    const [refusal] = stats.refused ?? [];
    expect(refusal).toMatchObject({ harness: "pi", version: "1.3.0", case: "pi.a", guard: "personal-name", kind: "the user name or host name of this machine", lines: 1 });
    expect(refusal?.message).toBe(refusalMessage("pi", "pi.a", 1));
    expect(refusal?.message).toContain("personal-name guard");
    expect(refusal?.message).toContain("the user name or host name of this machine");
    expect(refusal?.message).toContain("Mask it in the rig's literals");
    expect(refusal?.message).toContain("remove it from the source text");
    // Never the value, never the text around it: not in the note, the stats, the log lines or the cost line.
    const everything = [JSON.stringify(stats), log.join("\n"), costLines({ tiers: { pi: PLAN }, stub: stats, turns: {} }).join("\n")].join("\n");
    expect(everything).not.toContain(MADE_UP);
    expect(everything).not.toContain("say hello");
    expect(costLines({ tiers: { pi: PLAN }, stub: stats, turns: {} })).toContain("RECORDING REFUSED: pi pi.a: the user name or host name of this machine, 1 line(s); nothing of it was kept (results/refused-recordings.log)");
  });

  it("a refused case leaves no file and is not listed", async () => {
    const env = await setup();
    // pi.a asks twice, and only the second prompt holds the value: the first entry is written, then dropped again.
    // pi.b is clean and stays. A case with no refusal is not touched.
    const stats = await run(env, { "pi.a": { prompts: ["first, clean", `second holds ${MADE_UP}`], verdict: "fail" }, "pi.b": { prompts: ["clean b"], verdict: "pass" } });
    expect(readdirSync(dirOf(env.root)).toSorted()).toEqual(["meta.json", "pi.b.jsonl"]);
    expect(casesOf(env.root)).toEqual(["pi.b"]);
    expect(stats.written?.map((f) => f.split("/").at(-1))).toEqual(["pi.b.jsonl"]);
    expect(stats.harnesses.pi?.recorded).toBe(1);
    expect(stats.refused?.map((r) => r.case)).toEqual(["pi.a"]);
    // A passing verdict from a leg that did not read the refusal cannot bring the case back either.
    const again = await run(env, { "pi.a": { prompts: [`third holds ${MADE_UP}`], verdict: "pass" } });
    expect(readdirSync(dirOf(env.root)).toSorted()).toEqual(["meta.json", "pi.b.jsonl"]);
    expect(casesOf(env.root)).toEqual(["pi.b"]);
    expect(again.refused).toHaveLength(1);
  });

  it("a refused case brings back an earlier good recording, as it was", async () => {
    const env = await setup();
    await run(env, { "pi.a": { prompts: ["good a"], verdict: "pass" } });
    const before = treeOf(env.root)["pi.a.jsonl"];
    expect(before).toContain("good a");
    await new Promise((done) => setTimeout(done, 5));
    await run(env, { "pi.a": { prompts: [`worse a ${MADE_UP}`], verdict: "fail" } });
    expect(treeOf(env.root)["pi.a.jsonl"]).toBe(before);
    expect(casesOf(env.root)).toEqual(["pi.a"]);
  });

  it("the refusal is appended to the kept log", async () => {
    const env = await setup();
    await run(env, { "pi.a": { prompts: [`one ${MADE_UP}`, "two"], verdict: "fail" }, "pi.c": { prompts: [`${MADE_UP} again`], verdict: "fail" } });
    const first = readFileSync(env.refusedLog, "utf8");
    const rows = first.trimEnd().split("\n");
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z refused case=pi\.a harness=pi version=1\.3\.0 leg=solo guard=personal-name kind="the user name or host name of this machine" lines=\d+$/u);
    expect(rows[1]).toContain("case=pi.c");
    // The next run (a new stub, as a new rig) appends; it does not overwrite.
    await run(env, { "pi.a": { prompts: [`again ${MADE_UP}`], verdict: "fail" } });
    const second = readFileSync(env.refusedLog, "utf8");
    expect(second.startsWith(first)).toBe(true);
    expect(second.trimEnd().split("\n")).toHaveLength(3);
    expect(second).not.toContain(MADE_UP);
    expect(second).not.toContain("again");
  });

  it("a clean case writes the same bytes as before", async () => {
    // Golden text captured with the recorder as it was before this change (staging head 6fdb8931b), the clock frozen.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-27T10:00:00.000Z"));
    const env = await setup();
    const stats = await run(env, { "pi.a": { prompts: ["good a"], verdict: "pass" } });
    expect(stats.refused).toEqual([]);
    expect(existsSync(env.refusedLog)).toBe(false);
    expect(treeOf(env.root)).toEqual(GOLDEN);
  });
});

const GOLDEN = {
  "meta.json": "{\n  \"v\": 1,\n  \"harness\": \"pi\",\n  \"version\": \"1.3.0\",\n  \"legs\": {\n    \"solo\": {\n      \"model\": \"m\",\n      \"skill\": \"s\",\n      \"recordedAt\": \"2026-11-27T10:00:00.000Z\",\n      \"cases\": [\n        \"pi.a\"\n      ]\n    }\n  }\n}\n",
  "pi.a.jsonl": "{\"v\":1,\"harness\":\"pi\",\"version\":\"1.3.0\",\"case\":\"pi.a\",\"leg\":\"solo\",\"recordedAt\":\"2026-11-27T10:00:00.000Z\"}\n{\"kind\":\"turn\",\"machine\":\"lead\",\"ordinal\":0,\"request\":{\"api\":\"anthropic\",\"model\":\"anthropic/claude-haiku-4.5\",\"stream\":true,\"tools\":[\"read\"],\"prompt\":\"good a\",\"tail\":[],\"path\":\"/api/v1/messages\",\"digest\":\"e657fa49ef04d4bb\"},\"response\":{\"status\":200,\"contentType\":\"text/event-stream\",\"events\":[{\"ms\":0,\"event\":\"content_block_delta\",\"data\":\"{\\\"type\\\":\\\"content_block_delta\\\",\\\"index\\\":0,\\\"delta\\\":{\\\"type\\\":\\\"text_delta\\\",\\\"text\\\":\\\"hello\\\"}}\"},{\"ms\":0,\"event\":\"message_stop\",\"data\":\"{\\\"type\\\":\\\"message_stop\\\"}\"}]}}\n"
};
