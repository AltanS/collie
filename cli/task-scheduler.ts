import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { closeSync, mkdirSync, openSync, writeSync } from "node:fs";
import { type ClientRequest, get as httpGet } from "node:http";
import { createServer } from "node:net";
import { homedir } from "node:os";

import { collieBinary, HOST, type Host } from "../bridge/host.ts";
import { sweepAsides } from "./build.ts";
import { folderInstanceName, readInstanceValue, storedInstanceValue } from "../bridge/instance-name.ts";
import { DEFAULT_INSTANCE, instanceEvidence, instanceSuffix, loadContext, resolveHome } from "./context.ts";
import { EXIT, type Io } from "./io.ts";
import { type LinkReader, realLinkFs } from "./link.ts";
import { type Exec, type Files, POWERSHELL_UTF8, type ProcessLookup, PROCESS_QUERY_SLOW_START_MS, PROCESS_QUERY_TIMEOUT_MS, realExec } from "./sys.ts";
import { logFileName } from "./unit.ts";
import { probeConfigOf, type ProbeConfig, probeTarget } from "./update-run.ts";

// WINDOWS: THE TASK SCHEDULER SUPERVISOR'S OWN PIECES (M43 spec 05).
//
// Task Scheduler starts a task at logon and restarts a task that failed to START. It does not
// watch a program that exits later, so it cannot be the whole supervisor the way systemd and launchd
// are. The task therefore runs a launcher Collie owns, `collie _supervise`, and the launcher runs the
// bridge (`collie _exec-bridge`, the same process the other supervisors run) and relaunches it when
// it exits non-zero. It is the shape of `contrib/windows/collie-ctl.ps1`, first written by
// @JJLiebig (#71), whose restart path @mqmalagris taught `cli/` to read (PR 309). That script is
// retired; this file and the `taskscheduler` tier in `cli/lifecycle.ts` replace it.
//
// THE RECORD. The launcher writes which processes it owns to `<configDir>\collie-processes`, so
// `restart`, `stop` and `status` can find them: the task's own process is `conhost.exe`, and ending
// the task kills that one process only, never the launcher or the bridge below it (Windows 11 VM,
// 2026-10-02). Two formats exist:
//
//   1  `<launcher pid>|<bridge pid>`, written by the community script. Read for one release, so an
//      install that still runs it is ADOPTED, not duplicated: `start` re-registers the same task
//      name over it and replaces its launcher, and `restart` re-registers the task and leaves its
//      loop running.
//   2  `version=2 launcher=<pid> bridge=<pid>`, written here. One line, so a person can read it.
//
// In both, a bridge pid of `0` is the launcher between two launches.
//
// Everything here is a pure function or takes its seams as parameters, so `bun test` on Linux runs
// the Windows logic with `hostFor("win32")` and fakes. That proves the logic, not Windows: the
// spawn, the console and the process table are checked on the Windows VM.

/** The record format this file writes. Format 1 is the community script's. */
export const TASK_RECORD_VERSION = 2;

/** What the launcher recorded: which processes the supervisor owns right now. */
export interface TaskRecord {
  /** 1: the community script wrote it. 2: `collie _supervise` did. */
  readonly format: 1 | 2;
  readonly launcher: number;
  /** `0` while the launcher waits between two launches. */
  readonly bridge: number;
}

/** `<configDir>\collie-processes`, suffixed per instance like the pidfile. */
export function taskRecordPath(configDir: string, instance: string = DEFAULT_INSTANCE, host: Host = HOST): string {
  return host.path.join(configDir, `collie${instanceSuffix(instance)}-processes`);
}

/**
 * `<configDir>\collie-restart`, suffixed per instance like the record. `collie restart` writes it
 * just before it kills the bridge, and the launcher consumes it: a bridge that died with this file
 * fresh beside it was stopped on purpose, not crashed (see {@link restartRequested}).
 */
export function taskRestartPath(configDir: string, instance: string = DEFAULT_INSTANCE, host: Host = HOST): string {
  return host.path.join(configDir, `collie${instanceSuffix(instance)}-restart`);
}

/** How long a restart marker stays believable. A marker older than this was left by a kill that never happened. */
export const RESTART_MARKER_TTL_MS = 60_000;

/** The marker's text: when it was written, in milliseconds since the epoch. */
export const formatRestartMarker = (now: number): string => `${now}\n`;

/** The record as the launcher writes it: one line. */
export function formatTaskRecord(launcher: number, bridge: number): string {
  return `version=${TASK_RECORD_VERSION} launcher=${launcher} bridge=${bridge}\n`;
}

/**
 * Either format, or `null` when the text is neither. Never throws: a byte-order mark, CRLF and blank
 * padding are read through (PowerShell writes the first two); an empty file, a torn write, an unknown
 * `version=3`, two lines or a UTF-16 file are all `null`, "no record", and every caller then trusts
 * only the process table. `bridge=0` is a record: the launcher between two launches.
 */
export function parseTaskRecord(text: string): TaskRecord | null {
  const trimmed = text.replace(/^\uFEFF/, "").trim();
  const legacy = /^(\d+)\|(\d+)$/.exec(trimmed);
  if (legacy !== null) return { format: 1, launcher: Number(legacy[1]), bridge: Number(legacy[2]) };
  const own = /^version=2 launcher=(\d+) bridge=(\d+)$/.exec(trimmed);
  return own === null ? null : { format: 2, launcher: Number(own[1]), bridge: Number(own[2]) };
}

// ── A Windows command line, read back ────────────────────────────────────────

/**
 * Split a Windows command line into words, by the rules `CommandLineToArgvW` and every MSVCRT program
 * (Bun included) apply: blanks separate words outside quotes; `2n` backslashes before a quote are `n`
 * backslashes and the quote toggles quoting; `2n+1` are `n` and a literal quote; a backslash anywhere
 * else is literal. The inverse of `windowsArg` in `cli/unit.ts`, so a task's argument string can be
 * read back the way the launcher will receive it.
 */
