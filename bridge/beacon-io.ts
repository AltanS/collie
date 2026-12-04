// THE BEACON SEAMS, IN THEIR REAL IMPLEMENTATIONS — the filesystem half that `bridge/beacon/` refuses
// to hold.
//
// Everything under `bridge/beacon/` is pure by rule: the directory, the pid probe and "are the hooks
// installed" are seams it declares and never fills, which is what lets the reader, the parser and the
// decorator run under `bun test` with no temp files and no live process. This module is where those
// three are filled, and it sits OUTSIDE that directory so the rule stays greppable rather than
// remembered.
//
// It reads and it never writes, with two exceptions (M56 spec 11): the edge spool deletes each edge
// file it took, so an edge is taken once, and a bridge that takes edges writes its own hook target
// file at boot and removes it on a clean stop. Nothing here can cause a send, a key, a rename or a close: a
// beacon and an edge are hints, never a control channel (.adr/0024).

import { execFile, execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { readdir, readFile, lstat, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import { HOOK_TARGET_SCHEMA_VERSION, hookTargetFileName, hookTargetsDir, identityFields, parseHookTarget, type HookTargetEnv, type HookTargetIdentity } from "./beacon/hook-targets.ts";

import { readStartTimeWith, startTimeProbe, type StartTimeCommand } from "./beacon/liveness.ts";
import { HOST } from "./host.ts";
import { win32StartTime } from "./win32-process.ts";
import { parseEdge } from "./beacon/parse.ts";
import { promptStateOf, type SavedSource, type SourceStore } from "./surface/edges.ts";
import { parseProcRelayRow, parsePsRow, type ProcessRow, type ProcessTable } from "./surface/relay.ts";
import { asJsonNumber, asJsonObject, asJsonString, parseJson } from "../web/src/lib/json.ts";
import { beaconsDir, BEACON_FILE_SUFFIX, EDGE_FILE, edgesDir } from "./beacon/paths.ts";
import type { BeaconDirectory, BeaconLiveness, BeaconSweepDeps } from "./beacon/reader.ts";
import type { JsonValue } from "./json.ts";
import type { Environment } from "../cli/context.ts";
import { claudeSettingsTargets, markedCommandIn } from "../cli/hooks.ts";
import { documentCarriesNativeHooks, hooksJsonPath } from "../cli/codex-native.ts";

/**
 * The beacon directory on disk.
 *
 * EVERY FAILURE IS THE SAME FAILURE: an absent directory, an unreadable file, a file that vanished
 * mid-sweep, something that is not a regular file — each answers `null`, which the reader already
 * reads as "there is no beacon here". A beacon directory that cannot be listed must never be able to
 * take the herd view down.
 */
export function fileBeaconDirectory(stateDir: string): BeaconDirectory {
  const dir = beaconsDir(stateDir);
  return {
    async list(): Promise<readonly string[] | null> {
      try {
        const names = await readdir(dir);
        return names.filter((name) => name.endsWith(BEACON_FILE_SUFFIX));
      } catch {
        return null;
      }
    },
    async read(name: string): Promise<string | null> {
      // The name comes from our own listing and is checked against the key grammar by the reader, but
      // it is joined here rather than anywhere else — nothing outside this module ever supplies one,
      // and no client ever supplies one at all.
      const path = join(dir, name);
      try {
        // `lstat`, not `stat`: a symlink in the beacon directory is somebody redirecting a read, and
        // the honest answer to it is the same as to an absent file. Nothing is followed.
        const stats = await lstat(path);
        if (!stats.isFile()) return null;
        return await readFile(path, "utf8");
      } catch {
        return null;
      }
    },
  };
}

/** How long one pid's `ps` answer is reused on macOS, so a herd poll does not run `ps` per beacon per pass. */
export const COMMAND_PROBE_CACHE_MS = 5_000;

/** Most pids kept; a long-lived bridge never grows the table past this. */
const COMMAND_PROBE_CACHE_MAX = 256;

const execFileAsync = promisify(execFile);

/** The seams of the real pid probe. Production leaves all of them; a test pins the platform and the reads. */
export interface ProcLivenessDeps {
  /** Whose probe runs (`bridge/beacon/liveness.ts`). Defaults to `HOST.platform`. */
  readonly platform?: NodeJS.Platform;
  /** One file's text, or null. Defaults to a real read. */
  readonly readText?: (path: string) => string | null;
  /** One probe command's stdout, or null when it failed. Defaults to a real `execFile`. */
  readonly run?: (command: StartTimeCommand, pid: number) => Promise<string | null>;
  /** The in-process read on Windows (issue 798). Defaults to kernel32's `win32StartTime`. */
  readonly native?: (pid: number) => number | null;
  /** Fast in-process existence check run before forking `ps` on macOS. Defaults to `process.kill(pid, 0)`. */
  readonly isAlive?: (pid: number) => boolean;
  readonly now?: () => number;
}

function defaultPidAlive(pid: number): boolean {
  // `process.kill(0, 0)` and `process.kill(-1, 0)` do not throw: they address the process group and
  // every process. Without this guard a pid of 0 or -1 would read as alive.
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM means the process exists under another uid; ESRCH means it is gone.
    return error instanceof Error && "code" in error && error.code === "EPERM";
  }
}

function readTextOrNull(path: string): string | null {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
}

async function runCommand(command: StartTimeCommand, pid: number): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync(command.file, [...command.args(pid)], {
      encoding: "utf8",
      env: { ...command.env },
      timeout: command.timeoutMs,
      windowsHide: true,
    });
    return stdout;
  } catch {
    return null;
  }
}

