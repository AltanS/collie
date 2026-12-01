import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { listInstancesOnDisk, loadContext } from "./context.ts";
import { cmdDoor, DOOR_USAGE, type DoorDeps } from "./door.ts";
import { capture } from "./fakes.ts";
import { COMMANDS, run } from "./program.ts";
import { EXIT } from "./io.ts";
import { readDoorSwitch } from "../bridge/door/switch.ts";
import { parseJsonObject } from "../web/src/lib/json.ts";
import { isolateTestProcess } from "./test-isolation.ts";

// A scratch HOME and no Herdr for every test here (round 9 point 2, cli/test-isolation.ts).
isolateTestProcess();

// What `collie door` resolves today when the ENVIRONMENT names the instance (2026-11-24). Each case runs
// over a scratch home and a scratch config root; nothing reads or writes the real ones.

const homes: string[] = [];
afterEach(() => {
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

function machine(nextEnv: string): string {
  const home = mkdtempSync(join(tmpdir(), "collie-door-facts-"));
  homes.push(home);
  const lane = (suffix: string, env: string) => {
    const dir = join(home, ".config", "herdr", "plugins", "config", `herdr.collie${suffix}`);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, ".env"), env, { mode: 0o600 });
  };
  lane("", "COLLIE_MUX=herdr\n");
  lane("-next", nextEnv);
  return home;
}

const quiet = () => {};
const defaultState = (home: string) => join(home, ".local", "state", "collie");

describe("the state folder that COLLIE_INSTANCE names, with no --instance", () => {
  test("COLLIE_INSTANCE and COLLIE_PORT in the environment: the instance's own .env decides, so its COLLIE_STATE_DIR", () => {
    const home = machine("COLLIE_PORT=8788\nCOLLIE_STATE_DIR=/scratch/state-next\n");
    const ctx = loadContext(quiet, { ambient: { HOME: home, PATH: "", COLLIE_INSTANCE: "next", COLLIE_PORT: "8788" } });
    expect(ctx.instance).toBe("collie-next");
    expect(ctx.stateDir).toBe("/scratch/state-next");
  });

  test("the same, but the instance's .env sets no COLLIE_STATE_DIR: the state folder is the DEFAULT instance's", () => {
    const home = machine("COLLIE_PORT=8788\n");
    const ctx = loadContext(quiet, { ambient: { HOME: home, PATH: "", COLLIE_INSTANCE: "next", COLLIE_PORT: "8788" } });
    expect(ctx.instance).toBe("collie-next");
    expect(ctx.stateDir).toBe(defaultState(home));
  });

  test("a COLLIE_STATE_DIR in the process environment is used when the .env sets none, and the .env wins when it sets one", () => {
    const bare = machine("COLLIE_PORT=8788\n");
    expect(loadContext(quiet, { ambient: { HOME: bare, PATH: "", COLLIE_INSTANCE: "next", COLLIE_PORT: "8788", COLLIE_STATE_DIR: "/scratch/exported" } }).stateDir).toBe("/scratch/exported");
    const own = machine("COLLIE_PORT=8788\nCOLLIE_STATE_DIR=/scratch/state-next\n");
    expect(loadContext(quiet, { ambient: { HOME: own, PATH: "", COLLIE_INSTANCE: "next", COLLIE_PORT: "8788", COLLIE_STATE_DIR: "/scratch/exported" } }).stateDir).toBe("/scratch/state-next");
  });

  test("a stored short COLLIE_INSTANCE (before ADR 0194) is read as the full name when its folder exists", () => {
    const home = machine("COLLIE_PORT=8788\nCOLLIE_STATE_DIR=/scratch/state-next\n");
    const ctx = loadContext(quiet, { ambient: { HOME: home, PATH: "", COLLIE_INSTANCE: "next", COLLIE_PORT: "8788" } });
    expect(ctx.instance).toBe("collie-next");
    expect(ctx.stateDir).toBe("/scratch/state-next");
  });

  test("only COLLIE_INSTANCE, no port anywhere: the context refuses and names COLLIE_PORT", () => {
    const home = machine("COLLIE_MUX=herdr\n");
    expect(() => loadContext(quiet, { ambient: { HOME: home, PATH: "", COLLIE_INSTANCE: "next" } })).toThrow(/needs an explicit COLLIE_PORT/);
  });

  test("only COLLIE_INSTANCE, and the .env holds COLLIE_PORT: it resolves, since the port is read from the merged environment", () => {
    const home = machine("COLLIE_PORT=8788\nCOLLIE_STATE_DIR=/scratch/state-next\n");
    const ctx = loadContext(quiet, { ambient: { HOME: home, PATH: "", COLLIE_INSTANCE: "next" } });
    expect(ctx.instance).toBe("collie-next");
    expect(ctx.stateDir).toBe("/scratch/state-next");
  });

  test("COLLIE_INSTANCE for an instance with no config folder: the context refuses and never falls back to the default", () => {
    const home = machine("COLLIE_PORT=8788\n");
    expect(() => loadContext(quiet, { ambient: { HOME: home, PATH: "", COLLIE_INSTANCE: "other", COLLIE_PORT: "8790" } })).toThrow(/Refusing to fall back/);
  });
});

