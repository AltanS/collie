// The account's usage windows (5-hour, 7-day, and any other the agent reports) that an agent writes
// into its own files on this machine. The dots beside the model tag draw them (bridge/usage.ts joins
// them onto each pane).
//
// ── COLLIE READS NO LOGIN (.adr/0191) ─────────────────────────────────────────────────────────────
//
// Collie never opens, reads, copies, moves or writes a login file or a token of another program, and
// never calls a vendor's endpoint with one. Builds up to 1.31.0 read Claude Code's login to ask
// Anthropic's usage endpoint, and OpenCode's and Grok's logins to ask theirs. That road is gone: a
// third-party program that uses a Claude login breaks Anthropic's terms, and the rule is the same for
// every vendor.
//
// So the windows come only from what the agent itself states:
//
// - Claude: the `rate_limits` object Claude Code hands its statusLine command (`five_hour` and
//   `seven_day`, each `used_percentage` and `resets_at` in epoch seconds; for a Pro, Max or Ultra
//   account, after the first answer of a session). The wrapped statusLine (`cli/statusline.ts`) writes
//   them into the session's usage file, and `UsageTracker` (bridge/usage.ts) draws them. No source
//   here, and `COLLIE_ACCOUNT_WINDOWS` does not govern them: with no wrapped statusLine, Claude shows
//   no windows.
// - Codex: its own session files. On a ChatGPT login every `token_count` event of a rollout file
//   carries `rate_limits`; Collie reads the end of the newest files. No login, no request. This is
//   the one source `COLLIE_ACCOUNT_WINDOWS` governs.
//
// ── WHEN IT READS ─────────────────────────────────────────────────────────────────────────────────
//
// Only while this bridge has at least one pane of the harness: once when there is no reading yet, once
// after a turn ends (at most once in {@link POKE_EVERY_MS}, five minutes, per harness), and every five
// minutes. A miss waits {@link BACKOFF}`.none`; a reading older than {@link STALE_AFTER_MS} is not drawn.

import { lstat, open, readdir } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

import { asJsonNumber, asJsonObject, asJsonString, parseJsonObject } from "../web/src/lib/json.ts";
import { ACCOUNT_WINDOWS_DEFAULT, accountWindowsProblem, type AccountWindowsSetting } from "./account-windows-setting.ts";
import type { JsonValue } from "./json.ts";
import type { AgentStatus, AgentView } from "./types.ts";
import { asPercent, makeLimit, orderedLimits, WINDOW_5H, WINDOW_7D, type UsageLimit } from "./usage.ts";

/** Codex rollout files younger than this are read; an older session says nothing about now. */
export const CODEX_FRESH_MS = 2 * 60 * 60_000;
/** How much of the end of a rollout file is read. */
export const CODEX_TAIL_BYTES = 256 * 1024;
/** At most this many rollout files are read per refresh. */
export const CODEX_FILES_MAX = 3;

/** How many custom account folders `AccountWindows` holds in memory before evicting the oldest. */
export const MAX_CUSTOM_CONFIG_DIRS = 16;

/** At most one read per harness this often, however many turns end. */
export const POKE_EVERY_MS = 5 * 60_000;
/** The steady read while a pane of the harness exists. */
export const ASK_EVERY_MS = 5 * 60_000;
/** A reading older than this is not drawn: stale windows are worse than none. */
export const STALE_AFTER_MS = 20 * 60_000;

/** How long to wait after a miss before reading again. */
export const BACKOFF = {
  /** A local source (Codex's session files) had no window to show. Reading a few files is cheap. */
  none: 60_000,
} as const;

// ── The answer ──────────────────────────────────────────────────────────────────────────────────

/**
 * What one good read said: the windows the agent reported, in {@link orderedLimits} order. A window of
 * another length keeps a length key (`30d`) instead of being dropped. Empty for an account without
 * windows.
 */
export interface AccountReading {
  limits: UsageLimit[];
}

function limitOf(window: string, used: number | undefined, resetsAt: number | undefined): UsageLimit | undefined {
  return used === undefined ? undefined : makeLimit(window, used, resetsAt);
}

/** An epoch in seconds or milliseconds (a value above 1e12 is milliseconds), as epoch ms. */
function asEpochAnyMs(value: JsonValue | undefined): number | undefined {
  const n = asJsonNumber(value);
  if (n === undefined || !Number.isFinite(n) || n <= 0) return undefined;
  return n > 1e12 ? n : n * 1000;
}

