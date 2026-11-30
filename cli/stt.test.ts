import { describe, expect, test } from "bun:test";
import { join } from "node:path";

import { REMOVED_STT_PROVIDER_WARNING, STT_ENV_KEYS, STT_FILENAME, type SttSettings } from "../bridge/stt/config.ts";
import { wavHeaderProblem } from "../bridge/stt/wav.ts";
import { LocalCliEmptyTranscriptError } from "../bridge/stt/local-cli.ts";
import { SttError, type SttAudio, type SttProvider, type SttResult } from "../bridge/stt/provider.ts";
import { capture, context, type FakeFiles, fakeFiles, fakeExec, STATE } from "./fakes.ts";
import { EXIT } from "./io.ts";
import { cmdStt, cmdSttOff, cmdSttSetup, cmdSttStatus, cmdSttTest, parseArgList, type SttDeps } from "./stt.ts";

// The four `stt` verbs against fake seams. What is asserted here is what only these verbs own: the
// file that lands under the state dir, and the words the operator reads. Every decision INSIDE the settings — the precedence, the canonical base URL,
// the refusals — belongs to `bridge/stt/config.ts` and is pinned in its own suite.
//
// Nothing here dials anything: the provider is injected, which is the whole reason `SttDeps` carries it.

// The key the fake disk is seeded with. What the verb PRINTS is `join(STATE, STT_FILENAME)`, which
// carries `\` on Windows, so the printed-path assertions use that form.
const CONFIG_PATH = `${STATE}/${STT_FILENAME}`;

type Deps = SttDeps & { io: ReturnType<typeof capture>; files: FakeFiles };

function deps(
  over: {
    seed?: Record<string, string>;
    env?: Record<string, string | undefined>;
    answers?: string[];
    create?: SttDeps["create"];
    absent?: string[];
    commandProblem?: SttDeps["commandProblem"];
  } = {},
): Deps {
  const io = capture();
  const files = fakeFiles(over.seed ?? {});
  const queued = [...(over.answers ?? [])];
  const built: Deps = {
    ctx: context(over.env ?? {}),
    io,
    files,
    exec: fakeExec({ absent: over.absent ?? [] }),
    // An empty queue IS the unattended run: no answers to hand out, and no terminal to ask at.
    interactive: queued.length > 0,
    prompt: () => queued.shift() ?? null,
    now: () => 0,
    // Every command file reads as runnable unless a test says otherwise: the fake paths
    // (`/fake/<tool>`, `/opt/engine`) do not exist on the real disk the production check reads.
    commandProblem: over.commandProblem ?? (() => null),
  };
  if (over.create !== undefined) built.create = over.create;
  return built;
}

/** `stt.json` as the verb under test just wrote it — the optional fields the bridge reads. */
interface SttDocument {
  provider?: string;
  baseUrl?: string;
  model?: string;
  apiKey?: string;
  command?: string;
  args?: string[];
}

function written(d: Deps): SttDocument {
  const text = d.files.entries.get(CONFIG_PATH)?.text;
  expect(text).toBeString();
  // SAFETY: `text` is what `cmdSttSetup` serialised one call ago with `JSON.stringify` over exactly
  // this shape, and the assertion above proves the file is there — this is Collie's own output being
  // read back, not an external payload.
  return JSON.parse(text!) as SttDocument;
}

const said = (d: Deps): string => [...d.io.stdout, ...d.io.stderr].join("\n");

/** What one {@link fakeProvider} was asked to do. */
interface ProviderLog {
  closed: number;
  mime: string[];
  filenames: string[];
  /** The first bytes of each clip, so a test can prove the container is real and not a copy. */
  magic: Uint8Array[];
}

