import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";

// The version resolver itself lives in `bridge/version.ts` (the bridge answers `hello` with it and
// cannot import from `cli/`); `collieVersion*` are re-exported from here, so these cases exercise
// one implementation either way.
import { hostFor } from "../bridge/host.ts";
import { bareVersionFrom } from "../bridge/version.ts";
import {
  collieVersion,
  collieVersionBare,
  collieVersionFrom,
  deriveSettings,
  drivesCore,
  effectiveServePort,
  parseEnvFile,
  parseServePort,
  PLUGIN_ID,
  resolveConfigDir,
  resolveHome,
  instanceEvidence,
  instanceSuffix,
  resolveInstance,
  shadowNotes,
  tightenEnvFile,
  upsertEnvVars,
  type Environment,
} from "./context.ts";

// Ported behaviour, so these tests are written against the shell they replace: the config-dir
// precedence of the pre-shim collie-ctl.sh and its three-way version string. If the binary and
// the script disagree here, a setting applied one way is silently ignored the other — the exact bug
// the precedence comment records.

const HOME = "/home/tester";
const LEGACY = join(HOME, ".config", "collie");
const CONVENTIONAL = join(HOME, ".config", "herdr", "plugins", "config", PLUGIN_ID);
/** The evidence of a machine with no config folder at all: a stored short value has nothing behind it. */
const noEvidence = instanceEvidence(HOME, () => false, null);

function resolve(opts: {
  env?: Environment;
  files?: string[];
  herdr?: string | null;
}) {
  const files = new Set(opts.files ?? []);
  return resolveConfigDir({
    env: opts.env ?? {},
    home: HOME,
    fileExists: (p) => files.has(p),
    askHerdr: () => opts.herdr ?? null,
  });
}

describe("config dir precedence", () => {
  test("the injected env var wins over everything", () => {
    const r = resolve({
      env: { HERDR_PLUGIN_CONFIG_DIR: "/injected" },
      herdr: "/from-herdr",
      files: [join(CONVENTIONAL, ".env")],
    });
    expect(r.dir).toBe("/injected");
  });

  test("a blank injected value does not count as injected", () => {
    expect(resolve({ env: { HERDR_PLUGIN_CONFIG_DIR: "   " }, herdr: "/from-herdr" }).dir).toBe(
      "/from-herdr",
    );
  });

  test("the Herdr CLI is asked next, and wins when its dir holds the .env", () => {
    expect(resolve({ herdr: "/from-herdr", files: [join("/from-herdr", ".env")] }).dir).toBe(
      "/from-herdr",
    );
  });

  // The 2026-08-26 bug: a `herdr` binary on PATH answers for every Collie on the host, so a binary
  // install's own `~/.config/collie/.env` was ignored in favour of a plugin dir nothing had written.
  test("a Herdr answer with no .env loses to a conventional dir that has one", () => {
    const r = resolve({ herdr: "/from-herdr", files: [join(CONVENTIONAL, ".env")] });
    expect(r.dir).toBe(CONVENTIONAL);
    expect(r.note).toBeNull();
  });

  test("a Herdr answer with no .env loses to ~/.config/collie's .env", () => {
    const r = resolve({ herdr: "/from-herdr", files: [join(LEGACY, ".env")] });
    expect(r.dir).toBe(LEGACY);
    expect(r.note).toBeNull();
  });

  test("with no .env anywhere, Herdr's answer is still taken", () => {
    expect(resolve({ herdr: "/from-herdr" }).dir).toBe("/from-herdr");
    expect(resolve({ herdr: "/from-herdr", files: ["/from-herdr", CONVENTIONAL] }).dir).toBe(
      "/from-herdr",
    );
  });

  test("Herdr saying nothing (or being absent) falls through", () => {
    expect(resolve({ herdr: "" }).dir).toBe(LEGACY);
    expect(resolve({ herdr: null }).dir).toBe(LEGACY);
  });

  test("the conventional path counts only when it actually holds a .env", () => {
    expect(resolve({ files: [join(CONVENTIONAL, ".env")] }).dir).toBe(CONVENTIONAL);
    expect(resolve({ files: [CONVENTIONAL] }).dir).toBe(LEGACY);
  });

  test("~/.config/collie is the last resort", () => {
    expect(resolve({}).dir).toBe(LEGACY);
  });
});

