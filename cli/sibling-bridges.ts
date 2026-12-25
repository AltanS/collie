import { binaryName, type Host } from "../bridge/host.ts";
import { compareSemver } from "../bridge/update.ts";
import { versionCore } from "../bridge/version.ts";
import { type CliContext, type CommandAudience, commandSeamsOf, type InstanceFolder, instanceFolders, restartCommandOf } from "./context.ts";
import { type ForeignUnit, foreignUnit, supervisionTier } from "./lifecycle.ts";
import { isCollieBinaryPath, type LinkReader } from "./link.ts";
import type { SnapshotRead } from "./history.ts";
import { type CrewRuntimeMarker, crewRuntimePath, parseMarker } from "../bridge/crew/staleness.ts";
import { linuxStartMs } from "../bridge/journal/process-start.ts";
import { bridgeRunsBehind } from "./bridge-behind.ts";
import { runningVersionOf } from "./snapshot-read.ts";
import type { Exec, Files } from "./sys.ts";
import { parseTaskXml, windowsPathKey } from "./task-scheduler.ts";
import { agentFileInUse, collieBinary, taskFilePath, unitFilePath, unitName } from "./unit.ts";

// THE OTHER INSTANCES OF ONE INSTALL. Two instances can run out of one checkout (`collie` and
// `collie-next`): they share `bin/collie` and `web/dist`, and an update started on one swaps those
// files and restarts only its own service. No instance restarts another one's unit, because that
// restart interrupts work its owner did not ask about, and a failed health check there has no roll back
// of its own. So the update NAMES them instead: one line each, with the command that restarts it.

/** One other instance of this install, as its running bridge answered. */
export interface SiblingBridge {
  /** The name a person knows it by, its full name (ADR 0194): `collie`, `collie-next`. */
  readonly name: string;
  /** The version its bridge says it runs (its `/api/health` `version`), or null when it did not answer. */
  readonly running: string | null;
  /** That version runs behind the files (`bridgeRunsBehind`); false when it did not answer. */
  readonly restartNeeded: boolean;
  /** The shell command that restarts it ({@link restartCommandOf}). */
  readonly restart: string;
}

/**
 * One line per sibling that still runs an older bridge than `version`. Its own snapshot decides: its
 * restart verdict, or the version it says it runs when that is older (the verdict is recomputed at
 * most every 5 seconds, and this line is printed seconds after the files changed). A sibling that
 * gave no verdict is skipped without a word: it may be stopped on purpose, and this is text, not a
 * check. A sibling on a NEWER version than `version` gets no line either.
 */
export function staleSiblingLines(siblings: readonly SiblingBridge[], version: string): string[] {
  const target = versionCore(version);
  return siblings.flatMap((s) => {
    if (s.running === null) return [];
    const order = compareSemver(versionCore(s.running), target);
    if (order > 0 || (order === 0 && !s.restartNeeded)) return [];
    const runs = order === 0 ? `a build of ${target} from before this update` : versionCore(s.running);
    return [`note: the instance ${s.name} of this install still runs ${runs}. Restart it onto ${target}: ${s.restart}`];
  });
}

/** One sibling as a plain run for it resolves it ({@link SiblingDeps.load}). */
export type SiblingContext = Pick<CliContext, "instance" | "configDir" | "home" | "root" | "env" | "port" | "stateDir">;

/** What {@link findSiblingBridges} reads: the context, the file and process seams, a load and a read. */
export interface SiblingDeps {
  readonly ctx: Pick<CliContext, "home" | "configDir" | "env">;
  readonly files: Files;
  readonly exec: Exec;
  readonly host: Host;
  /**
   * The context a plain run for the instance of `folder` resolves: `loadContext` over
   * `instanceAmbient` with the folder's lane (`COLLIE_INSTANCE=<lane>`, or none for the folder a plain
   * run finds), so its folder, state folder, host and port are the real ones, config files included.
   * Not the `--instance` road, which is for a person's typing. `null` when it does not load; that
   * sibling is skipped without a word.
   */
  readonly load: (folder: InstanceFolder) => SiblingContext | null;
  /**
   * One read of a sibling's own `/api/health`, by the function and rules the CLI reads its own bridge
   * with. Every bridge of every roll back target serves it, with its running `version`, at no level.
   */
  readonly health: (sibling: SiblingContext) => Promise<SnapshotRead>;
}