/** A provider that answers with one fixed transcript, recording what it was handed. */
function fakeProvider(text: string): SttProvider & { seen: ProviderLog } {
  const seen: ProviderLog = { closed: 0, mime: [], filenames: [], magic: [] };
  return {
    id: "fake",
    seen,
    status: async (): Promise<{ available: boolean }> => ({ available: true }),
    async transcribe(input: SttAudio): Promise<SttResult> {
      seen.mime.push(input.mimeType);
      seen.filenames.push(input.filename);
      seen.magic.push(input.audio.subarray(0, 8));
      return { text };
    },
    close: () => void (seen.closed += 1),
  };
}

/**
 * A provider that takes everything except the containers named, which it refuses the way
 * `bridge/stt/openai.ts` does: a 400 that names the container it was sent as.
 */
function refusingProvider(refuse: readonly string[]): SttProvider & { seen: ProviderLog } {
  const provider = fakeProvider("");
  const accept = provider.transcribe.bind(provider);
  return {
    ...provider,
    async transcribe(input: SttAudio): Promise<SttResult> {
      if (!refuse.includes(input.mimeType)) return accept(input);
      const container = input.mimeType.split(";", 1)[0]!;
      throw new SttError("refused", `the transcription service answered 400 for ${container}`);
    },
  };
}

describe("collie stt setup — openai-compatible", () => {
  test("all by flag: an owner-only file, renamed into place, with the model defaulted", async () => {
    const d = deps();
    const code = await cmdSttSetup(d, [
      "--provider",
      "openai-compatible",
      "--url",
      "https://stt.example/v1/",
      "--key",
      "sk-abcd1234",
    ]);
    expect(code).toBe(EXIT.OK);
    // Canonical, not verbatim: the trailing slash is gone because the BRIDGE's resolve stripped it,
    // which is the point of validating through it rather than beside it.
    expect(written(d)).toEqual({
      provider: "openai-compatible",
      baseUrl: "https://stt.example/v1",
      apiKey: "sk-abcd1234",
    });
    expect(d.files.entries.get(CONFIG_PATH)?.mode).toBe(0o600);
    // Never written through: the temporary is what carried the bytes, and the rename is the commit.
    // The temporary's name is this write's alone (pid and sequence), never a shared `stt.json.tmp`.
    expect(d.files.ops).toHaveLength(1);
    const [verb, from, to] = d.files.ops[0]!.split(" ");
    expect([verb, to]).toEqual(["mv", CONFIG_PATH]);
    expect(from).toMatch(/\.\d+\.\d+\.tmp$/);
    expect(from!.startsWith(`${CONFIG_PATH}.${process.pid}.`)).toBe(true);
    expect(said(d)).toContain("no restart needed");
    // The key is in the file and nowhere on the screen.
    expect(said(d)).not.toContain("sk-abcd1234");
  });

  test("keyless is a mode, not an omission — no apiKey field at all", async () => {
    const d = deps();
    expect(
      await cmdSttSetup(d, ["--provider", "openai-compatible", "--url", "http://127.0.0.1:8080/v1"]),
    ).toBe(EXIT.OK);
    expect(written(d)).toEqual({
      provider: "openai-compatible",
      baseUrl: "http://127.0.0.1:8080/v1",
    });
  });

  test("interactive: provider, URL, model and key are asked in that order", async () => {
    const d = deps({ answers: ["openai-compatible", "https://stt.example/v1", "whisper-1", ""] });
    expect(await cmdSttSetup(d, [])).toBe(EXIT.OK);
    expect(written(d)).toEqual({
      provider: "openai-compatible",
      baseUrl: "https://stt.example/v1",
      model: "whisper-1",
    });
    // The prompt says where the value lands, because this terminal cannot read without echo.
    expect(said(d)).toContain("0600");
  });

  test("a configuration the bridge would refuse is refused HERE, and nothing is written", async () => {
    const d = deps();
    expect(
      await cmdSttSetup(d, ["--provider", "openai-compatible", "--url", "file:///etc/passwd"]),
    ).toBe(EXIT.FAIL);
    expect(d.files.entries.has(CONFIG_PATH)).toBe(false);
    expect(said(d)).toContain("http(s)");
    expect(said(d)).toContain("Nothing was written");
  });

  test("api.openai.com with no key is refused at the terminal, not after a recording", async () => {
    const d = deps();
    expect(
      await cmdSttSetup(d, ["--provider", "openai-compatible", "--url", "https://api.openai.com/v1"]),
    ).toBe(EXIT.FAIL);
    expect(d.files.entries.has(CONFIG_PATH)).toBe(false);
    expect(said(d)).toContain(STT_ENV_KEYS.key);
  });

  test("an unknown provider names the three that exist, Whistle first", async () => {
    const d = deps();
    expect(await cmdSttSetup(d, ["--provider", "whisper"])).toBe(EXIT.FAIL);
    expect(said(d)).toContain("expected whistle, openai-compatible, local-cli");
    expect(d.files.entries.has(CONFIG_PATH)).toBe(false);
  });

  test("an unattended run with no --url refuses rather than guessing", async () => {
    const d = deps({ answers: [] });
    expect(await cmdSttSetup(d, ["--provider", "openai-compatible"])).toBe(EXIT.FAIL);
    expect(said(d)).toContain("not interactive");
    expect(d.files.entries.has(CONFIG_PATH)).toBe(false);
  });

  test("an env override that will win is named after the write", async () => {
    const d = deps({ env: { [STT_ENV_KEYS.url]: "https://elsewhere/v1" } });
    expect(
      await cmdSttSetup(d, ["--provider", "openai-compatible", "--url", "https://stt.example/v1"]),
    ).toBe(EXIT.OK);
    expect(said(d)).toContain(STT_ENV_KEYS.url);
    expect(said(d)).toContain("environment overrides");
  });
});