export function parseWindowsArgs(line: string): string[] {
  const words: string[] = [];
  let word = "";
  let inWord = false;
  let quoted = false;
  let slashes = 0;
  for (const ch of line) {
    if (ch === "\\") {
      slashes++;
      inWord = true;
      continue;
    }
    if (ch === '"') {
      word += "\\".repeat(Math.floor(slashes / 2));
      if (slashes % 2 === 1) word += '"';
      else quoted = !quoted;
      slashes = 0;
      inWord = true;
      continue;
    }
    word += "\\".repeat(slashes);
    slashes = 0;
    if ((ch === " " || ch === "\t") && !quoted) {
      if (inWord) words.push(word);
      word = "";
      inWord = false;
      continue;
    }
    word += ch;
    inWord = true;
  }
  word += "\\".repeat(slashes);
  if (inWord) words.push(word);
  return words;
}

// ── Whose process is this? ───────────────────────────────────────────────────

/** Windows paths compare without regard to case or separator, as the OS resolves them. */
export const windowsPathKey = (s: string): string => s.replaceAll("\\", "/").toLowerCase();

/**
 * Collapse the version directory of a binary install (`…/versions/<v>/bin/collie.exe`) so a launcher
 * started from one version still recognises a bridge started from another. The same rule as
 * `isOurBridge` in `cli/lifecycle.ts`, over a folded path. The task runs `…/current/bin/collie.exe`
 * (the junction an update moves), and the process table names that path as it was started, not the
 * folder behind it (Windows 11 VM, 2026-10-02), so `current` before `bin/collie` collapses the same way.
 */
