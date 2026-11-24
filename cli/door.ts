// `collie door on|off|status`: the local door's switch (ADR 0181, round 2 of the review, 2026-11-24).
//
// The door is OFF by default. These verbs follow `collie asks on|off` (cli/hill.ts): the switch is one file
// in this instance's state folder (bridge/door/switch.ts), written by this process, and the running bridge
// reads it again within two seconds, so the door opens and closes with NO restart. `collie door on` is the
// person's choice: inside a pane where an agent works it is refused, by the placement `collie pair` uses,
// with an audit line. `COLLIE_DOOR=off` in the instance's `.env` is a lock above the switch.

import { appendFileSync } from "node:fs";
import { join } from "node:path";

import { type AuditEntry, formatAuditLine } from "../bridge/audit.ts";
import { HOST } from "../bridge/host.ts";
import { doorDir, doorStatusLine, readDoorState, readDoorSwitch, writeDoorSwitch, type DoorState } from "../bridge/door/switch.ts";
import type { CliContext } from "./context.ts";
import { EXIT, type Io } from "./io.ts";
import type { PanePlace } from "./walky.ts";

export interface DoorDeps {
  readonly ctx: CliContext;
  readonly io: Io;
  readonly platform?: NodeJS.Platform;
  readonly now?: () => number;
  /** Where the bridge places the pane this runs in (cli/walky.ts `askPanePlace`). */
  readonly panePlace?: () => Promise<PanePlace>;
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

export const DOOR_USAGE = "usage: collie door on|off|status [--json]";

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

interface Status {
  readonly line: string;
  readonly on: boolean;
  readonly locked: boolean;
  readonly open: boolean;
  readonly reason: string | null;
  readonly socket: string;
}

function statusOf(deps: DoorDeps): Status {
  const locked = doorLocked(deps.ctx.env);
  const switched = readDoorSwitch(deps.ctx.stateDir);
  const state = readDoorState(deps.ctx.stateDir);
  const bridgeAlive = state !== null && (deps.pidAlive ?? signalAlive)(state.pid);
  const line = doorStatusLine({ locked, switched, state, bridgeAlive });
  const open = !locked && switched.on && bridgeAlive && state.open;
  return { line, on: switched.on && !locked, locked, open, reason: open ? null : (state?.reason ?? null), socket: join(doorDir(deps.ctx.stateDir), "sock") };
}

/** Wait until a running bridge wrote a state newer than `since`; return at once when no bridge runs. */
async function followed(deps: DoorDeps, since: number): Promise<DoorState | null> {
  const sleep = deps.sleep ?? Bun.sleep;
  const alive = deps.pidAlive ?? signalAlive;
  const until = (deps.now ?? Date.now)() + (deps.waitMs ?? 15_000);
  for (;;) {
    const state = readDoorState(deps.ctx.stateDir);
    if (state === null || !alive(state.pid)) return null;
    if (Date.parse(state.at) >= since) return state;
    if ((deps.now ?? Date.now)() >= until) return null;
    await sleep(200);
  }
}

function auditRefusal(deps: DoorDeps, place: PanePlace): void {
  const content = deps.ctx.env.COLLIE_AUDIT_CONTENT === "none" ? "none" : "preview";
  const entry: AuditEntry = { action: "door-on-refused", detail: { reason: "agent-pane" } };
  if (place.paneId !== undefined) entry.paneId = place.paneId;
  if (place.session !== undefined) entry.session = place.session;
  try {
    (deps.appendAudit ?? ((line: string) => appendFileSync(join(deps.ctx.stateDir, "audit.log"), `${line}\n`, { mode: 0o600 })))(formatAuditLine(entry, (deps.now ?? Date.now)(), content));
  } catch (err) {
    deps.io.err(`note: could not write the audit line: ${err instanceof Error ? err.message : String(err)}`);
  }
}

export async function cmdDoor(deps: DoorDeps, args: readonly string[]): Promise<number> {
  const [verb, ...rest] = args;
  const json = rest.includes("--json");
  const unknown = rest.find((arg) => arg !== "--json");
  if (verb === "--help" || verb === "-h") {
    deps.io.out(DOOR_USAGE);
    return EXIT.OK;
  }
  if ((verb !== "on" && verb !== "off" && verb !== "status") || unknown !== undefined) {
    if (verb !== undefined) deps.io.err(`error: unknown door argument \`${unknown ?? verb}\``);
    deps.io.err(DOOR_USAGE);
    return EXIT.USAGE;
  }
  if (verb === "status") return status(deps, json);
  if (verb === "off") return await off(deps, json);
  return await on(deps, json);
}

function status(deps: DoorDeps, json: boolean): number {
  const now = statusOf(deps);
  if (json) deps.io.out(JSON.stringify({ status: now.line, on: now.on, locked: now.locked, open: now.open, reason: now.reason, socket: now.socket }));
  else deps.io.out(`local door: ${now.line}`);
  return EXIT.OK;
}

async function on(deps: DoorDeps, json: boolean): Promise<number> {
  if (doorLocked(deps.ctx.env)) {
    deps.io.err("error: COLLIE_DOOR=off in this instance's .env locks the local door shut, so it does not open.");
    deps.io.err("Remove that line and restart Collie first, then run collie door on.");
    return EXIT.REFUSED;
  }
  const place = deps.panePlace === undefined ? { kind: "unknown" as const } : await deps.panePlace().catch((): PanePlace => ({ kind: "unknown" }));
  if (place.kind === "agent") {
    for (const line of DOOR_ON_AGENT_PANE_REFUSAL) deps.io.err(line);
    auditRefusal(deps, place);
    return EXIT.REFUSED;
  }
  if ((deps.platform ?? HOST.platform) !== "linux") {
    deps.io.err("error: the local door is Linux only in this build.");
    return EXIT.REFUSED;
  }
  const at = (deps.now ?? Date.now)();
  try {
    // Written every time, also when it is on already: a door that stayed closed tries again.
    writeDoorSwitch(deps.ctx.stateDir, true, at);
  } catch (err) {
    deps.io.err(`door: could not write the switch in ${deps.ctx.stateDir}: ${err instanceof Error ? err.message : String(err)}`);
    return EXIT.FAIL;
  }
  await followed(deps, at);
  const now = statusOf(deps);
  if (json) {
    deps.io.out(JSON.stringify({ status: now.line, on: now.on, locked: now.locked, open: now.open, reason: now.reason, socket: now.socket }));
    return EXIT.OK;
  }
  deps.io.out(`The local door is on: ${now.socket}`);
  deps.io.out("A program that runs as you can use it with no pairing: read the panes, send, press keys and answer a dialog, a permission included.");
  deps.io.out("A program in a pane where an agent works is refused, but an agent that goes around that check can answer its own permission.");
  deps.io.out("Turn it off with: collie door off");
  if (!now.open) deps.io.out(`Now: ${now.line}`);
  return EXIT.OK;
}

async function off(deps: DoorDeps, json: boolean): Promise<number> {
  const at = (deps.now ?? Date.now)();
  try {
    writeDoorSwitch(deps.ctx.stateDir, false, at);
  } catch (err) {
    deps.io.err(`door: could not write the switch in ${deps.ctx.stateDir}: ${err instanceof Error ? err.message : String(err)}`);
    return EXIT.FAIL;
  }
  await followed(deps, at);
  const now = statusOf(deps);
  if (json) deps.io.out(JSON.stringify({ status: now.line, on: now.on, locked: now.locked, open: now.open, reason: now.reason, socket: now.socket }));
  else deps.io.out("The local door is off: no program reaches this Collie through it. Turn it on again with: collie door on");
  return EXIT.OK;
}
