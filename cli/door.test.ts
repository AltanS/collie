import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { doorStatusLine, parseDoorState, parseDoorSwitch, readDoorSwitch, writeDoorState, writeDoorSwitch } from "../bridge/door/switch.ts";
import { parseJsonObject } from "../web/src/lib/json.ts";
import { cmdDoor, DOOR_ON_AGENT_PANE_REFUSAL, doorLocked } from "./door.ts";
import { capture, context } from "./fakes.ts";
import { EXIT } from "./io.ts";

// `collie door on|off|status` (ADR 0181, round 2 of the review): off by default, a switch file the running
// bridge follows with no restart, refused in an agent's pane, `COLLIE_DOOR=off` as a lock.

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function stateDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "collie-door-cli-"));
  dirs.push(dir);
  return dir;
}

/** The verbs' seams with no bridge running (no state file) and no wait. */
function deps(dir: string, env: Record<string, string> = {}, over: Partial<Parameters<typeof cmdDoor>[0]> = {}) {
  const io = capture();
  const audit: string[] = [];
  const ctx = context(env, { stateDir: dir });
  return { io, audit, d: { load: () => ctx, known: () => [], ambient: {}, io, platform: "linux" as const, now: () => 1_000_000, waitMs: 0, appendAudit: (line: string) => void audit.push(line), ...over } };
}

describe("collie door status", () => {
  test("off with no file at all, and nothing written", async () => {
    const dir = stateDir();
    const { io, d } = deps(dir);
    expect(await cmdDoor(d, ["status"])).toBe(EXIT.OK);
    expect(io.stdout).toEqual(['local door of instance "default": off']);
  });

  test("on, on but closed with the reason, and the lock", () => {
    const on = { on: true, problem: null };
    const state = { pid: 1, open: true, reason: null, at: "2026-11-24T00:00:00.000Z" };
    expect(doorStatusLine({ locked: false, switched: on, state, bridgeAlive: true })).toBe("on");
    expect(doorStatusLine({ locked: false, switched: on, state: { ...state, open: false, reason: "a path too long: x" }, bridgeAlive: true })).toBe("on, but closed: a path too long: x");
    expect(doorStatusLine({ locked: false, switched: on, state, bridgeAlive: false })).toBe("on, but closed: no Collie runs for this instance");
    expect(doorStatusLine({ locked: true, switched: on, state, bridgeAlive: true })).toBe("off (locked: COLLIE_DOOR=off in this instance's .env)");
    expect(doorStatusLine({ locked: false, switched: { on: false, problem: null }, state, bridgeAlive: true })).toBe("off");
  });

  test("--json says the same in fields", async () => {
    const dir = stateDir();
    writeDoorSwitch(dir, true, 1000);
    writeDoorState(dir, { pid: process.pid, open: false, reason: "a live socket in the way: x", at: "2026-11-24T00:00:00.000Z" });
    const { io, d } = deps(dir);
    expect(await cmdDoor(d, ["status", "--json"])).toBe(EXIT.OK);
    expect(parseJsonObject(io.stdout[0] ?? "")).toMatchObject({ instance: "default", status: "on, but closed: a live socket in the way: x", on: true, open: false, reason: "a live socket in the way: x" });
  });
});