/**
 * The pid probe: `/proc/<pid>/stat` on Linux, `ps -o lstart=` on macOS (no `/proc` there), kernel32's
 * creation time on Windows (issue 798), nothing elsewhere.
 *
 * The probe is `bridge/beacon/liveness.ts`'s {@link startTimeProbe} and must stay that module's,
 * because the EMITTER stores what the same probe returned: two implementations that agree today are
 * not that guarantee, and a mismatch would make every live beacon read expired in silence.
 *
 * Every failure (no such process, no `/proc`, a `ps` that failed or timed out, a platform with no
 * probe) answers null, which means the same thing to the reader: it cannot confirm the writer is
 * alive, so the beacon is expired rather than live. On macOS an answer is kept for
 * {@link COMMAND_PROBE_CACHE_MS}, but a pid that no longer exists reads null at once, cached or not. The
 * Windows read takes well under a millisecond and is not cached.
 */
export function procBeaconLiveness(deps: ProcLivenessDeps = {}): BeaconLiveness {
  const probe = startTimeProbe(deps.platform ?? HOST.platform);
  const readText = deps.readText ?? readTextOrNull;
  const run = deps.run ?? runCommand;
  const native = deps.native ?? win32StartTime;
  const isAlive = deps.isAlive ?? defaultPidAlive;
  const now = deps.now ?? Date.now;
  const cache = new Map<number, { at: number; start: Promise<number | null> }>();
  return {
    startTimeOf(pid: number): Promise<number | null> {
      if (probe.native) return Promise.resolve(native(pid));
      const statFile = probe.stat;
      const stat = statFile === null ? null : readText(statFile.path(pid));
      if (statFile !== null && stat !== null) return Promise.resolve(statFile.parse(stat));
      const command = probe.command;
      if (command === null) return Promise.resolve(null);
      if (!isAlive(pid)) {
        cache.delete(pid);
        return Promise.resolve(null);
      }
      const at = now();
      const hit = cache.get(pid);
      if (hit !== undefined && at - hit.at < COMMAND_PROBE_CACHE_MS) return hit.start;
      const start = run(command, pid)
        .then((text) => (text === null ? null : command.parse(text)))
        .catch(() => null);
      if (cache.size >= COMMAND_PROBE_CACHE_MAX) {
        for (const [key, value] of cache) {
          if (at - value.at >= COMMAND_PROBE_CACHE_MS) cache.delete(key);
        }
        // Evict only the oldest entry instead of clearing the whole table so remaining fresh
        // entries survive an overflow (a fixed-order sweep larger than COMMAND_PROBE_CACHE_MAX
        // live pids can still miss, but dead pids never enter the table).
        if (cache.size >= COMMAND_PROBE_CACHE_MAX) {
          const oldest = cache.keys().next().value;
          if (oldest !== undefined) cache.delete(oldest);
        }
      }
      cache.set(pid, { at, start });
      return start;
    },
  };
}