describe("collie stt setup — the removed codex provider (ADR 0192)", () => {
  test("--provider codex is refused by name, points at Whistle, and writes nothing", async () => {
    for (const args of [["--provider", "codex"], ["--provider", "codex", "--codex-bin", "/opt/bin/codex", "--accept-risk"]]) {
      const d = deps({ answers: ["yes"] });
      expect(await cmdSttSetup(d, args)).toBe(EXIT.FAIL);
      expect(said(d)).toContain("the codex provider was removed");
      expect(said(d)).toContain("--provider whistle");
      expect(d.files.entries.has(CONFIG_PATH)).toBe(false);
      expect(d.files.ops).toEqual([]);
    }
  });

  test("the interactive question offers Whistle first, as the default, and never codex", async () => {
    const d = deps({ answers: ["openai-compatible", "http://127.0.0.1:8080/v1", "", "", ""] });
    expect(await cmdSttSetup(d, [])).toBe(EXIT.OK);
    const menu = d.io.stdout.slice(0, 7).join("\n");
    expect(menu.indexOf("whistle")).toBeLessThan(menu.indexOf("openai-compatible"));
    expect(said(d)).not.toContain("codex");
  });

  test("an unattended run names Whistle in the flag it asks for", async () => {
    const d = deps({ answers: [] });
    expect(await cmdSttSetup(d, [])).toBe(EXIT.FAIL);
    expect(said(d)).toContain("--provider whistle|openai-compatible|local-cli");
  });
});

