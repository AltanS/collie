// ── The files an instance leaves on disk (ADR 0194) ──────────────────────────
// ONE derivation of every name a writer gives an instance's own files: the systemd unit, the launchd
// agent, the pidfile and log of a bridge with no supervisor, the Windows launcher's record and task
// file, and the `tailscale serve` record. The writers (`cli/unit.ts`, `cli/lifecycle.ts`,
// `cli/task-scheduler.ts`, `bridge/front-door.ts`) build their paths here, and the guard's evidence
// ({@link instanceTraces}) is built from the same functions, so "1.31.0 ran here" looks exactly where
// a writer wrote. Here in `bridge/` because the bridge reads the guard too.
//
// The unit and the agent live under `<home>/.config/systemd/user` and `<home>/Library/LaunchAgents`
// whatever `XDG_CONFIG_HOME` says: that is where every Collie wrote them, 1.31.0 included. The other
// files sit in the instance's config folder. No `XDG_STATE_HOME` or `XDG_RUNTIME_DIR` path is one.

import { join } from "node:path";

import { managedHandlerPath } from "./front-door.ts";
import { HOST, type Host } from "./host.ts";
import { DEFAULT_INSTANCE, instanceSuffixOf } from "./instance-name.ts";

/** The systemd `--user` unit name. */
export const UNIT_NAME = "collie";
// Literals, not front-door's PLUGIN_ID: front-door imports the instance name, which imports this
// file, and a top-level read across that cycle fails on load. `cli/instance-traces.test.ts` pins them equal.
/**
 * The launchd label this build WRITES: the plugin id, as every Collie up to 1.31 wrote it. ADR 0196
 * moves the label to {@link OTHER_AGENT_LABEL} in two steps. This build is step 1: it writes this
 * label, and it reads and retires an agent under the other one.
 */
export const AGENT_LABEL = "herdr.collie";
/**
 * The launchd label step 2 of ADR 0196 writes: reverse DNS of Collie's own domain, colliepwa.dev.
 * This build writes no agent under it. It reads one (status, doctor, the update, the sibling list,
 * the ADR 0194 guard), and `start` retires it before it loads its own, so that a roll back from a
 * later build to this one never leaves two agents for one port. Step 2 swaps the two constants.
 */
export const OTHER_AGENT_LABEL = "dev.colliepwa.collie";
/** The Windows Task Scheduler task's name: the plugin id. Its own constant, so the launchd move does not rename it. */
export const TASK_NAME = "herdr.collie";

// Every name below is a function of the instance's full name through its suffix, and every one of
// them returns the constant above for `collie`: a host that never names an instance sees the same
// unit, the same label and the same filenames it saw before the knob existed, and a named one keeps
// the names it had (`collie-next.service`, `herdr.collie-next`).

/** The systemd `--user` unit name for this instance: `collie`, or `collie-v1` for `collie-v1`. */
export const unitName = (instance: string): string => `${UNIT_NAME}${instanceSuffixOf(instance)}`;

/** The launchd label for this instance: `herdr.collie`, or `herdr.collie-v1` for `collie-v1`. */
export const agentLabel = (instance: string): string => `${AGENT_LABEL}${instanceSuffixOf(instance)}`;

/** The launchd label of the other step of ADR 0196: `dev.colliepwa.collie`, or `dev.colliepwa.collie-v1`. */
export const otherAgentLabel = (instance: string): string => `${OTHER_AGENT_LABEL}${instanceSuffixOf(instance)}`;

/** The Windows task's name for this instance: `herdr.collie`, or `herdr.collie-v1` for `collie-v1`. */
export const scheduledTaskName = (instance: string): string => `${TASK_NAME}${instanceSuffixOf(instance)}`;

/** The pidfile's basename: the unsupervised tier's record of its own bridge. */
export const pidFileName = (instance: string): string => `collie${instanceSuffixOf(instance)}.pid`;

/** The log basename, written by the unsupervised tier and read back by `collie logs`. */
export const logFileName = (instance: string): string => `collie${instanceSuffixOf(instance)}.log`;

export function unitFilePath(home: string, instance: string = DEFAULT_INSTANCE): string {
  return join(home, ".config", "systemd", "user", `${unitName(instance)}.service`);
}

export function agentFilePath(home: string, instance: string = DEFAULT_INSTANCE): string {
  return join(home, "Library", "LaunchAgents", `${agentLabel(instance)}.plist`);
}

/** Where an agent under the other label of ADR 0196 sits (`dev.colliepwa.collie.plist`). This build never writes it. */
export function otherAgentFilePath(home: string, instance: string = DEFAULT_INSTANCE): string {
  return join(home, "Library", "LaunchAgents", `${otherAgentLabel(instance)}.plist`);
}

/** Both plists an instance may have, the written label's first: what every reader of "the agent" looks at. */
export function agentFilePaths(home: string, instance: string = DEFAULT_INSTANCE): readonly [string, string] {
  return [agentFilePath(home, instance), otherAgentFilePath(home, instance)];
}

/**
 * The plist the instance's agent runs from: the written label's when it is on disk, else the other
 * label's, else null. The one answer to "which agent does this instance have", for every reader
 * (the update's service check, the heal's `serviceRunsInstall`, the sibling list, the kept allowlist).
 */
export function agentFileInUse(home: string, instance: string, exists: (path: string) => boolean): string | null {
  return agentFilePaths(home, instance).find((path) => exists(path)) ?? null;
}

/** The task file Collie registers from, kept beside `.env` like the unit beside the user units. */
export function taskFilePath(configDir: string, instance: string, host: Host = HOST): string {
  return host.path.join(configDir, `${scheduledTaskName(instance)}.task.xml`);
}

/** `<configDir>\collie-processes`, suffixed per instance like the pidfile. */
export function taskRecordPath(configDir: string, instance: string = DEFAULT_INSTANCE, host: Host = HOST): string {
  return host.path.join(configDir, `collie${instanceSuffixOf(instance)}-processes`);
}

/**
 * The files a Collie left behind when it ran as the instance `name` with the config folder
 * `configDir`, each built by its writer's own function above. The state folder is not one of them:
 * it is `COLLIE_STATE_DIR` or `~/.local/state/collie`, whatever the instance is called.
 */
export function instanceTraces(home: string, configDir: string, name: string): string[] {
  return [
    unitFilePath(home, name),
    agentFilePath(home, name),
    otherAgentFilePath(home, name),
    join(configDir, pidFileName(name)),
    join(configDir, logFileName(name)),
    taskRecordPath(configDir, name, HOST),
    managedHandlerPath(configDir, instanceSuffixOf(name)),
    taskFilePath(configDir, name, HOST),
  ];
}
