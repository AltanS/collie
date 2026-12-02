import type { Host } from "../bridge/host.ts";
import { compareSemver } from "../bridge/update.ts";
import { versionCore } from "../bridge/version.ts";
import { type CliContext, commandSeamsOf, DEFAULT_INSTANCE, listInstances, restartCommandOf } from "./context.ts";
import { supervisionTier } from "./lifecycle.ts";
import type { SnapshotRead } from "./history.ts";
import { restartVerdictOf } from "./snapshot-read.ts";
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
  /** The name a person knows it by: `default` for the first instance, else the folder's suffix. */
  readonly name: string;
  /** The version its bridge says it runs (its snapshot's `update.current`), or null with no verdict. */
  readonly running: string | null;
  /** Its bridge's own verdict that it no longer runs the files on disk; false with no verdict. */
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
   * The context a plain run for the instance `name` (`default` for the first one) resolves:
   * `loadContext` over `instanceAmbient`, so its folder, state folder, host and port are the real
   * ones, config files included. `null` when it does not load; that sibling is skipped without a word.
   */
  readonly load: (name: string) => SiblingContext | null;
  /** One read of a sibling's own `/api/snapshot`, by the function and rules the CLI reads its own with. */
  readonly snapshot: (sibling: SiblingContext) => Promise<SnapshotRead>;
}

/** The instance a service definition is read for: its name, and the folder its Task Scheduler file sits in. */
export type ServiceOwner = Pick<CliContext, "instance" | "configDir">;

/**
 * Whether the service definition of `who` runs the install at `installRoot`. `true` or `false` only
 * when there IS a definition on disk to read; `null` when there is none (no unit, agent or task file
 * written yet, a bridge started by hand) or the host keeps none (the unsupervised tier): nothing on
 * disk can prove which install the service runs, and the caller restarts nothing.
 *
 * The definitions, and what in each names the install:
 *  - systemd: the unit file (`ExecStart=` and `WorkingDirectory=` name paths under the root);
 *  - launchd: the agent plist (`ProgramArguments` names the binary under the root);
 *  - Task Scheduler: the task file Collie registers the task from (`taskFilePath`, beside `.env`),
 *    whose `<Exec><Command>` is the launcher binary under the root. Compared without case and with
 *    either slash, as Windows compares paths.
 */
export function serviceRunsInstall(deps: Pick<SiblingDeps, "ctx" | "files" | "exec" | "host">, who: ServiceOwner, installRoot: string): boolean | null {
  const tier = supervisionTier(deps.exec, deps.host, deps.ctx.env);
  if (tier === "taskscheduler") {
    const program = serviceBinary(deps, who);
    if (program === null) return null;
    return windowsPathKey(program).startsWith(`${windowsPathKey(installRoot).replace(/\/+$/, "")}/`);
  }
  if (tier !== "systemd" && tier !== "launchd") return null;
  const definition = deps.files.read(tier === "systemd" ? unitFilePath(deps.ctx.home, who.instance) : agentFilePath(deps.ctx.home, who.instance));
  if (definition === null) return null;
  return definition.includes(`${installRoot.replace(/\/+$/, "")}/`);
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
    return /<key>ProgramArguments<\/key>\s*<array>\s*<string>([^<]+)<\/string>/.exec(agent)?.[1] ?? null;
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
 * The existing listing ({@link listInstances}) names them, each is resolved as a plain run for it
 * resolves it, and each one's own snapshot says what it runs (the same restart verdict its app's banner
 * reads). An instance counts as one of THIS install only when its service definition names
 * `installRoot` ({@link serviceRunsInstall}): two checkouts on one machine share the config root, and a
 * line about another checkout's instance would send a restart that changes nothing. Where the
 * supervisor keeps no definition on disk, nothing is named. Nothing here restarts, writes a state file
 * or asks a person anything.
 */
export async function findSiblingBridges(deps: SiblingDeps, installRoot: string): Promise<SiblingBridge[]> {
  const found: SiblingBridge[] = [];
  for (const name of listInstances(deps.ctx.home, (path) => deps.files.exists(path), (path) => deps.files.list(path))) {
    const sibling = deps.load(name);
    if (sibling === null || sibling.configDir === deps.ctx.configDir) continue;
    if (serviceRunsInstall(deps, sibling, installRoot) !== true) continue;
    const verdict = restartVerdictOf(await deps.snapshot(sibling));
    found.push({
      name: name === DEFAULT_INSTANCE ? (sibling.instance ?? DEFAULT_INSTANCE) : name,
      running: verdict?.running ?? null,
      restartNeeded: verdict?.restartNeeded === true,
      restart: restartCommandOf(sibling, deps.host, commandSeamsOf(deps)),
    });
  }
  return found;
}