describe("collie stt test", () => {
  const configured = { [CONFIG_PATH]: '{"provider":"openai-compatible","baseUrl":"https://stt.example/v1"}' };

  test("a silent clip that transcribes to nothing is a PASS, and says why exactly once", async () => {
    const provider = fakeProvider("   ");
    const d = deps({ seed: configured, create: () => provider });
    expect(await cmdSttTest(d)).toBe(EXIT.OK);
    expect(said(d)).toContain("(empty)");
    expect(said(d)).toContain("still proves the pipeline");
    // Three clips, one explanation: the other two answer the same empty string.
    expect(d.io.stdout.filter((line) => line.includes("(empty)"))).toHaveLength(1);
    // Whatever a provider holds open is released even on the happy path.
    expect(provider.seen.closed).toBe(1);
  });

  test("every container the phone can record is probed, wav first", async () => {
    const provider = fakeProvider("");
    const d = deps({ seed: configured, create: () => provider });
    expect(await cmdSttTest(d)).toBe(EXIT.OK);
    // The order is the contract: wav proves the endpoint, the other two prove the phone.
    expect(provider.seen.mime).toEqual(["audio/wav", "audio/webm;codecs=opus", "audio/mp4"]);
    // The extension is the one `bridge/stt/http.ts` derives from the same content type.
    expect(provider.seen.filenames).toEqual([
      "collie-stt-test.wav",
      "collie-stt-test.webm",
      "collie-stt-test.mp4",
    ]);
    // Real bytes, in a real container, not three copies of the wav probe.
    expect([...provider.seen.magic[1]!.subarray(0, 4)]).toEqual([0x1a, 0x45, 0xdf, 0xa3]);
    expect(String.fromCharCode(...provider.seen.magic[2]!.subarray(4, 8))).toBe("ftyp");
    expect(said(d)).toContain("as audio/webm;codecs=opus (Chrome, Android, Firefox) … ✓ 0 ms");
    expect(said(d)).toContain("as audio/mp4 (Safari, iOS) … ✓ 0 ms");
  });

  test("a wav-16k provider gets one 16 kHz wav, and a line says why webm and mp4 are skipped", async () => {
    const provider = fakeProvider("");
    const problems: Array<string | null> = [];
    const bytes: Uint8Array[] = [];
    const whistle: SttProvider = {
      ...provider,
      id: "whistle",
      input: "wav-16k",
      async transcribe(input: SttAudio): Promise<SttResult> {
        bytes.push(input.audio);
        // The engine's own header check (bridge/stt/wav.ts): the child accepts 16 kHz mono s16 only.
        problems.push(wavHeaderProblem(input.audio));
        return provider.transcribe(input);
      },
    };
    const d = deps({ seed: configured, create: () => whistle });
    expect(await cmdSttTest(d)).toBe(EXIT.OK);
    expect(provider.seen.mime).toEqual(["audio/wav"]);
    expect(provider.seen.filenames).toEqual(["collie-stt-test.wav"]);
    expect(problems).toEqual([null]);
    expect(String.fromCharCode(...bytes[0]!.subarray(0, 4))).toBe("RIFF");
    // 0.2 s of 16 kHz 16-bit mono is 6400 bytes of samples after the 44-byte header.
    expect(bytes[0]!.byteLength).toBe(44 + 6_400);
    expect(said(d)).toContain(
      "sending:  0.2 s of generated silence as audio/wav, 16 kHz (what phones send to a Whistle host) … ✓ 0 ms",
    );
    expect(said(d)).toContain("webm and mp4 are skipped, because phones convert recordings to 16 kHz WAV");
    // An empty transcript from silence is the pass it is for every other provider.
    expect(said(d)).toContain("(empty)");
    expect(said(d)).not.toContain("audio/webm");
    expect(provider.seen.closed).toBe(1);
  });

  test("a wav-16k provider that refuses its clip fails with a count of one", async () => {
    const whistle: SttProvider = {
      id: "whistle",
      input: "wav-16k",
      status: async () => ({ available: true }),
      transcribe: async () => {
        throw new SttError("refused", "the Whistle engine exited with status 1");
      },
    };
    const d = deps({ seed: configured, create: () => whistle });
    expect(await cmdSttTest(d)).toBe(EXIT.FAIL);
    expect(said(d)).toContain("✗ refused: the Whistle engine exited with status 1");
    expect(said(d)).toContain("error: the provider refused 1 of 1 clip.");
    expect(said(d)).not.toContain("takes audio/wav, but not");
  });

  test("a provider without an input rule keeps all three clips and prints no skip line", async () => {
    const provider = fakeProvider("");
    const d = deps({ seed: configured, create: () => provider });
    expect(await cmdSttTest(d)).toBe(EXIT.OK);
    expect(provider.seen.mime).toHaveLength(3);
    expect(said(d)).not.toContain("are skipped");
  });

  test("a transcript is printed, with the provider and the round trip", async () => {
    const d = deps({ seed: configured, create: () => fakeProvider("hello there") });
    expect(await cmdSttTest(d)).toBe(EXIT.OK);
    expect(said(d)).toContain("openai-compatible (https://stt.example/v1");
    expect(said(d)).toContain("(the setup probe) … ✓ 0 ms");
    expect(said(d)).toContain("hello there");
  });

  test("a failure exits non-zero and reports the kind", async () => {
    const provider: SttProvider = {
      id: "fake",
      status: async () => ({ available: false }),
      transcribe: async () => {
        throw new SttError("timeout");
      },
    };
    const d = deps({ seed: configured, create: () => provider });
    expect(await cmdSttTest(d)).toBe(EXIT.FAIL);
    expect(said(d)).toContain("✗ timeout: transcription timed out");
    // Nothing about containers: wav failed too, so the container is not what is wrong.
    expect(said(d)).not.toContain("whisper-large-v3-turbo");
  });

  test("wav accepted and webm refused is a FAIL that names the consequence", async () => {
    const provider = refusingProvider(["audio/webm;codecs=opus"]);
    const d = deps({ seed: configured, create: () => provider });
    expect(await cmdSttTest(d)).toBe(EXIT.FAIL);
    const output = said(d);
    expect(output).toContain(
      "✗ refused: the transcription service answered 400 for audio/webm",
    );
    // The wav clip still passed, and the mp4 one after the refusal still ran.
    expect(output).toContain("(the setup probe) … ✓ 0 ms");
    expect(output).toContain("(Safari, iOS) … ✓ 0 ms");
    expect(output).toContain("takes audio/wav, but not audio/webm;codecs=opus");
    expect(output).toContain('will fail with "refused" on the phone');
    expect(output).toContain("openai/whisper-large-v3-turbo");
    expect(output).toContain("Container support is provider-specific");
  });

  test("both phone containers refused are named together in one paragraph", async () => {
    const provider = refusingProvider(["audio/webm;codecs=opus", "audio/mp4"]);
    const d = deps({ seed: configured, create: () => provider });
    expect(await cmdSttTest(d)).toBe(EXIT.FAIL);
    expect(said(d)).toContain("but not audio/webm;codecs=opus or audio/mp4");
  });

  test("nothing configured is a legible failure, not a crash", async () => {
    const d = deps();
    expect(await cmdSttTest(d)).toBe(EXIT.FAIL);
    expect(d.io.stderr.join("\n")).toContain("collie stt setup");
  });

  test("the environment is loaded exactly as the bridge loads it", async () => {
    const built: SttSettings[] = [];
    const d = deps({
      seed: configured,
      env: { [STT_ENV_KEYS.model]: "whisper-1" },
      create: (settings) => {
        built.push(settings);
        return fakeProvider("ok");
      },
    });
    expect(await cmdSttTest(d)).toBe(EXIT.OK);
    expect(built).toEqual([
      {
        provider: "openai-compatible",
        baseUrl: "https://stt.example/v1",
        model: "whisper-1",
      },
    ]);
  });
});

