import { describe, expect, it } from "bun:test";

import { basename, join } from "node:path";

import type { JsonObject, JsonValue } from "./json.ts";

import {
  accountWindowsDoctorLine,
  AccountWindows,
  ASK_EVERY_MS,
  BACKOFF,
  codexAccountSource,
  codexReadingFromTail,
  defaultAccountSources,
  isTurnEnd,
  MAX_CUSTOM_CONFIG_DIRS,
  parseCodexRateLimits,
  POKE_EVERY_MS,
  STALE_AFTER_MS,
  type AccountReading,
  type AccountSeams,
  type AccountSource,
} from "./account-windows.ts";
import { ACCOUNT_WINDOWS_DEFAULT, accountWindowsProblem, parseAccountWindowsSetting } from "./account-windows-setting.ts";
import type { AgentView } from "./types.ts";

const NOW = 1_800_000_000_000;
const HOME = "/home/op";
const RESET_5H = "2027-01-15T10:00:00.000Z";
const RESET_7D = "2027-01-20T10:00:00.000Z";

function pane(agent: string, kind: "agent" | "shell" = "agent"): AgentView {
  // SAFETY: the service reads `agent` and `kind` and nothing else off a pane.
  return { agent, kind } as AgentView;
}

// ── The service ─────────────────────────────────────────────────────────────────────────────────

const READING: AccountReading = {
  limits: [
    { window: "5h", used: 12.5, resetsAt: Date.parse(RESET_5H) },
    { window: "7d", used: 40, resetsAt: Date.parse(RESET_7D) },
  ],
};

/** A fake local source: answers from a queue (a reading, a miss, a throw or a held read) and counts each read. */
function fakeSource(harness = "codex") {
  const answers: Array<AccountReading | "miss" | "throw" | "hold"> = [];
  let reads = 0;
  let release: (() => void) | null = null;
  const source: AccountSource = {
    harness,
    read: async () => {
      reads += 1;
      const next = answers.shift() ?? READING;
      if (next === "throw") throw new Error("EIO");
      if (next === "miss") return { ok: false, reason: "no session file in the last 2 hours" };
      if (next === "hold") {
        await new Promise<void>((resolve) => {
          release = resolve;
        });
        return { ok: true, reading: READING };
      }
      return { ok: true, reading: next };
    },
  };
  return { source, answers, reads: () => reads, release: () => release?.() };
}

function service(opts: { enabled?: boolean } = {}) {
  const clock = { now: NOW };
  const fake = fakeSource();
  const lines: string[] = [];
  const windows = new AccountWindows({ enabled: opts.enabled ?? true, sources: [fake.source], now: () => clock.now, log: (line) => lines.push(line) });
  return { windows, fake, clock, lines };
}

