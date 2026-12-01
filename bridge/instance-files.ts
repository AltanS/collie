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

/** The systemd `--user` unit name, and the launchd label (the plugin id, so `launchctl print` names the job as `herdr plugin list` names the plugin). */
export const UNIT_NAME = "collie";
// A literal, not front-door's PLUGIN_ID: front-door imports the instance name, which imports this
// file, and a top-level read across that cycle fails on load. `cli/instance-traces.test.ts` pins them equal.
export const AGENT_LABEL = "herdr.collie";

// Every name below is a function of the instance's full name through its suffix, and every one of
// them returns the constant above for `collie`: a host that never names an instance sees the same
// unit, the same label and the same filenames it saw before the knob existed, and a named one keeps
// the names it had (`collie-next.service`, `herdr.collie-next`).

/** The systemd `--user` unit name for this instance: `collie`, or `collie-v1` for `collie-v1`. */
export const unitName = (instance: string): string => `${UNIT_NAME}${instanceSuffixOf(instance)}`;

/** The launchd label for this instance: `herdr.collie`, or `herdr.collie-v1` for `collie-v1`. */
export const agentLabel = (instance: string): string => `${AGENT_LABEL}${instanceSuffixOf(instance)}`;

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

/** The task file Collie registers from, kept beside `.env` like the unit beside the user units. */
export function taskFilePath(configDir: string, instance: string, host: Host = HOST): string {
  return host.path.join(configDir, `${agentLabel(instance)}.task.xml`);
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
    join(configDir, pidFileName(name)),
    join(configDir, logFileName(name)),
    taskRecordPath(configDir, name, HOST),
    managedHandlerPath(configDir, instanceSuffixOf(name)),
    taskFilePath(configDir, name, HOST),
  ];
}