describe("collie stt status", () => {
  test("off is off, and asking does not create a file", async () => {
    const d = deps();
    expect(await cmdSttStatus(d)).toBe(EXIT.OK);
    expect(said(d)).toContain("speech-to-text: off");
    expect(d.files.entries.size).toBe(0);
  });

  test("the source of every setting is named, and the key never is", async () => {
    const d = deps({
      seed: {
        [CONFIG_PATH]: '{"provider":"openai-compatible","baseUrl":"https://stt.example/v1","apiKey":"sk-secret-9999"}',
      },
      env: { [STT_ENV_KEYS.model]: "whisper-1" },
    });
    expect(await cmdSttStatus(d)).toBe(EXIT.OK);
    const heard = said(d);
    expect(heard).toContain(`(${STT_FILENAME})`);
    expect(heard).toContain(`(${STT_ENV_KEYS.model})`);
    expect(heard).toContain("set (…9999)");
    expect(heard).not.toContain("sk-secret-9999");
  });

  test("a file holding only a change stamp is there, so it is not called absent", async () => {
    const stamp = JSON.stringify({ changedBy: "Pixel 8", changedAt: "2026-10-11T08:00:00.000Z" });
    const d = deps({ seed: { [CONFIG_PATH]: stamp } });
    expect(await cmdSttStatus(d)).toBe(EXIT.OK);
    expect(said(d)).toContain("speech-to-text: off");
    expect(said(d)).toContain(`${join(STATE, STT_FILENAME)} (no provider)`);
    expect(said(d)).not.toContain("(absent)");
    expect(d.files.entries.has(CONFIG_PATH)).toBe(true);
  });

  test("with no file at all it still says absent", async () => {
    const d = deps();
    expect(await cmdSttStatus(d)).toBe(EXIT.OK);
    expect(said(d)).toContain(`${join(STATE, STT_FILENAME)} (absent)`);
  });

  test("a file that names the removed codex is off, says why and how to move on, and exits non-zero", async () => {
    const d = deps({
      seed: { [CONFIG_PATH]: '{"provider":"codex","codexBin":"/opt/bin/codex","wireIdentity":"codex-cli"}' },
    });
    expect(await cmdSttStatus(d)).toBe(EXIT.FAIL);
    expect(said(d)).toContain("speech-to-text: off");
    expect(said(d)).toContain(REMOVED_STT_PROVIDER_WARNING);
    expect(said(d)).toContain("collie stt setup");
    // Nothing about the old endpoint, binary or identity is reported as if it were in use.
    expect(said(d)).not.toContain("chatgpt.com");
    expect(said(d)).not.toContain("/opt/bin/codex");
  });

  test("configured but unusable is a non-zero report, never a silent off", async () => {
    const d = deps({ seed: { [CONFIG_PATH]: '{"provider":"local-cli"}' } });
    expect(await cmdSttStatus(d)).toBe(EXIT.FAIL);
    expect(said(d)).toContain("cannot be used");
  });
});