describe("AccountWindows", () => {
  it("reads nothing while no pane of the harness exists", async () => {
    const { windows, fake } = service();
    windows.observe([pane("claude"), pane("codex", "shell")], "main");
    windows.poke("codex");
    await windows.settled();
    expect(fake.reads()).toBe(0);
    expect(windows.limits("codex")).toBeUndefined();
  });

  it("reads once when a pane appears, and draws the windows", async () => {
    const { windows, fake } = service();
    windows.observe([pane("codex")], "main");
    windows.observe([pane("codex")], "main");
    await windows.settled();
    expect(fake.reads()).toBe(1);
    expect(windows.limits("codex")).toEqual(READING.limits);
  });

  it("reads again every five minutes while the pane stays, and not before", async () => {
    const { windows, fake, clock } = service();
    windows.observe([pane("codex")], "main");
    await windows.settled();
    clock.now += ASK_EVERY_MS - 1;
    windows.observe([pane("codex")], "main");
    await windows.settled();
    expect(fake.reads()).toBe(1);
    clock.now += 1;
    windows.observe([pane("codex")], "main");
    await windows.settled();
    expect(fake.reads()).toBe(2);
  });

  it("a turn's end reads at most once in five minutes", async () => {
    const { windows, fake, clock } = service();
    windows.observe([pane("codex")], "main");
    await windows.settled();
    windows.poke("codex");
    await windows.settled();
    expect(fake.reads()).toBe(1);
    clock.now += POKE_EVERY_MS - 1;
    windows.poke("codex");
    await windows.settled();
    expect(fake.reads()).toBe(1);
    clock.now += 1;
    windows.poke("codex");
    windows.poke("codex");
    await windows.settled();
    expect(fake.reads()).toBe(2);
    windows.poke("claude");
    await windows.settled();
    expect(fake.reads()).toBe(2);
  });

  it("keeps one read in flight per harness", async () => {
    const { windows, fake, clock } = service();
    fake.answers.push("hold");
    windows.observe([pane("codex")], "main");
    clock.now += ASK_EVERY_MS;
    windows.observe([pane("codex")], "main");
    windows.poke("codex");
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(fake.reads()).toBe(1);
    fake.release();
    await windows.settled();
    expect(windows.limits("codex")?.length).toBe(2);
  });

  it("one mux session's poll does not forget another session's pane", async () => {
    const { windows, fake, clock } = service();
    windows.observe([pane("codex")], "a");
    await windows.settled();
    windows.observe([], "b");
    clock.now += POKE_EVERY_MS;
    windows.poke("codex");
    await windows.settled();
    expect(fake.reads()).toBe(2);
    windows.observe([], "a");
    clock.now += POKE_EVERY_MS;
    windows.poke("codex");
    await windows.settled();
    expect(fake.reads()).toBe(2);
  });

  it("keeps the reading on a miss or a throw, says so once, and waits a minute", async () => {
    const { windows, fake, clock, lines } = service();
    windows.observe([pane("codex")], "main");
    await windows.settled();
    clock.now += ASK_EVERY_MS;
    fake.answers.push("miss", "throw");
    windows.observe([pane("codex")], "main");
    await windows.settled();
    expect(windows.limits("codex")?.length).toBe(2);
    clock.now += BACKOFF.none - 1;
    windows.poke("codex");
    await windows.settled();
    expect(fake.reads()).toBe(2);
    clock.now += ASK_EVERY_MS;
    windows.observe([pane("codex")], "main");
    await windows.settled();
    expect(fake.reads()).toBe(3);
    expect(lines).toEqual([
      "[usage] account windows, codex: no windows read (no session file in the last 2 hours)",
      "[usage] account windows, codex: no windows read (unreadable)",
    ]);
  });

  it("does not draw a reading older than 20 minutes", async () => {
    const { windows, clock } = service();
    windows.observe([pane("codex")], "main");
    await windows.settled();
    clock.now += STALE_AFTER_MS;
    expect(windows.limits("codex")?.length).toBe(2);
    clock.now += 1;
    expect(windows.limits("codex")).toBeUndefined();
  });

  it("drops a window whose reset has passed, and an account without windows draws nothing", async () => {
    const { windows, fake, clock } = service();
    fake.answers.push({ limits: [{ window: "5h", used: 5, resetsAt: NOW + 1000 }, { window: "7d", used: 6, resetsAt: Date.parse(RESET_7D) }] });
    windows.observe([pane("codex")], "main");
    await windows.settled();
    expect(windows.limits("codex")?.map((l) => l.window)).toEqual(["5h", "7d"]);
    clock.now += 1000;
    expect(windows.limits("codex")?.map((l) => l.window)).toEqual(["7d"]);
    const empty = service();
    empty.fake.answers.push({ limits: [] });
    empty.windows.observe([pane("codex")], "main");
    await empty.windows.settled();
    expect(empty.windows.limits("codex")).toBeUndefined();
  });

  it("off reads nothing and draws nothing", async () => {
    const { windows, fake } = service({ enabled: false });
    windows.observe([pane("codex")], "main");
    windows.poke("codex");
    await windows.settled();
    expect(fake.reads()).toBe(0);
    expect(windows.limits("codex")).toBeUndefined();
  });
});

