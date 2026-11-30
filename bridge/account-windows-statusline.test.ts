// Claude's account windows come only from what Claude Code states to the wrapped statusLine, and
// Collie reads no login (.adr/0191). These cases run the real chain: the statusLine document, the
// usage record the wrapper writes, and the tracker the phone's dots read.

import { describe, expect, it } from "bun:test";

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

import { usageFromStatusLine } from "../cli/statusline.ts";
import { AccountWindows } from "./account-windows.ts";
import { parseAccountWindowsSetting } from "./account-windows-setting.ts";
import type { JsonObject } from "./json.ts";
import type { AgentView } from "./types.ts";
import { usageFileName, UsageTracker, type UsageFiles } from "./usage.ts";

const NOW = 1_800_000_000_000;
const DIR = "/state/usage";
const SESSION = "0b6a3c5e-1111-4222-8333-944445555666";
const RESET_5H_SEC = Math.floor(NOW / 1000) + 3600;
const RESET_7D_SEC = Math.floor(NOW / 1000) + 400_000;

function claudePane(session: string | null): AgentView {
  // SAFETY: the tracker reads `agentSession`, `agent` and `kind` off a pane and nothing else.
  return { agent: "claude", kind: "agent", agentSession: session === null ? undefined : { kind: "id", value: session } } as AgentView;
}

/** A statusLine document as Claude Code writes it (the fields of its public statusLine docs). */
function document(extra: JsonObject): JsonObject {
  return { session_id: SESSION, context_window: { used_percentage: 21, context_window_size: 200_000 }, ...extra };
}

/** The usage file the wrapper writes for `doc`, in a memory disk, or an empty disk when it writes none. */
function diskFor(doc: JsonObject | null): UsageFiles {
  const reading = doc === null ? null : usageFromStatusLine(doc, NOW);
  const files = new Map<string, string>();
  if (reading !== null) files.set(join(DIR, usageFileName(reading.session)), JSON.stringify(reading.record));
  return {
    mtime: async (path) => (files.has(path) ? NOW : null),
    read: async (path) => files.get(path) ?? null,
    list: async () => [],
    remove: async () => {},
  };
}

function windowsFor(setting: string | undefined): AccountWindows {
  const harnesses = parseAccountWindowsSetting(setting).harnesses;
  // No source at all: Claude has none, and Codex is not under test here. Built as bridge/index.ts builds it.
  return new AccountWindows({ enabled: harnesses.length > 0, sources: [], now: () => NOW });
}

async function paneUsage(doc: JsonObject | null, setting?: string) {
  const tracker = new UsageTracker(DIR, diskFor(doc), () => NOW, windowsFor(setting));
  await tracker.refresh([claudePane(SESSION)]);
  return tracker.get(claudePane(SESSION));
}

const RATE_LIMITS = {
  five_hour: { used_percentage: 23.5, resets_at: RESET_5H_SEC },
  seven_day: { used_percentage: 41.2, resets_at: RESET_7D_SEC },
};

describe("Claude's windows come from the statusLine document", () => {
  it("reads five_hour and seven_day from rate_limits as 5h and 7d, the reset in epoch ms", async () => {
    expect(await paneUsage(document({ rate_limits: RATE_LIMITS }))).toEqual({
      context: 21,
      limits: [
        { window: "5h", used: 23.5, resetsAt: RESET_5H_SEC * 1000 },
        { window: "7d", used: 41.2, resetsAt: RESET_7D_SEC * 1000 },
      ],
    });
  });

  it("a document with no rate_limits (an API key, or before the first answer) gives no windows reading", async () => {
    for (const rateLimits of [undefined, null]) {
      const doc = rateLimits === undefined ? document({}) : document({ rate_limits: rateLimits });
      const usage = await paneUsage(doc);
      expect(usage).toEqual({ context: 21 });
      expect(usage?.limits).toBeUndefined();
    }
  });

  it("no wrapped statusLine, so no usage file: no reading at all", async () => {
    expect(await paneUsage(null)).toBeUndefined();
  });

  it("COLLIE_ACCOUNT_WINDOWS does not govern them: 0, a list without claude and a removed id all keep them", async () => {
    const shown = await paneUsage(document({ rate_limits: RATE_LIMITS }));
    for (const setting of ["0", "off", "codex", "grok", "claude", "all"]) {
      expect(await paneUsage(document({ rate_limits: RATE_LIMITS }), setting)).toEqual(shown);
    }
    expect(shown?.limits).toHaveLength(2);
  });
});

// ── The guard: no code of the bridge or the CLI reads a login or asks a usage endpoint ────────────

/** Every non-test `.ts` file under `dir`. */
function sources(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      if (name !== "node_modules" && name !== "testdata") out.push(...sources(path));
      continue;
    }
    if (name.endsWith(".ts") && !name.endsWith(".test.ts")) out.push(path);
  }
  return out;
}

/** The code of a file with its comment lines left out: a comment may name a file it never opens. */
function codeOf(path: string): string {
  return readFileSync(path, "utf8")
    .split("\n")
    .filter((line) => !/^\s*(?:\/\/|\/?\*)/.test(line))
    .join("\n");
}

describe("Collie reads no login (.adr/0191)", () => {
  // Built from halves, so this file never matches its own patterns.
  const FORBIDDEN = [
    ["api.anthropic.com/api/", "oauth"],
    ["oauth/", "usage"],
    [".credentials", ".json"],
    ["claudeAi", "Oauth"],
    ["find-generic", "-password"],
    ["opencode/", "auth.json"],
    ["cli-chat-proxy", ".grok.com"],
  ].map(([a, b]) => `${a ?? ""}${b ?? ""}`);
  const root = join(import.meta.dir, "..");

  it("no non-test file under bridge/ or cli/ names a login file or a usage endpoint", () => {
    const files = [...sources(join(root, "bridge")), ...sources(join(root, "cli"))];
    expect(files.length).toBeGreaterThan(100);
    const hits = files.flatMap((path) => {
      const code = codeOf(path);
      return FORBIDDEN.filter((pattern) => code.includes(pattern)).map((pattern) => `${path.slice(root.length + 1)}: ${pattern}`);
    });
    expect(hits).toEqual([]);
  });
});