// ── `collie door --instance <name>` ──────────────────────────────────────────

/** A scratch home with the lanes `lanes` names (`collie` is the first instance), each with its own state folder unless `bare`. */
function lanes(names: readonly string[], bare: readonly string[] = []) {
  const home = mkdtempSync(join(tmpdir(), "collie-door-lanes-"));
  homes.push(home);
  const state = (name: string) => join(home, `state-${name}`);
  names.forEach((name, i) => {
    const dir = join(home, ".config", "herdr", "plugins", "config", `herdr.${name}`);
    mkdirSync(dir, { recursive: true });
    const own = bare.includes(name) ? "" : `COLLIE_STATE_DIR=${state(name)}\n`;
    const port = name === "collie" ? "" : `COLLIE_PORT=${8788 + i}\n`;
    writeFileSync(join(dir, ".env"), `${port}${own}`, { mode: 0o600 });
  });
  return { home, state } satisfies { home: string; state: (name: string) => string };
}

function doorDeps(home: string, env: Record<string, string> = {}, over: Partial<DoorDeps> = {}) {
  const io = capture();
  const ambient = { HOME: home, PATH: "", ...env };
  const d: DoorDeps = {
    io,
    ambient,
    known: () => listInstancesOnDisk({ HOME: home, PATH: "" }),
    load: (instance) => loadContext(quiet, instance === undefined ? { ambient } : { ambient, instance }),
    platform: "linux",
    now: () => 1_000_000,
    waitMs: 0,
    appendAudit: () => {},
    ...over,
  };
  return { io, d };
}

