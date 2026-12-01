import { chmodSync, existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import { DEFAULT_PORT, defaultSocketPath, normaliseBasePath, resolveStateDir } from "../bridge/config.ts";
import { HOST, type Host } from "../bridge/host.ts";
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
  folderInstanceName,
  INSTANCE_NAME_PATTERN,
  instanceSuffixOf,
  isInstanceName,
  readInstanceValue,
  valueAgrees,
  type InstanceEvidence,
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
   * The instance's name, always the full name (ADR 0194): `collie` for the host's first instance,
   * `collie-<x>` for a named one. Every name on disk comes from it through `instanceSuffix`, and
   * `collie` gives the names a host has always had (`collie.service`, `tailscale-managed-handler`,
   * `collie.pid`), byte for byte. What Collie writes for its own parts is the 1.31.0 form instead
   * (`storedInstanceValue` in `bridge/instance-name.ts`).
   */
  instance: string;
  /** Where `.env` and the ownership record live. */
  configDir: string;
  /** Resolved home dir — `$HOME` when set, the passwd entry otherwise (there may be no env). */
  home: string;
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
  // Read as stored config: the stored short word finds its folder (ADR 0194). An unusable shape falls
  // through to the pre-instance behaviour so that `resolveInstance` stays the single source of the
  // "not an instance name" refusal. An injected folder is the folder whatever the value says, so
  // there a value with two readings never stops the run; it only decides the legacy note below.
  const injectedDir = injectedConfigDir(deps.env);
  const evidence = instanceEvidence(deps.home, deps.fileExists, injectedDir);
  const raw = deps.env.COLLIE_INSTANCE ?? "";
  const instance = injectedDir === null ? processInstance(raw, evidence) : quietInstance(raw, evidence);
  const dir = pick();
  const note =
    // Silent for a named instance: the legacy `.env` belongs to the host's first Collie, and telling
    // a second instance to move it into its own dir would be advice to merge two configs.
    instance === null && dir !== legacy && deps.fileExists(join(legacy, ".env"))
      ? `note: ignoring legacy ${join(legacy, ".env")} — config now lives in ${join(dir, ".env")} (move it there).`
      : null;
  return { dir, note };

  function pick(): string {
    const injected = deps.env.HERDR_PLUGIN_CONFIG_DIR?.trim();
    if (injected) return injected;
    if (instance !== null) {
      // Not `askHerdr()`: herdr only knows the unsuffixed plugin's dir, which is another instance's.
      const own = conventionalFor(instanceSuffix(instance));
      if (deps.fileExists(join(own, ".env"))) return own;
      throw new Error(
        `COLLIE_INSTANCE=${deps.env.COLLIE_INSTANCE?.trim() ?? instance} but no config at ${join(own, ".env")} — create it, or pass ` +
          "HERDR_PLUGIN_CONFIG_DIR explicitly. Refusing to fall back to another instance's config.",
      );
    }
    // Herdr's answer wins only when it is IN USE. A `herdr` binary anywhere on PATH answers this
    // question for every Collie on the host, including one Herdr does not manage — and trusting it
    // unconditionally made a binary install ignore the `~/.config/collie/.env` its own installer
    // had just told the operator to write, under a note that called that file legacy.
    const asked = deps.askHerdr()?.trim();
    if (asked && deps.fileExists(join(asked, ".env"))) return asked;
    const conventional = conventionalFor("");
    if (deps.fileExists(join(conventional, ".env"))) return conventional;
    if (deps.fileExists(join(legacy, ".env"))) return legacy;
    // No `.env` anywhere: nothing is in use, so there is nothing to get wrong. Herdr's answer is
    // still the best guess at where a config would go on a host that runs Herdr.
    return asked || legacy;
  }
}

/**
 * The instance the PROCESS environment names, for {@link resolveConfigDir}: the full name of a named
 * instance, or `null` for `collie`, no name, or a value of no usable shape. A value that names two
 * instances is refused here. A shaped value with no config folder keeps its first reading, so the
 * caller's "no config at" refusal names the folder it looked for.
 */