/** The `ps` run that reads one process's parent, start and name on macOS: the pid probe's locale and zone. */
const PS_ROW_COMMAND = { file: "/bin/ps", env: { LC_ALL: "C", TZ: "UTC0" }, timeoutMs: 1000 } as const;

/** The seams of the real process table. Production leaves all of them; a test pins the platform and the reads. */
export interface ProcTableDeps {
  readonly platform?: NodeJS.Platform;
  /** One file's text, or null. Defaults to a real read. */
  readonly readText?: (path: string) => string | null;
  /** The stdout of `ps -o ppid=,lstart=,args= -p <pid>`, or null when it failed. Defaults to a real `execFile`. */
  readonly ps?: (pid: number) => Promise<string | null>;
  /** Fast in-process existence check run before forking `ps` on macOS. Defaults to `process.kill(pid, 0)`. */
  readonly isAlive?: (pid: number) => boolean;
  readonly now?: () => number;
}

async function runPsRow(pid: number): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync(PS_ROW_COMMAND.file, ["-o", "ppid=,lstart=,args=", "-p", String(pid)], {
      encoding: "utf8",
      env: { ...PS_ROW_COMMAND.env },
      timeout: PS_ROW_COMMAND.timeoutMs,
      windowsHide: true,
    });
    return stdout;
  } catch {
    return null;
  }
}

/**
 * The process table the edge router walks for a viewer in front (surface/relay.ts): `/proc/<pid>/stat` and
 * `/proc/<pid>/cmdline` on Linux, one `ps -o ppid=,lstart=,args=` run on macOS (kept for
 * {@link COMMAND_PROBE_CACHE_MS}, like the pid probe's, and never run for a pid that is gone), nothing elsewhere. The start time is the pid probe's
 * unit on both, so it compares with `EdgeRecord.pidStartTime`. Every failure is null. It reads and never writes.
 */
export function procProcessTable(deps: ProcTableDeps = {}): ProcessTable {
  const platform = deps.platform ?? HOST.platform;
  const readText = deps.readText ?? readTextOrNull;
  const ps = deps.ps ?? runPsRow;
  const isAlive = deps.isAlive ?? defaultPidAlive;
  const now = deps.now ?? Date.now;
  const cache = new Map<number, { at: number; row: Promise<ProcessRow | null> }>();
  return {
    row(pid: number): Promise<ProcessRow | null> {
      if (!Number.isSafeInteger(pid) || pid <= 0) return Promise.resolve(null);
      if (platform === "linux") {
        const stat = readText(`/proc/${String(pid)}/stat`);
        const cmdline = readText(`/proc/${String(pid)}/cmdline`);
        return Promise.resolve(stat === null || cmdline === null ? null : parseProcRelayRow(stat, cmdline));
      }
      if (platform !== "darwin") return Promise.resolve(null);
      if (!isAlive(pid)) {
        cache.delete(pid);
        return Promise.resolve(null);
      }
      const at = now();
      const hit = cache.get(pid);
      if (hit !== undefined && at - hit.at < COMMAND_PROBE_CACHE_MS) return hit.row;
      const row = ps(pid)
        .then((text) => (text === null ? null : parsePsRow(text)))
        .catch(() => null);
      if (hit === undefined && cache.size >= COMMAND_PROBE_CACHE_MAX) {
        const oldest = cache.keys().next().value;
        if (oldest !== undefined) cache.delete(oldest);
      }
      cache.delete(pid);
      cache.set(pid, { at, row });
      return row;
    },
  };
}