/** The instance a service definition is read for: its name, and the folder its Task Scheduler file sits in. */
export type ServiceOwner = Pick<CliContext, "instance" | "configDir">;

/**
 * Whether the service definition of `who` runs the install at `installRoot`. `true` or `false` only
 * when there IS a definition on disk to read; `null` when there is none (no unit, agent or task file
 * written yet, a bridge started by hand) or the host keeps none (the unsupervised tier): nothing on
 * disk can prove which install the service runs, and the caller restarts nothing.
 *
 * EXACT, NOT A PREFIX. The definition's binary ({@link serviceBinary}: systemd's `ExecStart=`, the
 * launchd agent's first `ProgramArguments` string, the Task Scheduler file's `<Exec><Command>`, the
 * task file Collie registers from beside `.env`) must be one of the places this install's layout puts
 * its binary ({@link isInstallBinary}). A checkout nested inside this one (`<root>/worktrees/x`) or a
 * sibling root that shares a prefix (`<root>-old`) is another install: a line, no restart.
 */
export function serviceRunsInstall(deps: Pick<SiblingDeps, "ctx" | "files" | "exec" | "host">, who: ServiceOwner, installRoot: string): boolean | null {
  const file = definitionFile(deps, who);
  if (file === null || deps.files.read(file) === null) return null;
  const binary = serviceBinary(deps, who);
  return binary !== null && isInstallBinary(binary, installRoot, deps.host);
}

/** The service definition file of `who` on this host's tier, or null where the tier keeps none. */
function definitionFile(deps: Pick<SiblingDeps, "ctx" | "files" | "exec" | "host">, who: ServiceOwner): string | null {
  const tier = supervisionTier(deps.exec, deps.host, deps.ctx.env);
  if (tier === "systemd") return unitFilePath(deps.ctx.home, who.instance);
  // Either label's agent (ADR 0196): the one on disk is the one that runs this instance.
  if (tier === "launchd") return agentFileInUse(deps.ctx.home, who.instance, (path) => deps.files.exists(path));
  if (tier === "taskscheduler") return taskFilePath(who.configDir, who.instance, deps.host);
  return null;
}

/**
 * Is `binary` this install's own binary, where its layout puts it: `<root>/bin/collie` (a checkout,
 * `collieBinary(root)`), `<root>/current/bin/collie`, or `<root>/versions/<v>/bin/collie` (a staged or
 * binary install)? On Windows the name is `collie.exe` and the comparison ignores case and slash kind.
 */
export function isInstallBinary(binary: string, installRoot: string, host: Host): boolean {
  const win = host.platform === "win32";
  const key = (p: string): string => (win ? windowsPathKey(p) : p).replace(/\/+$/, "");
  const root = key(installRoot);
  const name = win ? binaryName(host).toLowerCase() : binaryName(host);
  const found = key(binary);
  if (found === `${root}/bin/${name}` || found === `${root}/current/bin/${name}`) return true;
  const prefix = `${root}/versions/`;
  if (!found.startsWith(prefix)) return false;
  const rest = found.slice(prefix.length);
  const tail = `/bin/${name}`;
  const version = rest.endsWith(tail) ? rest.slice(0, -tail.length) : "";
  return version !== "" && !version.includes("/");
}

/**
 * How long after a process's start its bridge may write the marker's `bootedAt` and still count as
 * that process. `/proc/stat`'s `btime` is whole seconds, so a start read off it can be up to a second
 * late; the bridge itself writes `bootedAt` after it started, never before.
 */
export const MARKER_START_SLACK_MS = 1_000;

/**
 * Whether the runtime marker still names its bridge: the process at its `pid` runs this install's own
 * binary (`argv[0]` of `/proc/<pid>/cmdline`, the exact test {@link isInstallBinary} makes, as a unit's
 * `ExecStart=` names it) AND it started no later than the marker's `bootedAt`. A marker is never
 * removed, so a stopped bridge leaves one behind, and another process may take its pid later (round 7,
 * point 1).
 *
 * ONLY `/proc/<pid>/cmdline`, `/proc/<pid>/stat` and `/proc/stat` (the boot time the start ticks count
 * from). An update a bridge started runs in the unit's `PrivateTmp` user namespace, where `exe`, `cwd`
 * and `environ` of another process cannot be read; these three can.
 *
 * Off Linux (macOS, Windows) there is no `/proc`, and a read that fails anywhere answers `false`: "no
 * verdict from the marker", never "behind". There the version comes only from plain `/api/health`.
 */
