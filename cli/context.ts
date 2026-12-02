import { chmodSync, existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import { DEFAULT_PORT, defaultSocketPath, normaliseBasePath, resolveStateDir } from "../bridge/config.ts";
import { HOST, type Host } from "../bridge/host.ts";
import { type CommandLane, instanceCommand, pathCollieIs, stableBinaryOf } from "../bridge/instance-command.ts";
import { drivesHerdrCore } from "../bridge/mux/herdr-core/pick.ts";
import {
  configFilePaths,
  hostFilePerms,
  overlayConfig,
  readConfigFilesSync,
  tightenPrivateFile,
  type ConfigFileLayer,
  type ConfigFileReader,
} from "../bridge/config-source.ts";
import { pluginRoot } from "../bridge/root.ts";
import { secretFileVerdict } from "../bridge/owner-only.ts";
import {
  DEFAULT_INSTANCE,
  fullNameOf,
  fullNameSlip,
  INSTANCE_NAME_PATTERN,
  INSTANCE_SHORT_PATTERN,
  instanceSuffixOf,
  isInstanceName,
  pluginConfigRoot,
  slipSentence,
  storedInstanceValue,
} from "../bridge/instance-name.ts";
import {
  herdrActionCommand,
  managedHandlerPath,
  PLUGIN_ID,
  pluginIdFor,
  type ServeMode,
} from "../bridge/front-door.ts";
import { findTool } from "./tools.ts";

// The plugin id and the two spellings built from it live in `bridge/front-door.ts`, beside the
// instance suffix they share — the bridge prints them too. Re-exported here, where every verb reads.
export { herdrActionCommand, PLUGIN_ID, pluginIdFor };
// The instance name lives in `bridge/instance-name.ts` (ADR 0194), because the bridge reads it too.
export { DEFAULT_INSTANCE, INSTANCE_NAME_PATTERN, isInstanceName };

/**
 * Everything a verb needs about *where things are*, resolved exactly once and passed down. No verb
 * module reads `process.env` on its own — a single resolution is what keeps the two entry points
 * (Herdr action vs a direct call) from reading different `.env` files, which is the bug
 * the pre-shim `collie-ctl.sh` recorded.
 */
export interface CliContext {
  /** The Collie checkout. */
  root: string;
  /**
   * The instance's full name (ADR 0194): `collie` for the host's first instance, `collie-<x>` for
   * `COLLIE_INSTANCE=<x>`. Decided by the 1.31.0 rule ({@link resolveInstance}); every name on disk
   * comes from it through `instanceSuffix` and is 1.31.0's, byte for byte.
   */
  instance: string;
  /** Where `.env` and the ownership record live. */
  configDir: string;
  /** Resolved home dir — `$HOME` when set, the passwd entry otherwise (there may be no env). */
  home: string;
  /**
   * What Herdr answered when the config folder was resolved (`askHerdr`): its folder, or null for no
   * answer. Absent when Herdr was not asked. Read by the command builder: a plain run for the legacy
   * folder is proven only when Herdr was asked and its answer cannot out-rank that folder.
   */
  herdrFolder?: string | null | undefined;
  /** `.env`-merged environment. The one env any verb should consult. */
  env: Environment;
  /**
   * The two `config.toml` files this process read, what they set and what was wrong with them
   * (ADR 0040). {@link CliContext.env} already has the layer spread UNDER it, so a verb reads values
   * from `env` as it always has; this field is for the three `config` verbs and `doctor`, which
   * report where a value came from rather than consume it.
   */
  configLayer: ConfigFileLayer;
  port: number;
  serveMode: ServeMode;
  /**
   * The tailnet listener port the https front door is published on — `443` unless the operator set
   * `COLLIE_SERVE_PORT`. Inert in http mode, where the listener is always {@link CliContext.port}.
   *
   * Resolved leniently here (an unusable value reads as 443) so no unrelated verb dies on a typo;
   * `cmdServe` re-reads the raw setting through {@link parseServePort} and REFUSES to publish on a
   * value it cannot trust. One parser, two policies — see {@link parseServePort}.
   */
  servePort: number;
  /**
   * The path this collie is mounted under (`COLLIE_BASE_PATH`, ADR 0052): `/` for the root,
   * `/collie/` behind a proxy that gives it a path. Read by the same function the bridge reads it
   * with, so the door `collie serve` publishes and the document the bridge serves name one mount.
   */
  basePath: string;
  socket: string;
  /** The single managed `tailscale serve` mapping's ownership record. */
  handlerFile: string;
  /**
   * Runtime state — the same directory the bridge resolves (`bridge/config.ts`'s `resolveStateDir`),
   * so the crew trust store a verb writes is the one the running service reads.
   */
  stateDir: string;
}

// Defined beside the ownership record that stores it (`bridge/front-door.ts`), so the record's
// `mode` field and this context's `serveMode` are one type rather than two that happen to agree.
export type { ServeMode };

/**
 * A process environment: variable names to values, an unset name reading `undefined`. Named rather
 * than written out as a bare dictionary at each site, so the CLI has one word for "the env".
 */
export interface Environment {
  [name: string]: string | undefined;
}

/**
 * Environment variables with a value for every name: a parsed `.env`, or the exact set a
 * supervised process is launched with — as opposed to {@link Environment}, where a name may be unset.
 */
export interface EnvVars {
  [name: string]: string;
}

// ── .env ─────────────────────────────────────────────────────────────────────
// Parsed in process, never `source`d. The shell had to `. "${CONFIG_DIR}/.env"`, which executes it:
// a `bun()` function defined in there would shadow the real binary and poison every later lookup
// (the hazard the pre-shim collie-ctl.sh worked around). Parsing removes the hazard outright — a
// `.env` can now only set variables.

/**
 * The two filesystem facts the permission guard needs. A seam, so its truth table is unit-tested
 * without a real file whose mode the test's own umask would decide.
 */
export interface EnvFilePerms {
  /** The file's permission bits (`mode & 0o777`), or `null` when it cannot be stated. */
  mode(path: string): number | null;
  /** Tighten it to `0600`. `false` when the chmod failed — a file owned by someone else. */
  tighten(path: string): boolean;
}

/**
 * Hold `.env` to owner-only, tightening it in place when it is not — and say so either way.
 *
 * This file holds `COLLIE_VAPID_PRIVATE` (a Web Push signing key) and, on a shared host, the
 * settings that decide who may type into this operator's terminals. A group- or world-readable one
 * is a credential leak that nothing else in Collie can detect: `EnvironmentFile=` and this CLI both
 * read it happily at any mode. So the read path is where it is checked.
 *
 * **Warn, never refuse.** A `.env` this process cannot chmod belongs to another user, and a Collie
 * that would not start because of it is a Collie the operator cannot use to fix it.
 *
 * Returns the line for stderr, or `null` when there was nothing to say.
 */
export function tightenEnvFile(path: string, perms: EnvFilePerms, repairAcl = false): string | null {
  // One rule, two files. `bridge/config-source.ts` owns it because a `config.toml` holding
  // `[push] vapid_private` raises exactly this question, and a second implementation would be a
  // second posture (ADR 0040). `repairAcl` matters on Windows only: see `loadContext`.
  return tightenPrivateFile(path, perms, repairAcl).warning;
}

/**
 * Parse `KEY=value` lines the way `set -a; . file` would for the assignment-only subset: `export`
 * prefixes, `#` comments, blank lines, and single/double quoted values (double quotes keep the
 * common `\n`/`\t`/`\"`/`\\` escapes; single quotes are literal). Anything that is not an
 * assignment is ignored rather than executed.
 */
export function parseEnvFile(text: string): EnvVars {
  const out: EnvVars = {};
  for (const rawLine of text.split("\n")) {
    const line = rawLine.trim();
    if (line === "" || line.startsWith("#")) continue;
    const m = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(line);
    if (m === null) continue;
    const key = m[1]!;
    let value = m[2]!;
    if (value.startsWith("'") && value.endsWith("'") && value.length >= 2) {
      value = value.slice(1, -1);
    } else if (value.startsWith('"') && value.endsWith('"') && value.length >= 2) {
      value = value
        .slice(1, -1)
        .replace(/\\([nrt"\\$`])/g, (_all, c: string) =>
          c === "n" ? "\n" : c === "r" ? "\r" : c === "t" ? "\t" : c,
        );
    } else {
      // Unquoted: strip a trailing inline comment the way the shell would only after whitespace.
      const hash = value.search(/\s#/);
      if (hash >= 0) value = value.slice(0, hash);
      value = value.trim();
    }
    out[key] = value;
  }
  return out;
}

/**
 * `text` with every name in `vars` assigned: an assignment already there is REPLACED where it
 * stands, a new one is appended.
 *
 * In place rather than appended-and-shadowed, because a `.env` is a file the operator reads and
 * edits: two `COLLIE_MUX=` lines where the last one silently wins is a file that lies to whoever
 * opens it next. Comments, blank lines and every other setting survive untouched — this is the only
 * writer of a file nobody else in Collie writes, and it must not become a rewriter of one.
 */
export function upsertEnvVars(text: string, vars: EnvVars): string {
  const lines = text === "" ? [] : text.split("\n");
  const pending = new Map(Object.entries(vars));
  const written = lines.map((line) => {
    const m = /^(\s*)(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)=/.exec(line);
    const key = m?.[2];
    if (key === undefined || !pending.has(key)) return line;
    const value = pending.get(key)!;
    pending.delete(key);
    return `${m?.[1] ?? ""}${key}=${quoteEnvValue(value)}`;
  });
  if (pending.size > 0) {
    // Past the last line that says anything, so an appended key lands under the file's content
    // rather than under whatever blank lines the last editor left at the bottom.
    written.length = written.findLastIndex((line) => line.trim() !== "") + 1;
    for (const [key, value] of pending) written.push(`${key}=${quoteEnvValue(value)}`);
  }
  if (written.length === 0) return "";
  // Exactly one trailing newline, whatever the file arrived with: the next append must not land on
  // the end of somebody else's assignment.
  return `${written.join("\n").replace(/\n+$/u, "")}\n`;
}

/** The bare characters {@link parseEnvFile} reads back unquoted, exactly as it reads them. */
const BARE_ENV_VALUE = /^[A-Za-z0-9_@%+=:,./-]*$/;

/**
 * A value as {@link parseEnvFile} would read it back — the round trip is the contract, and
 * `context.test.ts` pins it. Double quotes rather than single, because the escapes the parser
 * already understands live in that branch and a single-quoted value has no way to carry a `'`.
 */
function quoteEnvValue(value: string): string {
  if (BARE_ENV_VALUE.test(value)) return value;
  const escaped = value.replaceAll(/([\\"$`])/gu, "\\$1").replaceAll("\n", "\\n").replaceAll("\r", "\\r");
  return `"${escaped}"`;
}

// ── Config dir ───────────────────────────────────────────────────────────────

export interface ConfigDirDeps {
  env: Environment;
  home: string;
  fileExists: (p: string) => boolean;
  /** `herdr plugin config-dir <id>`, or null when herdr is absent / said nothing. */
  askHerdr: () => string | null;
}

export interface ConfigDirResult {
  dir: string;
  /** Diagnostic for stderr — a legacy `.env` that is now being ignored. */
  note: string | null;
  /**
   * What Herdr answered when it was asked (the unsuffixed instance with nothing injected): its folder,
   * or null for no answer. Absent when it was not asked.
   */
  herdrFolder?: string | null | undefined;
}

/**
 * Injected env → the Herdr CLI's answer → Herdr's conventional path → `~/.config/collie`, where
 * every step past the injected one counts ONLY when that directory actually holds a `.env`. Mirrors
 * the pre-shim `collie-ctl.sh` including the legacy-`.env`-ignored note, so config applied one way
 * is never silently dropped the other.
 *
 * **A dir with no `.env` is not in use, and may not out-rank one that is.** The `.env` test used to
 * apply to the conventional path and not to Herdr's answer, so a `herdr` binary merely present on
 * PATH captured the config dir of a Collie it does not manage. Nothing changes for a real
 * Herdr-managed install, where the plugin dir is the one holding the `.env`.
 *
 * **A named instance short-circuits the middle of that chain.** `deps.env` is the PROCESS env, read
 * before any `.env` merge, so a `COLLIE_INSTANCE` here is the operator's own — see the amendment at
 * "The instance suffix" below for why it may only DISCOVER the suffixed conventional dir, and must
 * refuse rather than resolve to another instance's files.
 */
export function resolveConfigDir(deps: ConfigDirDeps): ConfigDirResult {
  const legacy = join(deps.home, ".config", "collie");
  const conventionalFor = (suffix: string): string =>
    join(deps.home, ".config", "herdr", "plugins", "config", `${PLUGIN_ID}${suffix}`);
  // Shape-checked, not resolved: an unusable value falls through to the pre-instance behaviour so
  // that `resolveInstance` stays the single source of the "not a usable instance name" refusal.
  const raw = deps.env.COLLIE_INSTANCE?.trim();
  const instance = raw !== undefined && INSTANCE_PATTERN.test(raw) ? fullNameOf(raw) : null;
  let herdrFolder: string | null | undefined;
  const dir = pick();
  const note =
    // Silent for a named instance: the legacy `.env` belongs to the host's first Collie, and telling
    // a second instance to move it into its own dir would be advice to merge two configs.
    instance === null && dir !== legacy && deps.fileExists(join(legacy, ".env"))
      ? `note: ignoring legacy ${join(legacy, ".env")} — config now lives in ${join(dir, ".env")} (move it there).`
      : null;
  return { dir, note, herdrFolder };

  function pick(): string {
    const injected = deps.env.HERDR_PLUGIN_CONFIG_DIR?.trim();
    if (injected) return injected;
    if (instance !== null) {
      // Not `askHerdr()`: herdr only knows the unsuffixed plugin's dir, which is another instance's.
      const own = conventionalFor(instanceSuffix(instance));
      if (deps.fileExists(join(own, ".env"))) return own;
      // The one guard (ADR 0194): a full name written into the variable gets the fix.
      const slip = fullNameSlip(raw, { configRoot: pluginConfigRoot(deps.home), injectedDir: null, home: deps.home, fileExists: deps.fileExists });
      if (slip !== null) throw new Error(slipSentence(slip, null));
      // Text only, no rule (ADR 0194): a value that starts with `collie-` may be a full name.
      const after = (raw ?? "").startsWith(`${DEFAULT_INSTANCE}-`) ? (raw ?? "").slice(DEFAULT_INSTANCE.length + 1) : "";
      const meant = after === "" ? "" : ` Did you mean \`COLLIE_INSTANCE=${after}\`? The variable takes the part after \`collie-\`.`;
      throw new Error(
        `COLLIE_INSTANCE="${raw}" but no config at ${join(own, ".env")} — create it, or pass ` +
          `HERDR_PLUGIN_CONFIG_DIR explicitly. Refusing to fall back to another instance's config.${meant}`,
      );
    }
    // Herdr's answer wins only when it is IN USE. A `herdr` binary anywhere on PATH answers this
    // question for every Collie on the host, including one Herdr does not manage — and trusting it
    // unconditionally made a binary install ignore the `~/.config/collie/.env` its own installer
    // had just told the operator to write, under a note that called that file legacy.
    const asked = deps.askHerdr()?.trim();
    herdrFolder = asked === undefined || asked === "" ? null : asked;
    if (asked && deps.fileExists(join(asked, ".env"))) return asked;
    const conventional = conventionalFor("");
    if (deps.fileExists(join(conventional, ".env"))) return conventional;
    if (deps.fileExists(join(legacy, ".env"))) return legacy;
    // No `.env` anywhere: nothing is in use, so there is nothing to get wrong. Herdr's answer is
    // still the best guess at where a config would go on a host that runs Herdr.
    return asked || legacy;
  }
}

// ── Version ──────────────────────────────────────────────────────────────────

// Re-exported, not defined here. The resolver moved to `bridge/version.ts` when `hello` had to
// answer with this machine's version (CREW_PROTOCOL.md §7.1): the bridge cannot import from `cli/`,
// and two implementations that agree today are not the guarantee the spec asks for. Every existing
// caller keeps importing it from here.
export { collieVersion, collieVersionBare, collieVersionFrom } from "../bridge/version.ts";

/**
 * {@link EnvFilePerms} against the real filesystem. On Windows the access list decides instead of
 * the mode, which ended the false `.env was mode 666; tightened it to 600` on every command
 * ({@link hostFilePerms}, `bridge/owner-only.ts`).
 */
const diskEnvPerms: EnvFilePerms = hostFilePerms(HOST, {
  mode(path) {
    try {
      return statSync(path).mode & 0o777;
    } catch {
      return null;
    }
  },
  tighten(path) {
    try {
      chmodSync(path, 0o600);
      return true;
    } catch {
      return false;
    }
  },
}, (path, repair) => secretFileVerdict(path, { repair }));

/** File contents, or `null` when missing/unreadable. */
function readIfPresent(p: string): string | null {
  try {
    return readFileSync(p, "utf8");
  } catch {
    return null;
  }
}

/**
 * {@link ConfigFileReader} against the real filesystem. An absent file is not an error, which is the
 * ordinary case; a file that exists and will not open is, and says which.
 */
const diskConfigReader: ConfigFileReader = {
  read(path) {
    if (!existsSync(path)) return { text: null, error: null };
    try {
      return { text: readFileSync(path, "utf8"), error: null };
    } catch (err) {
      return { text: null, error: String(err) };
    }
  },
};

// ── Derived settings ─────────────────────────────────────────────────────────

/**
 * `COLLIE_PORT` → port, `COLLIE_SERVE_MODE` → https|http, `COLLIE_SERVE_PORT` → the https listener,
 * `HERDR_SOCKET_PATH` → socket.
 *
 * The port and socket defaults come from `bridge/config.ts`, not from a second copy: the CLI writes
 * them into the generated unit and the bridge reads them at boot, so a divergence would put the
 * service on one port and the banner on another.
 */
export function deriveSettings(
  env: Environment,
  home: string,
): Pick<CliContext, "port" | "serveMode" | "servePort" | "basePath" | "socket"> {
  const rawPort = env.COLLIE_PORT?.trim();
  const port = rawPort && /^\d+$/.test(rawPort) ? Number(rawPort) : DEFAULT_PORT;
  const mode = env.COLLIE_SERVE_MODE?.trim();
  return {
    port,
    serveMode: mode === "http" ? "http" : "https",
    servePort: effectiveServePort(env),
    basePath: normaliseBasePath(env.COLLIE_BASE_PATH),
    socket: env.HERDR_SOCKET_PATH?.trim() || defaultSocketPath(HOST, env, home),
  };
}

// ── COLLIE_SERVE_PORT ────────────────────────────────────────────────────────
// Several developers sharing one host each want their own tailnet URL, and a tailnet name is per
// host, not per user — so the second Collie needs a listener port of its own. `tailscale serve
// --https=<port>` takes any port (only `funnel` is restricted to 443/8443/10000), so this is still
// THE one managed front door (ADR 0001): only its port is now the operator's to choose.
//
// It is deliberately https-only. In http mode the listener IS the bridge port — that is what
// `COLLIE_PORT` already means — so a second port there would be two answers to one question, and
// `cmdServe` refuses the combination rather than picking one.

/** The port `tailscale serve` terminates TLS on unless the operator names another. */
export const DEFAULT_SERVE_PORT = 443;

/**
 * `COLLIE_SERVE_PORT` → the https listener port, or the reason it cannot be used.
 *
 * The one parser, read by two policies. {@link deriveSettings} takes the lenient half so that `url`,
 * `status`, `qr` and `doctor` keep working through a typo; `cmdServe` takes the strict half and
 * refuses to publish, because a front door on a port the operator did not ask for is a door they do
 * not know is open.
 */
export function parseServePort(
  env: Environment,
): { ok: true; port: number } | { ok: false; message: string } {
  const raw = env.COLLIE_SERVE_PORT?.trim();
  if (raw === undefined || raw === "") return { ok: true, port: DEFAULT_SERVE_PORT };
  const port = /^\d+$/.test(raw) ? Number(raw) : Number.NaN;
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return {
      ok: false,
      message: `COLLIE_SERVE_PORT="${raw}" is not a usable port — a whole number from 1 to 65535.`,
    };
  }
  return { ok: true, port };
}

/** {@link parseServePort}'s lenient half: an unusable value reads as the default. */
export function effectiveServePort(env: Environment): number {
  const parsed = parseServePort(env);
  return parsed.ok ? parsed.port : DEFAULT_SERVE_PORT;
}

// ── The instance suffix ──────────────────────────────────────────────────────
// Two Collies on one host — a stable one and a next-major one being shaken out beside it — need two
// of everything the CLI names: a unit, a launchd label, a pidfile, a log, an ownership record. One
// knob supplies the suffix for all of them, and NOTHING else: ports and state dirs stay explicitly
// configured, because a knob that INVENTS those would be inventing where a second service writes.
//
// Amended 2026-08-12: the config dir is DISCOVERED, not invented. When the process env names an
// instance, `resolveConfigDir` looks for `<conventional>/herdr.collie-<instance>/.env` — a directory
// the operator created — and, finding none, refuses the run instead of resolving anywhere else. It
// never asks herdr (herdr only knows the unsuffixed plugin's dir) and never falls back to the
// unsuffixed or legacy dir. The incident: `COLLIE_INSTANCE=v1 collie crew add` without an injected
// HERDR_PLUGIN_CONFIG_DIR resolved the DEFAULT instance's config and state dirs, so a crew verb read
// the wrong trust store and then minted a fresh self identity into the live stable instance's.

/** The accepted shape of `COLLIE_INSTANCE`: it becomes a unit name, a filename and a launchd label. */
export const INSTANCE_PATTERN = INSTANCE_SHORT_PATTERN;

/** `""` for `collie`, `-v1` for `collie-v1` (`COLLIE_INSTANCE=v1`). The one place the join is written. */
export const instanceSuffix = (instance: string): string => instanceSuffixOf(instance);

/**
 * `COLLIE_INSTANCE` → the full name: `collie` when unset or empty, `collie-<value>` otherwise.
 *
 * **Throws rather than defaulting**, on two conditions, because both would land as a second service
 * quietly colliding with the first:
 *
 *  - a suffix that is not `[a-z0-9-]{1,16}` — it goes into a systemd unit name, a launchd label and a
 *    filename, and none of those forgive a space, a slash or a dot;
 *  - a suffix with **no explicit `COLLIE_PORT`**. The port default (8787) is a property of the host,
 *    not of an instance, so two instances taking it would fight for the same listener and the second
 *    would restart-loop. Naming a second instance is exactly the moment to have decided its port.
 */
export function resolveInstance(env: Environment): string {
  const raw = env.COLLIE_INSTANCE?.trim();
  if (raw === undefined || raw === "") return DEFAULT_INSTANCE;
  if (!INSTANCE_PATTERN.test(raw)) {
    throw new Error(
      `COLLIE_INSTANCE="${raw}" is not a usable instance name — 1-16 characters of [a-z0-9-]. ` +
        "It becomes a unit name, a launchd label and a filename.",
    );
  }
  const port = env.COLLIE_PORT?.trim();
  if (port === undefined || !/^\d+$/.test(port)) {
    throw new Error(
      `COLLIE_INSTANCE="${raw}" needs an explicit COLLIE_PORT — the default port belongs to the ` +
        "host's first instance, and two instances sharing it would fight over the listener.",
    );
  }
  return fullNameOf(raw);
}

/** What {@link commandOf} reads off the machine: a file test and a real path. */
export interface CommandSeams {
  exists(path: string): boolean;
  realpath(path: string): string | null;
}

/** {@link CommandSeams} off the CLI's own file seam. */
export const commandSeamsOf = (deps: { readonly files: { exists(path: string): boolean; realpath(path: string): string | null } }): CommandSeams => ({
  exists: (path) => deps.files.exists(path),
  realpath: (path) => deps.files.realpath(path),
});

/** The context facts a command line is spelled from. `herdrFolder` is what the folder resolution saw. */
export type CommandContext = Pick<CliContext, "instance" | "configDir" | "home" | "root" | "env"> & { readonly herdrFolder?: string | null | undefined };

/**
 * How a line is printed. `terminal`: it is printed to the terminal that ran this command, so PATH's
 * `collie` may stand for the binary (false for a run with `--run-id`, whose lines the phone shows).
 * `packaged`: the install is a package, which owns PATH.
 */
export interface CommandAudience {
  readonly terminal?: boolean;
  readonly packaged?: boolean;
}

/**
 * The lane `bridge/instance-command.ts` spells a line from, for ONE instance of THIS install: its
 * resolved name and folder, what Herdr answered when that folder was resolved, this install's own
 * binary at the path that survives an update ({@link stableBinaryOf}), and whether this process's
 * PATH reaches it as `collie` (compared by real path, absolute entries only).
 */
export function commandLaneOf(ctx: CommandContext, host: Host, seams: Pick<CommandSeams, "realpath">, audience: CommandAudience = {}): CommandLane {
  const binary = stableBinaryOf(ctx.root, host);
  const onPath = audience.terminal !== false && pathCollieIs(binary, { path: ctx.env.PATH, platform: host.platform, realpath: (p) => seams.realpath(p) });
  return {
    instance: ctx.instance,
    configDir: ctx.configDir,
    home: ctx.home,
    binary,
    onPath,
    platform: host.platform,
    packaged: audience.packaged === true,
    herdrFolder: ctx.herdrFolder,
  };
}

/**
 * The line a person types to run `collie <verb>` at ONE instance of this install
 * ({@link instanceCommand}: the binary, the quoting and the instance selector are decided there).
 * `verb` is everything after the binary, such as `restart` or `update --to-tag v1.31.0 --downgrade`.
 */
export const commandOf = (ctx: CommandContext, host: Host, seams: CommandSeams, verb: string, audience: CommandAudience = {}): string =>
  instanceCommand(commandLaneOf(ctx, host, seams, audience), (p) => seams.exists(p), verb);

/** {@link commandOf} for `restart`: the line that restarts ONE instance from a shell. */
export const restartCommandOf = (ctx: CommandContext, host: Host, seams: CommandSeams, audience: CommandAudience = {}): string =>
  commandOf(ctx, host, seams, "restart", audience);

/**
 * The ambient environment a run chosen by `--instance` resolves from: `env` with the folder's LANE, the
 * short word the folder's own lookup needs (`next` for `herdr.collie-next`, `null` for the folder a
 * plain `collie <verb>` finds). The three values that would pull the run toward another lane are
 * removed, so the lane's own `.env` decides them: an injected `HERDR_PLUGIN_CONFIG_DIR` out-ranks the
 * instance in {@link resolveConfigDir}, and `COLLIE_STATE_DIR` and `COLLIE_PORT` exported for lane A
 * would otherwise be read as lane B's. The process then runs exactly as `COLLIE_INSTANCE=<lane> collie
 * <verb>` (or a plain `collie <verb>`) runs in 1.31.0, and the folder's `.env` decides the rest. Pure.
 */
export function instanceAmbient(env: Environment, lane: string | null): Environment {
  const out: Environment = { ...env };
  delete out.HERDR_PLUGIN_CONFIG_DIR;
  delete out.COLLIE_STATE_DIR;
  delete out.COLLIE_PORT;
  if (lane === null) delete out.COLLIE_INSTANCE;
  else out.COLLIE_INSTANCE = lane;
  return out;
}

/** One config folder of this machine: the instance it is, where it is, and the lane that reaches it. */
export interface InstanceFolder {
  /** The full name a run in this folder shows, by the 1.31.0 rule and the guard ({@link folderName}). */
  readonly name: string;
  readonly dir: string;
  /** The short word the folder's own lookup needs, or `null` for the folder a plain run finds. */
  readonly lane: string | null;
}

/** What {@link instanceFolders} reads: files and one folder listing. */
export interface InstanceFolderDeps {
  readonly fileExists: (path: string) => boolean;
  readonly listDir: (path: string) => readonly string[];
  readonly readFile: (path: string) => string | null;
}

/**
 * The full name of the run in `dir` reached by `lane`, as 1.31.0 resolves it: `COLLIE_INSTANCE=<lane>`
 * (none for the plain run) under the folder's `.env`, which wins; then the guard ({@link fullNameSlip}),
 * as `loadContext` applies it. `null` when that run stops on an unusable value.
 */
function folderName(home: string, dir: string, lane: string | null, deps: InstanceFolderDeps): string | null {
  const text = deps.readFile(join(dir, ".env"));
  const file = text === null ? {} : parseEnvFile(text);
  const raw = (file.COLLIE_INSTANCE ?? lane ?? "").trim();
  if (raw === "") return DEFAULT_INSTANCE;
  if (!INSTANCE_PATTERN.test(raw)) return null;
  const configRoot = pluginConfigRoot(home);
  return fullNameSlip(raw, { configRoot, injectedDir: dir, home, fileExists: deps.fileExists }) ?? fullNameOf(raw);
}

/**
 * This machine's config folders, each named by the instance a run in it IS (ADR 0194): the folder a
 * plain `collie <verb>` finds (`herdr.collie`, else the legacy `~/.config/collie`, the first that holds
 * a `.env`) first, then each `herdr.collie-<x>/` with a `.env`. A folder whose `.env`
 * names another instance is listed under that name: a member made by `crew add --instance collie-hc`
 * (`herdr.collie` with `COLLIE_INSTANCE=hc`) is `collie-hc`.
 */
export function instanceFolders(home: string, deps: InstanceFolderDeps): InstanceFolder[] {
  const root = pluginConfigRoot(home);
  // Herdr is not asked here: a listing starts no program. Only a lookup of `collie` asks it, through
  // the plain run's own question ({@link instanceListing}).
  const plain = [join(root, PLUGIN_ID), join(home, ".config", "collie")].find((dir) => deps.fileExists(join(dir, ".env")));
  const prefix = `${PLUGIN_ID}-`;
  const named = deps
    .listDir(root)
    .filter((entry) => entry.startsWith(prefix) && INSTANCE_PATTERN.test(entry.slice(prefix.length)))
    .map((entry) => ({ dir: join(root, entry), lane: entry.slice(prefix.length) }))
    .filter((one) => one.dir !== plain && deps.fileExists(join(one.dir, ".env")))
    // A plain comparison, the same order on every machine and locale.
    .toSorted((a, b) => (a.dir < b.dir ? -1 : Number(a.dir > b.dir)));
  const all = [...(plain === undefined ? [] : [{ dir: plain, lane: null }]), ...named];
  return all.flatMap((one) => {
    const name = folderName(home, one.dir, one.lane, deps);
    return name === null ? [] : [{ name, dir: one.dir, lane: one.lane }];
  });
}

/** The instances this machine has, by their full names ({@link instanceFolders}), each once. */
export function listInstances(home: string, deps: InstanceFolderDeps): string[] {
  return [...new Set(instanceFolders(home, deps).map((folder) => folder.name))];
}

/** {@link InstanceFolderDeps} over the real file system. */
export function diskFolderDeps(): InstanceFolderDeps {
  return {
    fileExists: existsSync,
    listDir: (path) => {
      try {
        return readdirSync(path);
      } catch {
        return [];
      }
    },
    readFile: readIfPresent,
  };
}

/**
 * Instance names by full name. `firstNote` says why the first instance, `collie`, is not among them
 * when it is not ({@link instanceListing}); a refusal that prints the list prints it after the list.
 */
export interface InstanceNames extends ReadonlyArray<string> {
  readonly firstNote?: string;
}

/** The plain run's answer to "where is the first instance's config" ({@link plainRunAnswer}). */
export interface PlainRunAnswer {
  /** The folder a plain run resolves: no lane, no injected folder ({@link resolveConfigDir}). */
  readonly dir: string;
  /** Whether that folder holds a `.env`, the one test of "in use". */
  readonly inUse: boolean;
  /** What Herdr answered, or null: no `herdr`, no answer, or a host whose instance drives the core. */
  readonly herdr: string | null;
}

/**
 * The plain run's own question, as `collie <verb>` with no lane asks it: {@link resolveConfigDir} over
 * `env` with no `COLLIE_INSTANCE` and no `HERDR_PLUGIN_CONFIG_DIR`, Herdr asked through `askHerdr`
 * ({@link herdrQuestion} in production). Herdr's folder counts only when it holds a `.env`, as there.
 */
export function plainRunAnswer(env: Environment, home: string, deps: Pick<ConfigDirDeps, "fileExists" | "askHerdr">): PlainRunAnswer {
  let herdr: string | null = null;
  const ask = (): string | null => {
    herdr = deps.askHerdr()?.trim() || null;
    return herdr;
  };
  const { dir } = resolveConfigDir({ env: instanceAmbient(env, null), home, fileExists: deps.fileExists, askHerdr: ask });
  return { dir, inUse: deps.fileExists(join(dir, ".env")), herdr };
}

/** The folders a lookup of one name sees, and the sentence on the first instance when it is not among them. */
export interface InstanceListing {
  readonly folders: readonly InstanceFolder[];
  readonly firstNote: string | null;
}

/**
 * The folders a lookup of `asked` sees: {@link instanceFolders}, which starts no program. Only for the
 * name `collie`, and only when no folder at a fixed place is the plain run's, the plain run's own
 * question is asked ({@link plainRunAnswer}): on Windows Herdr keeps its config under `%APPDATA%`, and
 * on any machine Herdr may answer another folder. In use, that folder joins as the plain run's lane,
 * named `collie`; which instance the run then IS, its `.env` decides, and `loadContext`'s
 * post-condition refuses a run that is another one. Not in use: the list stays as it was, and
 * `firstNote` says what Herdr answered. For every other name, `firstNote` says the first instance was
 * not looked up.
 */
export function instanceListing(asked: string | undefined, home: string, deps: InstanceFolderDeps, askPlain: () => PlainRunAnswer): InstanceListing {
  const folders = instanceFolders(home, deps);
  if (folders.some((folder) => folder.lane === null)) return { folders, firstNote: null };
  const lead = `The first instance, ${DEFAULT_INSTANCE}, is not in this list:`;
  if (asked !== DEFAULT_INSTANCE) {
    return { folders, firstNote: `${lead} no folder at a fixed place holds its .env, and only --instance ${DEFAULT_INSTANCE} asks Herdr for its folder.` };
  }
  const answer = askPlain();
  if (answer.inUse) return { folders: folders.concat([{ name: DEFAULT_INSTANCE, dir: answer.dir, lane: null }]), firstNote: null };
  const why = answer.herdr === null ? "Herdr names no folder for it" : `the folder Herdr names, ${answer.herdr}, holds none`;
  return { folders, firstNote: `${lead} no folder at a fixed place holds its .env, and ${why}.` };
}

/** {@link instanceListing} over this machine's real folders, with the real Herdr ({@link herdrQuestion}). */
function listingOnDisk(asked: string | undefined, env: Environment): InstanceListing {
  const home = resolveHome(env);
  const plain = instanceAmbient(env, null);
  return instanceListing(asked, home, diskFolderDeps(), () => plainRunAnswer(env, home, { fileExists: existsSync, askHerdr: () => herdrQuestion(plain, home) }));
}

/**
 * {@link listInstances} over the real file system; a missing config root is no instances. `asked` is
 * the name a lookup is for: only `collie` may ask Herdr ({@link instanceListing}).
 */
export function listInstancesOnDisk(env: Environment, asked?: string): InstanceNames {
  const listing = listingOnDisk(asked, env);
  const names = [...new Set(listing.folders.map((folder) => folder.name))];
  return listing.firstNote === null ? names : Object.assign(names, { firstNote: listing.firstNote });
}

/**
 * The lane of the folder named `name` ({@link folderOf}, which throws the refusal).
 */
export function laneOf(name: string, folders: readonly InstanceFolder[]): string | null {
  return folderOf(name, folders).lane;
}

/**
 * The folder named `name` ({@link instanceFolders}). Throws the refusal when two folders are that
 * instance, or when none is: `collie` too, when no folder is the plain run's. `firstNote` follows the
 * list ({@link instanceListing}).
 */
export function folderOf(name: string, folders: readonly InstanceFolder[], firstNote: string | null = null): InstanceFolder {
  const matches = folders.filter((folder) => folder.name === name);
  const [only, second] = matches;
  if (only !== undefined && second === undefined) return only;
  if (only !== undefined && second !== undefined) {
    throw new Error(
      `two config folders here are the instance ${name}: ${matches.map((folder) => folder.dir).join(" and ")}. Remove the COLLIE_INSTANCE line from the one that should not be.`,
    );
  }
  const names = [...new Set(folders.map((folder) => folder.name))];
  const note = firstNote === null ? "" : ` ${firstNote}`;
  throw new Error(`no instance "${name}" here. Instances here: ${names.length === 0 ? "none" : names.join(", ")}.${note}`);
}

/** {@link laneOf} over this machine's real folders ({@link folderOnDisk}). */
export function laneOnDisk(name: string, env: Environment): string | null {
  return folderOnDisk(name, env).lane;
}

/**
 * {@link folderOf} over this machine's real folders. The early `--instance` and the four lane readers
 * (`doctor`, `door`, `api`, `mcp`, through `loadContext`) all come here, so `collie` is found the one
 * way ({@link instanceListing}).
 */
export function folderOnDisk(name: string, env: Environment): InstanceFolder {
  const listing = listingOnDisk(name, env);
  return folderOf(name, listing.folders, listing.firstNote);
}

/**
 * The name the early `--instance` (cli/program.ts) asked for, or `null`. While set, the
 * `COLLIE_INSTANCE` in the process environment is the flag's, not the person's, and the context this
 * run loads must resolve to this name ({@link loadContext}). `run()` sets it and clears it again.
 */
let flagLaneName: string | null = null;

/** Whether the early flag set this run's lane ({@link flagLaneName}). */
export const flagTaken = (): boolean => flagLaneName !== null;

/** Records the name the early flag asked for in this run, or clears it ({@link flagLaneName}). */
export function markFlagLane(name: string | null): void {
  flagLaneName = name;
}

// ── Assembly ─────────────────────────────────────────────────────────────────

/** The home dir, with no environment to read it from: `$HOME`, else the passwd entry. */
export function resolveHome(env: Environment): string {
  const h = env.HOME?.trim();
  if (h) return h;
  try {
    return homedir();
  } catch {
    return "/";
  }
}

/** A variable name shaped like a credential — its value never appears in a diagnostic. */
const SENSITIVE_ENV_NAME = /(KEY|TOKEN|SECRET|PASSWORD|PRIVATE)$/;

/** How many per-variable shadow notes {@link shadowNotes} prints before it collapses into a summary. */
const SHADOW_NOTE_CAP = 5;

/**
 * The stderr lines to say when a `.env` value SILENTLY overrides a different value the ambient
 * process environment already carried — `.env` still wins (see {@link loadContext}'s merge
 * comment), this only stops that win from being silent.
 *
 * A name absent from `ambient`, or equal in both, says nothing: nothing was shadowed. A name shaped
 * like a credential ({@link SENSITIVE_ENV_NAME}) is named but never valued, so the note itself never
 * becomes a leak. Past {@link SHADOW_NOTE_CAP} differing names — an `EnvironmentFile=` re-exporting
 * the same `.env`, say — the notes collapse into one summary line rather than flooding stderr.
 */
export function shadowNotes(ambient: Environment, fromFile: EnvVars): string[] {
  const shadowed = Object.keys(fromFile).filter((key) => {
    const before = ambient[key];
    return before !== undefined && before !== fromFile[key];
  });
  const lines = shadowed.slice(0, SHADOW_NOTE_CAP).map((key) => {
    if (SENSITIVE_ENV_NAME.test(key)) {
      return `note: ${key} from your environment is shadowed by .env.`;
    }
    return `note: ${key}=${ambient[key]} from your environment is shadowed by .env (${fromFile[key]}).`;
  });
  const remaining = shadowed.length - lines.length;
  if (remaining > 0) {
    lines.push(`note: ${remaining} more environment variable${remaining === 1 ? "" : "s"} shadowed by .env.`);
  }
  return lines;
}

/**
 * Resolve the context once. `warn` receives diagnostics destined for stderr (the caller owns the
 * stream, so this stays testable).
 */
export function loadContext(
  warn: (line: string) => void = (l) => console.error(l),
  opts: {
    /**
     * Whether a loose secret file's access list may be changed (Windows only, M43 spec 04). Only the
     * bridge process (`_exec-bridge`) passes `true`; every other command verifies and warns.
     */
    readonly repairAcl?: boolean;
    /**
     * The environment to resolve from, in place of this process's own. The Windows launcher passes
     * the bridge's (`cli/task-scheduler.ts`), whose paths arrive on its command line, not in its env.
     */
    readonly ambient?: Environment;
    /**
     * The lane `--instance <name>` chose (M71/04), a full name already validated by the caller: it
     * replaces the lane `ambient` names, through {@link instanceAmbient}. `collie` is the host's
     * first instance.
     */
    readonly instance?: string;
    /**
     * For the processes that must never stop for the one guard's case (ADR 0194, {@link fullNameSlip}):
     * the bridge start, the hooks and the statusline. There a full name written into `COLLIE_INSTANCE`
     * is read as the instance it names, with one line. Every other verb stops with the fix.
     */
    readonly followSlip?: boolean;
  } = {},
): CliContext {
  const repairAcl = opts.repairAcl === true;
  const base = opts.ambient ?? process.env;
  const chosen = opts.instance === undefined ? base : instanceAmbient(base, laneOnDisk(opts.instance, base));
  const viaFlag = opts.instance !== undefined || flagLaneName !== null;
  // The name this context must resolve to: the lane doctor, door, api and mcp chose, or the early flag's.
  const asked = opts.instance ?? (opts.ambient === undefined ? flagLaneName : null);
  const root = pluginRoot();
  const home = resolveHome(chosen);
  const configRoot = pluginConfigRoot(home);
  // A slip in the ambient value (a unit's EnvironmentFile puts the `.env` line there too) is corrected
  // here and said ONCE, below, where it is known whether the file holds it (finding 7 of the lab).
  const ambientSlip = opts.followSlip === true ? fullNameSlip(chosen.COLLIE_INSTANCE, { configRoot, injectedDir: chosen.HERDR_PLUGIN_CONFIG_DIR ?? null, home, fileExists: existsSync }) : null;
  const ambient = ambientSlip === null ? chosen : withShortWord(chosen, ambientSlip);
  const { dir: configDir, note, herdrFolder } = resolveConfigDir({
    env: ambient,
    home,
    fileExists: existsSync,
    // Never on a herdr-core host (M74 spec 04): it has no Herdr plugin registry to ask, and the
    // config dir is Collie's own, `~/.config/collie`, unless the operator injected another.
    askHerdr: () => herdrQuestion(ambient, home),
  });
  if (note !== null) warn(note);

  // The config files sit UNDER the ambient environment (ADR 0040): default < ~/.collie/config.toml <
  // <configDir>/config.toml < process env < `.env`. `COLLIE_CONFIG` is read from the PROCESS env
  // alone, because it decides which file is read and a file cannot name itself.
  const configLayer = readConfigFilesSync(
    diskConfigReader,
    configFilePaths(ambient, home, configDir),
    warn,
    { home, perms: diskEnvPerms, repairAcl },
  );

  // `.env` overrides the ambient environment, exactly as `set -a; . .env` did.
  const env: Environment = overlayConfig(ambient, configLayer);
  const envPath = join(configDir, ".env");
  const dotenv = readIfPresent(envPath);
  let fromFile: EnvVars = {};
  if (dotenv !== null) {
    const tightened = tightenEnvFile(envPath, diskEnvPerms, repairAcl);
    if (tightened !== null) warn(tightened);
    fromFile = parseEnvFile(dotenv);
    // A `COLLIE_INSTANCE` the early `--instance` set is not the person's environment (ADR 0194).
    // Compared with the environment as it came in: a value the slip correction set is not the person's.
    const theirs: Environment = { ...chosen };
    if (viaFlag) delete theirs.COLLIE_INSTANCE;
    for (const line of shadowNotes(theirs, fromFile)) warn(line);
    Object.assign(env, fromFile);
  }
  // The one guard (ADR 0194), on the merged value: a full name where 1.31.0's reading has no config.
  const slip = fullNameSlip(env.COLLIE_INSTANCE, { configRoot, injectedDir: configDir, home, fileExists: existsSync });
  if (slip !== null) {
    const sentence = slipSentence(slip, fromFile.COLLIE_INSTANCE === undefined ? null : envPath);
    if (opts.followSlip !== true) throw new Error(sentence);
    warn(`note: ${sentence}`);
    const short = storedInstanceValue(slip);
    if (short === null) delete env.COLLIE_INSTANCE;
    else env.COLLIE_INSTANCE = short;
  }
  // A slip only in the environment, corrected above: its one line, the environment's sentence.
  if (slip === null && ambientSlip !== null) warn(`note: ${slipSentence(ambientSlip, null)}`);

  // Resolved from the MERGED env, so a `.env` may name the instance — the second instance's config
  // dir is its own, and putting `COLLIE_INSTANCE`/`COLLIE_PORT` there is how it stays set for every
  // caller (a Herdr action, a login shell, a systemd unit) rather than only the one that exported it.
  const instance = resolveInstance(env);
  if (asked !== null && instance !== asked) {
    throw new Error(`--instance ${asked} reached the instance ${instance} (config ${configDir}). Nothing was run.`);
  }

  return {
    root,
    instance,
    configDir,
    home,
    env,
    configLayer,
    // Suffixed, so a second instance can never tear down the first's `tailscale serve` mapping —
    // even if the operator points both at one config dir (ADR 0001: we touch only what we recorded).
    herdrFolder,
    handlerFile: managedHandlerPath(configDir, instanceSuffix(instance)),
    stateDir: resolveStateDir(env, home),
    ...deriveSettings(env, home),
  };
}

/** `env` with the slipped full name in `COLLIE_INSTANCE` (the one guard's case) turned into the short word. */
function withShortWord(env: Environment, slip: string): Environment {
  const out: Environment = { ...env };
  const short = storedInstanceValue(slip);
  if (short === null) delete out.COLLIE_INSTANCE;
  else out.COLLIE_INSTANCE = short;
  return out;
}

/**
 * Does the ambient environment drive herdr-core? `COLLIE_MUX` first, then a Herdr TUI install on
 * this host (never the core), and only then the sockets. Windows has no core.
 *
 * The ambient environment is all there is here: this answers which config dir to use, so that dir's
 * `.env` is not read yet. The unit passes `HERDR_PLUGIN_CONFIG_DIR`, so a supervised bridge never
 * gets this far. A shell run on a TUI host has its install marker, so the socket being briefly gone
 * (mid-update) does not stop Herdr being asked. Asking Herdr or not never moves a dir that holds a
 * `.env`: Herdr's answer wins only where its `.env` exists, and that is the conventional dir anyway.
 */
export function drivesCore(
  env: Environment,
  home: string,
  exists: (path: string) => boolean = existsSync,
  host: Host = HOST,
  list: (dir: string) => readonly string[] = listDirQuietly,
): boolean {
  if (host.platform === "win32") return false;
  const tuiSocket = env.HERDR_SOCKET_PATH?.trim() || defaultSocketPath(host, env, home);
  return drivesHerdrCore(tuiSocket, env, { home, exists, list });
}

function listDirQuietly(dir: string): readonly string[] {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

/**
 * Herdr's answer to the plain run's question, `herdr plugin config-dir herdr.collie`, or null. Never
 * asked on a host whose instance drives the core (M74 spec 04): it has no Herdr plugin registry, and
 * the config dir is Collie's own. The one function a plain run and `--instance collie` both use.
 */
export function herdrQuestion(env: Environment, home: string): string | null {
  return drivesCore(env, home) ? null : askHerdrConfigDir(env, home);
}

function askHerdrConfigDir(env: Environment, home: string): string | null {
  const herdr = findTool("herdr", env, home);
  if (herdr === null) return null;
  try {
    const r = Bun.spawnSync([herdr, "plugin", "config-dir", PLUGIN_ID], { stderr: "ignore" });
    if (r.exitCode !== 0) return null;
    return r.stdout.toString().trim() || null;
  } catch {
    return null;
  }
}