/** The seams of {@link readStartTimeSync}: the same as the reader's, with a synchronous run. */
export interface SyncProbeDeps {
  readonly platform?: NodeJS.Platform;
  readonly readText?: (path: string) => string | null;
  readonly run?: (command: StartTimeCommand, pid: number) => string | null;
  readonly native?: (pid: number) => number | null;
}

function runCommandSync(command: StartTimeCommand, pid: number): string | null {
  try {
    return execFileSync(command.file, [...command.args(pid)], {
      encoding: "utf8",
      env: { ...command.env },
      timeout: command.timeoutMs,
      stdio: ["ignore", "pipe", "ignore"],
      windowsHide: true,
    });
  } catch {
    return null;
  }
}

/** A pid's start time with the same probe, synchronously, or null: for this bridge's own hook target file. */
export function readStartTimeSync(pid: number, deps: SyncProbeDeps = {}): number | null {
  return readStartTimeWith(startTimeProbe(deps.platform ?? HOST.platform), pid, {
    readText: deps.readText ?? readTextOrNull,
    native: deps.native ?? win32StartTime,
    run: deps.run ?? runCommandSync,
  });
}

/** Everything a real sweep needs. The clock and the TTL stay the reader's defaults. */
export function beaconReader(stateDir: string): BeaconSweepDeps {
  return { directory: fileBeaconDirectory(stateDir), liveness: procBeaconLiveness() };
}

// ── Are the emitter's hooks installed? ────────────────────────────────────────

/**
 * How long an answer is reused before the settings files are read again.
 *
 * The declaration is read per request (`muxConfigBody`), so this cannot be a read per call. It is
 * also not a value that may be cached for the life of the process: `collie hooks install claude` is
 * something an operator runs while the service is up, and a capability that only appeared after a
 * restart would send them looking for a restart verb that this change does not need. A few seconds is
 * the same bargain `operator-file.ts` strikes for `commands.toml`.
 */
export const HOOKS_PROBE_TTL_MS = 5000;

/** What the probe needs to find the settings files. The bridge's own home and environment. */
export interface HooksProbeDeps {
  readonly home: string;
  readonly env: Environment;
  /** Injected so a test can pin the cache's clock; production leaves it. */
  readonly now?: () => number;
  /** The seam the real files arrive through — one string per path, `null` for absent/unreadable. */
  readFile?(path: string): string | null;
}

/**
 * One settings file's own answer: does it carry an entry Collie owns?
 *
 * The ownership marker is `cli/hooks.ts`'s, read through `cli/hooks.ts`'s own function, and that
 * import direction is deliberate. The install verb and this probe must agree on what "installed"
 * means down to the marker string; a copy of the check over here would be a second definition, and
 * the failure it produced — a capability declared over beacons nobody writes — is exactly the kind
 * that shows up only on somebody's real host.
 */
export function documentCarriesOurHooks(text: string): boolean {
  let decoded: JsonValue;
  try {
    decoded = JSON.parse(text);
  } catch {
    // A settings file we cannot read is one `collie hooks install claude` refuses to merge into, so
    // nothing of ours is in it.
    return false;
  }
  if (!(decoded instanceof Object) || Array.isArray(decoded)) return false;
  const section = decoded.hooks;
  if (!(section instanceof Object) || Array.isArray(section)) return false;
  for (const groups of Object.values(section)) {
    if (!Array.isArray(groups)) continue;
    if (groups.some((group) => markedCommandIn(group) !== null)) return true;
  }
  return false;
}