describe("collie door --instance", () => {
  test("with two instances and no name, door on refuses, lists both and writes nothing", async () => {
    const { home, state } = lanes(["collie", "collie-next"]);
    const { io, d } = doorDeps(home);
    expect(await cmdDoor(d, ["on"])).toBe(EXIT.REFUSED);
    expect(io.stderr.join("\n")).toContain("collie, collie-next");
    expect(io.stderr.join("\n")).toContain("collie door on --instance <name>");
    expect(io.stdout).toEqual([]);
    expect(readDoorSwitch(state("collie")).on).toBe(false);
    expect(readDoorSwitch(state("collie-next")).on).toBe(false);
    expect(existsSync(join(state("collie"), "door"))).toBe(false);
    expect(existsSync(join(state("collie-next"), "door"))).toBe(false);
    const off = doorDeps(home);
    expect(await cmdDoor(off.d, ["off"])).toBe(EXIT.REFUSED);
    expect(off.io.stderr.join("\n")).toContain("collie door off --instance <name>");
    expect(existsSync(join(state("collie-next"), "door"))).toBe(false);
  });

  test("--instance collie-next writes the switch in next's state folder and not in the default one", async () => {
    const { home, state } = lanes(["collie", "collie-next"]);
    const { io, d } = doorDeps(home);
    expect(await cmdDoor(d, ["on", "--instance", "collie-next"])).toBe(EXIT.OK);
    expect(readDoorSwitch(state("collie-next")).on).toBe(true);
    expect(existsSync(join(state("collie"), "door"))).toBe(false);
    expect(io.stdout[0]).toBe(`The local door of instance "collie-next" is on: ${join(state("collie-next"), "door", "sock")}`);
    expect(io.stdout.join("\n")).toContain("collie door off --instance collie-next");
    const off = doorDeps(home);
    expect(await cmdDoor(off.d, ["--instance=collie-next", "off"])).toBe(EXIT.OK);
    expect(readDoorSwitch(state("collie-next")).on).toBe(false);
    expect(off.io.stdout[0]).toStartWith('The local door of instance "collie-next" is off:');
  });

  test("the flag beats a COLLIE_INSTANCE and a COLLIE_STATE_DIR exported for another lane", async () => {
    const { home, state } = lanes(["collie", "collie-next", "collie-tmux"]);
    const { d } = doorDeps(home, { COLLIE_INSTANCE: "tmux", COLLIE_PORT: "8790", COLLIE_STATE_DIR: state("collie-tmux") });
    expect(await cmdDoor(d, ["on", "--instance", "collie-next"])).toBe(EXIT.OK);
    expect(readDoorSwitch(state("collie-next")).on).toBe(true);
    expect(readDoorSwitch(state("collie-tmux")).on).toBe(false);
  });

  test("--instance collie names the unsuffixed instance", async () => {
    const { home, state } = lanes(["collie", "collie-next"]);
    const { io, d } = doorDeps(home, { COLLIE_INSTANCE: "next", COLLIE_PORT: "8789" });
    expect(await cmdDoor(d, ["on", "--instance", "collie"])).toBe(EXIT.OK);
    expect(io.stdout[0]).toStartWith('The local door of instance "collie" is on:');
    expect(readDoorSwitch(state("collie")).on).toBe(true);
    expect(readDoorSwitch(state("collie-next")).on).toBe(false);
    expect(io.stdout.join("\n")).toContain("collie door off --instance collie");
  });

  test("an unknown instance is refused and nothing is written", async () => {
    const { home, state } = lanes(["collie", "collie-next"]);
    for (const verb of ["on", "off", "status"]) {
      const { io, d } = doorDeps(home);
      expect(await cmdDoor(d, [verb, "--instance", "nxt"])).toBe(EXIT.USAGE);
      expect(io.stderr).toEqual(['error: no instance "nxt" here. An instance is named collie, or collie- and a word, for example collie-nxt. Instances here: collie, collie-next.']);
    }
    expect(existsSync(join(state("collie"), "door"))).toBe(false);
    expect(existsSync(join(state("collie-next"), "door"))).toBe(false);
  });

  test("a short word is refused, and the refusal names the full name; `default` is no name", async () => {
    const { home, state } = lanes(["collie", "collie-next"]);
    const { io, d } = doorDeps(home);
    expect(await cmdDoor(d, ["on", "--instance", "next"])).toBe(EXIT.USAGE);
    expect(io.stderr).toEqual(['error: no instance "next" here. Its name is collie-next: use --instance collie-next. Instances here: collie, collie-next.']);
    const old = doorDeps(home);
    expect(await cmdDoor(old.d, ["on", "--instance", "default"])).toBe(EXIT.USAGE);
    expect(old.io.stderr).toEqual(['error: no instance "default" here. The first instance is named collie: use --instance collie. Instances here: collie, collie-next.']);
    expect(existsSync(join(state("collie-next"), "door"))).toBe(false);
  });

  test("with one instance, door on needs no name", async () => {
    const { home, state } = lanes(["collie"]);
    const { io, d } = doorDeps(home);
    expect(await cmdDoor(d, ["on"])).toBe(EXIT.OK);
    expect(readDoorSwitch(state("collie")).on).toBe(true);
    expect(io.stdout[0]).toStartWith('The local door of instance "collie" is on:');
    expect(io.stdout.join("\n")).toContain("Turn it off with: collie door off");
    expect(io.stdout.join("\n")).not.toContain("--instance");
  });

  test("COLLIE_INSTANCE in the environment names the instance, so two instances need no flag", async () => {
    const { home, state } = lanes(["collie", "collie-next"]);
    const { io, d } = doorDeps(home, { COLLIE_INSTANCE: "next", COLLIE_PORT: "8789" });
    expect(await cmdDoor(d, ["on"])).toBe(EXIT.OK);
    expect(io.stdout[0]).toStartWith('The local door of instance "collie-next" is on:');
    expect(readDoorSwitch(state("collie-next")).on).toBe(true);
  });

  test("status with no name prints each instance", async () => {
    const { home, state } = lanes(["collie", "collie-next", "collie-tmux"]);
    expect(await cmdDoor(doorDeps(home).d, ["on", "--instance", "collie-tmux"])).toBe(EXIT.OK);
    const { io, d } = doorDeps(home);
    expect(await cmdDoor(d, ["status"])).toBe(EXIT.OK);
    expect(io.stdout).toEqual(['local door of instance "collie": off', 'local door of instance "collie-next": off', 'local door of instance "collie-tmux": on, but closed: no Collie runs for this instance']);
    const asJson = doorDeps(home);
    expect(await cmdDoor(asJson.d, ["status", "--json"])).toBe(EXIT.OK);
    expect(asJson.io.stdout.map((line) => parseJsonObject(line)?.instance)).toEqual(["collie", "collie-next", "collie-tmux"]);
    expect(parseJsonObject(asJson.io.stdout[2] ?? "")).toMatchObject({ on: true, socket: join(state("collie-tmux"), "door", "sock") });
  });

  test("status with a name prints that instance only", async () => {
    const { home } = lanes(["collie", "collie-next"]);
    const { io, d } = doorDeps(home);
    expect(await cmdDoor(d, ["status", "--instance", "collie-next"])).toBe(EXIT.OK);
    expect(io.stdout).toEqual(['local door of instance "collie-next": off']);
  });

  test("the answer names the instance, in every verb and in the JSON form", async () => {
    const { home } = lanes(["collie", "collie-next"]);
    for (const verb of ["on", "off", "status"]) {
      const { io, d } = doorDeps(home);
      expect(await cmdDoor(d, [verb, "--instance", "collie-next"])).toBe(EXIT.OK);
      expect(io.stdout[0]).toContain('instance "collie-next"');
      const asJson = doorDeps(home);
      expect(await cmdDoor(asJson.d, [verb, "--instance", "collie-next", "--json"])).toBe(EXIT.OK);
      expect(parseJsonObject(asJson.io.stdout[0] ?? "")).toMatchObject({ instance: "collie-next" });
    }
  });

  test("an instance with no COLLIE_STATE_DIR of its own is refused: its folder is the default instance's", async () => {
    const { home } = lanes(["collie", "collie-next"], ["collie-next"]);
    const { io, d } = doorDeps(home);
    expect(await cmdDoor(d, ["on", "--instance", "collie-next"])).toBe(EXIT.REFUSED);
    expect(io.stderr.join("\n")).toContain("has no COLLIE_STATE_DIR of its own");
    expect(existsSync(join(home, ".local", "state", "collie", "door"))).toBe(false);
    const all = doorDeps(home);
    expect(await cmdDoor(all.d, ["status"])).toBe(EXIT.OK);
    expect(all.io.stdout[1]).toContain('instance "collie-next": unknown, instance "collie-next" has no COLLIE_STATE_DIR of its own');
  });

  test("the lock, the agent pane and the platform rule are checked for the named instance", async () => {
    const locked = lanes(["collie", "collie-next"]);
    const nextEnv = join(locked.home, ".config", "herdr", "plugins", "config", "herdr.collie-next", ".env");
    writeFileSync(nextEnv, `COLLIE_PORT=8789\nCOLLIE_STATE_DIR=${locked.state("collie-next")}\nCOLLIE_DOOR=off\n`, { mode: 0o600 });
    const a = doorDeps(locked.home);
    expect(await cmdDoor(a.d, ["on", "--instance", "collie-next"])).toBe(EXIT.REFUSED);
    expect(a.io.stderr.join("\n")).toContain('.env of instance "collie-next" locks the local door shut');
    expect(a.io.stderr.join("\n")).toContain("collie door on --instance collie-next");
    expect(await cmdDoor(doorDeps(locked.home).d, ["on", "--instance", "collie"])).toBe(EXIT.OK);

    const seen: (string | null)[] = [];
    const pane = lanes(["collie", "collie-next"]);
    const b = doorDeps(pane.home, {}, {
      panePlace: (ctx) => {
        seen.push(ctx.instance);
        return Promise.resolve({ kind: "agent" as const, paneId: "w1:p1", session: "default" });
      },
    });
    expect(await cmdDoor(b.d, ["on", "--instance", "collie-next"])).toBe(EXIT.REFUSED);
    expect(seen).toEqual(["collie-next"]);
    expect(readDoorSwitch(pane.state("collie-next")).on).toBe(false);

    const c = doorDeps(pane.home, {}, { platform: "darwin" });
    expect(await cmdDoor(c.d, ["on", "--instance", "collie-next"])).toBe(EXIT.REFUSED);
    expect(readDoorSwitch(pane.state("collie-next")).on).toBe(false);
  });

  test("a flag with no name is a usage error", async () => {
    const { home } = lanes(["collie", "collie-next"]);
    const { io, d } = doorDeps(home);
    expect(await cmdDoor(d, ["on", "--instance"])).toBe(EXIT.USAGE);
    expect(io.stderr[0]).toContain("--instance needs a name");
  });
});

