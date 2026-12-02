import { binaryName, type Host } from "../bridge/host.ts";
import { compareSemver } from "../bridge/update.ts";
import { versionCore } from "../bridge/version.ts";
import { type CliContext, type CommandAudience, commandSeamsOf, type InstanceFolder, instanceFolders, restartCommandOf } from "./context.ts";
import { supervisionTier } from "./lifecycle.ts";
import type { SnapshotRead } from "./history.ts";
import { crewRuntimePath, parseMarker } from "../bridge/crew/staleness.ts";
import { bridgeRunsBehind } from "./bridge-behind.ts";
import { runningVersionOf } from "./snapshot-read.ts";
import type { Exec, Files } from "./sys.ts";
import { parseTaskXml, windowsPathKey } from "./task-scheduler.ts";
import { agentFilePath, taskFilePath, unitFilePath } from "./unit.ts";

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
function definitionFile(deps: Pick<SiblingDeps, "ctx" | "exec" | "host">, who: ServiceOwner): string | null {
  const tier = supervisionTier(deps.exec, deps.host, deps.ctx.env);
  if (tier === "systemd") return unitFilePath(deps.ctx.home, who.instance);
  if (tier === "launchd") return agentFilePath(deps.ctx.home, who.instance);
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

/** The binary the service definition of `who` starts, or null when there is none to read ({@link serviceRunsInstall}). */
export function serviceBinary(deps: Pick<SiblingDeps, "ctx" | "files" | "exec" | "host">, who: ServiceOwner): string | null {
  const tier = supervisionTier(deps.exec, deps.host, deps.ctx.env);
  if (tier === "systemd") {
    const unit = deps.files.read(unitFilePath(deps.ctx.home, who.instance)) ?? "";
    return /^ExecStart=(\S+)/m.exec(unit)?.[1] ?? null;
  }
  if (tier === "launchd") {
    const agent = deps.files.read(agentFilePath(deps.ctx.home, who.instance)) ?? "";
    const raw = /<key>ProgramArguments<\/key>\s*<array>\s*<string>([^<]+)<\/string>/.exec(agent)?.[1];
    return raw === undefined ? null : xmlUnescape(raw);
  }
  if (tier === "taskscheduler") {
    const xml = deps.files.read(taskFilePath(who.configDir, who.instance, deps.host));
    return xml === null ? null : (parseTaskXml(xml, deps.host)?.program ?? null);
  }
  return null;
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
    // What it runs: its `/api/health`, else its runtime marker while the pid there lives (a crew
    // member serves no plain health, R2). The one verdict decides (`bridgeRunsBehind`).
    const running = runningVersionOf({
      health: await deps.health(sibling),
      marker: parseMarker(deps.files.read(crewRuntimePath(sibling.stateDir))),
      alive: (pid) => deps.exec.processCommand(pid) !== null,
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
