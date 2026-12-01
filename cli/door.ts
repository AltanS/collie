// `collie door on|off|status`: the local door's switch (ADR 0181, round 2 of the review, 2026-11-24).
//
// The door is OFF by default. These verbs follow `collie asks on|off` (cli/hill.ts): the switch is one file
// in this instance's state folder (bridge/door/switch.ts), written by this process, and the running bridge
// reads it again within two seconds, so the door opens and closes with NO restart. `collie door on` is the
// person's choice: inside a pane where an agent works it is refused, by the placement `collie pair` uses,
// with an audit line. `COLLIE_DOOR=off` in the instance's `.env` is a lock above the switch.
//
// WHICH instance (2026-11-24): `--instance <name>`, resolved as `collie doctor --instance <name>` resolves it
// (cli/doctor-instance.ts, `instanceAmbient`: the lane's own `.env` decides the state folder). Every answer
// names the instance it acted on. A machine with several instances and no name (no flag, no COLLIE_INSTANCE)
// gets a refusal from `on` and `off` that lists the names, and one line per instance from `status`. A named
// instance whose state folder is the default instance's (its `.env` sets no COLLIE_STATE_DIR) is refused too,
// because its switch would land in the default instance's folder.

import { appendFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { type AuditEntry, formatAuditLine } from "../bridge/audit.ts";
import { resolveStateDir } from "../bridge/config.ts";
import { HOST } from "../bridge/host.ts";
import { doorDir, doorStatusLine, readDoorState, readDoorSwitch, writeDoorSwitch, type DoorState } from "../bridge/door/switch.ts";
import { DEFAULT_INSTANCE, type CliContext, type Environment, type InstanceNames } from "./context.ts";
import { chooseDoctorInstance } from "./doctor-instance.ts";
import { EXIT, type Io } from "./io.ts";
import type { PanePlace } from "./walky.ts";

export interface DoorDeps {
  readonly io: Io;
  /** The context of one lane: `undefined` is the lane the process environment names, a name is `--instance <name>`. */
  readonly load: (instance: string | undefined) => CliContext;
  /** The instances this machine has (`listInstancesOnDisk`). */
  readonly known: (asked?: string) => InstanceNames;
  /** The process environment, read only for `COLLIE_INSTANCE`. */
  readonly ambient: Environment;
  readonly platform?: NodeJS.Platform;
  readonly now?: () => number;
  /** Where the bridge places the pane this runs in (cli/walky.ts `askPanePlace`). */
  readonly panePlace?: (ctx: CliContext) => Promise<PanePlace>;
  readonly appendAudit?: (line: string) => void;
  readonly pidAlive?: (pid: number) => boolean;
  readonly sleep?: (ms: number) => Promise<void>;
  /** How long `door on` and `door off` wait for a running bridge to follow the switch. */
  readonly waitMs?: number;
}

/** What `collie door on` says inside an agent's pane, on stderr (the same kind of text as `collie pair`). */
export const DOOR_ON_AGENT_PANE_REFUSAL: readonly string[] = [
  "error: collie door on lets every program that runs as you answer a permission, and this runs in a pane where an agent works.",
  "An agent does not open the door for itself. Tell your operator what you need it for.",
  "A person runs collie door on in a shell pane or a terminal of their own.",
];

export const DOOR_USAGE = "usage: collie door on|off|status [--instance <name>] [--json]";

/** Whether `COLLIE_DOOR=off` (or 0, false, no) in this instance's environment locks the door. */
export function doorLocked(env: Readonly<Record<string, string | undefined>>): boolean {
  return ["off", "0", "false", "no"].includes((env.COLLIE_DOOR ?? "").trim().toLowerCase());
}

function signalAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err instanceof Error && "code" in err && err.code === "EPERM";
  }
}

/** One instance the verb acts on: its name (`default` for the unsuffixed one) and its context. */
interface Lane {
  readonly name: string;
  readonly ctx: CliContext;
  /** Whether the commands this verb prints must carry `--instance <name>` to reach this lane again. */
  readonly spell: boolean;
}

interface Status {
  readonly line: string;
  readonly on: boolean;
  readonly locked: boolean;
  readonly open: boolean;
  readonly reason: string | null;
  readonly socket: string;
}

const laneName = (ctx: CliContext): string => ctx.instance;

/** The command a person types for this lane: `collie door off`, or `collie door off --instance collie-next`. */
const command = (lane: Lane, verb: string): string => (lane.spell ? `collie door ${verb} --instance ${lane.name}` : `collie door ${verb}`);

