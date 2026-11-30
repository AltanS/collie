import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

import { hostFor } from "./host.ts";
import {
  defaultSocketPath,
  envBool,
  isLoopbackBindHost,
  listenFailureLine,
  loadConfig,
  nonLoopbackBindRefusal,
  resolveBridgeHost,
  resolveStateDir,
  normaliseBasePath, hermesHome } from "./config.ts";
import { DEFAULT_MAX_UPLOAD_BYTES } from "./uploads.ts";

// loadConfig is the deployment contract — env vars in, a resolved Config out. Pure (just reads
// process.env + homedir), so we drive it by mutating the environment and restoring it after.

const KEYS = [
  "COLLIE_PORT",
  "COLLIE_HOST",
  "COLLIE_POLL_MS",
  "COLLIE_POLL_IDLE_MS",
  "COLLIE_NOTIFY_DELAY_MS",
  "COLLIE_CACHE_WARN_SECONDS",
  "COLLIE_WALKY_PAIR_LIMIT",
  "COLLIE_READ_LINES",
  "COLLIE_TRANSCRIPT",
  "COLLIE_TRANSCRIPT_ROOT",
  "COLLIE_REDACT",
  "COLLIE_CODEX_ROOT",
  "COLLIE_AGY_ROOT",
  "COLLIE_KIRO_ROOT",
  "KIRO_HOME",
  "COLLIE_PI_ROOT",
  "COLLIE_OPENCODE_ROOT",
  "COLLIE_GROK_ROOT",
  "COLLIE_HERMES_ROOT",
  "COLLIE_OPENCLAW_ROOT",
  "COLLIE_MUSE_ROOT",
  "COLLIE_DSH_ROOT",
  "DSH_HOME",
  "COLLIE_MCODE_ROOT",
  "MINIMAX_DATA_DIR",
  // Each harness's own home var participates in journal-root resolution, so the suite must own them
  // too — otherwise a developer with CODEX_HOME set gets different results than CI.
  "CODEX_HOME",
  "PI_CODING_AGENT_DIR",
  "XDG_DATA_HOME",
  "GROK_HOME",
  "HERMES_HOME",
  "OPENCLAW_STATE_DIR",
  "COLLIE_SUBMIT_KEYS",
  "COLLIE_TRUSTED_USER",
  "COLLIE_TRUSTED_USER_OPTIONAL",
  "COLLIE_ALLOW_NON_LOOPBACK_BIND",
  "COLLIE_ALLOW_ANY_HOST",
  "COLLIE_TAILSCALE_HOSTS",
  "COLLIE_DEVICE_HEADER",
  "COLLIE_DEVICE_ALLOWLIST",
  "COLLIE_ALLOWED_ORIGINS",
  "COLLIE_PUBLIC_HOSTS",
  "COLLIE_VAPID_PUBLIC",
  "COLLIE_VAPID_PRIVATE",
  "COLLIE_VAPID_SUBJECT",
  "COLLIE_STATE_DIR",
  "COLLIE_MULTI_SESSION",
  "COLLIE_SKIP_SERVE",
  "COLLIE_AUTH_RETURN",
  "COLLIE_MAX_UPLOAD_MB",
  "COLLIE_UPLOAD_EXTRA_TYPES",
  "HERDR_SOCKET_PATH",
  "HERDR_PLUGIN_STATE_DIR",
  "HERDR_PLUGIN_CONFIG_DIR",
  "COLLIE_HERDR_DIAL",
];

let saved: Record<string, string | undefined>;

beforeEach(() => {
  saved = {};
  for (const k of KEYS) {
    saved[k] = process.env[k];
    delete process.env[k];
  }
});