describe("the source table", () => {
  const seams: AccountSeams = { env: {}, home: HOME, list: async () => [], tail: async () => null, now: () => NOW };

  it("has a source for Codex only: Claude's windows come from the statusLine, and no source reads a login", () => {
    expect(defaultAccountSources(seams).map((s) => s.harness)).toEqual(["codex"]);
    expect(defaultAccountSources(seams, ["claude", "codex", "opencode", "grok"]).map((s) => s.harness)).toEqual(["codex"]);
    expect(defaultAccountSources(seams, ["claude"])).toEqual([]);
    expect(defaultAccountSources(seams, [])).toEqual([]);
  });
});

describe("isTurnEnd", () => {
  it("is a working or blocked pane settling into idle or done", () => {
    expect(isTurnEnd("working", "idle")).toBe(true);
    expect(isTurnEnd("working", "done")).toBe(true);
    expect(isTurnEnd("blocked", "idle")).toBe(true);
    expect(isTurnEnd("done", "idle")).toBe(false);
    expect(isTurnEnd("idle", "working")).toBe(false);
    expect(isTurnEnd("working", "blocked")).toBe(false);
  });
});

describe("the doctor line", () => {
  const line = (raw: string | undefined, env: Record<string, string> = {}) => accountWindowsDoctorLine(parseAccountWindowsSetting(raw), env, HOME);
  const CLAUDE = "claude: from the wrapped statusLine, whatever COLLIE_ACCOUNT_WINDOWS says; no login is read";
  const CODEX_ON = "codex: on (reads ~/.codex/sessions; no login is read)";

  it("by default names Claude's statusLine road and Codex on, and no login file and no host", () => {
    for (const raw of [undefined, "1", "on", "all", "codex", "claude,codex"]) expect(line(raw)).toBe(`${CLAUDE}; ${CODEX_ON}`);
    expect(line(undefined)).not.toMatch(/credentials|auth\.json|anthropic|Keychain/);
  });

  it("follows CODEX_HOME", () => {
    expect(line(undefined, { CODEX_HOME: "/c" })).toBe(`${CLAUDE}; codex: on (reads ${join("/c", "sessions")}; no login is read)`);
  });

  it("off turns Codex off and leaves Claude's statusLine windows as they are", () => {
    for (const off of ["0", "off", "false", "no"]) {
      expect(line(off)).toBe(`${CLAUDE}; codex: off (turned off by COLLIE_ACCOUNT_WINDOWS: no session file is read)`);
    }
  });

  it("a list without codex turns Codex off; claude in it changes nothing and draws no warning", () => {
    expect(line("claude")).toBe(`${CLAUDE}; codex: off (not in your list)`);
  });

  it("names a removed id: ignored, because Collie no longer reads another program's login", () => {
    const text = line("codex,opencode,grok");
    expect(text).toStartWith(`${CLAUDE}; ${CODEX_ON}`);
    expect(text).toContain(`COLLIE_ACCOUNT_WINDOWS: "opencode", "grok" ignored: removed, because Collie no longer reads another program's login`);
    expect(line("grok")).toStartWith(`${CLAUDE}; codex: off (not in your list)`);
  });

  it("names an unknown id, says it was ignored and keeps only the known ids on", () => {
    const text = line("codex,gork");
    expect(text).toContain(CODEX_ON);
    expect(text).toContain('COLLIE_ACCOUNT_WINDOWS: unknown id "gork" ignored');
    expect(line("gork")).toContain("codex: off (not in your list)");
  });
});