/** A window's length as a short label: `5h`, `30d`, `90m`. */
function minutesLabel(minutes: number): string {
  if (minutes >= 1440 && minutes % 1440 === 0) return `${String(minutes / 1440)}d`;
  if (minutes >= 60 && minutes % 60 === 0) return `${String(minutes / 60)}h`;
  return `${String(Math.round(minutes))}m`;
}

/**
 * The windows in Codex's `rate_limits` object (a `token_count` event of a rollout file): `primary` and
 * `secondary`, each `{ used_percent, window_minutes, resets_at }` on a ChatGPT login, `null` on an API
 * key. 300 minutes is the 5-hour window and 10080 the 7-day one; any other length keeps a length key
 * (`1h`, `30d`). Null when the object holds no window at all. Shape from third-party readers (CodexBar),
 * unverified live on 2026-10-24.
 */
export function parseCodexRateLimits(value: JsonValue | undefined): AccountReading | null {
  const root = asJsonObject(value);
  if (root === undefined) return null;
  const found = new Map<string, UsageLimit>();
  for (const entry of [asJsonObject(root.primary), asJsonObject(root.secondary)]) {
    if (entry === undefined) continue;
    const used = asPercent(entry.used_percent);
    const minutes = asJsonNumber(entry.window_minutes);
    if (used === undefined || minutes === undefined || !Number.isFinite(minutes) || minutes <= 0) continue;
    const window = minutes === 300 ? WINDOW_5H : minutes === 10_080 ? WINDOW_7D : minutesLabel(minutes);
    const limit = limitOf(window, used, asEpochAnyMs(entry.resets_at));
    if (limit !== undefined && !found.has(window)) found.set(window, limit);
  }
  return found.size === 0 ? null : { limits: orderedLimits([...found.values()]) };
}

/**
 * The newest usable `rate_limits` in the tail of a Codex rollout file, walking lines from the end.
 * Only `event_msg` lines whose payload is a `token_count` are parsed, and only those that carry a
 * window count. A cut first line fails to parse and is skipped like any other bad line.
 */
export function codexReadingFromTail(text: string): AccountReading | null {
  const lines = text.split("\n");
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i] ?? "";
    if (!line.includes("token_count")) continue;
    const root = parseJsonObject(line);
    if (root === undefined || asJsonString(root.type) !== "event_msg") continue;
    const payload = asJsonObject(root.payload);
    if (payload === undefined || asJsonString(payload.type) !== "token_count") continue;
    const reading = parseCodexRateLimits(payload.rate_limits);
    if (reading !== null) return reading;
  }
  return null;
}

// ── The machine ─────────────────────────────────────────────────────────────────────────────────

/** The machine, as a source needs it. Seams, so every rule is testable with no real file. */
export interface AccountSeams {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly home: string;
  /** The plain files of a folder with their mtimes (links are not followed), or [] when it is not there. */
  list(path: string): Promise<ReadonlyArray<{ readonly name: string; readonly file: boolean; readonly mtimeMs: number }>>;
  /** The last `maxBytes` of a plain file, or null. */
  tail(path: string, maxBytes: number): Promise<string | null>;
  now(): number;
}

/** The real machine. */
export function diskAccountSeams(env: Readonly<Record<string, string | undefined>> = process.env): AccountSeams {
  return {
    env,
    home: homedir(),
    list: async (path) => {
      try {
        const names = await readdir(path);
        const rows = await Promise.all(
          names.map(async (name) => {
            try {
              const info = await lstat(join(path, name));
              return { name, file: info.isFile(), mtimeMs: info.mtimeMs };
            } catch {
              return null;
            }
          }),
        );
        return rows.filter((row) => row !== null);
      } catch {
        return [];
      }
    },
    tail: async (path, maxBytes) => {
      let handle: Awaited<ReturnType<typeof open>> | undefined;
      try {
        handle = await open(path, "r");
        const info = await handle.stat();
        if (!info.isFile()) return null;
        const length = Math.min(info.size, maxBytes);
        const buffer = Buffer.alloc(length);
        const { bytesRead } = await handle.read(buffer, 0, length, info.size - length);
        return buffer.toString("utf8", 0, bytesRead);
      } catch {
        return null;
      } finally {
        await handle?.close();
      }
    },
    now: () => Date.now(),
  };
}

// ── The sources ─────────────────────────────────────────────────────────────────────────────────

/** One harness's road to its account windows: the harness's own files on this machine, no login, no request. */
export interface AccountSource {
  readonly harness: string;
  /** The resolved folder this source reads. */
  readonly configDir?: string;
  /** Optional factory for an account whose folder is not the one this source reads. */
  readonly forConfigDir?: (configDir: string) => AccountSource;
  read(): Promise<{ readonly ok: true; readonly reading: AccountReading } | { readonly ok: false; readonly reason: string }>;
}