afterEach(() => {
  for (const k of KEYS) {
    const v = saved[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

describe("loadConfig", () => {
  test("uses safe single-user defaults", () => {
    const cfg = loadConfig();
    expect(cfg.port).toBe(8787);
    expect(cfg.host).toBe("127.0.0.1");
    expect(cfg.pollMs).toBe(1500);
    expect(cfg.pollIdleMs).toBe(12_000);
    expect(cfg.readLines).toBe(200);
    // Transcript history defaults ON — it's the only scrollback a Claude pane can ever have.
    expect(cfg.transcript).toBe(true);
    // One root by default, and it is a list of one rather than a special case (issue #92).
    expect(cfg.journalRoots.claude).toHaveLength(1);
    expect(cfg.journalRoots.claude[0]).toBe(join(homedir(), ".claude", "projects"));
    // OpenCode keeps ONE sqlite database at the top of its XDG data dir — no per-session files.
    expect(cfg.journalRoots.opencode).toEqual([join(homedir(), ".local", "share", "opencode")]);
    expect(cfg.journalRoots.grok).toEqual([join(homedir(), ".grok", "sessions")]);
    expect(cfg.journalRoots.hermes).toEqual([join(homedir(), ".hermes")]);
    expect(cfg.journalRoots.kiro).toEqual([join(homedir(), ".kiro", "sessions")]);
    expect(cfg.journalRoots.openclaw).toEqual([join(homedir(), ".openclaw")]);
    expect(cfg.journalRoots.mcode).toEqual([join(homedir(), ".minimax", "v2", "sessions")]);
    expect(cfg.journalRoots.agy).toEqual([join(homedir(), ".gemini", "antigravity-cli")]);
    expect(cfg.submitKeys).toEqual(["Enter"]);
    expect(cfg.trustedUser).toBe("");
    expect(cfg.trustedUserOptional).toBe(false);
    expect(cfg.allowedOrigins).toEqual([]);
    expect(cfg.notifyDelayMs).toBe(30_000);
    expect(cfg.pushWords).toBe(true);
    expect(cfg.allowAnyHost).toBe(false);
    expect(cfg.allowNonLoopbackBind).toBe(false);
    expect(cfg.tailscaleHosts).toEqual([]);
    expect(cfg.publicHosts).toEqual([]);
    // Per-device auth is off by default (empty header = feature disabled).
    expect(cfg.deviceHeader).toBe("");
    expect(cfg.deviceAllowlist).toEqual([]);
    // Multi-session support is on by default.
    expect(cfg.multiSession).toBe(true);
    // tailscale serve is used by default (reverse-proxy bypass is opt-in).
    expect(cfg.skipServe).toBe(false);
  });

  test("COLLIE_ACCOUNT_WINDOWS is claude and codex by default, a list names harnesses, 0 turns it off (ADR 0191)", () => {
    const base = { ...process.env, COLLIE_ACCOUNT_WINDOWS: undefined };
    expect(loadConfig(base).accountWindows).toEqual(["claude", "codex"]);
    for (const off of ["0", "off", "false", "no"]) expect(loadConfig({ ...base, COLLIE_ACCOUNT_WINDOWS: off }).accountWindows).toEqual([]);
    for (const on of ["1", "on", "true", "yes"]) expect(loadConfig({ ...base, COLLIE_ACCOUNT_WINDOWS: on }).accountWindows).toEqual(["claude", "codex"]);
    expect(loadConfig({ ...base, COLLIE_ACCOUNT_WINDOWS: "all" }).accountWindows).toEqual(["claude", "codex"]);
    expect(loadConfig({ ...base, COLLIE_ACCOUNT_WINDOWS: " Codex, claude " }).accountWindows).toEqual(["claude", "codex"]);
  });

  test("COLLIE_ACCOUNT_WINDOWS with an unknown id warns and keeps only the known ids", () => {
    const warnings: string[] = [];
    const realWarn = console.warn;
    console.warn = (...args: unknown[]) => void warnings.push(args.map(String).join(" "));
    try {
      expect(loadConfig({ ...process.env, COLLIE_ACCOUNT_WINDOWS: "codex,gork" }).accountWindows).toEqual(["codex"]);
      expect(loadConfig({ ...process.env, COLLIE_ACCOUNT_WINDOWS: "claude,opencode,grok" }).accountWindows).toEqual(["claude"]);
    } finally {
      console.warn = realWarn;
    }
    expect(warnings.join("\n")).toContain('COLLIE_ACCOUNT_WINDOWS: unknown id "gork"');
    expect(warnings.join("\n")).toContain(`COLLIE_ACCOUNT_WINDOWS: "opencode", "grok" ignored: removed, because Collie no longer reads another program's login`);
  });

  test("parses COLLIE_MULTI_SESSION as a boolean toggle (default on)", () => {
    // Falsey spellings turn it off (pin to the primary session only).
    for (const off of ["off", "0", "false", "no", "OFF", " False "]) {
      process.env.COLLIE_MULTI_SESSION = off;
      expect(loadConfig().multiSession).toBe(false);
    }
    // Truthy spellings keep it on.
    for (const on of ["on", "1", "true", "yes", "ON", " True "]) {
      process.env.COLLIE_MULTI_SESSION = on;
      expect(loadConfig().multiSession).toBe(true);
    }
    // Garbage and empty fall back to the default (on).
    process.env.COLLIE_MULTI_SESSION = "banana";
    expect(loadConfig().multiSession).toBe(true);
    process.env.COLLIE_MULTI_SESSION = "";
    expect(loadConfig().multiSession).toBe(true);
  });

  test("parses COLLIE_SKIP_SERVE as a boolean toggle (default off)", () => {
    // Truthy spellings turn it on (reverse-proxy mode; bypass tailscale serve).
    for (const on of ["on", "1", "true", "yes", "ON", " True "]) {
      process.env.COLLIE_SKIP_SERVE = on;
      expect(loadConfig().skipServe).toBe(true);
    }
    // Falsey spellings keep it off (the default tailscale serve path).
    for (const off of ["off", "0", "false", "no", "OFF", " False "]) {
      process.env.COLLIE_SKIP_SERVE = off;
      expect(loadConfig().skipServe).toBe(false);
    }
    // Garbage and empty fall back to the default (off).
    process.env.COLLIE_SKIP_SERVE = "banana";
    expect(loadConfig().skipServe).toBe(false);
    process.env.COLLIE_SKIP_SERVE = "";
    expect(loadConfig().skipServe).toBe(false);
  });

  test("parses COLLIE_TRANSCRIPT as a boolean toggle (default ON)", () => {
    for (const off of ["off", "0", "false", "no", "OFF"]) {
      process.env.COLLIE_TRANSCRIPT = off;
      expect(loadConfig().transcript).toBe(false);
    }
    for (const on of ["on", "1", "true", "yes"]) {
      process.env.COLLIE_TRANSCRIPT = on;
      expect(loadConfig().transcript).toBe(true);
    }
    // Garbage falls back to the default — a typo must not silently remove the only scrollback a
    // Claude pane has.
    process.env.COLLIE_TRANSCRIPT = "banana";
    expect(loadConfig().transcript).toBe(true);
  });

  test("COLLIE_REDACT masks secrets by default and turns off with off/0/false/no", () => {
    expect(loadConfig().redact).toBe(true);
    for (const off of ["off", "0", "false", "no", "OFF"]) {
      process.env.COLLIE_REDACT = off;
      expect(loadConfig().redact).toBe(false);
    }
    process.env.COLLIE_REDACT = "on";
    expect(loadConfig().redact).toBe(true);
    // A typo must not quietly turn the mask off.
    process.env.COLLIE_REDACT = "banana";
    expect(loadConfig().redact).toBe(true);
  });

  // COLLIE_TRANSCRIPT_ROOT predates the per-harness split and meant Claude's root — it keeps meaning
  // exactly that, so an existing deployment's env survives the change untouched.
  test("COLLIE_TRANSCRIPT_ROOT relocates the CLAUDE journal root", () => {
    process.env.COLLIE_TRANSCRIPT_ROOT = "/srv/claude/projects";
    expect(loadConfig().journalRoots.claude).toEqual(["/srv/claude/projects"]);
  });

  // The multi-profile case from issue #92: CLAUDE_CONFIG_DIR gives each Claude profile its own
  // projects tree, so one root can only ever serve half the herd's history.
  test("COLLIE_TRANSCRIPT_ROOT takes several roots, comma-separated and in order", () => {
    process.env.COLLIE_TRANSCRIPT_ROOT = "/srv/work/projects,/srv/personal/projects";
    expect(loadConfig().journalRoots.claude).toEqual([
      "/srv/work/projects",
      "/srv/personal/projects",
    ]);
  });

  test("whitespace and empty entries around the separators are dropped", () => {
    process.env.COLLIE_TRANSCRIPT_ROOT = " /a/projects , , /b/projects ,";
    expect(loadConfig().journalRoots.claude).toEqual(["/a/projects", "/b/projects"]);
  });

  // An empty value used to become a root of `""` — which resolves against the bridge's cwd, not a
  // journal. Falling back to the default is both safer and what the operator meant.
  test("an empty value falls back to the default root", () => {
    process.env.COLLIE_TRANSCRIPT_ROOT = "   ";
    expect(loadConfig().journalRoots.claude).toEqual([join(homedir(), ".claude", "projects")]);
  });

  test("every harness root takes a list, not just Claude's", () => {
    process.env.COLLIE_CODEX_ROOT = "/a/sessions,/b/sessions";
    process.env.COLLIE_PI_ROOT = "/c/sessions,/d/sessions";
    process.env.COLLIE_OPENCODE_ROOT = "/e/opencode,/f/opencode";
    process.env.COLLIE_GROK_ROOT = "/g/sessions,/h/sessions";
    const cfg = loadConfig();
    expect(cfg.journalRoots.codex).toEqual(["/a/sessions", "/b/sessions"]);
    expect(cfg.journalRoots.pi).toEqual(["/c/sessions", "/d/sessions"]);
    expect(cfg.journalRoots.opencode).toEqual(["/e/opencode", "/f/opencode"]);
    expect(cfg.journalRoots.grok).toEqual(["/g/sessions", "/h/sessions"]);
  });

  test("each harness's own home var relocates its journal root", () => {
    process.env.CODEX_HOME = "/srv/codex";
    process.env.PI_CODING_AGENT_DIR = "/srv/pi";
    process.env.XDG_DATA_HOME = "/srv/share";
    process.env.GROK_HOME = "/srv/grok";
    const cfg = loadConfig();
    expect(cfg.journalRoots.codex).toEqual([join("/srv/codex", "sessions")]);
    expect(cfg.journalRoots.pi).toEqual([join("/srv/pi", "sessions")]);
    expect(cfg.journalRoots.opencode).toEqual([join("/srv/share", "opencode")]);
    expect(cfg.journalRoots.grok).toEqual([join("/srv/grok", "sessions")]);
  });

  test("discovers bundled Gentle Shell beside stock Pi and Oh My Pi by default", () => {
    expect(loadConfig().journalRoots.pi).toEqual([
      join(homedir(), ".omp", "agent", "sessions"),
      join(homedir(), ".pi", "agent", "sessions"),
      join(homedir(), ".gentle-shell", "agent", "sessions"),
    ]);
  });

  test("an explicit COLLIE_* root beats the harness's home var", () => {
    process.env.CODEX_HOME = "/srv/codex";
    process.env.COLLIE_CODEX_ROOT = "/elsewhere/rollouts";
    expect(loadConfig().journalRoots.codex).toEqual(["/elsewhere/rollouts"]);
  });

  test("Kiro V3 follows KIRO_HOME, while the Collie root list wins", () => {
    // Given: Kiro's own config directory is relocated.
    process.env.KIRO_HOME = "/srv/kiro";
    // When: Collie resolves the journal roots.
    expect(loadConfig().journalRoots.kiro).toEqual([join("/srv/kiro", "sessions")]);
    process.env.COLLIE_KIRO_ROOT = " /srv/work/sessions, ,/srv/personal/sessions ";
    // Then: an explicit list preserves order and replaces the agent default.
    expect(loadConfig().journalRoots.kiro).toEqual(["/srv/work/sessions", "/srv/personal/sessions"]);
  });

  test("MiniMax Code follows MINIMAX_DATA_DIR, and a blank one is not a relative root", () => {
    // Given: the program's own data dir is relocated.
    process.env.MINIMAX_DATA_DIR = "/srv/mcode";
    // When: Collie resolves the journal roots.
    expect(loadConfig().journalRoots.mcode).toEqual([join("/srv/mcode", "v2", "sessions")]);
    // Then: a blank or spaces-only value counts as unset, as mcode counts it, and the default is a
    // real path rather than v2/sessions relative to the bridge's own folder.
    for (const blank of ["", "   "]) {
      process.env.MINIMAX_DATA_DIR = blank;
      expect(loadConfig().journalRoots.mcode).toEqual([join(homedir(), ".minimax", "v2", "sessions")]);
    }
    // And the Collie override still wins over both.
    process.env.MINIMAX_DATA_DIR = "/srv/mcode";
    process.env.COLLIE_MCODE_ROOT = "/elsewhere/sessions";
    expect(loadConfig().journalRoots.mcode).toEqual(["/elsewhere/sessions"]);
  });

  test("Kiro blank roots fall back to its home, as Kiro does with a blank KIRO_HOME", () => {
    // Given: a blank Collie override and a KIRO_HOME of spaces.
    process.env.COLLIE_KIRO_ROOT = " , ";
    process.env.KIRO_HOME = " ";
    // When: Collie resolves the journal roots.
    const roots = loadConfig().journalRoots.kiro;
    // Then: it reads the default ~/.kiro/sessions.
    expect(roots).toEqual([join(homedir(), ".kiro", "sessions")]);
  });

  test("COLLIE_HERMES_ROOT relocates Hermes state.db", () => {
    process.env.COLLIE_HERMES_ROOT = "/srv/hermes";
    expect(loadConfig().journalRoots.hermes).toEqual(["/srv/hermes"]);
  });

  test("Hermes's root follows HERMES_HOME, and the Collie override wins", () => {
    process.env.HERMES_HOME = "/srv/hermes-home";
    // `hermesHome` resolves the value to compare it with ~/.hermes, so on Windows it gains a drive.
    expect(loadConfig().journalRoots.hermes).toEqual([resolve("/srv/hermes-home")]);
    process.env.COLLIE_HERMES_ROOT = "/srv/hermes";
    expect(loadConfig().journalRoots.hermes).toEqual(["/srv/hermes"]);
  });

  // A process Hermes runs inside a named profile has HERMES_HOME set to that profile's folder, and
  // Hermes keeps every profile under its home, not under the profile (`get_default_hermes_root`).
  test("a HERMES_HOME that is a named profile resolves to the home that holds every profile", () => {
    const home = resolve("/home/u");
    const native = join(home, ".hermes");
    expect(hermesHome(undefined, home)).toBe(native);
    expect(hermesHome("", home)).toBe(native);
    expect(hermesHome(join(native, "profiles", "assistant"), home)).toBe(native);
    expect(hermesHome(native, home)).toBe(native);
    expect(hermesHome(join(resolve("/opt/data"), "profiles", "coder"), home)).toBe(resolve("/opt/data"));
    expect(hermesHome(resolve("/opt/data"), home)).toBe(resolve("/opt/data"));
    expect(hermesHome(join(home, ".hermes-other"), home)).toBe(join(home, ".hermes-other"));
  });

  test("OpenClaw's state folder follows OPENCLAW_STATE_DIR, and the Collie override wins", () => {
    process.env.OPENCLAW_STATE_DIR = "/srv/openclaw-state";
    expect(loadConfig().journalRoots.openclaw).toEqual(["/srv/openclaw-state"]);
    process.env.COLLIE_OPENCLAW_ROOT = "/srv/a,/srv/b";
    expect(loadConfig().journalRoots.openclaw).toEqual(["/srv/a", "/srv/b"]);
  });

  // The operator's rows sit beside their .env, and the launcher hands us that dir precisely so the
  // bridge and scripts/collie-ctl.sh never disagree about which one it is.
  test("commands.toml is resolved in the plugin config dir the launcher passed", () => {
    process.env.HERDR_PLUGIN_CONFIG_DIR = "/srv/herdr/plugins/collie";
    expect(loadConfig().commandsFile).toBe(join("/srv/herdr/plugins/collie", "commands.toml"));
    expect(loadConfig().keysFile).toBe(join("/srv/herdr/plugins/collie", "keys.toml"));
    expect(loadConfig().shortcutsFile).toBe(join("/srv/herdr/plugins/collie", "shortcuts.toml"));
    delete process.env.HERDR_PLUGIN_CONFIG_DIR;
    expect(loadConfig().commandsFile).toBe(join(homedir(), ".config", "collie", "commands.toml"));
    expect(loadConfig().keysFile).toBe(join(homedir(), ".config", "collie", "keys.toml"));
    expect(loadConfig().shortcutsFile).toBe(join(homedir(), ".config", "collie", "shortcuts.toml"));
  });

  test("reads the per-device auth header and allowlist", () => {
    process.env.COLLIE_DEVICE_HEADER = "  X-Device-Id  ";
    process.env.COLLIE_DEVICE_ALLOWLIST = " phone , laptop ,";
    const cfg = loadConfig();
    expect(cfg.deviceHeader).toBe("X-Device-Id");
    expect(cfg.deviceAllowlist).toEqual(["phone", "laptop"]);
  });

  test("parses integer env vars and falls back to the default on garbage", () => {
    process.env.COLLIE_PORT = "9999";
    expect(loadConfig().port).toBe(9999);
    process.env.COLLIE_PORT = "not-a-number";
    expect(loadConfig().port).toBe(8787);
  });

  test("rejects trailing-garbage integers (parseInt would have accepted '8080abc')", () => {
    process.env.COLLIE_PORT = "8080abc";
    expect(loadConfig().port).toBe(8787);
    // Surrounding whitespace is still fine.
    process.env.COLLIE_READ_LINES = "  120  ";
    expect(loadConfig().readLines).toBe(120);
  });

  test("clamps out-of-range integers back to the default", () => {
    process.env.COLLIE_PORT = "0";
    expect(loadConfig().port).toBe(8787);
    process.env.COLLIE_PORT = "70000";
    expect(loadConfig().port).toBe(8787);
    process.env.COLLIE_POLL_MS = "100"; // below the 250 floor
    expect(loadConfig().pollMs).toBe(1500);
    process.env.COLLIE_POLL_IDLE_MS = "500"; // below the 1000 floor
    expect(loadConfig().pollIdleMs).toBe(12_000);
    process.env.COLLIE_NOTIFY_DELAY_MS = "-5"; // below the 0 floor
    expect(loadConfig().notifyDelayMs).toBe(30_000);
  });

  test("accepts an in-range integer and a zero notify delay", () => {
    process.env.COLLIE_POLL_MS = "250";
    expect(loadConfig().pollMs).toBe(250);
    process.env.COLLIE_POLL_IDLE_MS = "30000";
    expect(loadConfig().pollIdleMs).toBe(30_000);
    process.env.COLLIE_NOTIFY_DELAY_MS = "0";
    expect(loadConfig().notifyDelayMs).toBe(0);
  });

  test("COLLIE_CACHE_WARN_SECONDS defaults to 300 and is bounded at 30 and 3600", () => {
    // The push window for a watched pane (ADR 0042), and NOT the quarter-of-the-TTL threshold that
    // turns the countdown chip amber. Two numbers with two jobs, so this one has its own bounds: a
    // window shorter than one idle poll is noise, and an hour is past the longest TTL any rule claims.
    expect(loadConfig().cacheWarnSeconds).toBe(300);
    process.env.COLLIE_CACHE_WARN_SECONDS = "600";
    expect(loadConfig().cacheWarnSeconds).toBe(600);
    process.env.COLLIE_CACHE_WARN_SECONDS = "29";
    expect(loadConfig().cacheWarnSeconds).toBe(300);
    process.env.COLLIE_CACHE_WARN_SECONDS = "3601";
    expect(loadConfig().cacheWarnSeconds).toBe(300);
    process.env.COLLIE_CACHE_WARN_SECONDS = "five minutes";
    expect(loadConfig().cacheWarnSeconds).toBe(300);
  });

  test("COLLIE_WALKY_PAIR_LIMIT defaults to 12, takes 1 to 100 and falls back to 12 outside that or off a number", () => {
    expect(loadConfig().walkyPairLimit).toBe(12);
    process.env.COLLIE_WALKY_PAIR_LIMIT = "2";
    expect(loadConfig().walkyPairLimit).toBe(2);
    process.env.COLLIE_WALKY_PAIR_LIMIT = "100";
    expect(loadConfig().walkyPairLimit).toBe(100);
    process.env.COLLIE_WALKY_PAIR_LIMIT = "0";
    expect(loadConfig().walkyPairLimit).toBe(12);
    process.env.COLLIE_WALKY_PAIR_LIMIT = "101";
    expect(loadConfig().walkyPairLimit).toBe(12);
    process.env.COLLIE_WALKY_PAIR_LIMIT = "many";
    expect(loadConfig().walkyPairLimit).toBe(12);
  });

  test("uses the default upload cap when unset, and resolves COLLIE_MAX_UPLOAD_MB to bytes", () => {
    expect(loadConfig().maxUploadBytes).toBe(DEFAULT_MAX_UPLOAD_BYTES);
    process.env.COLLIE_MAX_UPLOAD_MB = "5";
    expect(loadConfig().maxUploadBytes).toBe(5 * 1024 * 1024);
  });

  test("an out-of-range or non-integer COLLIE_MAX_UPLOAD_MB falls back to the default", () => {
    process.env.COLLIE_MAX_UPLOAD_MB = "0";
    expect(loadConfig().maxUploadBytes).toBe(DEFAULT_MAX_UPLOAD_BYTES);
    process.env.COLLIE_MAX_UPLOAD_MB = "9999";
    expect(loadConfig().maxUploadBytes).toBe(DEFAULT_MAX_UPLOAD_BYTES);
    process.env.COLLIE_MAX_UPLOAD_MB = "not-a-number";
    expect(loadConfig().maxUploadBytes).toBe(DEFAULT_MAX_UPLOAD_BYTES);
  });

  test("COLLIE_UPLOAD_EXTRA_TYPES normalises entries: lowercased, leading dot forgiven, invalid dropped, deduped", () => {
    process.env.COLLIE_UPLOAD_EXTRA_TYPES = " .RB, ex ,bad name,rb";
    expect(loadConfig().uploadExtraTypes).toEqual(["rb", "ex"]);
  });

  test("reads the public-hosts allowlist, trimming and dropping blanks", () => {
    process.env.COLLIE_PUBLIC_HOSTS = " collie.example.ts.net , collie.example.com:8443 ,";
    expect(loadConfig().publicHosts).toEqual([
      "collie.example.ts.net",
      "collie.example.com:8443",
    ]);
  });

  test("splits comma lists, trimming whitespace and dropping blanks", () => {
    process.env.COLLIE_SUBMIT_KEYS = " ctrl+a , Enter ,";
    expect(loadConfig().submitKeys).toEqual(["ctrl+a", "Enter"]);
    process.env.COLLIE_ALLOWED_ORIGINS = "https://a.example.com, https://b.example.com";
    expect(loadConfig().allowedOrigins).toEqual(["https://a.example.com", "https://b.example.com"]);
  });

  test("falls back to [Enter] when COLLIE_SUBMIT_KEYS is empty", () => {
    process.env.COLLIE_SUBMIT_KEYS = "";
    expect(loadConfig().submitKeys).toEqual(["Enter"]);
  });

  test("honours an explicit trusted user", () => {
    process.env.COLLIE_TRUSTED_USER = "me@example.com";
    const cfg = loadConfig();
    expect(cfg.trustedUser).toBe("me@example.com");
  });

  test("carries a non-loopback bind and its escape hatch without deciding either", () => {
    process.env.COLLIE_HOST = "0.0.0.0";
    // loadConfig REPORTS the bind; it does not refuse it. The refusal needs the crew mode, which is
    // resolved after this runs (bridge/index.ts) — see nonLoopbackBindRefusal below.
    expect(loadConfig().host).toBe("0.0.0.0");
    expect(loadConfig().allowNonLoopbackBind).toBe(false);
    process.env.COLLIE_ALLOW_NON_LOOPBACK_BIND = "1";
    expect(loadConfig().allowNonLoopbackBind).toBe(true);
  });

  test("parses discovered Tailscale hosts and the two fail-closed opt-outs", () => {
    process.env.COLLIE_TAILSCALE_HOSTS = "host.tailnet.ts.net,100.64.10.1";
    process.env.COLLIE_ALLOW_ANY_HOST = "1";
    process.env.COLLIE_TRUSTED_USER_OPTIONAL = "1";
    const cfg = loadConfig();
    expect(cfg.tailscaleHosts).toEqual(["host.tailnet.ts.net", "100.64.10.1"]);
    expect(cfg.allowAnyHost).toBe(true);
    expect(cfg.trustedUserOptional).toBe(true);
  });

  test("dial mode defaults to auto and accepts a forced dialer", () => {
    expect(loadConfig().dialMode).toBe("auto");
    process.env.COLLIE_HERDR_DIAL = "net";
    expect(loadConfig().dialMode).toBe("net");
    process.env.COLLIE_HERDR_DIAL = "BUN"; // case-insensitive
    expect(loadConfig().dialMode).toBe("bun");
  });

  test("an unrecognised dial mode falls back to auto rather than dialling nothing", () => {
    process.env.COLLIE_HERDR_DIAL = "carrier-pigeon";
    expect(loadConfig().dialMode).toBe("auto");
  });
});

describe("listenFailureLine", () => {
  const base = { door: "front door", port: 8787, code: "EADDRNOTAVAIL", message: "Failed to start server", interfaces: ["127.0.0.1", "192.168.1.5"] } as const;

  test("names the door, the address, the port, the code and the message in one FATAL line", () => {
    const line = listenFailureLine({ ...base, host: "127.0.0.1" });
    expect(line.startsWith("[bridge] FATAL: front door cannot listen on 127.0.0.1:8787")).toBe(true);
    expect(line).toContain("EADDRNOTAVAIL");
    expect(line).toContain("Failed to start server");
    expect(line).not.toContain("\n");
  });

  test("a loopback host gets no Tailscale hint, even when no interface lists it", () => {
    expect(listenFailureLine({ ...base, host: "127.0.0.1", interfaces: [] })).not.toContain("Tailscale");
    expect(listenFailureLine({ ...base, host: "::1", interfaces: [] })).not.toContain("Tailscale");
  });

  test("a wildcard host gets no hint", () => {
    expect(listenFailureLine({ ...base, host: "0.0.0.0", interfaces: [] })).not.toContain("Tailscale");
    expect(listenFailureLine({ ...base, host: "", interfaces: [] })).toContain("every interface");
  });

  test("a tailnet host that no interface holds gets the hint", () => {
    const line = listenFailureLine({ ...base, host: "100.64.10.8", door: "standby door" });
    expect(line).toContain("standby door cannot listen on 100.64.10.8:8787");
    expect(line).toContain("address not on any interface yet (is Tailscale up?)");
  });

  test("a tailnet host that an interface holds gets no hint", () => {
    expect(listenFailureLine({ ...base, host: "100.64.10.8", interfaces: ["127.0.0.1", "100.64.10.8"] })).not.toContain("Tailscale");
  });

  test("a missing code is said in words", () => {
    expect(listenFailureLine({ ...base, host: "127.0.0.1", code: undefined })).toContain("no code");
  });
});

describe("nonLoopbackBindRefusal", () => {
  test("a loopback bind is never refused, whatever the hatch says", () => {
    expect(nonLoopbackBindRefusal({ host: "127.0.0.1", allowNonLoopbackBind: false })).toBeNull();
    expect(nonLoopbackBindRefusal({ host: "::1", allowNonLoopbackBind: false })).toBeNull();
  });

  test("a wide bind is refused, and names the one variable that permits it", () => {
    const why = nonLoopbackBindRefusal({ host: "0.0.0.0", allowNonLoopbackBind: false });
    expect(why).toMatch(/not a loopback address/);
    expect(why).toContain("COLLIE_ALLOW_NON_LOOPBACK_BIND=1");
  });

  test("an empty COLLIE_HOST is a wide bind, and says so in words", () => {
    expect(nonLoopbackBindRefusal({ host: "", allowNonLoopbackBind: false })).toContain(
      "every interface",
    );
  });

  test("the escape hatch clears it", () => {
    expect(nonLoopbackBindRefusal({ host: "10.0.0.4", allowNonLoopbackBind: true })).toBeNull();
  });
});

// Pure — both platform branches are testable from any host (expectations use join() so the
// host's separator never leaks into the assertion).
describe("isLoopbackBindHost", () => {
  test("accepts loopback spellings and rejects wildcards and LAN", () => {
    expect(isLoopbackBindHost("127.0.0.1")).toBe(true);
    expect(isLoopbackBindHost("localhost")).toBe(true);
    expect(isLoopbackBindHost("::1")).toBe(true);
    expect(isLoopbackBindHost("[::1]")).toBe(true);
    expect(isLoopbackBindHost("127.1.2.3")).toBe(true);
    expect(isLoopbackBindHost("0.0.0.0")).toBe(false);
    expect(isLoopbackBindHost("::")).toBe(false);
    expect(isLoopbackBindHost("10.0.0.1")).toBe(false);
    expect(isLoopbackBindHost("example.com")).toBe(false);
  });
});

describe("defaultSocketPath", () => {
  test("unix default lives under ~/.config/herdr", () => {
    expect(defaultSocketPath(hostFor("linux"), {}, "/home/u")).toBe("/home/u/.config/herdr/herdr.sock");
    expect(defaultSocketPath(hostFor("darwin"), {}, "/Users/u")).toBe("/Users/u/.config/herdr/herdr.sock");
  });

  test("win32 default honours APPDATA", () => {
    expect(defaultSocketPath(hostFor("win32"), { APPDATA: "C:\\Users\\u\\AppData\\Roaming" }, "C:\\Users\\u")).toBe(
      "C:\\Users\\u\\AppData\\Roaming\\herdr\\herdr.sock",
    );
  });

  test("win32 falls back to <home>/AppData/Roaming when APPDATA is unset", () => {
    expect(defaultSocketPath(hostFor("win32"), {}, "C:\\Users\\u")).toBe(
      "C:\\Users\\u\\AppData\\Roaming\\herdr\\herdr.sock",
    );
  });
});

// #226: a Herdr plugin action carries HERDR_PLUGIN_STATE_DIR and the service does not, so honouring it
// sent `push-test` (and every other state-reading action) to a directory the bridge never uses.
describe("resolveStateDir", () => {
  test("ignores the state dir Herdr injects into a plugin action", () => {
    expect(resolveStateDir({ HERDR_PLUGIN_STATE_DIR: "/h/.local/state/herdr/plugins/herdr.collie" }, "/h")).toBe(
      join("/h", ".local", "state", "collie"),
    );
  });

  test("COLLIE_STATE_DIR still moves it, with or without Herdr's variable beside it", () => {
    expect(resolveStateDir({ COLLIE_STATE_DIR: "/s" }, "/h")).toBe("/s");
    expect(resolveStateDir({ COLLIE_STATE_DIR: "/s", HERDR_PLUGIN_STATE_DIR: "/p" }, "/h")).toBe("/s");
  });
});

// Also the source `cli/doctor.ts`'s bind check and `cli/lifecycle.ts`'s readiness probe read, so a
// peer's COLLIE_HOST resolves identically wherever it's asked.
describe("resolveBridgeHost", () => {
  test("absent COLLIE_HOST resolves to loopback", () => {
    expect(resolveBridgeHost({})).toBe("127.0.0.1");
  });

  test("an explicit COLLIE_HOST is used verbatim — a peer's tailnet address, say", () => {
    expect(resolveBridgeHost({ COLLIE_HOST: "100.64.10.8" })).toBe("100.64.10.8");
  });

  test("explicitly empty is passed through, not defaulted — the wildcard-bind case", () => {
    expect(resolveBridgeHost({ COLLIE_HOST: "" })).toBe("");
  });
});

// Exported so mode-scoped config (bridge/crew/config.ts) parses its env in this exact style instead
// of growing a second reader. The env source is injectable, which is the only new thing here — the
// truth table below is the one loadConfig has always used.
describe("envBool", () => {
  test("empty and unset fall back", () => {
    expect(envBool("X", true, {})).toBe(true);
    expect(envBool("X", false, {})).toBe(false);
    expect(envBool("X", true, { X: "" })).toBe(true);
    expect(envBool("X", true, { X: "   " })).toBe(true);
  });

  test("the truthy and falsy vocabularies, case-insensitively", () => {
    for (const v of ["on", "1", "true", "yes", "TRUE", " Yes "]) expect(envBool("X", false, { X: v })).toBe(true);
    for (const v of ["off", "0", "false", "no", "OFF", " No "]) expect(envBool("X", true, { X: v })).toBe(false);
  });

  test("garbage falls back rather than silently flipping a feature", () => {
    expect(envBool("X", true, { X: "maybe" })).toBe(true);
    expect(envBool("X", false, { X: "maybe" })).toBe(false);
  });

  test("defaults to process.env when no source is given", () => {
    process.env.COLLIE_MULTI_SESSION = "off";
    expect(envBool("COLLIE_MULTI_SESSION", true)).toBe(false);
  });
});

// ADR 0052: the mount is a runtime setting, and this is its one reader.
describe("normaliseBasePath — COLLIE_BASE_PATH as the bridge mounts it", () => {
  test("the root for unset, empty and a bare slash", () => {
    for (const v of [undefined, "", "  ", "/", "//"]) expect(normaliseBasePath(v)).toBe("/");
  });

  test("one leading and one trailing slash around the given segments", () => {
    for (const v of ["collie", "/collie", "collie/", "/collie/", "//collie//", " /collie "]) {
      expect(normaliseBasePath(v)).toBe("/collie/");
    }
    expect(normaliseBasePath("apps/collie")).toBe("/apps/collie/");
  });

  test("refuses what a URL path cannot carry, and answers the root", () => {
    for (const v of ["..", "/a/../b", "./collie", "a b", "a?b", "a#b", "a\\b"]) {
      expect(normaliseBasePath(v)).toBe("/");
    }
  });

  test("loadConfig carries it", () => {
    process.env.COLLIE_BASE_PATH = "collie";
    expect(loadConfig().basePath).toBe("/collie/");
    delete process.env.COLLIE_BASE_PATH;
    expect(loadConfig().basePath).toBe("/");
  });
});

describe("COLLIE_AUTH_RETURN — /auth/ goes back to the app", () => {
  test("off unless the operator sets it", () => {
    expect(loadConfig().authReturn).toBe(false);
    process.env.COLLIE_AUTH_RETURN = "1";
    expect(loadConfig().authReturn).toBe(true);
  });
});

describe("loadConfig picks herdr-core with no COLLIE_MUX only where the Herdr TUI is absent (M74)", () => {
  const core = "/run/user/7/herdr-core/default.sock";
  const env = { XDG_RUNTIME_DIR: "/run/user/7", HERDR_SOCKET_PATH: "/home/dev/.config/herdr/herdr.sock" };
  // The pick lists Herdr's plugin config dir; the test host has none, whatever the real home holds.
  const noDirs = (): readonly string[] => [];
  const tuiConfig = join(homedir(), ".config", "herdr", "config.toml").replaceAll("\\", "/");

  // herdr-core runs on Linux and macOS only (M74), so Windows keeps `herdr` on the same sockets.
  test("only the core socket: herdr-core on that socket, with the reason; Windows keeps herdr", () => {
    const cfg = loadConfig(env, (path) => path === core, noDirs);
    if (process.platform === "win32") {
      expect(cfg.mux).toBe("herdr");
      expect(cfg.muxPickedBecause).toBe("");
      return;
    }
    expect(cfg.mux).toBe("herdr-core");
    expect(cfg.muxEndpoint).toBe(core);
    expect(cfg.muxPickedBecause).toContain(core);
    expect(cfg.muxNotPickedBecause).toBe("");
  });

  test("the TUI socket is there: herdr, as before, and the core socket is named as not picked", () => {
    const cfg = loadConfig(env, () => true, noDirs);
    expect(cfg.mux).toBe("herdr");
    expect(cfg.muxEndpoint).toBe(env.HERDR_SOCKET_PATH);
    expect(cfg.muxPickedBecause).toBe("");
    if (process.platform !== "win32") expect(cfg.muxNotPickedBecause).toContain(`a Herdr socket at ${env.HERDR_SOCKET_PATH}`);
  });

  test("the TUI socket is absent but the Herdr TUI is installed here: herdr, with the reason", () => {
    const cfg = loadConfig(env, (path) => path === core || path === tuiConfig, noDirs);
    expect(cfg.mux).toBe("herdr");
    expect(cfg.muxEndpoint).toBe(env.HERDR_SOCKET_PATH);
    expect(cfg.muxPickedBecause).toBe("");
    if (process.platform !== "win32") expect(cfg.muxNotPickedBecause).toContain("Herdr TUI install");
  });

  test("an explicit COLLIE_MUX is never second-guessed", () => {
    const cfg = loadConfig({ ...env, COLLIE_MUX: "herdr" }, (path) => path === core, noDirs);
    expect(cfg.mux).toBe("herdr");
    expect(cfg.muxPickedBecause).toBe("");
    expect(cfg.muxNotPickedBecause).toBe("");
  });
});