describe("the COLLIE_ACCOUNT_WINDOWS setting", () => {
  const harnesses = (raw: string | undefined) => parseAccountWindowsSetting(raw).harnesses;

  it("unset, blank and the on words are the default set, exactly claude and codex", () => {
    expect([...ACCOUNT_WINDOWS_DEFAULT]).toEqual(["claude", "codex"]);
    for (const raw of [undefined, "", "   "]) expect(parseAccountWindowsSetting(raw)).toEqual({ form: "unset", harnesses: ["claude", "codex"], unknown: [], removed: [] });
    for (const on of ["1", "on", "true", "yes", "ON", " Yes "]) {
      expect(parseAccountWindowsSetting(on)).toEqual({ form: "on", harnesses: ["claude", "codex"], unknown: [], removed: [] });
    }
  });

  it("the off words turn everything off", () => {
    for (const off of ["0", "off", "false", "no", "OFF", " False "]) {
      expect(parseAccountWindowsSetting(off)).toEqual({ form: "off", harnesses: [], unknown: [], removed: [] });
    }
  });

  it("all is every harness there is: claude and codex", () => {
    for (const all of ["all", "ALL", " all "]) expect(harnesses(all)).toEqual(["claude", "codex"]);
    expect(parseAccountWindowsSetting("all").form).toBe("all");
  });

  it("a list names harnesses: trimmed, case-insensitive, deduplicated, in table order", () => {
    expect(harnesses("codex,claude")).toEqual(["claude", "codex"]);
    expect(harnesses(" CODEX , codex,")).toEqual(["codex"]);
    expect(parseAccountWindowsSetting("claude").form).toBe("list");
  });

  it("opencode, opencode-go and grok are removed: dropped, named apart from a typo, and they turn nothing on", () => {
    const read = parseAccountWindowsSetting("Grok, claude ,opencode,opencode-go,grok");
    expect(read).toEqual({ form: "list", harnesses: ["claude"], unknown: [], removed: ["grok", "opencode", "opencode-go"] });
    expect(harnesses("opencode")).toEqual([]);
    expect(accountWindowsProblem(read)).toBe(
      '"grok", "opencode", "opencode-go" ignored: removed, because Collie no longer reads another program\'s login',
    );
  });

  it("an unknown id is dropped and named; only the known ids are on, so a typo never turns a source on", () => {
    const read = parseAccountWindowsSetting("claude,gork");
    expect(read).toEqual({ form: "list", harnesses: ["claude"], unknown: ["gork"], removed: [] });
    expect(parseAccountWindowsSetting("gork").harnesses).toEqual([]);
    expect(accountWindowsProblem(read)).toContain('unknown id "gork"');
    expect(parseAccountWindowsSetting("codex,off").unknown).toEqual(["off"]);
    expect(parseAccountWindowsSetting("nope,more").unknown).toEqual(["nope", "more"]);
    expect(parseAccountWindowsSetting(",").unknown).toEqual([","]);
    expect(accountWindowsProblem(parseAccountWindowsSetting("claude"))).toBeNull();
    expect(accountWindowsProblem(parseAccountWindowsSetting("grok,gork"))).toContain('ignored: removed, because Collie no longer reads another program\'s login; unknown id "gork" ignored');
  });
});

// ── Codex ───────────────────────────────────────────────────────────────────────────────────────
// Shapes from a third-party reader (CodexBar), unverified live on 2026-10-24.

const RESET_SEC = Math.floor(Date.parse(RESET_5H) / 1000);
const RESET_WEEK_SEC = Math.floor(Date.parse(RESET_7D) / 1000);

function tokenCount(rateLimits: JsonValue, type = "token_count"): string {
  return JSON.stringify({ timestamp: "2026-10-24T09:00:00.000Z", type: "event_msg", payload: { type, info: null, rate_limits: rateLimits } });
}

function chatgptLimits(unit: number): JsonObject {
  return {
    limit_id: "codex",
    primary: { used_percent: 41.5, window_minutes: 300, resets_at: RESET_SEC * unit },
    secondary: { used_percent: 7, window_minutes: 10_080, resets_at: RESET_WEEK_SEC * unit },
  };
}