function envDir(env: Readonly<Record<string, string | undefined>>, name: string, fallback: string): string {
  const set = (env[name] ?? "").trim();
  return set === "" ? fallback : set;
}

function pad(n: number): string {
  return String(n).padStart(2, "0");
}

/** The folders of today and yesterday under the sessions root, by local date and by UTC date. */
function codexDayFolders(now: number): string[] {
  const days = new Set<string>();
  for (const back of [0, 1]) {
    const date = new Date(now - back * 86_400_000);
    days.add(join(String(date.getFullYear()), pad(date.getMonth() + 1), pad(date.getDate())));
    days.add(join(String(date.getUTCFullYear()), pad(date.getUTCMonth() + 1), pad(date.getUTCDate())));
  }
  return [...days];
}

/** `$CODEX_HOME/sessions`, else `~/.codex/sessions`. */
export function codexSessionsDir(env: Readonly<Record<string, string | undefined>>, home: string): string {
  return join(envDir(env, "CODEX_HOME", join(home, ".codex")), "sessions");
}

/**
 * Codex: no login and no request. On a ChatGPT login every `token_count` event in a rollout file
 * carries `rate_limits`; the newest one in the newest files is the account's windows as of the last
 * model response. An API-key login writes `null` there, so there is nothing to show.
 */
export function codexAccountSource(seams: AccountSeams, codexHome?: string): AccountSource {
  // An account folder is `CODEX_HOME` for that account: the sessions folder is derived from it exactly
  // as it is from the bridge's own environment.
  const env = codexHome === undefined ? seams.env : { ...seams.env, CODEX_HOME: codexHome };
  return {
    harness: "codex",
    configDir: join(envDir(env, "CODEX_HOME", join(seams.home, ".codex")), "."),
    forConfigDir: (dir) => codexAccountSource(seams, dir),
    read: async () => {
      const now = seams.now();
      const root = codexSessionsDir(env, seams.home);
      const files: Array<{ path: string; mtimeMs: number }> = [];
      for (const day of codexDayFolders(now)) {
        for (const entry of await seams.list(join(root, day))) {
          if (entry.file && /^rollout-.*\.jsonl$/.test(entry.name) && now - entry.mtimeMs <= CODEX_FRESH_MS) {
            files.push({ path: join(root, day, entry.name), mtimeMs: entry.mtimeMs });
          }
        }
      }
      if (files.length === 0) return { ok: false, reason: "no session file in the last 2 hours" };
      files.sort((a, b) => b.mtimeMs - a.mtimeMs);
      for (const file of files.slice(0, CODEX_FILES_MAX)) {
        const text = await seams.tail(file.path, CODEX_TAIL_BYTES);
        const reading = text === null ? null : codexReadingFromTail(text);
        if (reading !== null) return { ok: true, reading };
      }
      return { ok: false, reason: "no subscription limits in the newest session files" };
    },
  };
}

/**
 * The one table of sources, keyed by the harness id a pane carries. Claude has none: its windows come
 * from the wrapped statusLine's usage files (bridge/usage.ts), never from a source that reads a login.
 */
const SOURCE_TABLE = {
  codex: codexAccountSource,
} satisfies Record<string, (seams: AccountSeams) => AccountSource>;

/**
 * The sources for the harnesses the setting turns on. A harness left out has no source, so the service
 * never reads its files. With no list, the default set.
 */
export function defaultAccountSources(seams: AccountSeams, harnesses: readonly string[] = ACCOUNT_WINDOWS_DEFAULT): AccountSource[] {
  return Object.entries(SOURCE_TABLE)
    .filter(([id]) => harnesses.includes(id))
    .map(([, build]) => build(seams));
}

// ── The service ─────────────────────────────────────────────────────────────────────────────────

export interface AccountWindowsOptions {
  /** False with `COLLIE_ACCOUNT_WINDOWS=0`: no session file is read. Claude's statusLine windows still show. */
  readonly enabled: boolean;
  readonly sources: readonly AccountSource[];
  readonly now: () => number;
  /** One line per change of state. */
  readonly log?: (line: string) => void;
}

interface HarnessState {
  reading: (AccountReading & { at: number }) | undefined;
  lastAttempt: number;
  backoffUntil: number;
  inFlight: Promise<void> | null;
  /** The last state logged, so a repeated miss is one line, not one a minute. */
  lastNote: string | null;
}

function freshState(): HarnessState {
  return { reading: undefined, lastAttempt: -Infinity, backoffUntil: 0, inFlight: null, lastNote: null };
}