describe("the legacy .env note", () => {
  test("fires when a legacy .env exists but is not the resolved dir", () => {
    // Both files exist and the Herdr one is in use — the case the note was written for.
    const r = resolve({
      herdr: "/from-herdr",
      files: [join("/from-herdr", ".env"), join(LEGACY, ".env")],
    });
    expect(r.dir).toBe("/from-herdr");
    expect(r.note).toContain(join(LEGACY, ".env"));
    expect(r.note).toContain(join("/from-herdr", ".env"));
  });

  test("stays silent when the legacy dir IS the resolved dir", () => {
    expect(resolve({ files: [join(LEGACY, ".env")] }).note).toBeNull();
  });

  test("stays silent when there is no legacy .env to ignore", () => {
    expect(resolve({ herdr: "/from-herdr", files: [join("/from-herdr", ".env")] }).note).toBeNull();
  });
});

// A named instance may only ever land on a dir the operator made for it. The alternative is the
// 2026-08-12 incident: `COLLIE_INSTANCE=collie-v1 collie crew add` resolved the DEFAULT instance's config
// dir, and a crew verb read and then MUTATED the live stable instance's trust store.
describe("config dir for a named instance", () => {
  const V1 = join(HOME, ".config", "herdr", "plugins", "config", `${PLUGIN_ID}-v1`);

  function resolveV1(opts: { env?: Environment; files?: string[] }) {
    const files = new Set(opts.files ?? []);
    let asks = 0;
    const r = resolveConfigDir({
      env: { COLLIE_INSTANCE: "collie-v1", COLLIE_PORT: "8788", ...opts.env },
      home: HOME,
      fileExists: (p) => files.has(p),
      askHerdr: () => {
        asks += 1;
        return "/from-herdr";
      },
    });
    return { ...r, asks };
  }

  test("its own suffixed conventional dir wins, and Herdr is never asked", () => {
    const r = resolveV1({ files: [join(V1, ".env"), join(CONVENTIONAL, ".env")] });
    expect(r.dir).toBe(V1);
    expect(r.asks).toBe(0);
  });

  test("no suffixed dir refuses, naming the path it wanted", () => {
    let err: unknown;
    try {
      resolveV1({ files: [join(CONVENTIONAL, ".env"), join(LEGACY, ".env")] });
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(Error);
    // SAFETY: the line above IS the check — this only reads the message off what it just proved.
    const message = (err as Error).message;
    expect(message).toContain(join(V1, ".env"));
    expect(message).toContain("COLLIE_INSTANCE=collie-v1");
    // The two dirs it must never silently borrow.
    expect(message).not.toContain(join(CONVENTIONAL, ".env"));
    expect(message).not.toContain(join(LEGACY, ".env"));
  });

  test("an injected config dir still wins, unchanged", () => {
    const r = resolveV1({ env: { HERDR_PLUGIN_CONFIG_DIR: "/injected" } });
    expect(r.dir).toBe("/injected");
    expect(r.asks).toBe(0);
  });

  test("a stored short value from before ADR 0194 is read as legacy, when its folder exists", () => {
    const r = resolveV1({ env: { COLLIE_INSTANCE: "v1" }, files: [join(V1, ".env")] });
    expect(r.dir).toBe(V1);
    expect(r.asks).toBe(0);
  });

  test("a legacy .env draws no note — it belongs to the host's first Collie", () => {
    expect(resolveV1({ files: [join(V1, ".env"), join(LEGACY, ".env")] }).note).toBeNull();
  });

  test("an unusable instance name falls through, leaving the refusal to resolveInstance", () => {
    // Single-sourced: `resolveConfigDir` does not duplicate the shape check's error.
    expect(resolve({ env: { COLLIE_INSTANCE: "V 1" }, herdr: "/from-herdr" }).dir).toBe(
      "/from-herdr",
    );
    expect(() => resolveInstance({ COLLIE_INSTANCE: "V 1", COLLIE_PORT: "8788" }, noEvidence)).toThrow(
      /is not an instance name\. An instance is named collie, or collie- and a word of up to 16/,
    );
  });

  test("an empty instance is no instance", () => {
    expect(resolve({ env: { COLLIE_INSTANCE: "  " }, herdr: "/from-herdr" }).dir).toBe(
      "/from-herdr",
    );
  });
});

// `.env` holds COLLIE_VAPID_PRIVATE and the settings that decide who may type into this operator's
// terminals. Nothing else in Collie can notice a readable one: both readers take it at any mode.
describe("tightenEnvFile", () => {
  const perms = (mode: number | null, ok = true) => {
    const tightened: string[] = [];
    return {
      io: { mode: () => mode, tighten: (p: string) => (tightened.push(p), ok) },
      tightened,
    };
  };

  test("an owner-only file is left alone and says nothing", () => {
    for (const mode of [0o600, 0o400]) {
      const p = perms(mode);
      expect(tightenEnvFile("/x/.env", p.io)).toBeNull();
      expect(p.tightened).toEqual([]);
    }
  });

  test("a readable file is tightened in place, and the line says what it was", () => {
    const p = perms(0o644);
    expect(tightenEnvFile("/x/.env", p.io)).toBe(
      "warn: /x/.env was mode 644 (expected 600); tightened it to 600.",
    );
    expect(p.tightened).toEqual(["/x/.env"]);
  });

  test("a file this process cannot chmod WARNS — it never refuses to start", () => {
    const p = perms(0o664, false);
    expect(tightenEnvFile("/x/.env", p.io)).toContain("could not be tightened");
  });

  test("a file that cannot be stated is not a finding", () => {
    expect(tightenEnvFile("/x/.env", perms(null).io)).toBeNull();
  });
});

describe("parseEnvFile", () => {
  test("reads plain assignments, comments and blanks", () => {
    expect(parseEnvFile("# a comment\n\nCOLLIE_PORT=9000\n  COLLIE_SERVE_MODE=http\n")).toEqual({
      COLLIE_PORT: "9000",
      COLLIE_SERVE_MODE: "http",
    });
  });

  test("honours an `export` prefix", () => {
    expect(parseEnvFile("export COLLIE_PORT=9000")).toEqual({ COLLIE_PORT: "9000" });
  });

  test("unwraps quotes — single literal, double with the common escapes", () => {
    expect(parseEnvFile(`A='raw $NOPE'\nB="line\\nbreak"\nC="say \\"hi\\""`)).toEqual({
      A: "raw $NOPE",
      B: "line\nbreak",
      C: 'say "hi"',
    });
  });

  test("strips a trailing inline comment only from an unquoted value", () => {
    expect(parseEnvFile("A=8787 # the port\nB='8787 # not a comment'")).toEqual({
      A: "8787",
      B: "8787 # not a comment",
    });
  });

  test("ignores anything that is not an assignment — a .env is parsed, never executed", () => {
    // The whole point of not `source`ing: a function defined here used to shadow the real `bun`
    // and poison every later lookup (the pre-shim collie-ctl.sh).
    const parsed = parseEnvFile('bun() { echo nope; }\nrm -rf /\nCOLLIE_PORT=9000\n');
    expect(parsed).toEqual({ COLLIE_PORT: "9000" });
  });

  test("a later assignment wins, as re-assignment would in a sourced file", () => {
    expect(parseEnvFile("A=1\nA=2")).toEqual({ A: "2" });
  });
});

// `.env` still wins the merge in `loadContext` — the precedence is load-bearing and unchanged. This
// only tests that the win stops being silent: the pure computation `loadContext` calls at the merge
// site, so it never has to touch the real `process.env`.
describe("shadowNotes", () => {
  test("a differing value gets one note naming both", () => {
    expect(shadowNotes({ COLLIE_PORT: "8788" }, { COLLIE_PORT: "8787" })).toEqual([
      "note: COLLIE_PORT=8788 from your environment is shadowed by .env (8787).",
    ]);
  });

  test("an equal value says nothing", () => {
    expect(shadowNotes({ COLLIE_PORT: "8787" }, { COLLIE_PORT: "8787" })).toEqual([]);
  });

  test("an unset ambient value says nothing — there was nothing to shadow", () => {
    expect(shadowNotes({}, { COLLIE_PORT: "8787" })).toEqual([]);
  });

  test("a credential-shaped name is named but never valued", () => {
    expect(
      shadowNotes({ COLLIE_STT_API_KEY: "sk-old" }, { COLLIE_STT_API_KEY: "sk-new" }),
    ).toEqual(["note: COLLIE_STT_API_KEY from your environment is shadowed by .env."]);
  });

  test("more than the cap collapses into a summary line", () => {
    const ambient = Object.fromEntries(Array.from({ length: 7 }, (_, i) => [`VAR_${i}`, "old"]));
    const fromFile = Object.fromEntries(Array.from({ length: 7 }, (_, i) => [`VAR_${i}`, "new"]));
    const notes = shadowNotes(ambient, fromFile);
    expect(notes).toHaveLength(6);
    expect(notes.slice(0, 5).every((l) => l.startsWith("note: VAR_"))).toBe(true);
    expect(notes[5]).toBe("note: 2 more environment variables shadowed by .env.");
  });
});

// The other direction, and the only writer of a `.env` in the tree (`collie start`'s first-run mux
// pick, M14/03). What it writes must be what `parseEnvFile` reads back, so the round trip is the
// assertion in every case here.
describe("upsertEnvVars", () => {
  test("replaces an assignment where it stands and leaves everything else alone", () => {
    const written = upsertEnvVars("# mine\nCOLLIE_PORT=8788\nCOLLIE_MUX=herdr\n# after\n", {
      COLLIE_MUX: "tmux",
    });
    expect(written).toBe("# mine\nCOLLIE_PORT=8788\nCOLLIE_MUX=tmux\n# after\n");
  });

  test("appends what was not there, and ends on exactly one newline", () => {
    expect(upsertEnvVars("", { COLLIE_MUX: "zellij" })).toBe("COLLIE_MUX=zellij\n");
    expect(upsertEnvVars("A=1", { B: "2" })).toBe("A=1\nB=2\n");
    expect(upsertEnvVars("A=1\n\n\n", { B: "2" })).toBe("A=1\nB=2\n");
  });

  test("an `export` prefix and indentation are kept — the operator's file, in their shape", () => {
    expect(upsertEnvVars("  export A=1\n", { A: "2" })).toBe("  A=2\n");
  });

  test("quotes exactly what parseEnvFile would need quoted, and the pair round-trips", () => {
    const vars = { A: "/run/user/1000/collie.sock", B: "a session", C: 'say "hi" $NOPE', D: "two\nlines" };
    expect(upsertEnvVars("", vars)).toContain("A=/run/user/1000/collie.sock");
    expect(parseEnvFile(upsertEnvVars("", vars))).toEqual(vars);
  });

  test("a value that looks like a comment survives the round trip", () => {
    expect(parseEnvFile(upsertEnvVars("", { A: "8787 # not a comment" }))).toEqual({
      A: "8787 # not a comment",
    });
  });
});

describe("version", () => {
  const BUILD_INFO = '{"id":"x","version":"0.24.2","sha":"f76be58"}';
  const MANIFEST = 'id = "herdr.collie"\nversion = "0.24.2"\n';

  test("the built stamp wins, as version+sha", () => {
    expect(collieVersionFrom(BUILD_INFO, MANIFEST)).toBe("0.24.2+f76be58");
  });

  test("a stamp with no sha prints the bare version", () => {
    expect(collieVersionFrom('{"version":"0.24.2"}', MANIFEST)).toBe("0.24.2");
  });

  test("no stamp falls back to the manifest, tagged as unbuilt", () => {
    expect(collieVersionFrom(null, MANIFEST)).toBe("0.24.2 (manifest; web not built)");
  });

  test("neither is `unknown` — never an empty line or a crash", () => {
    expect(collieVersionFrom(null, null)).toBe("unknown");
    expect(collieVersionFrom(null, "no version here")).toBe("unknown");
  });

  test("a half-written stamp is still read, as the shell's sed would", () => {
    // Truncated mid-write: the version line is complete, the sha's closing quote is not — so the
    // version survives and the sha is simply absent, exactly as the shell's two seds behaved.
    expect(collieVersionFrom('{"version":"0.24.2","sha":"f76be5', MANIFEST)).toBe("0.24.2");
    expect(collieVersionFrom('{"version":"0.24.2","sha":"f76be58"', MANIFEST)).toBe("0.24.2+f76be58");
  });

  test("a stamp with no version at all falls through to the manifest", () => {
    expect(collieVersionFrom("{}", MANIFEST)).toBe("0.24.2 (manifest; web not built)");
  });

  test("reads the two real paths off a checkout-shaped directory", () => {
    const root = mkdtempSync(join(tmpdir(), "collie-version-"));
    writeFileSync(join(root, "herdr-plugin.toml"), MANIFEST);
    expect(collieVersion(root)).toBe("0.24.2 (manifest; web not built)");
    mkdirSync(join(root, "web", "dist"), { recursive: true });
    writeFileSync(join(root, "web", "dist", "build-info.json"), BUILD_INFO);
    expect(collieVersion(root)).toBe("0.24.2+f76be58");
  });

  test("the BARE spelling is the wire's: a version and never a parenthetical (§7.1)", () => {
    // What `hello` answers with. A parenthetical would make a machine with an unbuilt bundle read as
    // skewed against every peer — including one running the identical release.
    expect(bareVersionFrom(BUILD_INFO, MANIFEST)).toBe("0.24.2+f76be58");
    expect(bareVersionFrom(null, MANIFEST)).toBe("0.24.2");
    expect(bareVersionFrom(null, null)).toBe("unknown");
  });

  test("both spellings name the same version off the same checkout — one resolver, two decorations", () => {
    const root = mkdtempSync(join(tmpdir(), "collie-version-bare-"));
    writeFileSync(join(root, "herdr-plugin.toml"), MANIFEST);
    expect(collieVersion(root)).toBe("0.24.2 (manifest; web not built)");
    expect(collieVersionBare(root)).toBe("0.24.2");
  });

  test("an empty directory is `unknown`, not a thrown ENOENT", () => {
    expect(collieVersion(mkdtempSync(join(tmpdir(), "collie-version-empty-")))).toBe("unknown");
  });
});

describe("derived settings", () => {
  test("defaults match the shell's", () => {
    expect(deriveSettings({}, HOME)).toEqual({
      port: 8787,
      serveMode: "https",
      servePort: 443,
      basePath: "/",
      // herdr keeps its socket under %APPDATA% on Windows (bridge/config.ts), `~/.config` elsewhere.
      socket:
        process.platform === "win32"
          ? join(HOME, "AppData", "Roaming", "herdr", "herdr.sock")
          : join(HOME, ".config", "herdr", "herdr.sock"),
    });
  });

  test("env overrides each of them", () => {
    expect(
      deriveSettings(
        {
          COLLIE_PORT: "9000",
          COLLIE_SERVE_MODE: "http",
          COLLIE_SERVE_PORT: "8443",
          HERDR_SOCKET_PATH: "/run/h.sock",
        },
        HOME,
      ),
    ).toEqual({ port: 9000, serveMode: "http", servePort: 8443, basePath: "/", socket: "/run/h.sock" });
  });

  test("a non-numeric port falls back rather than becoming NaN", () => {
    expect(deriveSettings({ COLLIE_PORT: "8787abc" }, HOME).port).toBe(8787);
  });

  test("only the literal `http` leaves https — a typo does not silently disable TLS", () => {
    expect(deriveSettings({ COLLIE_SERVE_MODE: "htpp" }, HOME).serveMode).toBe("https");
    expect(deriveSettings({ COLLIE_SERVE_MODE: "HTTP" }, HOME).serveMode).toBe("https");
  });
});

describe("COLLIE_SERVE_PORT", () => {
  test("unset or empty is 443 — the default install is untouched", () => {
    expect(parseServePort({})).toEqual({ ok: true, port: 443 });
    expect(parseServePort({ COLLIE_SERVE_PORT: "" })).toEqual({ ok: true, port: 443 });
    expect(parseServePort({ COLLIE_SERVE_PORT: "  " })).toEqual({ ok: true, port: 443 });
    expect(effectiveServePort({})).toBe(443);
  });

  test("a port in range is taken, surrounding whitespace and all", () => {
    expect(parseServePort({ COLLIE_SERVE_PORT: "8443" })).toEqual({ ok: true, port: 8443 });
    expect(parseServePort({ COLLIE_SERVE_PORT: " 8443 " })).toEqual({ ok: true, port: 8443 });
    expect(parseServePort({ COLLIE_SERVE_PORT: "1" })).toEqual({ ok: true, port: 1 });
    expect(parseServePort({ COLLIE_SERVE_PORT: "65535" })).toEqual({ ok: true, port: 65535 });
  });

  test("anything else is refused BY NAME — 0, out of range, not a whole number", () => {
    const refusal = (value: string): string => {
      const parsed = parseServePort({ COLLIE_SERVE_PORT: value });
      if (parsed.ok) throw new Error(`expected a refusal for: ${value}`);
      return parsed.message;
    };
    for (const bad of ["0", "70000", "8x", "-1", "84.43"]) {
      expect(refusal(bad)).toContain("COLLIE_SERVE_PORT");
    }
  });

  test("the lenient half falls back rather than throwing — no unrelated verb dies on a typo", () => {
    // `url`, `status`, `qr` and `doctor` all read the context; only `collie serve` refuses.
    expect(effectiveServePort({ COLLIE_SERVE_PORT: "70000" })).toBe(443);
    expect(deriveSettings({ COLLIE_SERVE_PORT: "8x" }, HOME).servePort).toBe(443);
  });
});

describe("resolveHome", () => {
  test("uses $HOME when set", () => {
    expect(resolveHome({ HOME: "/home/x" })).toBe("/home/x");
  });

  test("falls back to the passwd entry when there is no environment at all", () => {
    // `env -i` is the primary contract: no HOME, and every ~-derived path still has to resolve.
    const h = resolveHome({});
    // Absolute on this platform: `/home/x` on POSIX, `C:\Users\x` on Windows.
    expect(isAbsolute(h)).toBe(true);
    expect(h).not.toBe("");
  });
});

// ── The instance suffix ──────────────────────────────────────────────────────
// The knob that lets a second Collie run beside the first. Its most important property is the one
// that is easiest to lose: the first instance's suffix must stay `""`, because every name
// downstream is built by concatenation from the full name (ADR 0194).

describe("resolveInstance", () => {
  test("no variable, an empty one and whitespace are all the first instance, `collie`", () => {
    for (const env of [{}, { COLLIE_INSTANCE: "" }, { COLLIE_INSTANCE: "   " }, { COLLIE_INSTANCE: "collie" }]) {
      expect(resolveInstance(env, noEvidence)).toEqual({ name: "collie", legacy: false });
    }
  });

  test("a full name needs an explicit port and then resolves to itself", () => {
    expect(resolveInstance({ COLLIE_INSTANCE: "collie-v1", COLLIE_PORT: "8788" }, noEvidence)).toEqual({ name: "collie-v1", legacy: false });
    expect(resolveInstance({ COLLIE_INSTANCE: "collie-next-2", COLLIE_PORT: "9000" }, noEvidence)).toEqual({ name: "collie-next-2", legacy: false });
  });

  test("REFUSES a named instance with no explicit port — two instances would fight for 8787", () => {
    expect(() => resolveInstance({ COLLIE_INSTANCE: "collie-v1" }, noEvidence)).toThrow(
      "the instance collie-v1 needs an explicit COLLIE_PORT in its .env: the default port belongs to the host's first instance, and two instances on one port would fight over it.",
    );
    // A non-numeric port is no port: `deriveSettings` would fall back to the default, which is
    // exactly the collision this refusal exists to prevent.
    expect(() => resolveInstance({ COLLIE_INSTANCE: "collie-v1", COLLIE_PORT: "eight" }, noEvidence)).toThrow(
      /explicit COLLIE_PORT/,
    );
  });

  test("refuses anything that is not a safe unit name, label and filename", () => {
    for (const bad of ["V1", "v 1", "v/1", "v.1", "../etc", "a".repeat(17), "v1_beta", "collie-V1", "collie-v 1", "collie-" + "a".repeat(17)]) {
      expect(() => resolveInstance({ COLLIE_INSTANCE: bad, COLLIE_PORT: "8788" }, noEvidence)).toThrow(
        /is not an instance name\. An instance is named collie, or collie- and a word of up to 16/,
      );
    }
  });

  test("a stored short value is legacy only with a config folder behind it", () => {
    const env = { COLLIE_INSTANCE: "v1", COLLIE_PORT: "8788" };
    const folder = join(HOME, ".config", "herdr", "plugins", "config", "herdr.collie-v1", ".env");
    // The folder `herdr.collie-v1/.env` exists.
    expect(resolveInstance(env, instanceEvidence(HOME, (p) => p === folder, null))).toEqual({ name: "collie-v1", legacy: true });
    // A config folder is in use (injected by the unit or a Herdr action): no other reading exists.
    expect(resolveInstance(env, instanceEvidence(HOME, () => false, "/injected"))).toEqual({ name: "collie-v1", legacy: true });
    // Neither: the short word is refused, and the refusal names the folder it looked for and the rule.
    expect(() => resolveInstance(env, noEvidence)).toThrow(/names no instance here: there is no .*herdr\.collie-v1.*\.env\. An instance is named collie, or collie- and a word, for example collie-v1\./);
  });
});

describe("instanceSuffix", () => {
  test("the first instance contributes NOTHING to a name", () => {
    expect(instanceSuffix("collie")).toBe("");
    expect(instanceSuffix("collie-v1")).toBe("-v1");
  });

  test("anything that is not a full name throws, so a short form never names another instance's files", () => {
    expect(() => instanceSuffix("v1")).toThrow(/not an instance name/);
    expect(() => instanceSuffix("default")).toThrow(/not an instance name/);
    expect(() => instanceSuffix("")).toThrow(/not an instance name/);
  });
});

// ADR 0052: the CLI reads the mount with the bridge's own normaliser, so the two cannot disagree.
describe("deriveSettings — COLLIE_BASE_PATH", () => {
  test("the root when unset, the slash-wrapped path when set", () => {
    expect(deriveSettings({}, HOME).basePath).toBe("/");
    expect(deriveSettings({ COLLIE_BASE_PATH: "collie" }, HOME).basePath).toBe("/collie/");
    expect(deriveSettings({ COLLIE_BASE_PATH: "/apps/collie/" }, HOME).basePath).toBe("/apps/collie/");
  });
});

// A herdr-core host has no Herdr plugin registry, so the config dir lookup never asks `herdr` there
// (M74 spec 04). The lookup itself needs no change: with no Herdr answer, Collie's own dir stands.
describe("config dir on a herdr-core host", () => {
  // The host is injected: the real platform would make the first three lines fail on Windows.
  test("drivesCore: named, picked from the sockets, or neither", () => {
    const linux = hostFor("linux");
    const core = "/run/user/7/herdr-core/default.sock";
    expect(drivesCore({ COLLIE_MUX: "herdr-core" }, HOME, () => false, linux)).toBe(true);
    expect(drivesCore({ COLLIE_MUX: "herdr" }, HOME, (p) => p === core, linux)).toBe(false);
    expect(drivesCore({ XDG_RUNTIME_DIR: "/run/user/7" }, HOME, (p) => p === core, linux)).toBe(true);
    expect(drivesCore({ XDG_RUNTIME_DIR: "/run/user/7" }, HOME, () => true, linux)).toBe(false);
  });

  test("drivesCore: a Herdr TUI install is never the core, even while its socket is gone (mid-update)", () => {
    const linux = hostFor("linux");
    const core = "/run/user/7/herdr-core/default.sock";
    const env = { XDG_RUNTIME_DIR: "/run/user/7" };
    const tuiConfig = `${HOME}/.config/herdr/config.toml`;
    const plugins = `${HOME}/.config/herdr/plugins/config`;
    const none = (): readonly string[] => [];
    expect(drivesCore(env, HOME, (p) => p === core || p === tuiConfig, linux, none)).toBe(false);
    expect(drivesCore(env, HOME, (p) => p === core, linux, (dir) => (dir === plugins ? ["herdr.collie"] : []))).toBe(false);
    // The instance's own name still wins over the marker.
    expect(drivesCore({ ...env, COLLIE_MUX: "herdr-core" }, HOME, (p) => p === core || p === tuiConfig, linux, none)).toBe(true);
    expect(drivesCore(env, HOME, (p) => p === core, linux, none)).toBe(true);
  });

  test("drivesCore: Windows has no core, named or picked", () => {
    const win = hostFor("win32");
    expect(drivesCore({ COLLIE_MUX: "herdr-core" }, HOME, () => true, win)).toBe(false);
    expect(drivesCore({ XDG_RUNTIME_DIR: "/run/user/7" }, HOME, () => true, win)).toBe(false);
  });

  test("with no Herdr answer and no .env, the dir is ~/.config/collie", () => {
    expect(resolve({ herdr: null }).dir).toBe(join(HOME, ".config", "collie"));
  });
});
