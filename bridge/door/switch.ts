// THE LOCAL DOOR'S SWITCH AND ITS STATE (ADR 0181, round 2 of the review, 2026-11-24).
//
// OFF BY DEFAULT. A person turns the door on per instance with `collie door on`, and off with `collie door
// off`. The pattern is `collie asks on|off` (bridge/hill/switch.ts): one file in this instance's state
// folder, `<stateDir>/door/switch.json`, mode 0600, the whole value written to a temp file and renamed over
// the old one, so the last writer wins and nothing is half written:
//
//   { "v": 1, "on": true, "at": "2026-11-24T09:41:00.000Z" }
//
// No file is off. A file that does not read is off, with its problem named. The running bridge reads the
// file again behind a stat check every {@link DOOR_SWITCH_POLL_MS} (bridge/index.ts), so the door opens
// and closes with no restart. `COLLIE_DOOR=off` in the instance's `.env` is a lock above the switch: the
// door never opens, and `collie door on` says so.
//
// THE STATE. What the bridge did with the switch: `<stateDir>/door/state.json`, written by the bridge on
// every change (open, closed, and why it stayed closed). `collie door status` and `collie doctor` read it
// to say `on`, `off` or `on, but closed: <reason>`. Nothing about the door goes into the open TCP
// `/api/health`.

import { chmodSync, lstatSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { asJsonBoolean, asJsonNumber, asJsonObject, asJsonString, parseJson } from "../../web/src/lib/json.ts";

/** How often the running bridge looks at the switch file. */
export const DOOR_SWITCH_POLL_MS = 2000;

/** The door's folder in one state dir (the socket's folder too). */
export function doorDir(stateDir: string): string {
  return join(stateDir, "door");
}

export function doorSwitchPath(stateDir: string): string {
  return join(doorDir(stateDir), "switch.json");
}

export function doorStatePath(stateDir: string): string {
  return join(doorDir(stateDir), "state.json");
}

/** The switch read: on or off, and why it read as off when the file was not a switch file. */
export interface DoorSwitchReading {
  readonly on: boolean;
  readonly problem: string | null;
}

/** Parse the switch file's text. Total: no file is off, and anything that is not the shape reads as off. */
export function parseDoorSwitch(text: string | null): DoorSwitchReading {
  if (text === null) return { on: false, problem: null };
  const doc = asJsonObject(parseJson(text));
  const on = asJsonBoolean(doc?.on);
  if (doc?.v !== 1 || on === undefined) return { on: false, problem: "switch.json is not a version 1 switch file; the door reads as off" };
  return { on, problem: null };
}

export function readDoorSwitch(stateDir: string): DoorSwitchReading {
  return parseDoorSwitch(readOrNull(doorSwitchPath(stateDir)));
}

/** The switch file's change stamp, or null when there is none: the bridge reads the file again only when it moves. */
export function doorSwitchStamp(stateDir: string): string | null {
  try {
    const st = lstatSync(doorSwitchPath(stateDir));
    return `${st.ino}:${st.mtimeMs}:${st.size}`;
  } catch {
    return null;
  }
}

/** Write the switch: the whole value, to a temp file renamed over the old one. */
export function writeDoorSwitch(stateDir: string, on: boolean, now: number): void {
  writeWhole(doorSwitchPath(stateDir), `${JSON.stringify({ v: 1, on, at: new Date(now).toISOString() }, null, 2)}\n`, stateDir);
}

/** What the bridge did with the switch. `reason` names why the door is closed while the switch is on. */
export interface DoorState {
  readonly pid: number;
  readonly open: boolean;
  readonly reason: string | null;
  readonly at: string;
}

export function parseDoorState(text: string | null): DoorState | null {
  if (text === null) return null;
  const doc = asJsonObject(parseJson(text));
  const pid = asJsonNumber(doc?.pid);
  const open = asJsonBoolean(doc?.open);
  const at = asJsonString(doc?.at);
  const reason = doc?.reason === null ? null : asJsonString(doc?.reason);
  if (doc?.v !== 1 || pid === undefined || open === undefined || at === undefined || reason === undefined) return null;
  return { pid, open, reason, at };
}

export function readDoorState(stateDir: string): DoorState | null {
  return parseDoorState(readOrNull(doorStatePath(stateDir)));
}

export function writeDoorState(stateDir: string, state: DoorState): void {
  writeWhole(doorStatePath(stateDir), `${JSON.stringify({ v: 1, ...state }, null, 2)}\n`, stateDir);
}

/** What `collie door status` and `collie doctor` know. */
export interface DoorStatusInput {
  /** `COLLIE_DOOR=off` in the instance's environment. */
  readonly locked: boolean;
  readonly switched: DoorSwitchReading;
  readonly state: DoorState | null;
  /** Whether the pid the state names runs now. */
  readonly bridgeAlive: boolean;
}

/** The one status line: `on`, `off`, `off (locked: ...)` or `on, but closed: <reason>`. */
export function doorStatusLine(input: DoorStatusInput): string {
  if (input.locked) return "off (locked: COLLIE_DOOR=off in this instance's .env)";
  if (!input.switched.on) return input.switched.problem === null ? "off" : `off (${input.switched.problem})`;
  if (input.state === null || !input.bridgeAlive) return "on, but closed: no Collie runs for this instance";
  if (input.state.open) return "on";
  return `on, but closed: ${input.state.reason ?? "the bridge has not read the switch yet"}`;
}

function readOrNull(path: string): string | null {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
}

function writeWhole(path: string, text: string, stateDir: string): void {
  mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  mkdirSync(doorDir(stateDir), { recursive: true, mode: 0o700 });
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, text, { mode: 0o600 });
  chmodSync(temp, 0o600);
  renameSync(temp, path);
}
