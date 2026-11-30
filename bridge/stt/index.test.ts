import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { OperatorFileIo } from "../operator-file.ts";
import { REMOVED_STT_PROVIDER_WARNING, type SttSettings } from "./config.ts";
import { createSttGate, createSttProvider } from "./index.ts";
import type { SttProvider, SttResult, SttStatus } from "./provider.ts";

// The gate is where a settings file becomes a provider. So the thing under test here is the CACHE: one
// provider per distinct settings value, the outgoing one closed as the new one is built, and nothing
// rebuilt because a poll happened.

/** A fake disk holding one `stt.json`, with its mtime under the test's control. */
function fakeIo() {
  const io: OperatorFileIo & { text: string | null; mtime_: number } = {
    text: null,
    mtime_: 1,
    async mtime() {
      return io.text === null ? null : io.mtime_;
    },
    async read() {
      if (io.text === null) throw new Error("ENOENT");
      return io.text;
    },
  };
  return io;
}

interface Built {
  settings: SttSettings;
  provider: SttProvider;
  closes: number;
}

/** A provider that does nothing but remember that it was built and that it was closed. */
function tracker() {
  const built: Built[] = [];
  const create = (settings: SttSettings): SttProvider => {
    const record: Built = {
      settings,
      closes: 0,
      provider: {
        id: settings.provider,
        status: async (): Promise<SttStatus> => ({ available: true }),
        transcribe: async (): Promise<SttResult> => ({ text: "" }),
        close: () => {
          record.closes += 1;
        },
      },
    };
    built.push(record);
    return record.provider;
  };
  return { built, create };
}

/** Write one settings document and move the mtime, the way `collie stt setup` would. */
function put(io: ReturnType<typeof fakeIo>, document: Record<string, string>) {
  io.text = JSON.stringify(document);
  io.mtime_ += 1;
}

describe("the stt gate — one provider per distinct settings value", () => {
  test("an unchanged file hands back the very same provider, poll after poll", async () => {
    const io = fakeIo();
    const { built, create } = tracker();
    const gate = createSttGate({ stateDir: "/s", warn: () => {}, env: {}, io, create });

    put(io, CLI);
    const first = await gate();
    expect(await gate()).toBe(first!);
    expect(await gate()).toBe(first!);
    expect(built).toHaveLength(1);
    expect(built[0]!.closes).toBe(0);
  });

  test("changed settings CLOSE the outgoing provider before the new one is built", async () => {
    const io = fakeIo();
    const { built, create } = tracker();
    const gate = createSttGate({ stateDir: "/s", warn: () => {}, env: {}, io, create });

    put(io, CLI);
    await gate();
    put(io, { provider: "local-cli", command: "/opt/whisper/other-cli" });
    await gate();

    expect(built).toHaveLength(2);
    expect(built[0]!.closes).toBe(1);
    expect(built[1]!.closes).toBe(0);
    expect(built[1]!.settings).toEqual({ provider: "local-cli", command: "/opt/whisper/other-cli", args: [] });
  });

  test("a rewritten file that says the same thing does NOT replace the provider", async () => {
    const io = fakeIo();
    const { built, create } = tracker();
    const gate = createSttGate({ stateDir: "/s", warn: () => {}, env: {}, io, create });

    put(io, CLI);
    const first = await gate();
    put(io, CLI); // same content, new mtime
    expect(await gate()).toBe(first!);
    expect(built).toHaveLength(1);
  });

  test("switching the feature off closes what was open", async () => {
    const io = fakeIo();
    const { built, create } = tracker();
    const gate = createSttGate({ stateDir: "/s", warn: () => {}, env: {}, io, create });

    put(io, CLI);
    await gate();
    io.text = null;

    expect(await gate()).toBeNull();
    expect(built[0]!.closes).toBe(1);
  });

  test("close at shutdown closes the live provider, and twice is harmless", async () => {
    const io = fakeIo();
    const { built, create } = tracker();
    const gate = createSttGate({ stateDir: "/s", warn: () => {}, env: {}, io, create });

    put(io, CLI);
    await gate();
    gate.close();
    gate.close();

    expect(built[0]!.closes).toBe(1);
  });
});

describe("the stt gate — the removed codex provider (ADR 0192)", () => {
  test("an stt.json that names codex builds nothing, and says why once, not per request", async () => {
    const io = fakeIo();
    const { built, create } = tracker();
    const lines: string[] = [];
    const gate = createSttGate({ stateDir: "/s", warn: (m) => lines.push(m), env: {}, io, create });

    put(io, { provider: "codex", codexBin: "/usr/bin/codex", wireIdentity: "honest" });
    expect(await gate()).toBeNull();
    expect(await gate()).toBeNull();
    expect(await gate()).toBeNull();
    expect(built).toHaveLength(0);
    expect(lines).toEqual([REMOVED_STT_PROVIDER_WARNING]);
  });

  test("the reason is said again after the settings resolved in between", async () => {
    const io = fakeIo();
    const { create } = tracker();
    const lines: string[] = [];
    const gate = createSttGate({ stateDir: "/s", warn: (m) => lines.push(m), env: {}, io, create });

    put(io, { provider: "codex" });
    await gate();
    put(io, CLI);
    expect(await gate()).not.toBeNull();
    put(io, { provider: "codex" });
    expect(await gate()).toBeNull();
    expect(lines).toEqual([REMOVED_STT_PROVIDER_WARNING, REMOVED_STT_PROVIDER_WARNING]);
  });
});

describe("the stt gate — which provider the settings name", () => {
  test("openai-compatible settings build the openai-compatible provider, which holds nothing open", () => {
    const provider = createSttProvider({
      provider: "openai-compatible",
      baseUrl: "http://127.0.0.1:9000/v1",
      model: "whisper-1",
    }, CONTEXT);
    expect(provider.id).toBe("openai-compatible");
    expect(provider.close).toBeUndefined();
  });

  test("whistle settings build Collie's own provider, which says it takes 16 kHz WAV for 4 minutes", async () => {
    const stateDir = mkdtempSync(join(tmpdir(), "collie-stt-gate-whistle-"));
    const provider = createSttProvider({ provider: "whistle" }, { stateDir });
    expect(provider.id).toBe("whistle");
    expect(provider.input).toBe("wav-16k");
    expect(provider.maxDurationMs).toBe(240_000);
    // No model in this state dir: configured, and honestly unavailable.
    expect(await provider.status()).toEqual({ available: false, reason: "the Whistle model is not on the host" });
    rmSync(stateDir, { recursive: true, force: true });
  });
});

const CONTEXT = { stateDir: "/nonexistent/collie-state" };

/** A local-cli setting: the cheapest provider the resolve builds with no disk and no network. */
const CLI = { provider: "local-cli", command: "/opt/whisper/whisper-cli" };