describe("collie door on", () => {
  test("writes the switch, 0600, and prints at most five plain lines: the socket, the reach, the honest limit, the way off", async () => {
    const dir = stateDir();
    const { io, d } = deps(dir);
    expect(await cmdDoor(d, ["on"])).toBe(EXIT.OK);
    expect(readDoorSwitch(dir)).toEqual({ on: true, problem: null });
    expect(io.stdout.length).toBeLessThanOrEqual(5);
    const text = io.stdout.join("\n");
    expect(text).toContain(join(dir, "door", "sock"));
    expect(text).toContain("a permission included");
    expect(text).toContain("an agent that goes around that check can answer its own permission");
    expect(text).toContain("collie door off");
  });

  test("is refused in a pane where an agent works, writes nothing, and leaves an audit line", async () => {
    const dir = stateDir();
    const { io, audit, d } = deps(dir, {}, { panePlace: () => Promise.resolve({ kind: "agent", paneId: "w1:p1", session: "default" }) });
    expect(await cmdDoor(d, ["on"])).toBe(EXIT.REFUSED);
    expect(io.stderr).toEqual([...DOOR_ON_AGENT_PANE_REFUSAL]);
    expect(readDoorSwitch(dir).on).toBe(false);
    expect(parseJsonObject(audit[0] ?? "")).toMatchObject({ action: "door-on-refused", paneId: "w1:p1", session: "default", detail: { reason: "agent-pane" } });
  });

  test("in a shell pane, or outside any pane, it runs", async () => {
    for (const kind of ["shell", "unknown"] as const) {
      const dir = stateDir();
      const { d } = deps(dir, {}, { panePlace: () => Promise.resolve({ kind }) });
      expect(await cmdDoor(d, ["on"])).toBe(EXIT.OK);
      expect(readDoorSwitch(dir).on).toBe(true);
    }
  });

  test("COLLIE_DOOR=off locks it: door on says so and writes nothing", async () => {
    const dir = stateDir();
    const { io, d } = deps(dir, { COLLIE_DOOR: "off" });
    expect(await cmdDoor(d, ["on"])).toBe(EXIT.REFUSED);
    expect(io.stderr.join("\n")).toContain("COLLIE_DOOR=off");
    expect(readDoorSwitch(dir).on).toBe(false);
    expect(doorLocked({ COLLIE_DOOR: "on" })).toBe(false);
    expect(doorLocked({})).toBe(false);
  });

  test("off Linux it is refused", async () => {
    const dir = stateDir();
    const { d } = deps(dir, {}, { platform: "darwin" });
    expect(await cmdDoor(d, ["on"])).toBe(EXIT.REFUSED);
  });

  test("with a running bridge, it waits for the bridge to follow and says what happened", async () => {
    const dir = stateDir();
    writeDoorState(dir, { pid: process.pid, open: false, reason: null, at: "2026-11-24T00:00:00.000Z" });
    let clock = Date.parse("2026-11-24T00:00:01.000Z");
    const { io, d } = deps(dir, {}, {
      now: () => clock,
      waitMs: 5000,
      sleep: () => {
        clock += 200;
        writeDoorState(dir, { pid: process.pid, open: false, reason: "a path too long: x", at: new Date(clock).toISOString() });
        return Promise.resolve();
      },
    });
    expect(await cmdDoor(d, ["on"])).toBe(EXIT.OK);
    expect(io.stdout.at(-1)).toBe("Now: on, but closed: a path too long: x");
  });
});

describe("collie door off and the switch file", () => {
  test("off writes the switch off, with no refusal in an agent's pane", async () => {
    const dir = stateDir();
    writeDoorSwitch(dir, true, 1000);
    const { d } = deps(dir, {}, { panePlace: () => Promise.resolve({ kind: "agent" }) });
    expect(await cmdDoor(d, ["off"])).toBe(EXIT.OK);
    expect(readDoorSwitch(dir).on).toBe(false);
  });

  test("the file is the whole value, version 1; anything else reads as off", () => {
    const dir = stateDir();
    writeDoorSwitch(dir, true, Date.parse("2026-11-24T09:41:00.000Z"));
    expect(parseJsonObject(readFileSync(join(dir, "door", "switch.json"), "utf8"))).toEqual({ v: 1, on: true, at: "2026-11-24T09:41:00.000Z" });
    expect(parseDoorSwitch(null)).toEqual({ on: false, problem: null });
    expect(parseDoorSwitch('{"v":2,"on":true}').on).toBe(false);
    expect(parseDoorState('{"v":1,"pid":3,"open":true,"reason":null,"at":"x"}')).toEqual({ pid: 3, open: true, reason: null, at: "x" });
  });

  test("a bare or misspelt verb prints the usage", async () => {
    const { io, d } = deps(stateDir());
    expect(await cmdDoor(d, [])).toBe(EXIT.USAGE);
    expect(await cmdDoor(d, ["open"])).toBe(EXIT.USAGE);
    expect(io.stderr.join("\n")).toContain("usage: collie door on|off|status");
  });
});