/**
 * "Is the emitter installed for at least one harness?", cached.
 *
 * AT LEAST ONE is the right bar for the decorator's lift: the capability says a pane MAY name its
 * agent, not that every pane will. An operator with hooks in one profile and not another gets sight
 * in the profile they installed it in and the honest "no beacon ⇒ unknown" everywhere else, which is
 * exactly what the join already does per pane.
 *
 * The harnesses are Claude (its settings files) and Codex (its `hooks.json`, written by `collie hooks
 * install codex --native`, cli/codex-native.ts). Codex's notify line does not count: it writes edges
 * and never a beacon. Without the Codex file here, a host that runs only Codex would never see the
 * beacons its hooks write. The file is found from the bridge's own `CODEX_HOME`, else `~/.codex`.
 */
export function hooksInstalledProbe(deps: HooksProbeDeps): () => boolean {
  const clock = deps.now ?? Date.now;
  const read = deps.readFile ?? readTextFile;
  let answer = false;
  let checkedAt = Number.NEGATIVE_INFINITY;
  return (): boolean => {
    const now = clock();
    if (now - checkedAt < HOOKS_PROBE_TTL_MS) return answer;
    checkedAt = now;
    const carries = (path: string, ours: (text: string) => boolean): boolean => {
      const text = read(path);
      return text !== null && ours(text);
    };
    answer =
      claudeSettingsTargets({ home: deps.home, env: deps.env }).some((target) => carries(target.path, documentCarriesOurHooks)) ||
      carries(hooksJsonPath({ home: deps.home, env: deps.env }), documentCarriesNativeHooks);
    return answer;
  };
}

/** One file's text, or null for every reason a file may not be readable. */
function readTextFile(path: string): string | null {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
}

// ── The edge spool (M56 spec 11) ──────────────────────────────────────────────

/** The edge spool seam: every edge file's text, each taken once (read, then deleted). */
export interface EdgeSpool {
  take(): Promise<readonly string[]>;
}

/** The most edge files one take reads. The emitter caps the spool at the same order of size. */
const EDGE_TAKE_MAX = 512;

/**
 * The edge spool on disk: `<stateDir>/edges/`. Names that are not edge files (a temp file mid-write,
 * anything foreign) are left alone. A symlink or a non-file is deleted unread. Every failure is
 * "nothing to take": the screen still reads every pane on its own poll.
 */
export function fileEdgeSpool(stateDir: string, uid: number | undefined = process.getuid?.()): EdgeSpool {
  const dir = edgesDir(stateDir);
  return {
    async take(): Promise<readonly string[]> {
      let names: string[];
      try {
        names = (await readdir(dir)).filter((name) => EDGE_FILE.test(name)).toSorted().slice(0, EDGE_TAKE_MAX);
      } catch {
        return [];
      }
      const texts: string[] = [];
      for (const name of names) {
        const path = join(dir, name);
        try {
          const stats = await lstat(path);
          // A file another user wrote is not an edge of this user's agents: deleted unread.
          if (stats.isFile() && (uid === undefined || stats.uid === uid)) texts.push(await readFile(path, "utf8"));
        } catch {
          // Gone between the listing and the read: another take had it.
        }
        await rm(path, { force: true }).catch(() => undefined);
      }
      return texts;
    },
  };
}

// ── The hook target registry (M56 spec 11, bridge/beacon/hook-targets.ts) ─────

/** This bridge's entry in the hook target registry. */
export interface HookTargetRegistration {
  /**
   * Writes the file again when it is missing or names another pid. An emitter can delete it between
   * reading a dead pid and this bridge's restart on the same state dir; the liveness tick heals that.
   */
  keep(): void;
  /** For a clean stop: deletes the file only while it still names this process. */
  remove(): void;
}

