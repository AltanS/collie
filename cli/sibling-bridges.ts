import { join } from "node:path";

import { resolveStateDir } from "../bridge/config.ts";
import { PLUGIN_ID } from "../bridge/front-door.ts";
import type { Host } from "../bridge/host.ts";
import { compareSemver } from "../bridge/update.ts";
import { versionCore } from "../bridge/version.ts";
import { type CliContext, DEFAULT_INSTANCE, listInstances, parseEnvFile, restartCommandOf } from "./context.ts";
import { supervisionTier } from "./lifecycle.ts";
import type { SnapshotRead } from "./history.ts";
import { restartVerdictOf } from "./snapshot-read.ts";
import type { Exec, Files } from "./sys.ts";
import { agentFilePath, unitFilePath } from "./unit.ts";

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

/** Where one sibling's bridge listens and keeps its local read credential. */
export interface SiblingTarget {
  readonly env: Record<string, string | undefined>;
  readonly port: number;
  readonly stateDir: string;
}

/** What {@link findSiblingBridges} reads: the context, the file and process seams, a snapshot read. */
export interface SiblingDeps {
  readonly ctx: Pick<CliContext, "home" | "configDir" | "env">;
  readonly files: Files;
  readonly exec: Exec;
  /** One read of a sibling's own `/api/snapshot` (`readOwnSnapshot` with that sibling's facts). */
  readonly snapshot: (target: SiblingTarget) => Promise<SnapshotRead>;
  readonly host: Host;
}

/**
 * The other instances of the install at `installRoot`, each with what its bridge answered.
 *
 * The existing listing ({@link listInstances}) names them, and each one's own snapshot says what it
 * runs (the same restart verdict its app's banner reads). An instance counts as one of THIS install
 * only when its service definition (the systemd unit, the launchd agent) names `installRoot`: two
 * checkouts on one machine share the config root, and a line about another checkout's instance would
 * send a restart that changes nothing. Where the supervisor keeps no definition on disk (Task
 * Scheduler, unsupervised), nothing can prove that, so nothing is named. Read only: nothing here
 * restarts, writes or asks a person anything.
 */
export async function findSiblingBridges(deps: SiblingDeps, installRoot: string): Promise<SiblingBridge[]> {
  const home = deps.ctx.home;
  const tier = supervisionTier(deps.exec, deps.host, deps.ctx.env);
  if (tier !== "systemd" && tier !== "launchd") return [];
  const exists = (path: string): boolean => deps.files.exists(path);
  const found: SiblingBridge[] = [];
  for (const name of listInstances(home, exists, (path) => deps.files.list(path))) {
    const configDir = folderOf(home, name, exists);
    if (configDir === deps.ctx.configDir) continue;
    const env = parseEnvFile(deps.files.read(join(configDir, ".env")) ?? "");
    const raw = env.COLLIE_INSTANCE?.trim() ?? "";
    // The folder's own `.env` names the instance when it names one (a member `crew add --instance`
    // made keeps `herdr.collie` and says `COLLIE_INSTANCE=hc` there); else the folder's suffix does.
    const instance = raw !== "" ? raw : name === DEFAULT_INSTANCE ? null : name;
    const definition = deps.files.read(tier === "systemd" ? unitFilePath(home, instance) : agentFilePath(home, instance));
    if (definition === null || !definition.includes(`${installRoot.replace(/\/+$/, "")}/`)) continue;
    const port = portOf(env.COLLIE_PORT) ?? portOf(/COLLIE_PORT(?:=|<\/key>\s*<string>)(\d+)/.exec(definition)?.[1]) ?? 8787;
    const stateDir = resolveStateDir(env, home);
    const verdict = restartVerdictOf(await deps.snapshot({ env, port, stateDir }));
    found.push({
      name: name === DEFAULT_INSTANCE ? (instance ?? DEFAULT_INSTANCE) : name,
      running: verdict?.running ?? null,
      restartNeeded: verdict?.restartNeeded === true,
      restart: restartCommandOf({ instance, configDir, home }, exists),
    });
  }
  return found;
}

/** The folder {@link listInstances} found `name` in: the suffixed one, or the first instance's. */
function folderOf(home: string, name: string, exists: (path: string) => boolean): string {
  const root = join(home, ".config", "herdr", "plugins", "config");
  if (name !== DEFAULT_INSTANCE) return join(root, `${PLUGIN_ID}-${name}`);
  const conventional = join(root, PLUGIN_ID);
  return exists(join(conventional, ".env")) ? conventional : join(home, ".config", "collie");
}

const portOf = (raw: string | undefined): number | null => (raw !== undefined && /^\d+$/.test(raw.trim()) ? Number(raw.trim()) : null);