function processInstance(raw: string, evidence: InstanceEvidence): string | null {
  const reading = readInstanceValue(raw, "stored", evidence);
  if (reading.ok) return reading.name === DEFAULT_INSTANCE ? null : reading.name;
  if (reading.kind === "ambiguous") throw new Error(reading.message);
  if (reading.kind === "unusable") return null;
  const value = raw.trim();
  return isInstanceName(value) ? (value === DEFAULT_INSTANCE ? null : value) : `${DEFAULT_INSTANCE}-${value}`;
}

/** {@link processInstance} that never throws: under an injected folder the value only names, never stops. */
function quietInstance(raw: string, evidence: InstanceEvidence): string | null {
  try {
    return processInstance(raw, evidence);
  } catch {
    return null;
  }
}

/**
 * The evidence on disk {@link readInstanceValue} decides a stored value by: which plugin config
 * folders hold a `.env`. `collie` counts as present when its conventional folder or the legacy
 * `~/.config/collie` holds one, as {@link listInstances} counts it.
 */
export function instanceEvidence(
  home: string,
  fileExists: (path: string) => boolean,
  dirInUse: string | null,
): InstanceEvidence {
  const folderOf = (name: string): string => join(home, ".config", "herdr", "plugins", "config", pluginIdFor(name));
  return {
    folderOf,
    hasConfig: (name) =>
      fileExists(join(folderOf(name), ".env")) ||
      (name === DEFAULT_INSTANCE && fileExists(join(home, ".config", "collie", ".env"))),
    injectedDir: dirInUse,
  };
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

/**
 * `""` for `collie`, `-next` for `collie-next`: the suffix of every name on disk. One derivation
 * (`bridge/instance-name.ts`), so no unit, label, pidfile or record is renamed by ADR 0194.
 */
export const instanceSuffix = (instance: string): string => instanceSuffixOf(instance);

/**
 * `COLLIE_INSTANCE` of the merged environment → the full name, and whether it was a stored short
 * value read as legacy (ADR 0194). Unset or empty is `collie`.
 *
 * **Throws rather than defaulting**, on two conditions, because both would land as a second service
 * quietly colliding with the first:
 *
 *  - a value that is no instance name and no short form with a config behind it (see
 *    `readInstanceValue`) — it goes into a systemd unit name, a launchd label and a filename;
 *  - a named instance with **no explicit `COLLIE_PORT`**. The port default (8787) is a property of the
 *    host, not of an instance, so two instances taking it would fight for the same listener and the
 *    second would restart-loop. Naming a second instance is exactly the moment to have decided its port.
 */
/** The instance a merged environment names, and whether it was named by the legacy short form. */
export interface ResolvedInstance {
  readonly name: string;
  readonly legacy: boolean;
}

export function resolveInstance(env: Environment, evidence: InstanceEvidence): ResolvedInstance {
  const reading = readInstanceValue(env.COLLIE_INSTANCE ?? "", "stored", evidence);
  if (!reading.ok) throw new Error(reading.message);
  return { name: requirePort(reading.name, env), legacy: reading.legacy };
}

/**
 * `name`, once a named instance has an explicit `COLLIE_PORT`. The port default (8787) belongs to the
 * host's first instance; two instances taking it would fight over the listener.
 */
function requirePort(name: string, env: Environment): string {
  if (name === DEFAULT_INSTANCE) return name;
  const port = env.COLLIE_PORT?.trim();
  if (port === undefined || !/^\d+$/.test(port)) {
    throw new Error(
      `the instance ${name} needs an explicit COLLIE_PORT in its .env: the default port belongs to the ` +
        "host's first instance, and two instances on one port would fight over it.",
    );
  }
  return name;
}

/**
 * Why the `COLLIE_INSTANCE` line of an instance `.env` must change, or null (ADR 0194). In this
 * release the file holds only the 1.31.0 form: the short word, or no line. A full name there is read
 * by an older Collie as the short word of ANOTHER instance (`collie-next` → `collie-collie-next`),
 * so a roll back would bring the bridge up under the wrong name. The test is exactly that: a value of
 * the full-name shape whose 1.31.0 reading (`collie-` + the value) is not this instance. An old short
 * word that itself starts with `collie` (`collie-x` for `collie-collie-x`) reads the same in both
 * builds and passes.
 */
export function fileInstanceProblem(value: string, instance: string, envPath: string, folderNames: boolean): string | null {
  const v = value.trim();
  if (v === "" || !isInstanceName(v) || `${DEFAULT_INSTANCE}-${v}` === instance) return null;
  const short = instanceSuffixOf(instance).slice(1);
  const fix =
    short === ""
      ? "Inside this file remove the line"
      : folderNames
        ? `Inside this file write COLLIE_INSTANCE=${short}, or remove the line`
        : `Inside this file write COLLIE_INSTANCE=${short}`;
  const why = folderNames ? `: the folder already names the instance ${instance}.` : ".";
  return `${envPath} holds COLLIE_INSTANCE=${v}. ${fix}${why} An older Collie reads the full name as another instance.`;
}

/** The config folder the process was told to use (`HERDR_PLUGIN_CONFIG_DIR`), or null. */
function injectedConfigDir(env: Environment): string | null {
  const dir = env.HERDR_PLUGIN_CONFIG_DIR?.trim();
  return dir === undefined || dir === "" ? null : dir;
}

/**
 * The ambient environment `collie doctor --instance <name>` resolves from: `env` with the lane chosen
 * by the flag. The full name is set as `COLLIE_INSTANCE` (`collie` removes it instead), and the three
 * values that would pull the run toward another lane are removed, so the lane's own `.env` decides
 * them: an injected `HERDR_PLUGIN_CONFIG_DIR` out-ranks the instance in {@link resolveConfigDir},
 * and `COLLIE_STATE_DIR` and `COLLIE_PORT` exported for lane A would otherwise be read as lane B's
 * until its `.env` happened to override them (the default lane's `.env` sets neither). Pure.
 */
export function instanceAmbient(env: Environment, name: string): Environment {
  const out: Environment = { ...env };
  delete out.HERDR_PLUGIN_CONFIG_DIR;
  delete out.COLLIE_STATE_DIR;
  delete out.COLLIE_PORT;
  if (name === DEFAULT_INSTANCE) delete out.COLLIE_INSTANCE;
  else out.COLLIE_INSTANCE = name;
  return out;
}

/**
 * The instances this machine has, by their full names, read from the CONFIG root and not the state
 * root (which also holds folders that are not instances): each `herdr.collie-<x>/` with a `.env` is
 * `collie-<x>`, and the unsuffixed `herdr.collie/.env` or the legacy `~/.config/collie/.env` is
 * `collie`, listed first. Names that do not fit {@link INSTANCE_NAME_PATTERN} are skipped. `listDir` returns `[]` for a dir that
 * is not there.
 */
export function listInstances(
  home: string,
  fileExists: (path: string) => boolean,
  listDir: (path: string) => readonly string[],
): string[] {
  const root = join(home, ".config", "herdr", "plugins", "config");
  const prefix = `${PLUGIN_ID}-`;
  const named = listDir(root)
    .filter((entry) => entry.startsWith(prefix))
    .map((entry) => `${DEFAULT_INSTANCE}-${entry.slice(prefix.length)}`)
    .filter((name) => isInstanceName(name) && fileExists(join(root, pluginIdFor(name), ".env")))
    .toSorted();
  const hasDefault =
    fileExists(join(root, PLUGIN_ID, ".env")) || fileExists(join(home, ".config", "collie", ".env"));
  return [...(hasDefault ? [DEFAULT_INSTANCE] : []), ...named];
}

/** {@link listInstances} over the real file system; a missing config root is no instances. */
export function listInstancesOnDisk(home: string): string[] {
  return listInstances(home, existsSync, (path) => {
    try {
      return readdirSync(path);
    } catch {
      return [];
    }
  });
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
     * The lane `collie doctor --instance <name>` chose (M71/04), a full name already validated by the
     * caller: it replaces the lane `ambient` names, through {@link instanceAmbient}. `collie` is the
     * host's first instance.
     */
    readonly instance?: string;
    /**
     * What a full name in the instance `.env` does (ADR 0194, {@link fileInstanceProblem}): `refuse`
     * (the default) stops the verb with the fix; `warn` prints the same sentence and goes on. Only
     * the verbs that must run on a broken config pass `warn`: the bridge and the Windows launcher
     * (a unit restart must not stop for a hand edit), the hooks (they stay silent), `doctor`,
     * `version` and the update preflight.
     */
    readonly fileInstance?: "refuse" | "warn";
  } = {},
): CliContext {
  const repairAcl = opts.repairAcl === true;
  const base = opts.ambient ?? process.env;
  const ambient = opts.instance === undefined ? base : instanceAmbient(base, opts.instance);
  const root = pluginRoot();
  const home = resolveHome(ambient);
  const { dir: configDir, note } = resolveConfigDir({
    env: ambient,
    home,
    fileExists: existsSync,
    // Never on a herdr-core host (M74 spec 04): it has no Herdr plugin registry to ask, and the
    // config dir is Collie's own, `~/.config/collie`, unless the operator injected another.
    askHerdr: () => (drivesCore(ambient, home) ? null : askHerdrConfigDir(ambient, home)),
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
  // A folder counts as evidence for a short value only when it was really injected: the folder a
  // value itself resolved to is named for its instance, and decides below on its own.
  const evidence = instanceEvidence(home, existsSync, injectedConfigDir(ambient));
  let fromFile: EnvVars = {};
  if (dotenv !== null) {
    const tightened = tightenEnvFile(envPath, diskEnvPerms, repairAcl);
    if (tightened !== null) warn(tightened);
    fromFile = parseEnvFile(dotenv);
    for (const line of shadowNotes(sameInstanceUnshadowed(ambient, fromFile, evidence), fromFile)) warn(line);
    Object.assign(env, fromFile);
  }

  // Resolved from the MERGED env, so a `.env` may name the instance — the second instance's config
  // dir is its own, and putting `COLLIE_INSTANCE`/`COLLIE_PORT` there is how it stays set for every
  // caller (a Herdr action, a login shell, a systemd unit) rather than only the one that exported it.
  // The config folder in use decides first (ADR 0194): `herdr.collie-next` IS the instance
  // `collie-next`. A value that names another instance loses to it, with one line.
  const fromFolder = folderInstanceName(configDir);
  const raw = (env.COLLIE_INSTANCE ?? "").trim();
  // `COLLIE_INSTANCE=default` with the first instance's folder: 1.31.0 ran that as a named instance
  // called `default` (unit `collie-default.service`, record `…-default`), so it stays that instance.
  const oldDefault = fromFolder === DEFAULT_INSTANCE && raw === "default";
  if (fromFolder !== null && !oldDefault && !valueAgrees(raw, fromFolder)) {
    warn(`note: COLLIE_INSTANCE=${raw} does not match the config folder ${configDir}; this is the instance ${fromFolder}, as its folder says.`);
  }
  const instance =
    fromFolder === null
      ? resolveInstance(env, evidence).name
      : requirePort(oldDefault ? `${DEFAULT_INSTANCE}-default` : fromFolder, env);
  // Only the value read from the FILE is checked: the process environment (a shell) takes both forms.
  const problem = fileInstanceProblem(fromFile.COLLIE_INSTANCE ?? "", instance, envPath, fromFolder !== null);
  if (problem !== null && opts.fileInstance === "warn") warn(`warning: ${problem}`);
  if (problem !== null && opts.fileInstance !== "warn") throw new Error(problem);

  const ctx: CliContext = {
    root,
    instance,
    configDir,
    home,
    env,
    configLayer,
    // Suffixed, so a second instance can never tear down the first's `tailscale serve` mapping —
    // even if the operator points both at one config dir (ADR 0001: we touch only what we recorded).
    handlerFile: managedHandlerPath(configDir, instanceSuffix(instance)),
    stateDir: resolveStateDir(env, home),
    ...deriveSettings(env, home),
  };
  return ctx;
}

/**
 * `ambient` without its `COLLIE_INSTANCE` when the `.env` names the SAME instance in another
 * spelling: the short value a service definition carries (ADR 0194) beside the full name a person
 * wrote into the `.env`. Both name one instance, so there is nothing shadowed to say. Any other pair
 * is left for {@link shadowNotes}.
 */
function sameInstanceUnshadowed(ambient: Environment, fromFile: EnvVars, evidence: InstanceEvidence): Environment {
  const inEnv = ambient.COLLIE_INSTANCE;
  const inFile = fromFile.COLLIE_INSTANCE;
  if (inEnv === undefined || inFile === undefined || inEnv === inFile) return ambient;
  const a = readInstanceValue(inEnv, "stored", evidence);
  const b = readInstanceValue(inFile, "stored", evidence);
  if (!a.ok || !b.ok || a.name !== b.name) return ambient;
  const out: Environment = { ...ambient };
  delete out.COLLIE_INSTANCE;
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