/**
 * A named instance whose state folder is the one the unsuffixed instance uses: its `.env` sets no
 * COLLIE_STATE_DIR, and the process environment none. A switch written there would turn on the door of the
 * default instance under another name, which is the slip this flag exists to stop.
 */
function stateProblem(ctx: CliContext): string | null {
  if (ctx.instance === DEFAULT_INSTANCE) return null;
  const shared = resolveStateDir({}, ctx.home);
  if (resolve(ctx.stateDir) !== resolve(shared)) return null;
  return `instance "${ctx.instance}" has no COLLIE_STATE_DIR of its own, so its state folder (${ctx.stateDir}) is the default instance's. Set COLLIE_STATE_DIR in its .env first. Nothing was changed.`;
}

function statusOf(lane: Lane, deps: DoorDeps): Status {
  const stateDir = lane.ctx.stateDir;
  const locked = doorLocked(lane.ctx.env);
  const switched = readDoorSwitch(stateDir);
  const state = readDoorState(stateDir);
  const bridgeAlive = state !== null && (deps.pidAlive ?? signalAlive)(state.pid);
  const line = doorStatusLine({ locked, switched, state, bridgeAlive });
  const open = !locked && switched.on && bridgeAlive && state.open;
  return { line, on: switched.on && !locked, locked, open, reason: open ? null : (state?.reason ?? null), socket: join(doorDir(stateDir), "sock") };
}

const fields = (lane: Lane, now: Status): string =>
  JSON.stringify({ instance: lane.name, status: now.line, on: now.on, locked: now.locked, open: now.open, reason: now.reason, socket: now.socket });

/** Wait until a running bridge wrote a state newer than `since`; return at once when no bridge runs. */
async function followed(lane: Lane, deps: DoorDeps, since: number): Promise<DoorState | null> {
  const sleep = deps.sleep ?? Bun.sleep;
  const alive = deps.pidAlive ?? signalAlive;
  const until = (deps.now ?? Date.now)() + (deps.waitMs ?? 15_000);
  for (;;) {
    const state = readDoorState(lane.ctx.stateDir);
    if (state === null || !alive(state.pid)) return null;
    if (Date.parse(state.at) >= since) return state;
    if ((deps.now ?? Date.now)() >= until) return null;
    await sleep(200);
  }
}

function auditRefusal(lane: Lane, deps: DoorDeps, place: PanePlace): void {
  const content = lane.ctx.env.COLLIE_AUDIT_CONTENT === "none" ? "none" : "preview";
  const entry: AuditEntry = { action: "door-on-refused", detail: { reason: "agent-pane" } };
  if (place.paneId !== undefined) entry.paneId = place.paneId;
  if (place.session !== undefined) entry.session = place.session;
  try {
    (deps.appendAudit ?? ((line: string) => appendFileSync(join(lane.ctx.stateDir, "audit.log"), `${line}\n`, { mode: 0o600 })))(formatAuditLine(entry, (deps.now ?? Date.now)(), content));
  } catch (err) {
    deps.io.err(`note: could not write the audit line: ${err instanceof Error ? err.message : String(err)}`);
  }
}

export async function cmdDoor(deps: DoorDeps, args: readonly string[]): Promise<number> {
  if (args[0] === "--help" || args[0] === "-h") {
    deps.io.out(DOOR_USAGE);
    return EXIT.OK;
  }
  const chosen = chooseDoctorInstance(args, deps.known);
  if (!chosen.ok) {
    deps.io.err(chosen.message);
    return EXIT.USAGE;
  }
  const [verb, ...rest] = chosen.rest;
  const json = rest.includes("--json");
  const unknown = rest.find((arg) => arg !== "--json");
  if ((verb !== "on" && verb !== "off" && verb !== "status") || unknown !== undefined) {
    if (verb !== undefined) deps.io.err(`error: unknown door argument \`${unknown ?? verb}\``);
    deps.io.err(DOOR_USAGE);
    return EXIT.USAGE;
  }
  const names = deps.known();
  const named = chosen.instance !== undefined || (deps.ambient.COLLIE_INSTANCE ?? "").trim() !== "";
  // More than one instance and nobody said which: a write is refused, and `status` answers for each.
  if (!named && names.length > 1) {
    if (verb === "status") return statusAll(deps, names, json);
    deps.io.err(`error: this machine has more than one instance (${names.join(", ")}), and none was named, so nothing was changed.`);
    deps.io.err(`Say which one: collie door ${verb} --instance <name>`);
    return EXIT.REFUSED;
  }
  const ctx = deps.load(chosen.instance);
  const lane: Lane = { name: laneName(ctx), ctx, spell: named || names.length > 1 };
  const problem = stateProblem(ctx);
  if (problem !== null) {
    deps.io.err(`error: ${problem}`);
    return EXIT.REFUSED;
  }
  if (verb === "status") return status(lane, deps, json);
  if (verb === "off") return await off(lane, deps, json);
  return await on(lane, deps, json);
}