describe("Codex rate_limits", () => {
  it("reads primary as 5h and secondary as 7d, resets in seconds", () => {
    expect(parseCodexRateLimits(chatgptLimits(1))).toEqual({
      limits: [
        { window: "5h", used: 41.5, resetsAt: RESET_SEC * 1000 },
        { window: "7d", used: 7, resetsAt: RESET_WEEK_SEC * 1000 },
      ],
    });
  });

  it("reads a reset in milliseconds by its magnitude", () => {
    expect(parseCodexRateLimits(chatgptLimits(1000))?.limits.map((l) => l.resetsAt)).toEqual([RESET_SEC * 1000, RESET_WEEK_SEC * 1000]);
  });

  it("keeps a window of another length under a length key, and draws it", () => {
    const reading = parseCodexRateLimits({ primary: { used_percent: 10, window_minutes: 60, resets_at: RESET_SEC }, secondary: { used_percent: 20, window_minutes: 43_200 } });
    expect(reading).toEqual({ limits: [{ window: "1h", used: 10, resetsAt: RESET_SEC * 1000 }, { window: "30d", used: 20 }] });
  });

  it("orders 5h and 7d first, then the other lengths by key", () => {
    const reading = parseCodexRateLimits({ primary: { used_percent: 10, window_minutes: 43_200 }, secondary: { used_percent: 20, window_minutes: 300 } });
    expect(reading?.limits.map((l) => l.window)).toEqual(["5h", "30d"]);
  });

  it("takes every field as optional: a window without minutes or percent is skipped", () => {
    expect(parseCodexRateLimits({ primary: { used_percent: 10 }, secondary: { window_minutes: 10_080 } })).toBeNull();
    expect(parseCodexRateLimits({ secondary: { used_percent: 3, window_minutes: 10_080 } })).toEqual({
      limits: [{ window: "7d", used: 3 }],
    });
  });

  it("reads an API-key login (null windows) and a stray shape as nothing", () => {
    expect(parseCodexRateLimits({ limit_id: "codex", primary: null, secondary: null })).toBeNull();
    expect(parseCodexRateLimits(null)).toBeNull();
    expect(parseCodexRateLimits("x")).toBeNull();
    expect(parseCodexRateLimits({ primary: { used_percent: "9", window_minutes: 300 } })).toBeNull();
  });

  it("walks a rollout tail from the end to the newest event with windows, skipping nulls, other events and a cut first line", () => {
    const text = [
      '"cut_line_from_a_tail": 1}',
      tokenCount(chatgptLimits(1)),
      JSON.stringify({ type: "event_msg", payload: { type: "agent_message", message: "token_count" } }),
      tokenCount({ primary: null, secondary: null }),
      "not json but mentions token_count",
      JSON.stringify({ type: "response_item", payload: { type: "token_count", rate_limits: chatgptLimits(1) } }),
      "",
    ].join("\n");
    expect(codexReadingFromTail(text)?.limits[0]).toEqual({ window: "5h", used: 41.5, resetsAt: RESET_SEC * 1000 });
    expect(codexReadingFromTail([tokenCount({ primary: null, secondary: null }), tokenCount(null)].join("\n"))).toBeNull();
  });
});