describe("collie stt off", () => {
  test("removes stt.json and only stt.json", () => {
    const d = deps({
      seed: { [CONFIG_PATH]: '{"provider":"local-cli","command":"/opt/engine"}', [`${STATE}/paired-devices.json`]: "{}" },
    });
    expect(cmdSttOff(d)).toBe(EXIT.OK);
    expect(d.files.entries.has(CONFIG_PATH)).toBe(false);
    expect(d.files.entries.has(`${STATE}/paired-devices.json`)).toBe(true);
    expect(said(d)).toContain("no restart needed");
  });

  test("a file holding only a change stamp is removed, and speech was already off", () => {
    const stamp = JSON.stringify({ changedBy: "Pixel 8", changedAt: "2026-10-11T08:00:00.000Z" });
    const d = deps({ seed: { [CONFIG_PATH]: stamp, [`${STATE}/paired-devices.json`]: "{}" } });
    expect(cmdSttOff(d)).toBe(EXIT.OK);
    expect(said(d)).toContain("was already off");
    expect(said(d)).not.toContain("off from the next request");
    expect(d.files.entries.has(CONFIG_PATH)).toBe(false);
    expect(d.files.entries.has(`${STATE}/paired-devices.json`)).toBe(true);
  });

  test("a second off is a clean no-op", () => {
    const d = deps();
    expect(cmdSttOff(d)).toBe(EXIT.OK);
    expect(said(d)).toContain("already off");
  });

  test("it says so when the environment still turns it on", () => {
    const d = deps({ env: { [STT_ENV_KEYS.url]: "https://elsewhere/v1" } });
    expect(cmdSttOff(d)).toBe(EXIT.OK);
    expect(said(d)).toContain("the environment wins");
    expect(said(d)).toContain(STT_ENV_KEYS.url);
  });
});