function status(lane: Lane, deps: DoorDeps, json: boolean): number {
  const now = statusOf(lane, deps);
  deps.io.out(json ? fields(lane, now) : `local door of instance "${lane.name}": ${now.line}`);
  return EXIT.OK;
}

/** `status` with no name on a machine with several instances: one line for each, a broken one says why. */
function statusAll(deps: DoorDeps, names: readonly string[], json: boolean): number {
  for (const name of names) {
    try {
      const ctx = deps.load(name);
      const lane: Lane = { name, ctx, spell: true };
      const problem = stateProblem(ctx);
      if (problem !== null) throw new Error(problem);
      const now = statusOf(lane, deps);
      deps.io.out(json ? fields(lane, now) : `local door of instance "${name}": ${now.line}`);
    } catch (err) {
      const why = err instanceof Error ? err.message : String(err);
      deps.io.out(json ? JSON.stringify({ instance: name, error: why }) : `local door of instance "${name}": unknown, ${why}`);
    }
  }
  return EXIT.OK;
}

async function on(lane: Lane, deps: DoorDeps, json: boolean): Promise<number> {
  if (doorLocked(lane.ctx.env)) {
    deps.io.err(`error: COLLIE_DOOR=off in the .env of instance "${lane.name}" locks the local door shut, so it does not open.`);
    deps.io.err(`Remove that line and restart Collie first, then run ${command(lane, "on")}.`);
    return EXIT.REFUSED;
  }
  const place = deps.panePlace === undefined ? { kind: "unknown" as const } : await deps.panePlace(lane.ctx).catch((): PanePlace => ({ kind: "unknown" }));
  if (place.kind === "agent") {
    for (const line of DOOR_ON_AGENT_PANE_REFUSAL) deps.io.err(line);
    auditRefusal(lane, deps, place);
    return EXIT.REFUSED;
  }
  if ((deps.platform ?? HOST.platform) !== "linux") {
    deps.io.err("error: the local door is Linux only in this build.");
    return EXIT.REFUSED;
  }
  const at = (deps.now ?? Date.now)();
  try {
    // Written every time, also when it is on already: a door that stayed closed tries again.
    writeDoorSwitch(lane.ctx.stateDir, true, at);
  } catch (err) {
    deps.io.err(`door: could not write the switch of instance "${lane.name}" in ${lane.ctx.stateDir}: ${err instanceof Error ? err.message : String(err)}`);
    return EXIT.FAIL;
  }
  await followed(lane, deps, at);
  const now = statusOf(lane, deps);
  if (json) {
    deps.io.out(fields(lane, now));
    return EXIT.OK;
  }
  deps.io.out(`The local door of instance "${lane.name}" is on: ${now.socket}`);
  deps.io.out("A program that runs as you can use it with no pairing: read the panes, send, press keys and answer a dialog, a permission included.");
  deps.io.out("A program in a pane where an agent works is refused, but an agent that goes around that check can answer its own permission.");
  deps.io.out(`Turn it off with: ${command(lane, "off")}`);
  if (!now.open) deps.io.out(`Now: ${now.line}`);
  return EXIT.OK;
}

async function off(lane: Lane, deps: DoorDeps, json: boolean): Promise<number> {
  const at = (deps.now ?? Date.now)();
  try {
    writeDoorSwitch(lane.ctx.stateDir, false, at);
  } catch (err) {
    deps.io.err(`door: could not write the switch of instance "${lane.name}" in ${lane.ctx.stateDir}: ${err instanceof Error ? err.message : String(err)}`);
    return EXIT.FAIL;
  }
  await followed(lane, deps, at);
  const now = statusOf(lane, deps);
  if (json) deps.io.out(fields(lane, now));
  else deps.io.out(`The local door of instance "${lane.name}" is off: no program reaches this Collie through it. Turn it on again with: ${command(lane, "on")}`);
  return EXIT.OK;
}