describe("the Codex source", () => {
  const root = join(HOME, ".codex", "sessions");
  const today = new Date(NOW);
  const pad = (n: number): string => String(n).padStart(2, "0");
  const dayDir = (date: Date): string => join(root, String(date.getFullYear()), pad(date.getMonth() + 1), pad(date.getDate()));

  interface FakeFile {
    name: string;
    ageMs: number;
    text: string;
    file?: boolean;
  }

  function machine(folders: Record<string, FakeFile[]>, env: Record<string, string> = {}) {
    const tails: string[] = [];
    const listed: string[] = [];
    const seams: AccountSeams = {
      env,
      home: HOME,
      list: async (path) => {
        listed.push(path);
        return (folders[path] ?? []).map((f) => ({ name: f.name, file: f.file ?? true, mtimeMs: NOW - f.ageMs }));
      },
      tail: async (path, maxBytes) => {
        tails.push(`${path}:${String(maxBytes)}`);
        for (const files of Object.values(folders)) for (const f of files) if (path.endsWith(f.name)) return f.text;
        return null;
      },
      now: () => NOW,
    };
    return { seams, tails, listed };
  }

  const MIN = 60_000;

  it("reads the newest recent rollout file's last 256 KiB and stops at the first that has windows", async () => {
    const m = machine({
      [dayDir(today)]: [
        { name: "rollout-a.jsonl", ageMs: 30 * MIN, text: tokenCount({ primary: null, secondary: null }) },
        { name: "rollout-b.jsonl", ageMs: 5 * MIN, text: tokenCount(chatgptLimits(1)) },
        { name: "rollout-c.jsonl", ageMs: 20 * MIN, text: tokenCount({ primary: { used_percent: 99, window_minutes: 300 } }) },
      ],
    });
    const source = codexAccountSource(m.seams);
    const answer = await source.read();
    expect(answer).toEqual({
      ok: true,
      reading: {
        limits: [
          { window: "5h", used: 41.5, resetsAt: RESET_SEC * 1000 },
          { window: "7d", used: 7, resetsAt: RESET_WEEK_SEC * 1000 },
        ],
      },
    });
    expect(m.tails).toEqual([`${join(dayDir(today), "rollout-b.jsonl")}:262144`]);
  });

  it("reads at most three files, newest first, and looks only at today and yesterday", async () => {
    const files = [1, 2, 3, 4, 5].map((n) => ({ name: `rollout-${String(n)}.jsonl`, ageMs: n * MIN, text: tokenCount({ primary: null, secondary: null }) }));
    const m = machine({ [dayDir(today)]: files });
    const source = codexAccountSource(m.seams);
    expect(await source.read()).toEqual({ ok: false, reason: "no subscription limits in the newest session files" });
    expect(m.tails.map((t) => basename(t.slice(0, t.lastIndexOf(":"))))).toEqual(["rollout-1.jsonl", "rollout-2.jsonl", "rollout-3.jsonl"]);
    const yesterday = new Date(NOW - 86_400_000);
    expect(m.listed).toContain(dayDir(yesterday));
    expect(m.listed.every((p) => p.startsWith(root))).toBe(true);
    expect(m.listed.length).toBeLessThanOrEqual(4);
  });

  it("finds yesterday's folder too, and ignores files older than two hours, other names and non-files", async () => {
    const yesterday = new Date(NOW - 86_400_000);
    const m = machine({
      [dayDir(today)]: [
        { name: "rollout-old.jsonl", ageMs: 121 * MIN, text: tokenCount(chatgptLimits(1)) },
        { name: "notes.jsonl", ageMs: MIN, text: tokenCount(chatgptLimits(1)) },
        { name: "rollout-dir.jsonl", ageMs: MIN, text: tokenCount(chatgptLimits(1)), file: false },
      ],
      [dayDir(yesterday)]: [{ name: "rollout-late.jsonl", ageMs: 90 * MIN, text: tokenCount(chatgptLimits(1000)) }],
    });
    const source = codexAccountSource(m.seams);
    const answer = await source.read();
    expect(answer.ok).toBe(true);
    expect(m.tails).toEqual([`${join(dayDir(yesterday), "rollout-late.jsonl")}:262144`]);
  });

  it("says why when there is no recent file, and reads nothing", async () => {
    const m = machine({});
    const source = codexAccountSource(m.seams);
    expect(await source.read()).toEqual({ ok: false, reason: "no session file in the last 2 hours" });
    expect(m.tails).toEqual([]);
  });

  it("follows CODEX_HOME", async () => {
    const m = machine({}, { CODEX_HOME: "/elsewhere" });
    const source = codexAccountSource(m.seams);
    await source.read();
    expect(m.listed.every((p) => p.startsWith(join("/elsewhere", "sessions")))).toBe(true);
  });

  it("serves the windows through the service", async () => {
    const m = machine({ [dayDir(today)]: [{ name: "rollout-b.jsonl", ageMs: MIN, text: tokenCount(chatgptLimits(1)) }] });
    const windows = new AccountWindows({ enabled: true, sources: [codexAccountSource(m.seams)], now: () => NOW });
    windows.observe([pane("codex")], "main");
    await windows.settled();
    expect(windows.limits("codex")?.map((l) => l.window)).toEqual(["5h", "7d"]);
  });

  it("an API-key Codex draws nothing, says so once, and looks again after a minute", async () => {
    const m = machine({ [dayDir(today)]: [{ name: "rollout-b.jsonl", ageMs: MIN, text: tokenCount({ primary: null, secondary: null }) }] });
    const lines: string[] = [];
    const clock = { now: NOW };
    const windows = new AccountWindows({
      enabled: true,
      sources: [codexAccountSource({ ...m.seams, now: () => clock.now })],
      now: () => clock.now,
      log: (line) => lines.push(line),
    });
    windows.observe([pane("codex")], "main");
    await windows.settled();
    windows.observe([pane("codex")], "main");
    await windows.settled();
    expect(m.tails.length).toBe(1);
    clock.now += BACKOFF.none;
    windows.observe([pane("codex")], "main");
    await windows.settled();
    expect(m.tails.length).toBe(2);
    expect(windows.limits("codex")).toBeUndefined();
    expect(lines).toEqual(["[usage] account windows, codex: no windows read (no subscription limits in the newest session files)"]);
  });
});

