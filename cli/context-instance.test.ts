import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { listInstances, loadContext, resolveConfigDir, type Environment } from "./context.ts";
import { chooseDoctorInstance } from "./doctor-instance.ts";

// ADR 0194, the reader: both forms are read, and the config folder in use decides. Whole `loadContext`
// runs over a scratch HOME, so the environment and the `.env` meet as they do on a real machine.

let home: string;
const cfg = (name: string) => join(home, ".config", "herdr", "plugins", "config", `herdr.${name}`);

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "collie-context-instance-"));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

function instanceDir(name: string, dotenv: string): string {
  const dir = cfg(name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, ".env"), dotenv, { mode: 0o600 });
  return dir;
}

function load(env: Environment) {
  const notes: string[] = [];
  const ambient: Environment = { HOME: home, XDG_CONFIG_HOME: join(home, ".config"), XDG_STATE_HOME: join(home, ".local", "state"), ...env };
  const ctx = loadContext((l) => notes.push(l), { ambient });
  return { ctx, notes };
}

describe("the config folder in use decides", () => {
  test("the unit's short value and the folder it injects: collie-next, no line", () => {
    const dir = instanceDir("collie-next", "COLLIE_PORT=8788\nCOLLIE_INSTANCE=next\n");
    const { ctx, notes } = load({ COLLIE_INSTANCE: "next", HERDR_PLUGIN_CONFIG_DIR: dir });
    expect(ctx.instance).toBe("collie-next");
    expect(notes.filter((n) => n.includes("COLLIE_INSTANCE"))).toEqual([]);
    // Nothing on disk moved: the ownership record keeps its 1.31.0 name.
    expect(ctx.handlerFile).toBe(join(dir, "tailscale-managed-handler-next"));
  });

  test("a full name a person wrote into the .env, beside the unit's short value: one instance, no line", () => {
    const dir = instanceDir("collie-next", "COLLIE_PORT=8788\nCOLLIE_INSTANCE=collie-next\n");
    const { ctx, notes } = load({ COLLIE_INSTANCE: "next", HERDR_PLUGIN_CONFIG_DIR: dir });
    expect(ctx.instance).toBe("collie-next");
    expect(notes).toEqual([]);
  });

  test("the value alone finds its folder, in either form", () => {
    instanceDir("collie-next", "COLLIE_PORT=8788\n");
    expect(load({ COLLIE_INSTANCE: "next" }).ctx.instance).toBe("collie-next");
    expect(load({ COLLIE_INSTANCE: "collie-next" }).ctx.instance).toBe("collie-next");
  });

  test("a value that names another instance loses to the folder, with one line", () => {
    const dir = instanceDir("collie-next", "COLLIE_PORT=8788\nCOLLIE_INSTANCE=other\n");
    const { ctx, notes } = load({ HERDR_PLUGIN_CONFIG_DIR: dir });
    expect(ctx.instance).toBe("collie-next");
    expect(notes).toEqual([`note: COLLIE_INSTANCE=other does not match the config folder ${dir}; this is the instance collie-next, as its folder says.`]);
  });

  test("the old short name collie beside the first instance: the folder settles it, no stop", () => {
    instanceDir("collie", "COLLIE_PORT=8787\n");
    const dir = instanceDir("collie-collie", "COLLIE_PORT=8790\nCOLLIE_INSTANCE=collie\n");
    expect(load({ COLLIE_INSTANCE: "collie", HERDR_PLUGIN_CONFIG_DIR: dir }).ctx.instance).toBe("collie-collie");
  });

  test("a named folder still needs its own port", () => {
    const dir = instanceDir("collie-next", "COLLIE_INSTANCE=next\n");
    expect(() => load({ HERDR_PLUGIN_CONFIG_DIR: dir })).toThrow("the instance collie-next needs an explicit COLLIE_PORT in its .env");
  });

  test("the first instance is collie, with no value anywhere", () => {
    const dir = instanceDir("collie", "COLLIE_PORT=8787\n");
    const { ctx } = load({});
    expect(ctx.instance).toBe("collie");
    expect(ctx.handlerFile).toBe(join(dir, "tailscale-managed-handler"));
  });
});

describe("no folder named for an instance: the value decides", () => {
  test("a short value in a really injected folder is read", () => {
    const dir = join(home, "own-config");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, ".env"), "COLLIE_PORT=8790\nCOLLIE_INSTANCE=lab\n", { mode: 0o600 });
    expect(load({ HERDR_PLUGIN_CONFIG_DIR: dir }).ctx.instance).toBe("collie-lab");
  });

  test("a short value in the legacy ~/.config/collie, no folder for it and nothing injected: refused, a typo included", () => {
    mkdirSync(join(home, ".config", "collie"), { recursive: true });
    writeFileSync(join(home, ".config", "collie", ".env"), "COLLIE_PORT=8790\nCOLLIE_INSTANCE=nxet\n", { mode: 0o600 });
    expect(() => load({})).toThrow(`COLLIE_INSTANCE="nxet" names no instance here: there is no ${join(cfg("collie-nxet"), ".env")}.`);
  });

  test("a value in the environment with no folder stops with the folder it looked for", () => {
    expect(() => resolveConfigDir({ env: { COLLIE_INSTANCE: "next" }, home, fileExists: () => false, askHerdr: () => null })).toThrow(
      `COLLIE_INSTANCE=next but no config at ${join(cfg("collie-next"), ".env")}`,
    );
  });

  test("two readings and both folders, with no folder injected: stops, naming both", () => {
    instanceDir("collie-x", "COLLIE_PORT=8801\n");
    instanceDir("collie-collie-x", "COLLIE_PORT=8802\n");
    expect(() => load({ COLLIE_INSTANCE: "collie-x" })).toThrow(/can name two instances here/);
  });
});

describe("typed: --instance takes the full name", () => {
  const known = () => ["collie", "collie-next"];
  test("a short word of an instance here", () => {
    expect(chooseDoctorInstance(["--instance", "next"], known)).toEqual({
      ok: false,
      message: 'error: no instance "next" here. Its name is collie-next: use --instance collie-next. Instances here: collie, collie-next.',
      fullName: "collie-next",
    });
  });
  test("default", () => {
    expect(chooseDoctorInstance(["--instance", "default"], known)).toEqual({
      ok: false,
      message: 'error: no instance "default" here. The first instance is named collie: use --instance collie. Instances here: collie, collie-next.',
    });
  });
  test("a word that is no instance", () => {
    expect(chooseDoctorInstance(["--instance=work"], known)).toEqual({
      ok: false,
      message: 'error: no instance "work" here. An instance is named collie, or collie- and a word, for example collie-work. Instances here: collie, collie-next.',
    });
  });
  test("an empty value is refused, never read as the first instance", () => {
    expect(chooseDoctorInstance(["--instance="], known).ok).toBe(false);
  });
  test("the full names pass, and the list is by full name", () => {
    expect(chooseDoctorInstance(["--instance", "collie-next"], known)).toEqual({ ok: true, instance: "collie-next", rest: [] });
    expect(chooseDoctorInstance(["--instance", "collie"], known)).toEqual({ ok: true, instance: "collie", rest: [] });
    const root = join("/h", ".config", "herdr", "plugins", "config");
    const files = new Set([join(root, "herdr.collie", ".env"), join(root, "herdr.collie-next", ".env")]);
    expect(listInstances("/h", (p) => files.has(p), () => ["herdr.collie", "herdr.collie-next"])).toEqual(["collie", "collie-next"]);
  });
});