describe("collie stt (bare)", () => {
  test("names every sub-verb and is a usage error", async () => {
    const d = deps();
    expect(await cmdStt(d, [])).toBe(EXIT.USAGE);
    for (const sub of ["setup", "test", "status", "off"]) {
      expect(d.io.stderr.join("\n")).toContain(sub);
    }
  });

  test("a misspelt sub-verb is named back", async () => {
    const d = deps();
    expect(await cmdStt(d, ["setpu"])).toBe(EXIT.USAGE);
    expect(d.io.stderr.join("\n")).toContain("unknown stt subcommand `setpu`");
  });
});

describe("collie stt — the local-cli provider (#227)", () => {
  test("setup by flag resolves a bare command on PATH and writes the absolute path", async () => {
    const d = deps();
    expect(
      await cmdSttSetup(d, ["--provider", "local-cli", "--command", "muesli-cli", "--args", "transcribe --json"]),
    ).toBe(EXIT.OK);
    expect(written(d)).toEqual({ provider: "local-cli", command: "/fake/muesli-cli", args: ["transcribe", "--json"] });
    expect(said(d)).toContain("/fake/muesli-cli transcribe --json <recording>");
    expect(said(d)).toContain("No shell is involved");
  });

  test("no args leaves the field absent, not an empty list", async () => {
    // An absolute command must exist on the fake disk; the file check itself is stubbed to pass.
    const e = deps({ seed: { "/opt/engine": "" } });
    expect(await cmdSttSetup(e, ["--provider", "local-cli", "--command", "/opt/engine"])).toBe(EXIT.OK);
    expect(written(e)).toEqual({ provider: "local-cli", command: "/opt/engine" });
  });

  test("a relative command and a command missing from PATH are refused, and nothing is written", async () => {
    const relative = deps();
    expect(await cmdSttSetup(relative, ["--provider", "local-cli", "--command", "./engine"])).toBe(EXIT.FAIL);
    expect(said(relative)).toContain("relative path");
    expect(relative.files.entries.has(CONFIG_PATH)).toBe(false);

    const missing = deps({ absent: ["engine"] });
    expect(await cmdSttSetup(missing, ["--provider", "local-cli", "--command", "engine"])).toBe(EXIT.FAIL);
    expect(said(missing)).toContain("was not found on PATH");
    expect(missing.files.entries.has(CONFIG_PATH)).toBe(false);
  });

  test("an unattended run with no command refuses and names the flag", async () => {
    const d = deps();
    expect(await cmdSttSetup(d, ["--provider", "local-cli"])).toBe(EXIT.FAIL);
    expect(said(d)).toContain("--command");
  });

  test("interactive setup asks for the command and the arguments", async () => {
    const d = deps({ answers: ["local-cli", "whisper-cli", '["-m", "/my models/base.bin", "-nt"]'] });
    expect(await cmdSttSetup(d, [])).toBe(EXIT.OK);
    expect(written(d)).toEqual({
      provider: "local-cli",
      command: "/fake/whisper-cli",
      args: ["-m", "/my models/base.bin", "-nt"],
    });
  });

  test("parseArgList takes words or a JSON array of strings, and refuses anything else", () => {
    expect(parseArgList("")).toEqual([]);
    expect(parseArgList("  transcribe   --lang en ")).toEqual(["transcribe", "--lang", "en"]);
    expect(parseArgList('["a b", "c"]')).toEqual(["a b", "c"]);
    expect(parseArgList("[1, 2]")).toBeNull();
    expect(parseArgList("[not json")).toBeNull();
    expect(parseArgList(Array.from({ length: 40 }, () => "x").join(" "))).toBeNull();
  });

  test("stt test counts an empty transcript from silence as the pass it is", async () => {
    const provider: SttProvider = {
      id: "local-cli",
      status: async () => ({ available: true }),
      transcribe: async () => {
        throw new LocalCliEmptyTranscriptError();
      },
    };
    const d = deps({
      seed: { [CONFIG_PATH]: '{"provider":"local-cli","command":"/opt/engine","args":["transcribe"]}' },
      create: () => provider,
    });
    expect(await cmdSttTest(d)).toBe(EXIT.OK);
    expect(said(d)).toContain("local-cli (/opt/engine, 1 argument(s) before the recording)");
    expect(said(d)).toContain("(empty)");
  });

  test("stt test still fails on a real refusal", async () => {
    const provider: SttProvider = {
      id: "local-cli",
      status: async () => ({ available: true }),
      transcribe: async () => {
        throw new SttError("refused", "the local transcription command exited with status 2");
      },
    };
    const d = deps({ seed: { [CONFIG_PATH]: '{"provider":"local-cli","command":"/opt/engine"}' }, create: () => provider });
    expect(await cmdSttTest(d)).toBe(EXIT.FAIL);
    expect(said(d)).toContain("exited with status 2");
  });

  test("status names the command, the arguments and where each came from", async () => {
    const d = deps({
      seed: { [CONFIG_PATH]: '{"provider":"local-cli","command":"/opt/engine","args":["transcribe"]}' },
      env: { [STT_ENV_KEYS.command]: "/env/engine" },
    });
    expect(await cmdSttStatus(d)).toBe(EXIT.OK);
    const heard = said(d);
    expect(heard).toContain("/env/engine");
    expect(heard).toContain(`(${STT_ENV_KEYS.command})`);
    expect(heard).toContain('["transcribe"]');
    expect(heard).toContain(`(${STT_FILENAME})`);
    expect(heard).toContain("no shell");
  });

  test("setup refuses a command file that is not a regular executable, and says why", async () => {
    const seen: string[] = [];
    const d = deps({
      seed: { "/opt/engine": "" },
      commandProblem: (p) => {
        seen.push(p);
        return "is not executable by this user (chmod +x it)";
      },
    });
    expect(await cmdSttSetup(d, ["--provider", "local-cli", "--command", "/opt/engine"])).toBe(EXIT.FAIL);
    expect(said(d)).toContain("/opt/engine is not executable by this user");
    expect(said(d)).toContain("Nothing was written");
    expect(d.files.entries.has(CONFIG_PATH)).toBe(false);

    // A bare name is checked at the path PATH resolved it to, which is the path that gets written.
    const bare = deps({ commandProblem: (p) => (seen.push(p), "is a directory, not a program") });
    expect(await cmdSttSetup(bare, ["--provider", "local-cli", "--command", "engine"])).toBe(EXIT.FAIL);
    expect(seen).toEqual(["/opt/engine", "/fake/engine"]);
    expect(said(bare)).toContain("/fake/engine is a directory, not a program");
  });

  test("status fails on a command the bridge cannot run, with the host-side reason", async () => {
    const d = deps({
      seed: { [CONFIG_PATH]: '{"provider":"local-cli","command":"/opt/engine"}' },
      commandProblem: () => "is not a regular file",
    });
    expect(await cmdSttStatus(d)).toBe(EXIT.FAIL);
    expect(said(d)).toContain("the command cannot be run: /opt/engine is not a regular file.");
    expect(said(d)).toContain("microphone as unavailable");

    const gone = deps({
      seed: { [CONFIG_PATH]: '{"provider":"local-cli","command":"engine"}' },
      absent: ["engine"],
    });
    expect(await cmdSttStatus(gone)).toBe(EXIT.FAIL);
    expect(said(gone)).toContain("was not found on this shell's PATH");
  });
});