const collapseVersion = (key: string): string =>
  key.replace(/\/versions\/[^/\s"]+\//, "/").replace(/\/current\/(?=bin\/collie)/, "/");

/**
 * Is `commandLine` this install's `collie <role>`? The binary path (folded, version collapsed), the
 * role word, and the instance marker in both directions: a named instance demands its own
 * `--instance <short word>` (`next` for `collie-next`), `collie` demands none: the 1.31.0 rule, since
 * the task still carries that form (ADR 0194).
 */
export function isOwnWindowsProcess(
  commandLine: string,
  binary: string,
  role: "_exec-bridge" | "_supervise",
  instance: string,
): boolean {
  const line = collapseVersion(windowsPathKey(commandLine));
  if (!line.includes(collapseVersion(windowsPathKey(binary))) || !line.includes(role)) return false;
  const marker = storedInstanceValue(instance);
  return marker === null
    ? !/--instance(\s|=)/.test(commandLine)
    : new RegExp(`--instance(\\s+|=)"?${marker}"?(\\s|$)`).test(commandLine);
}

/** The community script's own path in a checkout. Named only to recognise its running launcher. */
const legacyScript = (root: string, host: Host): string =>
  host.path.join(root, "contrib", "windows", "collie-ctl.ps1");

/**
 * Is `commandLine` the launcher of this checkout, in the shape `format` says wrote the record?
 * Format 1 is the community script's loop (`powershell … collie-ctl.ps1 … _exec-bridge`); its file is
 * gone from the checkout after this release, and the running process still names it.
 */
export function isTaskLauncher(
  commandLine: string,
  format: 1 | 2,
  root: string,
  instance: string,
  host: Host,
): boolean {
  if (format === 2) return isOwnWindowsProcess(commandLine, collieBinary(root, host), "_supervise", instance);
  const line = windowsPathKey(commandLine);
  return line.includes(windowsPathKey(legacyScript(root, host))) && line.includes("_exec-bridge");
}

/**
 * Is `commandLine` a bridge of this checkout? Two shapes: `collie.exe _exec-bridge`, which a
 * `collie.exe` install and the launcher here both run, and `bun run <root>\bridge\index.ts`, which a
 * source checkout under the community script runs. Pids are recycled and the record outlives its
 * process, so a kill is justified by the process table, never by the record alone.
 */
export function isTaskBridge(commandLine: string, root: string, instance: string, host: Host): boolean {
  if (isOwnWindowsProcess(commandLine, collieBinary(root, host), "_exec-bridge", instance)) return true;
  return windowsPathKey(commandLine).includes(windowsPathKey(host.path.join(root, "bridge", "index.ts")));
}

// ── The registered task, read back ───────────────────────────────────────────

/** What Task Scheduler holds under a task name: its state and the program its action runs. */
export interface TaskQuery {
  /** `Ready`, `Running`, `Disabled`, as Task Scheduler names it, in English whatever the locale. */
  readonly state: string;
  /** The program that runs: the binary under `conhost --headless`, or the action's own command. */
  readonly program: string;
  readonly args: readonly string[];
  /**
   * The task's Task Scheduler priority (0 to 10, 4 is normal), or `null` when the query
   * did not print one (a PowerShell that left the line out, or a text that is not a number).
   */
  readonly priority: number | null;
}

/** Who the registered task belongs to. */
export type TaskOwner = "collie" | "legacy" | "foreign";

/** The PowerShell that reads one task: four lines, state, command, arguments, priority, in UTF-8 (see {@link POWERSHELL_UTF8}). */
export function taskQueryScript(name: string): string {
  return `${POWERSHELL_UTF8}$t = Get-ScheduledTask -TaskName '${name.replaceAll("'", "''")}' -ErrorAction Stop; $a = @($t.Actions)[0]; [string]$t.State; [string]$a.Execute; [string]$a.Arguments; [string]$t.Settings.Priority`;
}

/** A {@link TaskQuery} from the three strings a query reads: the action's command and arguments, and the state and priority. */
function taskFromAction(state: string, command: string, argline: string, priority: number | null, host: Host): TaskQuery {
  const words = parseWindowsArgs(argline);
  const underConhost = host.path.basename(command.trim()).toLowerCase() === "conhost.exe" && words[0] === "--headless";
  return underConhost
    ? { state, program: words[1] ?? "", args: words.slice(2), priority }
    : { state, program: command.trim(), args: words, priority };
}

/** The four lines {@link taskQueryScript} prints, read back. `null` when there is no state line. */
export function parseTaskQuery(stdout: string, host: Host): TaskQuery | null {
  const [state = "", command = "", argline = "", priorityLine = ""] = stdout.split(/\r?\n/);
  if (state.trim() === "") return null;
  const priority = /^\d+$/.test(priorityLine.trim()) ? Number(priorityLine.trim()) : null;
  return taskFromAction(state.trim(), command, argline, priority, host);
}

/** The state {@link parseTaskXml} reports for a task that is switched on: the XML does not say `Ready` or `Running`. */
export const TASK_STATE_REGISTERED = "registered";

/** What Task Scheduler gives a task whose XML names no `<Priority>`: the schema's default. */
const TASK_DEFAULT_PRIORITY = 7;

const decodeXmlText = (text: string): string =>
  text
    .replace(/&#x([0-9a-f]+);/giu, (_, hex: string) => String.fromCodePoint(Number.parseInt(hex, 16)))
    .replace(/&#(\d+);/gu, (_, dec: string) => String.fromCodePoint(Number(dec)))
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'")
    .replaceAll("&amp;", "&");

/**
 * The text of the first `<tag>` inside `block`, decoded; `""` for a tag that is absent or empty.
 * `null` when the text holds a character outside printable ASCII: see {@link parseTaskXml}.
 */
function xmlText(block: string, tag: string): string | null {
  const raw = new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, "u").exec(block)?.[1] ?? "";
  return /[^\x20-\x7e\t\r\n]/u.test(raw) ? null : decodeXmlText(raw);
}

/**
 * The task XML `schtasks /Query /XML` prints, read back as a {@link TaskQuery}. `null` when it is not
 * a task's XML, or when the action's text cannot be trusted.
 *
 * WHY THE XML, NOT `/FO LIST /V`. The text formats print every label and the state in the system's
 * language, so a German or Japanese Windows needs a table of translations. The XML is the same
 * schema everywhere, so its element names are fixed. What it does not carry is the run state: there
 * is no `Ready` or `Running` in a task's definition, only `<Enabled>`. The state here is therefore
 * `Disabled` or {@link TASK_STATE_REGISTERED}.
 *
 * WHY `null` FOR A NON-ASCII ACTION. `schtasks` writes the XML to a pipe in the OEM code page, and
 * says `UTF-16` in its header, so a program or argument with a letter outside ASCII (a user called
 * `Jürgen`) comes back changed. {@link taskOwner} would then call this install's own task foreign.
 * The caller asks PowerShell instead, which {@link POWERSHELL_UTF8} makes exact.
 */
export function parseTaskXml(xml: string, host: Host): TaskQuery | null {
  if (!/<Task[\s>]/u.test(xml)) return null;
  const settings = /<Settings[\s>][\s\S]*?<\/Settings>/u.exec(xml)?.[0] ?? "";
  const exec = /<Exec>[\s\S]*?<\/Exec>/u.exec(xml)?.[0] ?? "";
  const command = xmlText(exec, "Command");
  const argline = xmlText(exec, "Arguments");
  if (command === null || argline === null) return null;
  const enabled = !/<Enabled>\s*false\s*<\/Enabled>/iu.test(settings);
  const priorityText = xmlText(settings, "Priority")?.trim() ?? "";
  const priority = /^\d+$/.test(priorityText) ? Number(priorityText) : TASK_DEFAULT_PRIORITY;
  return taskFromAction(enabled ? TASK_STATE_REGISTERED : "Disabled", command, argline, priority, host);
}

/**
 * What a query for a task answers. THREE results, because "no such task" and "could not ask" are
 * different facts and a caller that reads the second as the first tells a working install to run
 * `collie start` (#762).
 */
export type TaskLookup =
  | { readonly kind: "found"; readonly task: TaskQuery }
  /** The query ran and says there is no task of that name. */
  | { readonly kind: "absent" }
  /** The query timed out, could not be started, or printed something unreadable. `why` says which. */
  | { readonly kind: "unknown"; readonly why: string };

/** `schtasks /Query` answers in under a second where PowerShell needs seconds; this bound is for a host where even it is slow. */
export const SCHTASKS_QUERY_TIMEOUT_MS = PROCESS_QUERY_TIMEOUT_MS;

/** The bound for a caller that can wait: `status`, `doctor` and the update preflight. */
export const TASK_QUERY_PATIENT_MS = PROCESS_QUERY_SLOW_START_MS;

/** A tool run that ended on the bound or on a signal: code 124 is {@link Exec.capture}'s timeout. */
const cutOff = (r: { code: number; signal?: string }): boolean => r.code === 124 || r.signal !== undefined;

/**
 * Ask Task Scheduler for a task, in two steps.
 *
 * 1. `schtasks /Query /TN <name> /XML`. It needs no PowerShell start, which costs 4 to 6 s on a
 *    machine with endpoint security (#762, `schtasks` answered in 0.7 s beside it). Exit code 0 with a
 *    task's XML is `found`, and what the XML cannot say is in {@link parseTaskXml}.
 * 2. PowerShell {@link taskQueryScript}, bounded by `timeoutMs`, when step 1 could not decide: it did
 *    not run, timed out, printed no readable XML, or exited non-zero. A non-zero exit is NOT taken for
 *    "absent". A missing task and an access-denied task both exit 1, and the message that tells them
 *    apart is in the system's language. PowerShell confirms: exit 1 there is `absent`, a timeout is
 *    `unknown`.
 */
export function queryTask(exec: Pick<Exec, "capture">, name: string, host: Host, timeoutMs: number): TaskLookup {
  const asked = exec.capture("schtasks", ["/Query", "/TN", name, "/XML"], SCHTASKS_QUERY_TIMEOUT_MS);
  if (asked.found && asked.code === 0) {
    const task = parseTaskXml(asked.stdout, host);
    if (task !== null) return { kind: "found", task };
  }
  const r = exec.capture("powershell", ["-NoProfile", "-NonInteractive", "-Command", taskQueryScript(name)], timeoutMs);
  if (!r.found) return { kind: "unknown", why: "neither schtasks nor PowerShell could be run" };
  if (cutOff(r)) return { kind: "unknown", why: `PowerShell did not answer within ${Math.round(timeoutMs / 1000)}s` };
  if (r.code === 1) return { kind: "absent" };
  if (r.code !== 0) return { kind: "unknown", why: `PowerShell exited ${r.code}` };
  const task = parseTaskQuery(r.stdout, host);
  return task === null ? { kind: "unknown", why: "PowerShell printed no task state" } : { kind: "found", task };
}

/**
 * Whose task is this? `collie` when it runs this install's `collie.exe _supervise` (a binary install's
 * version folder may differ, as in {@link isOwnWindowsProcess}); `legacy` when it still runs this
 * checkout's community script; `foreign` for anything else, another checkout above all.
 */
export function taskOwner(query: TaskQuery, root: string, host: Host): TaskOwner {
  const fold = (p: string): string => collapseVersion(windowsPathKey(p));
  if (query.args[0] === "_supervise" && fold(query.program) === fold(collieBinary(root, host))) return "collie";
  const script = windowsPathKey(legacyScript(root, host));
  return query.args.some((word) => windowsPathKey(word) === script) ? "legacy" : "foreign";
}

// ── The launcher: `collie _supervise` ────────────────────────────────────────

/**
 * The pause before a relaunch starts at 5 s (systemd's `RestartSec=5`, launchd's `ThrottleInterval`,
 * the script's fixed 5 s) and doubles on every failure in a row, up to a minute. A bridge that dies at
 * once, say on a port another process holds, then costs a log line a minute instead of twelve. A
 * bridge that ran for {@link HEALTHY_RUN_MS} before it failed starts the ladder again at 5 s.
 */
export const RELAUNCH_DELAY_MIN_MS = 5_000;
export const RELAUNCH_DELAY_MAX_MS = 60_000;
/** How long a bridge must have lived for its failure to count as a fresh one, not part of a crash loop. */
export const HEALTHY_RUN_MS = 60_000;
/** The step the real launcher sleeps its pause in, so a restart marker is seen within half a second. */
export const PAUSE_STEP_MS = 500;

// ── Liveness (#386) ──────────────────────────────────────────────────────────
//
// A bridge can stay ALIVE and stop answering: on Windows it has been seen at 0% CPU with its port
// open, every request hanging, `/api/health` included, and sockets piling up in CLOSE_WAIT. The loop
// below relaunches only a bridge that EXITS, so that one was never relaunched, and the phone said "No
// connection to the bridge" until somebody ran `collie stop` and `collie start` by hand. The launcher
// therefore asks the bridge's own health route while it runs, and ends a bridge that has not answered
// {@link LIVENESS_MISSES} times in a row; the loop then relaunches it like any other failure.
//
// ANY answer is alive. A deposed crew member fails `/api/health` on purpose and a cold standby door
// answers 503, and both are working bridges, so the status is never read: only a request that times
// out or is refused counts as a miss.

/** How long a new bridge has before its first check: a cold start on a slow host is not a hang. */
export const LIVENESS_GRACE_MS = 120_000;
/** The pause between two checks. */
export const LIVENESS_INTERVAL_MS = 30_000;
/** One check's budget. `/api/health` answers in milliseconds from a bridge that is running at all. */
export const LIVENESS_TIMEOUT_MS = 10_000;
/** Misses in a row that end the bridge: about 90 s of silence, so one slow moment never kills it. */
export const LIVENESS_MISSES = 3;

/** One check of a running bridge: did it answer at all? */
export type LivenessProbe = () => Promise<boolean>;

/** One bridge the launcher started. */
export interface LaunchedBridge {
  readonly pid: number;
  /** Its exit code once it has exited. A bridge killed by a signal reads as a failure. */
  readonly exited: Promise<number>;
  /** End it now. Its exit then settles {@link exited} as a failure, and the loop relaunches it. */
  kill?(): void;
}

export interface SuperviseDeps {
  readonly io: Io;
  readonly files: Pick<Files, "write" | "remove" | "rename" | "list" | "read">;
  readonly host: Host;
  /** Reads the `current` junction the task names, before every launch (see {@link launchRoot}). */
  readonly link: LinkReader;
  /** This process's pid: the launcher half of the record. */
  readonly pid: number;
  readonly env: Readonly<Record<string, string>>;
  sleep(ms: number): Promise<void>;
  /**
   * The pause before a relaunch is slept in steps of this many milliseconds, and the restart marker is
   * read after each one (see {@link cmdSupervise}). Absent: one sleep for the whole pause.
   */
  readonly pauseStepMs?: number;
  /** Milliseconds since the epoch: how long a bridge lived decides the next pause. */
  now(): number;
  /** Start the bridge, both streams appended to `logPath`. `null` when it never started. */
  launch(command: readonly string[], opts: { cwd: string; env: Record<string, string>; logPath: string }): LaunchedBridge | null;
  /** Append one line of the launcher's own to the log the operator reads with `collie logs`. */
  note(logPath: string, line: string): void;
  /**
   * Take the one-launcher guard named `pipe` and hold it until this process ends (see
   * {@link supervisePipeName}). `held`: it is ours now. `taken`: another live process holds it.
   * `unguarded`: the guard could not be made at all, and `why` says how.
   */
  holdGuard(pipe: string): Promise<GuardAnswer>;
  /** The process table's answer for one pid: who holds a taken guard ({@link guardHolder}). */
  lookup(pid: number): ProcessLookup;
  /**
   * The check for a bridge launched with `env`, or `null` when this bridge cannot be asked over plain
   * HTTP from here (see {@link realLiveness}). Called once per launch, right after the launch, so it
   * reads the configuration the bridge is reading. Absent: no checks at all.
   */
  liveness?(env: Readonly<Record<string, string>>): LivenessProbe | null;
}

export type GuardAnswer = { readonly kind: "held" } | { readonly kind: "taken" } | { readonly kind: "unguarded"; readonly why: string };

// ── One launcher per instance ────────────────────────────────────────────────
//
// Task Scheduler's `IgnoreNew` sees only the task's own process, `conhost.exe`. Ending the task kills
// conhost alone, so the launcher and the bridge live on while the task reads `Ready`, and the
// five-minute revive trigger then starts a second launcher. That one overwrote the record, so
// `restart` and `update` acted on it while the first bridge kept the port and kept answering, and an
// update rolled back for nothing. The launcher therefore holds a named pipe server for its whole
// life. Windows lets one process create a pipe name first (`FILE_FLAG_FIRST_PIPE_INSTANCE`, which
// libuv sets), so a second launcher's listen fails with `EADDRINUSE`, and the name is free again the
// moment the holder dies, however it dies. Node's `fs` cannot open a file with an exclusive share
// mode, so a lock file could not do this. Checked on the Windows 11 VM with Bun 1.4.2, 2026-10-03.

/** How many times a launcher asks for the guard, {@link GUARD_RETRY_MS} apart, before it believes another holds it. */
export const GUARD_TRIES = 10;
/** The pause between two asks: `stop` + `start` can start this launcher while the killed one still dies. */
export const GUARD_RETRY_MS = 300;

/**
 * `\\.\pipe\collie-supervise-<instance>-<hash>`. Pipe names are one namespace for the whole machine,
 * every user and session, so the name also carries a hash of the record's path: another account's
 * Collie, or another install of the same instance name, has its own guard.
 *
 * The middle word keeps the name the pipe always had (ADR 0194 renames nothing on disk): `default`
 * for `collie`, the part after `collie-` for a named instance. A launcher from before the change and
 * one after it therefore ask for the same guard.
 */
export function supervisePipeName(recordPath: string, instance: string): string {
  const hash = createHash("sha256").update(recordPath.toLowerCase()).digest("hex").slice(0, 12);
  return `\\\\.\\pipe\\collie-supervise-${storedInstanceValue(instance) ?? "default"}-${hash}`;
}

/** How many times a record write is tried when Windows holds the file open (`EBUSY`, `EPERM`). */
export const RECORD_WRITE_TRIES = 5;

/**
 * Write the record ATOMICALLY: the whole line to a temporary file beside it, then a rename over the
 * record. A reader (`collie stop`, `restart`, `status`) therefore sees the old line or the new one,
 * never half of one. On Windows the rename fails while another process holds the record open without
 * delete sharing (PowerShell's `Get-Content` does), so a busy answer is retried with a short pause. A
 * record that still cannot be written is noted and skipped: the bridge keeps running, and the
 * readers fall back on the process table.
 */
async function writeRecord(deps: SuperviseDeps, path: string, logPath: string, text: string): Promise<void> {
  const temp = `${path}.${deps.pid}.tmp`;
  deps.files.write(temp, text);
  for (let attempt = 1; ; attempt++) {
    try {
      deps.files.rename(temp, path);
      return;
    } catch (e) {
      // SAFETY: the assertion asserts nothing. `catch` binds `unknown`; a Node errno error carries a
      // string `code`, and any other value reads `undefined` here, which is the "not busy" answer.
      const code = (e as { code?: string }).code;
      const busy = code === "EBUSY" || code === "EPERM" || code === "EACCES";
      if (!busy || attempt >= RECORD_WRITE_TRIES) {
        deps.files.remove(temp);
        deps.note(logPath, `could not write ${path} (${code ?? "error"}); the record is stale until the next launch`);
        return;
      }
      await deps.sleep(50 * attempt);
    }
  }
}

/**
 * The folder a launch runs from. On a binary install the task names `<install-root>\current`, a
 * junction, and this is the version folder it names AT THIS MOMENT. The bridge then runs from that
 * folder, with that folder as its root, exactly as the systemd unit and the plist run it, so
 * `collie update` and the identity checks see the layout they expect. The answer is never kept:
 * the launch after an update's `restart` reads the junction again and starts the new version. Any
 * other root, a checkout above all, is used as it is.
 */
export function launchRoot(root: string, link: LinkReader, host: Host): string {
  const probe = link.probe(root);
  return probe.kind === "symlink" ? host.path.resolve(host.path.dirname(root), probe.target) : root;
}

/**
 * `current` can be missing at launcher start: an update or a rollback was stopped between removing
 * the old junction and renaming the new one into place (`flipJunction` in `cli/update.ts`). When
 * `.current.new` is there, that flip is finished now, because it names the version the update had
 * already checked. When it is not, nothing on disk says which version `current` named, so nothing is
 * guessed: one loud line names the versions on disk and the command that repairs it, and the launch
 * that follows fails and is retried with backoff until an operator acts. `null` when there is
 * nothing to say. Only a root named `current` is touched, which a checkout never is.
 */
export function healCurrent(root: string, deps: Pick<SuperviseDeps, "files" | "link" | "host">): string | null {
  const p = deps.host.path;
  if (p.basename(root).toLowerCase() !== "current" || deps.link.probe(root).kind !== "absent") return null;
  const installRoot = p.dirname(root);
  const staged = p.join(installRoot, ".current.new");
  const probe = deps.link.probe(staged);
  if (probe.kind === "symlink") {
    try {
      deps.files.rename(staged, root);
      return `${root} was missing; finished the interrupted flip: ${staged} is now ${root} (${probe.target})`;
    } catch (err) {
      return `WARNING: ${root} is missing, and renaming ${staged} into its place failed (${String(err)}). Repair it by hand: cmd /c mklink /J "${root}" "${probe.target}"`;
    }
  }
  const versionsDir = p.join(installRoot, "versions");
  const versions = deps.files.list(versionsDir);
  if (versions.length === 0) return null;
  return (
    `WARNING: ${root} is missing and nothing on disk says which version it named, so the launcher does not guess. ` +
    `Versions on disk: ${versions.join(", ")}. Pick one, then run: cmd /c mklink /J "${root}" "${p.join(versionsDir, "<version>")}"`
  );
}

/**
 * Did `collie restart` stop this bridge? Reads the marker and removes it either way, so one marker
 * answers one exit. Only a marker written in the last {@link RESTART_MARKER_TTL_MS} counts: an older
 * one was left by a restart whose kill did not happen, and must not turn a later crash into a
 * "restart".
 */
export function restartRequested(deps: Pick<SuperviseDeps, "files" | "now">, path: string): boolean {
  const text = deps.files.read(path);
  if (text === null) return false;
  deps.files.remove(path);
  const at = Number(text.trim());
  const age = deps.now() - at;
  return Number.isFinite(at) && age >= 0 && age <= RESTART_MARKER_TTL_MS;
}

/** What `_supervise` was told on its command line. */
export interface SuperviseArgs {
  /** The `--instance` word exactly as the task gave it (the short word, `next`), or null. */
  readonly instance: string | null;
  /** The `KEY=value` words: the bridge's environment, paths only. */
  readonly env: Readonly<Record<string, string>>;
}

/** `[--instance <name>] KEY=value…`, as `superviseArgs` in `cli/unit.ts` writes it. `null` on anything else. */
export function parseSuperviseArgs(args: readonly string[]): SuperviseArgs | null {
  let instance: string | null = null;
  const env: Record<string, string> = {};
  for (let i = 0; i < args.length; i++) {
    const word = args[i]!;
    if (word === "--instance") {
      const name = args[i + 1];
      if (name === undefined) return null;
      instance = name;
      i++;
      continue;
    }
    const pair = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/s.exec(word);
    if (pair === null) return null;
    env[pair[1]!] = pair[2]!;
  }
  return { instance, env };
}

/**
 * The launcher. Runs the bridge, records both pids, and relaunches a bridge that exits non-zero after
 * a pause that backs off ({@link RELAUNCH_DELAY_MIN_MS}); a bridge that exits 0 chose to stop, and the launcher stops with it
 * (systemd's `Restart=on-failure`). `restart` relies on this loop: it kills the bridge ALONE, because
 * the phone's Update button runs `collie update` as a detached child of the bridge, and anything that
 * took the launcher's whole tree down would end that update half way through its own restart (#213).
 *
 * Returns only when the bridge exits 0, or at once with exit 2 when its arguments are unusable.
 */
export async function cmdSupervise(deps: SuperviseDeps, args: readonly string[]): Promise<number> {
  // Off Windows the service manager runs `_exec-bridge` itself; a launcher here would be a second,
  // unwatched supervisor. One line, nothing touched.
  if (deps.host.platform !== "win32") {
    deps.io.err("error: _supervise is the Windows Task Scheduler launcher; here the service manager runs the bridge");
    return EXIT.USAGE;
  }
  const parsed = parseSuperviseArgs(args);
  const root = parsed?.env.COLLIE_PLUGIN_ROOT;
  const configDir = parsed?.env.HERDR_PLUGIN_CONFIG_DIR;
  if (parsed === null || root === undefined || configDir === undefined) {
    deps.io.err("error: _supervise needs COLLIE_PLUGIN_ROOT=<dir> and HERDR_PLUGIN_CONFIG_DIR=<dir>; Task Scheduler runs it, not you");
    return EXIT.USAGE;
  }
  const named = superviseInstance(parsed.instance, configDir, deps);
  if (!named.ok) {
    deps.io.err(`error: _supervise: ${named.message}`);
    return EXIT.USAGE;
  }
  const instance = named.name;
  const record = taskRecordPath(configDir, instance, deps.host);
  const restartMarker = taskRestartPath(configDir, instance, deps.host);
  const logPath = deps.host.path.join(configDir, logFileName(instance));

  // Before the record is touched: a second launcher must not overwrite the first one's pids.
  const guard = await takeGuard(deps, supervisePipeName(record, instance));
  if (guard.kind === "taken") {
    // libuv reports EVERY refused pipe create as EADDRINUSE, a pipe another account made first
    // included. So "taken" is believed only when the record names a live launcher of this install;
    // anything else holding the name must not keep the bridge down for good (the revive trigger
    // would start, and stop, a launcher every five minutes forever).
    const holder = guardHolder(deps, record, root, instance);
    if (holder.kind === "launcher") {
      deps.note(logPath, `another Collie launcher (pid ${holder.pid}) already runs for this instance; this one exits`);
      return EXIT.OK;
    }
    if (holder.kind === "unknown") {
      deps.note(logPath, `the guard pipe is taken and the process list did not answer (${holder.why}); this launcher exits and the next try asks again`);
      return EXIT.OK;
    }
    deps.note(logPath, "another process holds the guard pipe and is not a Collie launcher, running unguarded");
  }
  if (guard.kind === "unguarded") deps.note(logPath, `could not take the one-launcher guard (${guard.why}); running without it`);

  let delay = RELAUNCH_DELAY_MIN_MS;
  // The pause is slept in steps, and the restart marker is read after each one. A `collie restart`
  // that arrives during a long pause then relaunches at once and starts the ladder again. Without
  // this, an update that rolls back from a bridge that crashed on start found the launcher in a pause
  // of up to a minute, longer than the rollback's own health check waits.
  const pause = async (): Promise<void> => {
    let left = delay;
    delay = Math.min(delay * 2, RELAUNCH_DELAY_MAX_MS);
    while (left > 0) {
      const step = Math.min(deps.pauseStepMs ?? left, left);
      await deps.sleep(step);
      left -= step;
      if (restartRequested(deps, restartMarker)) {
        delay = RELAUNCH_DELAY_MIN_MS;
        deps.note(logPath, "`collie restart` asked for a relaunch during the pause; relaunching now");
        return;
      }
    }
  };
  for (;;) {
    await writeRecord(deps, record, logPath, formatTaskRecord(deps.pid, 0));
    const healed = healCurrent(root, deps);
    if (healed !== null) deps.note(logPath, healed);
    const at = launchRoot(root, deps.link, deps.host);
    // A rebuilt checkout leaves its old binary aside while an old process still runs it
    // (`swapBinary`). The bridge that ran it is gone by now, so its aside goes before the next launch.
    sweepAsides(deps.files, collieBinary(at, deps.host), deps.host);
    // The marker in the 1.31.0 form (`--instance next`), the one every build's `stop` matches (ADR 0194).
    const marker = storedInstanceValue(instance);
    const command = [collieBinary(at, deps.host), "_exec-bridge", ...(marker === null ? [] : ["--instance", marker])];
    const env = { ...deps.env, ...parsed.env, COLLIE_PLUGIN_ROOT: at };
    // The exact program, every time: on a binary install the path names a version folder, and this
    // line is how an operator sees which version the launcher really runs after an update.
    deps.note(logPath, `launching ${command.join(" ")} in ${at}`);
    const started = deps.now();
    const bridge = deps.launch(command, { cwd: at, env, logPath });
    if (bridge === null) {
      deps.note(logPath, `could not start ${command[0]}; trying again in ${delay / 1000}s`);
      await pause();
      continue;
    }
    await writeRecord(deps, record, logPath, formatTaskRecord(deps.pid, bridge.pid));
    const code = await watchBridge(deps, bridge, env, logPath);
    if (code === 0) {
      // Nothing left to own: a record naming two dead pids would only be re-examined by every verb.
      deps.files.remove(record);
      return EXIT.OK;
    }
    await writeRecord(deps, record, logPath, formatTaskRecord(deps.pid, 0));
    // A kill on Windows reads as exit 1, the same as a crash. The marker tells them apart: a bridge
    // `collie restart` stopped is relaunched at once and starts the ladder again, so the backoff can
    // never eat the health check an update runs right after its restart.
    if (restartRequested(deps, restartMarker)) {
      delay = RELAUNCH_DELAY_MIN_MS;
      deps.note(logPath, `the bridge (pid ${bridge.pid}) was stopped by \`collie restart\`; relaunching now`);
      continue;
    }
    if (deps.now() - started >= HEALTHY_RUN_MS) delay = RELAUNCH_DELAY_MIN_MS;
    deps.note(logPath, `the bridge (pid ${bridge.pid}) exited ${code}; relaunching in ${delay / 1000}s`);
    await pause();
  }
}

/**
 * Wait for the bridge to exit, checking meanwhile that it still answers (see {@link LIVENESS_GRACE_MS}).
 * A bridge that misses {@link LIVENESS_MISSES} checks in a row is killed, and its exit is returned like
 * any other, so the loop's relaunch and backoff apply unchanged. With no `liveness` seam, no `kill`, or
 * a bridge that cannot be asked, this is only the wait. The check is built once per launch, so every
 * bridge starts with its own grace and its own count.
 *
 * The checks sleep in the pause's steps and stop at the first step after the exit, so a bridge that
 * exits 0 does not keep the launcher alive for the rest of a sleep.
 */
async function watchBridge(
  deps: SuperviseDeps,
  bridge: LaunchedBridge,
  env: Readonly<Record<string, string>>,
  logPath: string,
): Promise<number> {
  const kill = bridge.kill;
  if (deps.liveness === undefined || kill === undefined) return bridge.exited;
  let done = false;
  const exited = bridge.exited.then((code) => {
    done = true;
    return code;
  });
  // Sleep `ms`, in steps, returning early once the bridge has exited. True: still running.
  const wait = async (ms: number): Promise<boolean> => {
    for (let left = ms; left > 0; ) {
      if (done) return false;
      const step = Math.min(deps.pauseStepMs ?? left, left);
      await deps.sleep(step);
      left -= step;
    }
    return !done;
  };
  // Resolved NOW, the moment the bridge reads the same configuration, so an edit made during the grace
  // cannot point the checks at a door the running bridge never bound.
  let probe: LivenessProbe | null;
  try {
    probe = deps.liveness(env);
  } catch (err) {
    // A configuration that cannot be read must not stop the loop that keeps the bridge up.
    deps.note(logPath, `no health checks for this bridge: ${String(err)}`);
    return exited;
  }
  if (probe === null) return exited;
  const check = probe;
  const watch = async (): Promise<void> => {
    if (!(await wait(LIVENESS_GRACE_MS))) return;
    let misses = 0;
    for (;;) {
      // A probe that throws is a check that got no answer.
      const answered = await check().catch(() => false);
      if (done) return;
      misses = answered ? 0 : misses + 1;
      if (misses >= LIVENESS_MISSES) {
        // The checks go on after a kill: a bridge the kill did not end is still silent at the next
        // one and is ended again, rather than leaving the launcher waiting on an exit that never comes.
        deps.note(
          logPath,
          `the bridge (pid ${bridge.pid}) did not answer its health check ${misses} times in a row; ending it so it relaunches`,
        );
        kill();
      }
      if (!(await wait(LIVENESS_INTERVAL_MS))) return;
    }
  };
  void watch();
  return exited;
}

/**
 * The task's `--instance` word → the full name its files are named after. The task writes the short
 * word (`next`), as 1.31.0 did; its config folder decides first (`herdr.collie-next` is
 * `collie-next`), and otherwise the word is read as stored config under that folder. No word is
 * `collie`.
 */
function superviseInstance(
  word: string | null,
  configDir: string,
  deps: Pick<SuperviseDeps, "files" | "env">,
): ReturnType<typeof readInstanceValue> {
  const fromFolder = folderInstanceName(configDir);
  if (fromFolder !== null) return { ok: true, name: fromFolder, legacy: false };
  const exists = (path: string): boolean => deps.files.read(path) !== null;
  return readInstanceValue(word ?? "", "stored", instanceEvidence(resolveHome(deps.env), exists, configDir));
}

/** Who holds a taken guard: the live launcher the record names, nobody we can name, or no answer. */
type GuardHolder = { readonly kind: "launcher"; readonly pid: number } | { readonly kind: "stranger" } | { readonly kind: "unknown"; readonly why: string };

/**
 * The record's launcher, when it is alive and its command line is a launcher of THIS install (the
 * same check `stop` makes before it kills one). A record that is missing, names a dead pid or
 * another program, or a launcher of another install: a stranger.
 */
function guardHolder(deps: SuperviseDeps, recordPath: string, root: string, instance: string): GuardHolder {
  const text = deps.files.read(recordPath);
  const record = text === null ? null : parseTaskRecord(text);
  if (record === null || record.launcher <= 1 || record.launcher === deps.pid) return { kind: "stranger" };
  const found = deps.lookup(record.launcher);
  if (found.kind === "unknown") return { kind: "unknown", why: found.why };
  if (found.kind === "gone") return { kind: "stranger" };
  return isTaskLauncher(found.command, record.format, root, instance, deps.host) ? { kind: "launcher", pid: record.launcher } : { kind: "stranger" };
}

/** Ask for the guard up to {@link GUARD_TRIES} times: a launcher killed a moment ago may still hold it. */
async function takeGuard(deps: SuperviseDeps, pipe: string): Promise<GuardAnswer> {
  for (let attempt = 1; ; attempt++) {
    const answer = await deps.holdGuard(pipe);
    if (answer.kind !== "taken" || attempt >= GUARD_TRIES) return answer;
    await deps.sleep(GUARD_RETRY_MS);
  }
}

/** The real guard: a named pipe server, unreferenced, so it never keeps a finished launcher alive. */
export function holdGuardPipe(pipe: string): Promise<GuardAnswer> {
  return new Promise((resolve) => {
    const server = createServer((socket) => socket.destroy());
    server.once("error", (err) => {
      // SAFETY: the assertion asserts nothing. A listen error is a Node errno error with a string
      // `code`; any other value reads `undefined`, which is the "could not be made" answer.
      const code = (err as { code?: string }).code;
      // Only `EADDRINUSE` is "another launcher". Anything else must not keep the bridge down.
      resolve(code === "EADDRINUSE" ? { kind: "taken" } : { kind: "unguarded", why: `${code ?? "error"}: ${err.message}` });
    });
    server.listen(pipe, () => {
      // The runtime keeps a listening handle open until the process ends, unreferenced or not.
      server.unref();
      resolve({ kind: "held" });
    });
  });
}

/**
 * Where the launcher asks, or `null` when it cannot. The address is the one the update's health gate
 * asks ({@link probeTarget}): the bridge's own front door on the address it bound, or a peer's standby
 * door. The one rule of its own: a peer with no standby door serves only mutual TLS, where the gate
 * WANTS the honest connection error, but a plain-HTTP check would fail against a bridge that is fine
 * and end it every few minutes. Such a bridge gets no checks.
 */
export function livenessUrl(c: ProbeConfig): string | null {
  if (c.pinsALead && c.standbyPort === null) return null;
  return probeTarget(c).url;
}

/**
 * The real check: the bridge's configuration resolved from the environment it was launched with, the
 * way the bridge resolves it, and one GET with a `timeoutMs` budget. Any response is an answer; the
 * body is not read.
 */
export function realLiveness(
  env: Readonly<Record<string, string>>,
  files: Pick<Files, "read">,
  timeoutMs = LIVENESS_TIMEOUT_MS,
): LivenessProbe | null {
  const ctx = loadContext(() => {}, { ambient: { ...env }, fileInstance: "warn" });
  const url = livenessUrl(probeConfigOf(ctx.env, files, ctx.stateDir, ctx.port));
  if (url === null) return null;
  return () => answersAtAll(url, timeoutMs);
}

/**
 * One GET to `url`: true at the first response of any status, false on an error or once `timeoutMs`
 * has passed.
 *
 * `node:http`, not `fetch`. Bun's `fetch` sends even a loopback request through `HTTP_PROXY`, so on a
 * machine with a proxy in its environment every check of a healthy bridge went to the proxy: a dead
 * proxy read as a silent bridge and ended it every few minutes, and a live one answered for a bridge
 * that had stopped. `node:http` reads no proxy variable. No agent, so no kept-alive socket outlives
 * the check.
 */
export async function answersAtAll(url: string, timeoutMs: number): Promise<boolean> {
  let request: ClientRequest;
  try {
    request = httpGet(url, { agent: false });
  } catch {
    // An address `node:http` cannot parse is a check that got no answer.
    return false;
  }
  // Whatever the request or its answer raises once the check is decided is of no interest, and an
  // `error` with no listener would end the launcher.
  request.on("error", () => {});
  request.once("response", (response) => {
    response.on("error", () => {});
    response.resume();
  });
  const timer = setTimeout(() => request.destroy(new Error(`no answer within ${timeoutMs} ms`)), timeoutMs);
  try {
    // `once` rejects on the request's `error`, which a refused connection and the timer both raise.
    await once(request, "response");
    return true;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
    request.destroy();
  }
}

/** The launcher's real seams: Node's spawn, the real filesystem, the real clock. */
export function realSuperviseDeps(io: Io, files: Pick<Files, "write" | "remove" | "rename" | "list" | "read">): SuperviseDeps {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined) env[k] = v;
  return {
    io,
    files,
    host: HOST,
    link: realLinkFs,
    pid: process.pid,
    env,
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    pauseStepMs: PAUSE_STEP_MS,
    now: () => Date.now(),
    holdGuard: holdGuardPipe,
    lookup: (pid) => realExec(env, homedir()).processLookup(pid, PROCESS_QUERY_TIMEOUT_MS),
    liveness: (bridgeEnv) => realLiveness(bridgeEnv, files),
    launch(command, opts) {
      const [program, ...rest] = command;
      if (program === undefined) return null;
      mkdirSync(HOST.path.dirname(opts.logPath), { recursive: true });
      // Append, never truncate: the log of the run before a crash is the one an operator needs.
      const fd = openSync(opts.logPath, "a");
      try {
        // Not detached: the bridge shares the launcher's headless console, so it opens no window.
        const child = spawn(program, rest, { cwd: opts.cwd, env: opts.env, stdio: ["ignore", fd, fd], windowsHide: true });
        const exited = new Promise<number>((resolve) => {
          child.once("error", () => resolve(1));
          // A bridge ended by a signal (`TerminateProcess` on Windows) has no code: it failed.
          child.once("exit", (code) => resolve(code ?? 1));
        });
        return child.pid === undefined ? null : { pid: child.pid, exited, kill: () => void child.kill() };
      } catch {
        return null;
      } finally {
        closeSync(fd);
      }
    },
    note(logPath, line) {
      try {
        mkdirSync(HOST.path.dirname(logPath), { recursive: true });
        const fd = openSync(logPath, "a");
        try {
          writeSync(fd, `[collie supervisor ${new Date().toISOString()}] ${line}\n`);
        } finally {
          closeSync(fd);
        }
      } catch {
        // A log line that cannot be written must not stop the loop that keeps the bridge up.
      }
    },
  };
}