export function markerTrust(
  deps: { readonly files: Pick<Files, "read">; readonly host: Host },
  installRoot: string,
): (marker: CrewRuntimeMarker) => boolean {
  return (marker) => {
    if (deps.host.platform !== "linux" || !Number.isInteger(marker.pid) || marker.pid <= 0) return false;
    const argv0 = (deps.files.read(`/proc/${String(marker.pid)}/cmdline`) ?? "").split("\u0000")[0] ?? "";
    if (argv0 === "" || !isInstallBinary(argv0, installRoot, deps.host)) return false;
    const stat = deps.files.read(`/proc/${String(marker.pid)}/stat`);
    const procStat = deps.files.read("/proc/stat");
    if (stat === null || procStat === null) return false;
    const started = linuxStartMs(stat, procStat);
    return started !== null && started <= marker.bootedAt + MARKER_START_SLACK_MS;
  };
}

/**
 * The service manager's words for a unit somebody runs (`systemctl is-active`). `activating` is a unit
 * systemd is starting, also between automatic restarts: nobody stopped it.
 */
const RUNNING_WORDS = new Set(["active", "reloading", "activating"]);

/** How long `systemctl is-active` may take before its word is left out. */
const SERVICE_STATE_TIMEOUT_MS = 5_000;

/**
 * `systemctl --user is-active <unit>`'s word for `instance`'s unit (`active`, `activating`, `failed`,
 * `inactive`), or null where there is no such word: another supervisor, no answer.
 */
export function unitStateWord(deps: Pick<SiblingDeps, "ctx" | "exec" | "host">, instance: string): string | null {
  if (supervisionTier(deps.exec, deps.host, deps.ctx.env) !== "systemd") return null;
  try {
    const r = deps.exec.capture("systemctl", ["--user", "is-active", unitName(instance)], SERVICE_STATE_TIMEOUT_MS);
    const word = r.stdout.trim().split("\n")[0]?.trim() ?? "";
    return r.found && /^[a-z-]+$/.test(word) ? word : null;
  } catch {
    return null;
  }
}

/**
 * Whether `instance`'s service is stopped, so that nothing may restart it and no line may name it
 * (round 7, point 1b): an update never starts a service nobody is running. On systemd a word other
 * than {@link RUNNING_WORDS} (`inactive`, `failed`, `deactivating`) is stopped. No word at all (no
 * answer in time) is not proof of either, and then the marker's own check ({@link markerTrust}) is the
 * guard. Launchd and the Task Scheduler give no such cheap word: there a version can only come from
 * plain `/api/health` (the marker is a Linux read), which only a running bridge answers, so `false`.
 */
export function serviceStopped(deps: Pick<SiblingDeps, "ctx" | "exec" | "host">, instance: string): boolean {
  const word = unitStateWord(deps, instance);
  return word !== null && !RUNNING_WORDS.has(word);
}

/** The binary the service definition of `who` starts, or null when there is none to read ({@link serviceRunsInstall}). */
export function serviceBinary(deps: Pick<SiblingDeps, "ctx" | "files" | "exec" | "host">, who: ServiceOwner): string | null {
  const tier = supervisionTier(deps.exec, deps.host, deps.ctx.env);
  if (tier === "systemd") {
    const unit = deps.files.read(unitFilePath(deps.ctx.home, who.instance)) ?? "";
    // Collie writes an absolute path. A unit written by a person or by Home Manager often says `%h`,
    // systemd's word for the home folder of the user the manager runs for.
    return /^ExecStart=(\S+)/m.exec(unit)?.[1]?.replace(/^%h(?=\/)/, () => deps.ctx.home) ?? null;
  }
  if (tier === "launchd") {
    const plist = definitionFile(deps, who);
    const agent = (plist === null ? null : deps.files.read(plist)) ?? "";
    const raw = /<key>ProgramArguments<\/key>\s*<array>\s*<string>([^<]+)<\/string>/.exec(agent)?.[1];
    return raw === undefined ? null : xmlUnescape(raw);
  }
  if (tier === "taskscheduler") {
    const xml = deps.files.read(taskFilePath(who.configDir, who.instance, deps.host));
    return xml === null ? null : (parseTaskXml(xml, deps.host)?.program ?? null);
  }
  return null;
}