/** A pane's turn ended: it was working (or held at a prompt) and now waits for the person. */
export function isTurnEnd(from: AgentStatus, to: AgentStatus): boolean {
  return (from === "working" || from === "blocked") && (to === "idle" || to === "done");
}

/**
 * The account windows of each harness with a source, in memory. `observe` runs on every poll,
 * `poke` when a turn ends; `limits` is synchronous and reads memory (starting a background read the
 * first time a custom `configDir` is seen).
 */
export class AccountWindows {
  private readonly states = new Map<string, HarnessState>();
  private readonly sources = new Map<string, AccountSource>();
  private readonly customKeys = new Set<string>();
  /** The harnesses each mux session's last poll had panes of, so one session's poll forgets only its own. */
  private readonly scopes = new Map<string, Set<string>>();
  /** The custom `harness\0configDir` keys each mux session's last `observeConfigDirs` named. */
  private readonly customScopes = new Map<string, Set<string>>();

  constructor(private readonly opts: AccountWindowsOptions) {
    for (const source of opts.sources) {
      this.sources.set(source.harness, source);
      this.states.set(source.harness, freshState());
    }
  }

  private static baseHarness(key: string): string {
    const sep = key.indexOf("\u0000");
    return sep === -1 ? key : key.slice(0, sep);
  }

  get enabled(): boolean {
    return this.opts.enabled;
  }

  /** Whether any mux session's last poll had a pane of `harness`. */
  private present(harness: string): boolean {
    for (const harnesses of this.scopes.values()) if (harnesses.has(harness)) return true;
    return false;
  }

  private customKeyActive(key: string): boolean {
    for (const keys of this.customScopes.values()) if (keys.has(key)) return true;
    return false;
  }

  private keyPresent(key: string): boolean {
    const harness = AccountWindows.baseHarness(key);
    if (!this.present(harness)) return false;
    if (!this.customKeys.has(key)) return true;
    return this.customScopes.size === 0 || this.customKeyActive(key);
  }

  /**
   * One mux session's poll: note which harnesses have panes, and read for each that has none yet or
   * whose last read is {@link ASK_EVERY_MS} old.
   */
  observe(panes: readonly AgentView[], scope = ""): void {
    if (!this.opts.enabled) return;
    const harnesses = new Set<string>();
    for (const pane of panes) if (pane.kind !== "shell" && this.sources.has(pane.agent)) harnesses.add(pane.agent);
    this.scopes.set(scope, harnesses);
    const now = this.opts.now();
    for (const [key, state] of this.states) {
      if (!this.keyPresent(key)) continue;
      if (state.reading === undefined || now - state.lastAttempt >= ASK_EVERY_MS) this.ask(key, now);
    }
  }

  /**
   * Note which custom `configDir`s have live panes of `harness` in `scope`, so closed profiles stop
   * being read while active ones are registered and read on schedule.
   */
  observeConfigDirs(harness: string, configDirs: ReadonlySet<string>, scope = ""): void {
    if (!this.opts.enabled) return;
    const factory = this.customFactory(harness);
    const active = new Set<string>();
    if (factory !== undefined) {
      for (const dir of configDirs) {
        const key = this.resolveKey(harness, dir, factory);
        if (key !== undefined && key !== harness) active.add(key);
      }
    }
    // Keyed by harness too: the callers of two harnesses name their folders in the same mux session.
    this.customScopes.set(`${harness}\u0000${scope}`, active);
  }

  /** A turn of `harness` ended: read, unless a read started in the last {@link POKE_EVERY_MS}. */
  poke(harness: string): void {
    if (!this.opts.enabled) return;
    if (!this.present(harness)) return;
    const now = this.opts.now();
    for (const [key, state] of this.states) {
      if (AccountWindows.baseHarness(key) !== harness) continue;
      if (!this.keyPresent(key)) continue;
      if (now - state.lastAttempt < POKE_EVERY_MS) continue;
      this.ask(key, now);
    }
  }

  private customFactory(harness: string): ((configDir: string) => AccountSource) | undefined {
    const base = this.sources.get(harness);
    return base?.forConfigDir;
  }

  private resolveKey(harness: string, configDir: string, factory: (dir: string) => AccountSource): string | undefined {
    const normalized = join(configDir, ".");
    const base = this.sources.get(harness);
    if (base?.configDir !== undefined && base.configDir === normalized) return harness;
    return this.ensureCustomKey(harness, normalized, configDir, factory);
  }