describe("the door verb through the program, on a scratch home", () => {
  const saved = { PATH: process.env.PATH, HOME: process.env.HOME, COLLIE_INSTANCE: process.env.COLLIE_INSTANCE, COLLIE_PORT: process.env.COLLIE_PORT, COLLIE_STATE_DIR: process.env.COLLIE_STATE_DIR, HERDR_PLUGIN_CONFIG_DIR: process.env.HERDR_PLUGIN_CONFIG_DIR };
  afterEach(() => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  test("an unknown name exits 2 with the list, no name on two instances refuses, and status reads each", async () => {
    const { home } = lanes(["collie", "collie-next"]);
    process.env.HOME = home;
    // No PATH, so the default lane never asks a real `herdr` for its config folder.
    process.env.PATH = "";
    for (const key of ["COLLIE_INSTANCE", "COLLIE_PORT", "COLLIE_STATE_DIR", "HERDR_PLUGIN_CONFIG_DIR"]) delete process.env[key];
    const unknown = capture();
    expect(await run(["door", "on", "--instance", "nxt"], unknown, COMMANDS)).toBe(EXIT.USAGE);
    expect(unknown.stderr).toEqual(['error: no instance "nxt" here. An instance is named collie, or collie- and a word, for example collie-nxt. Instances here: collie, collie-next.']);
    const bare = capture();
    expect(await run(["door", "off"], bare, COMMANDS)).toBe(EXIT.REFUSED);
    expect(bare.stderr.join("\n")).toContain("collie, collie-next");
    const all = capture();
    expect(await run(["door", "status"], all, COMMANDS)).toBe(EXIT.OK);
    expect(all.stdout).toEqual(['local door of instance "collie": off', 'local door of instance "collie-next": off']);
  });

  test("the help names the flag", () => {
    expect(DOOR_USAGE).toBe("usage: collie door on|off|status [--instance <name>] [--json]");
    expect(COMMANDS.find((c) => c.name === "door")?.usage?.()).toEqual([DOOR_USAGE]);
  });
});