/** A unit of another manager under which the binary an update puts in place would not come up. */
export interface UnitElsewhere extends ForeignUnit {
  /** The binary it starts when that is another one, else null: then only `root` is in the way. */
  readonly binary: string | null;
  /** The `COLLIE_PLUGIN_ROOT` it sets when that is another install or a fixed version, else null. */
  readonly root: string | null;
  /**
   * The `WorkingDirectory` it sets when that is one of this install's version folders, else null. The
   * unit starts there today, and not any more once a later update has pruned that version.
   */
  readonly folder: string | null;
}

/** What is in the way, after "Collie does not manage it, and it ": for the update's lines and the preflight. */
export function unitElsewhereWords(unit: Pick<UnitElsewhere, "binary" | "root" | "folder">): string {
  return [
    ...(unit.binary === null ? [] : [`starts ${unit.binary}`]),
    ...(unit.root === null ? [] : [`sets COLLIE_PLUGIN_ROOT to ${unit.root}`]),
    ...(unit.folder === null ? [] : [`sets WorkingDirectory to ${unit.folder}`]),
  ].join(" and ");
}

/**
 * What systemd runs for a unit another manager owns, asked of systemd: a drop-in file, quotes, a prefix
 * and `%h` are all resolved there. The file is read when systemd does not know the unit, or holds the
 * text from before an edit (`NeedDaemonReload`): a restart from here reloads first and runs the new one.
 *
 * `binary` is the `collie` binary `ExecStart` names. When it names something else, a wrapper (`env`,
 * `sh -c`, a script), it is the one the unit's running process names in `argv[0]`, which shows what a
 * wrapper that ends in `exec` reaches. The process is never asked over an `ExecStart` that names a
 * `collie`: it may have been started from the text before an edit. Null when neither names one.
 */
function declaredStart(
  deps: Pick<SiblingDeps, "files" | "exec" | "host"> & { readonly ctx: SiblingDeps["ctx"] & Pick<CliContext, "instance"> },
  foreign: ForeignUnit,
): Pick<UnitElsewhere, "binary" | "root" | "folder"> {
  const r = deps.exec.capture("systemctl", ["--user", "show", foreign.unit, "-p", "ExecStart", "-p", "Environment", "-p", "WorkingDirectory", "-p", "MainPID", "-p", "NeedDaemonReload"], SERVICE_STATE_TIMEOUT_MS);
  const shown = r.found && r.code === 0 && !/^NeedDaemonReload=yes$/m.test(r.stdout) ? r.stdout : "";
  const named = /^ExecStart=\{ path=(.*?) ; argv\[\]=/m.exec(shown)?.[1] ?? serviceBinary(deps, deps.ctx);
  const pid = /^MainPID=([1-9]\d*)$/m.exec(shown)?.[1];
  const runs = pid === undefined ? "" : ((deps.files.read(`/proc/${pid}/cmdline`) ?? "").split("\u0000")[0] ?? "");
  const isCollie = (file: string | null): file is string => file !== null && deps.host.path.isAbsolute(file) && isCollieBinaryPath(file, deps.host);
  const environment = /^Environment=(.*)$/m.exec(shown)?.[1] ?? "";
  const root = /(?:^| )(?:"COLLIE_PLUGIN_ROOT=([^"]*)"|COLLIE_PLUGIN_ROOT=(\S*))/.exec(environment);
  return {
    binary: [named, runs].find(isCollie) ?? null,
    // Set and empty is not set: the bridge reads it that way too (`resolvePluginRoot`).
    root: root?.[1] || root?.[2] || null,
    // A leading `!` is systemd's sign for "may be missing" (`-` in the file), and then it stops no start.
    folder: /^WorkingDirectory=(\/.*)$/m.exec(shown)?.[1] ?? null,
  };
}

/**
 * This instance's unit when another manager owns it ({@link foreignUnit}) AND a restart of it would not
 * bring up `published`, the binary this install's update puts in place: it starts another binary, or it
 * sets `COLLIE_PLUGIN_ROOT` to another folder, which is where a bridge reads its version and its web
 * files from, or it runs in a version folder that a later update removes. Collie's own unit is written
 * again on every restart, so the question never comes up there. `null` too when the unit names no
 * `collie` binary ({@link declaredStart}): the restart and its health wait answer.
 *
 * The unit may reach `published` by another spelling: through the name `collie link` publishes (one link
 * is followed), or through a linked folder above the install. `current` itself is never followed, so a
 * unit pinned to `versions/<v>` is elsewhere also while `current` still names that version.
 */