  /** The slot is keyed on the cleaned path; its source is built from `rawDir`, the value the session's env held. */
  private ensureCustomKey(harness: string, normalized: string, rawDir: string, factory: (dir: string) => AccountSource): string | undefined {
    const key = `${harness}\u0000${normalized}`;
    if (this.customKeys.has(key)) {
      this.customKeys.delete(key);
      this.customKeys.add(key);
      return key;
    }
    const now = this.opts.now();
    if (this.customKeys.size >= MAX_CUSTOM_CONFIG_DIRS) {
      let evict: string | undefined;
      for (const candidate of this.customKeys) {
        if (this.customKeyActive(candidate)) continue;
        const st = this.states.get(candidate);
        if (st !== undefined && (st.inFlight !== null || st.backoffUntil > now)) continue;
        evict = candidate;
        break;
      }
      if (evict === undefined) return undefined;
      this.customKeys.delete(evict);
      this.states.delete(evict);
      this.sources.delete(evict);
    }
    this.customKeys.add(key);
    this.sources.set(key, factory(rawDir));
    this.states.set(key, freshState());
    if (this.present(harness)) this.ask(key, now);
    return key;
  }

  /** The harness's windows now (all the agent reports), or undefined when there is no fresh reading. */
  limits(harness: string, configDir?: string): UsageLimit[] | undefined {
    if (!this.opts.enabled) return undefined;
    let key: string | undefined = harness;
    if (configDir !== undefined) {
      const factory = this.customFactory(harness);
      if (factory === undefined) return undefined;
      key = this.resolveKey(harness, configDir, factory);
      if (key === undefined) return undefined;
    }
    const reading = this.fresh(key);
    if (reading === undefined) return undefined;
    const now = this.opts.now();
    const limits = reading.limits.filter((limit) => limit.resetsAt === undefined || limit.resetsAt > now);
    return limits.length > 0 ? limits : undefined;
  }

  /** Every read in flight, settled. For the tests and for a clean stop. */
  async settled(): Promise<void> {
    await Promise.all([...this.states.values()].map((state) => state.inFlight));
  }

  private fresh(harness: string): (AccountReading & { at: number }) | undefined {
    if (!this.opts.enabled) return undefined;
    const reading = this.states.get(harness)?.reading;
    if (reading === undefined || this.opts.now() - reading.at > STALE_AFTER_MS) return undefined;
    return reading;
  }

  private ask(harness: string, now: number): void {
    const state = this.states.get(harness);
    const source = this.sources.get(harness);
    if (state === undefined || source === undefined || state.inFlight !== null || now < state.backoffUntil) return;
    state.lastAttempt = now;
    state.inFlight = this.run(source, state).finally(() => {
      state.inFlight = null;
    });
  }

  private note(state: HarnessState, harness: string, line: string | null): void {
    if (line === state.lastNote) return;
    state.lastNote = line;
    if (line !== null) this.opts.log?.(`[usage] account windows, ${harness}: ${line}`);
  }

  /** Files read, nothing asked. A miss keeps the last reading until it goes stale. */
  private async run(source: AccountSource, state: HarnessState): Promise<void> {
    let answer: Awaited<ReturnType<AccountSource["read"]>>;
    try {
      answer = await source.read();
    } catch {
      answer = { ok: false, reason: "unreadable" };
    }
    if (!answer.ok) {
      this.note(state, source.harness, `no windows read (${answer.reason})`);
      state.backoffUntil = this.opts.now() + BACKOFF.none;
      return;
    }
    state.reading = { ...answer.reading, at: this.opts.now() };
    state.backoffUntil = 0;
    this.note(state, source.harness, null);
  }
}

/**
 * The doctor's sentence for one setting: Claude's road, which the setting does not govern, then each
 * source with its state and what it reads. Names files, never anything in a file. `setting` is what
 * `parseAccountWindowsSetting` made of the operator's text.
 */
export function accountWindowsDoctorLine(setting: AccountWindowsSetting, env: Readonly<Record<string, string | undefined>>, home: string): string {
  const refused = accountWindowsProblem(setting);
  const note = refused === null ? "" : `. COLLIE_ACCOUNT_WINDOWS: ${refused}`;
  const claude = "claude: from the wrapped statusLine, whatever COLLIE_ACCOUNT_WINDOWS says; no login is read";
  const sessions = (env.CODEX_HOME ?? "").trim() === "" ? "~/.codex/sessions" : codexSessionsDir(env, home);
  const codex = setting.harnesses.includes("codex")
    ? `codex: on (reads ${sessions}; no login is read)`
    : setting.form === "off"
      ? "codex: off (turned off by COLLIE_ACCOUNT_WINDOWS: no session file is read)"
      : "codex: off (not in your list)";
  return `${claude}; ${codex}${note}`;
}