/**
 * Writes this bridge's hook target file, so every emitter on the host also writes its edges here.
 * A newer bridge on the same state dir keeps its own file on this one's stop. A write that fails is
 * one warning until a later write works: the emitter then falls back to the default state dir, as
 * before the registry.
 */
export function registerHookTarget(
  stateDir: string,
  env: HookTargetEnv = process.env,
  home: string = homedir(),
  identity: HookTargetIdentity = {},
): HookTargetRegistration {
  const dir = hookTargetsDir(env, home);
  const path = join(dir, hookTargetFileName(stateDir));
  // The emitter compares it with its own probe of the same pid (`liveHookTargets`). Null where the
  // platform has no probe: the emitter then checks the pid alone.
  const pidStartTime = readStartTimeSync(process.pid);
  // The wire form, not a HookTargetRecord: the identity fields are written only when the caller knows them.
  const record = { schemaVersion: HOOK_TARGET_SCHEMA_VERSION, stateDir, pid: process.pid, pidStartTime, bootedAt: Date.now(), ...identityFields(identity) };
  const temp = join(dir, `.${String(process.pid)}.tmp`);
  let warned = false;
  const write = (): void => {
    try {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      writeFileSync(temp, `${JSON.stringify(record)}\n`, { mode: 0o600 });
      renameSync(temp, path);
      warned = false;
    } catch (err) {
      rmSync(temp, { force: true });
      if (!warned) console.warn(`[surface] could not register as a hook target in ${dir}: ${err instanceof Error ? err.message : String(err)}`);
      warned = true;
    }
  };
  const ownPid = (): boolean => {
    try {
      return parseHookTarget(readFileSync(path, "utf8"))?.pid === process.pid;
    } catch {
      return false;
    }
  };
  write();
  return {
    keep: () => {
      if (!ownPid()) write();
    },
    remove: () => {
      if (ownPid()) rmSync(path, { force: true });
    },
  };
}

// ── The live hook sources across a restart (M56 spec 11, bridge/surface/edges.ts) ─────

/** `<stateDir>/surface/hook-sources.json`: the router's live sources, so a restart keeps "hooks: live". */
export function hookSourcesPath(stateDir: string): string {
  return join(stateDir, "surface", "hook-sources.json");
}

/** The most saved sources read back. One per hooked pane; a host has far fewer. */
const SAVED_SOURCES_MAX = 256;

/** The router's source store on disk. A missing or broken file reads as no sources. */
export function fileSourceStore(stateDir: string): SourceStore {
  const path = hookSourcesPath(stateDir);
  return {
    load(): readonly SavedSource[] {
      let rows: JsonValue[];
      try {
        const parsed = parseJson(readFileSync(path, "utf8"));
        rows = Array.isArray(parsed) ? parsed.slice(0, SAVED_SOURCES_MAX) : [];
      } catch {
        return [];
      }
      const out: SavedSource[] = [];
      for (const row of rows) {
        const object = asJsonObject(row);
        const session = asJsonString(object?.session);
        const paneId = asJsonString(object?.paneId);
        const record = object?.record === undefined ? null : parseEdge(JSON.stringify(object.record));
        if (session === undefined || paneId === undefined || record === null) continue;
        const modelAt = asJsonNumber(object?.modelAt);
        const prompt = promptStateOf(object?.prompt);
        const base = { session, paneId, record };
        const timed = modelAt !== undefined && Number.isFinite(modelAt) ? { ...base, modelAt } : base;
        out.push(prompt === "unknown" ? timed : { ...timed, prompt });
      }
      return out;
    },
    save(sources: readonly SavedSource[]): void {
      const temp = `${path}.${String(process.pid)}.tmp`;
      mkdirSync(join(stateDir, "surface"), { recursive: true, mode: 0o700 });
      writeFileSync(temp, `${JSON.stringify(sources)}\n`, { mode: 0o600 });
      renameSync(temp, path);
    },
  };
}