export function unitElsewhere(
  deps: Pick<SiblingDeps, "files" | "exec" | "host"> & { readonly ctx: SiblingDeps["ctx"] & Pick<CliContext, "instance">; readonly link: LinkReader },
  published: string,
): UnitElsewhere | null {
  const foreign = foreignUnit(deps);
  if (foreign === null) return null;
  const { path } = deps.host;
  const { binary, root, folder } = declaredStart(deps, foreign);
  const followed = (file: string): string => {
    const name = deps.link.probe(file);
    return name.kind === "symlink" ? path.resolve(path.dirname(file), name.target) : file;
  };
  const real = (dir: string): string => deps.files.realpath(dir) ?? dir;
  const place = (file: string): string => {
    const install = path.dirname(path.dirname(file));
    const at = path.basename(install) === "current" ? path.join(real(path.dirname(install)), "current") : real(install);
    return path.join(at, path.basename(path.dirname(file)), path.basename(file));
  };
  const target = place(published);
  const starts = binary === null || place(followed(binary)) === target;
  const rooted = root === null || place(collieBinary(root, deps.host)) === target;
  // `<install>/versions/<v>`, where `published` is `<install>/current/bin/collie`.
  const current = path.dirname(path.dirname(published));
  const lasts = folder === null || path.basename(current) !== "current" || real(path.dirname(folder)) !== real(path.join(path.dirname(current), "versions"));
  if (starts && rooted && lasts) return null;
  return { ...foreign, binary: starts ? null : binary, root: rooted ? null : root, folder: lasts ? null : folder };
}

/**
 * The other instances of the install at `installRoot`, each with what its bridge answered.
 *
 * The existing listing ({@link instanceFolders}) names them, each is resolved as a plain run for it
 * resolves it, and each one's own snapshot says what it runs (the same restart verdict its app's banner
 * reads). An instance counts as one of THIS install only when its service definition names
 * `installRoot` ({@link serviceRunsInstall}): two checkouts on one machine share the config root, and a
 * line about another checkout's instance would send a restart that changes nothing. Where the
 * supervisor keeps no definition on disk, nothing is named. Nothing here restarts, writes a state file
 * or asks a person anything.
 */
export async function findSiblingBridges(
  deps: SiblingDeps,
  installRoot: string,
  a: { readonly audience?: CommandAudience; readonly installed: string },
): Promise<SiblingBridge[]> {
  const found: SiblingBridge[] = [];
  const folders = instanceFolders(deps.ctx.home, {
    fileExists: (path) => deps.files.exists(path),
    listDir: (path) => deps.files.list(path),
    readFile: (path) => deps.files.read(path),
  });
  for (const folder of folders) {
    const sibling = deps.load(folder);
    if (sibling === null || sibling.configDir === deps.ctx.configDir) continue;
    if (serviceRunsInstall(deps, sibling, installRoot) !== true) continue;
    // A stopped service gets no line: nobody runs it, and a restart would start it (round 7, 1b).
    if (serviceStopped(deps, sibling.instance)) continue;
    // What it runs: its `/api/health`, else its runtime marker while it still names its bridge (a crew
    // member serves no plain health, R2; `markerTrust`). The one verdict decides (`bridgeRunsBehind`).
    const running = runningVersionOf({
      health: await deps.health(sibling),
      marker: parseMarker(deps.files.read(crewRuntimePath(sibling.stateDir))),
      trusted: markerTrust(deps, installRoot),
    });
    found.push({
      name: sibling.instance,
      running,
      restartNeeded: bridgeRunsBehind({ running, files: a.installed }),
      // Spelled for whoever reads this run's lines: a run's record names the full path (`audience`).
      restart: restartCommandOf(sibling, deps.host, commandSeamsOf(deps), a.audience ?? {}),
    });
  }
  return found;
}

/** The three entities `xmlEscape` (`cli/unit.ts`) writes into a plist, read back (`&amp;` last). */
const xmlUnescape = (text: string): string => text.replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&");