describe("per-folder accounts for Codex", () => {
  const MIN = 60_000;
  const clock = { now: NOW };
  const today = new Date(NOW);
  const pad = (n: number): string => String(n).padStart(2, "0");
  const dayOf = (root: string): string => join(root, String(today.getFullYear()), pad(today.getMonth() + 1), pad(today.getDate()));
  const rollout = (used: number): string =>
    tokenCount({ primary: { used_percent: used, window_minutes: 300, resets_at: RESET_SEC }, secondary: null });

  /** A machine whose Codex homes hold one fresh rollout file each; `reads` counts the folder listings per sessions root. */
  function codexMachine(homes: Record<string, number>, env: Record<string, string> = {}) {
    const reads: string[] = [];
    const roots = new Map(Object.entries(homes).map(([home, used]) => [dayOf(join(home, "sessions")), { home, used }]));
    const seams: AccountSeams = {
      env,
      home: HOME,
      list: async (path) => {
        reads.push(path);
        return roots.has(path) ? [{ name: "rollout-x.jsonl", file: true, mtimeMs: NOW - MIN }] : [];
      },
      tail: async (path) => {
        for (const [day, entry] of roots) if (path.startsWith(day)) return rollout(entry.used);
        return null;
      },
      now: () => clock.now,
    };
    return { seams, reads };
  }

  const codexService = (seams: AccountSeams) => new AccountWindows({ enabled: true, sources: [codexAccountSource(seams)], now: () => clock.now });

  const DEFAULT_HOME = join(HOME, ".codex");
  const WORK = "/accounts/codex-work";
  const SIDE = "/accounts/codex-side";

  it("gives two Codex folders two readings, and the default folder the base source's", async () => {
    clock.now = NOW;
    const { seams } = codexMachine({ [DEFAULT_HOME]: 11, [WORK]: 22, [SIDE]: 33 });
    const windows = codexService(seams);
    windows.observe([pane("codex")], "main");
    windows.observeConfigDirs("codex", new Set([WORK, SIDE]), "main");
    expect(windows.limits("codex", WORK)).toBeUndefined();
    await windows.settled();
    expect(windows.limits("codex")?.[0]?.used).toBe(11);
    expect(windows.limits("codex", WORK)?.[0]?.used).toBe(22);
    expect(windows.limits("codex", SIDE)?.[0]?.used).toBe(33);
    // The default folder spelled out is the base source, not a new slot.
    expect(windows.limits("codex", `${DEFAULT_HOME}/`)?.[0]?.used).toBe(11);
  });

  it("resolves the folder CODEX_HOME names in the bridge's own environment to the base source", async () => {
    clock.now = NOW;
    const { seams, reads } = codexMachine({ [WORK]: 44 }, { CODEX_HOME: WORK });
    const windows = codexService(seams);
    windows.observe([pane("codex")], "main");
    await windows.settled();
    expect(windows.limits("codex", WORK)?.[0]?.used).toBe(44);
    expect(reads.length).toBeGreaterThan(0);
    expect(reads.every((path) => path.startsWith(join(WORK, "sessions")))).toBe(true);
  });

  it("stops polling a folder once it has no live pane, and keeps polling the open ones", async () => {
    clock.now = NOW;
    const { seams, reads } = codexMachine({ [DEFAULT_HOME]: 11, [WORK]: 22, [SIDE]: 33 });
    const windows = codexService(seams);
    windows.observe([pane("codex")], "main");
    windows.observeConfigDirs("codex", new Set([WORK, SIDE]), "main");
    windows.limits("codex", WORK);
    windows.limits("codex", SIDE);
    await windows.settled();
    windows.observeConfigDirs("codex", new Set([WORK]), "main");
    const before = reads.length;
    clock.now += 5 * MIN;
    windows.poke("codex");
    await windows.settled();
    const polled = new Set(reads.slice(before));
    expect(polled.has(dayOf(join(WORK, "sessions")))).toBe(true);
    expect(polled.has(dayOf(join(DEFAULT_HOME, "sessions")))).toBe(true);
    expect(polled.has(dayOf(join(SIDE, "sessions")))).toBe(false);
  });

  it("holds at most 16 folder slots, and refuses a 17th while all are live", async () => {
    clock.now = NOW;
    const homes = Object.fromEntries(Array.from({ length: MAX_CUSTOM_CONFIG_DIRS + 2 }, (_v, i) => [`/accounts/c${String(i)}`, i]));
    const { seams } = codexMachine(homes);
    const windows = codexService(seams);
    windows.observe([pane("codex")], "main");
    const open = new Set(Object.keys(homes).slice(0, MAX_CUSTOM_CONFIG_DIRS));
    windows.observeConfigDirs("codex", open, "main");
    for (const dir of open) windows.limits("codex", dir);
    await windows.settled();
    // All 16 slots hold a live folder, so a 17th is refused rather than evicting one.
    expect(windows.limits("codex", "/accounts/c16")).toBeUndefined();
    expect(windows.limits("codex", "/accounts/c0")?.[0]?.used).toBe(0);
  });

  it("two harnesses naming folders in one mux session do not close each other's slots", async () => {
    clock.now = NOW;
    const { seams, reads } = codexMachine({ [DEFAULT_HOME]: 11, [WORK]: 22 });
    const windows = codexService(seams);
    windows.observe([pane("codex")], "main");
    windows.observeConfigDirs("codex", new Set([WORK]), "main");
    windows.limits("codex", WORK);
    await windows.settled();
    windows.observeConfigDirs("claude", new Set(), "main");
    const before = reads.length;
    clock.now += 5 * MIN;
    windows.poke("codex");
    await windows.settled();
    expect(new Set(reads.slice(before)).has(dayOf(join(WORK, "sessions")))).toBe(true);
  });
});
