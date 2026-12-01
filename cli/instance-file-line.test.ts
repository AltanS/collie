import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { bridgeInstanceName } from "../bridge/instance-name.ts";
import { loadContext, type Environment } from "./context.ts";
import { capture } from "./fakes.ts";
import { EXIT } from "./io.ts";
import { run } from "./program.ts";

// ADR 0194, the stored form: in this release an instance `.env` FILE holds only the 1.31.0 form, the
// short word or no line. A full name there is refused by every verb that loads the context, except
// the few that must run on a broken config. The process environment still takes both forms.

let home: string;
const cfg = (name: string) => join(home, ".config", "herdr", "plugins", "config", `herdr.${name}`);

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "collie-instance-file-line-"));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

function instanceDir(name: string, dotenv: string): string {
  const dir = cfg(name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, ".env"), dotenv, { mode: 0o600 });
  return dir;
}

function ambientWith(env: Environment): Environment {
  return { HOME: home, XDG_CONFIG_HOME: join(home, ".config"), XDG_STATE_HOME: join(home, ".local", "state"), ...env };
}

function load(env: Environment, fileInstance?: "refuse" | "warn") {
  const notes: string[] = [];
  const ctx = loadContext((l) => notes.push(l), fileInstance === undefined ? { ambient: ambientWith(env) } : { ambient: ambientWith(env), fileInstance });
  return { ctx, notes };
}

describe("a full name in the instance .env is refused, with the fix", () => {
  test("a named instance: write the short word, or remove the line", () => {
    const dir = instanceDir("collie-next", "COLLIE_PORT=8788\nCOLLIE_INSTANCE=collie-next\n");
    expect(() => load({ HERDR_PLUGIN_CONFIG_DIR: dir })).toThrow(
      `${join(dir, ".env")} holds COLLIE_INSTANCE=collie-next. Inside this file write COLLIE_INSTANCE=next, or remove the line: ` +
        "the folder already names the instance collie-next. An older Collie reads the full name as another instance.",
    );
    // The same from a shell that names the instance in either form: the file line is the problem.
    expect(() => load({ COLLIE_INSTANCE: "collie-next" })).toThrow("Inside this file write COLLIE_INSTANCE=next");
    expect(() => load({ COLLIE_INSTANCE: "next" })).toThrow("Inside this file write COLLIE_INSTANCE=next");
  });

  test("the first instance: remove the line", () => {
    const dir = instanceDir("collie", "COLLIE_PORT=8787\nCOLLIE_INSTANCE=collie\n");
    expect(() => load({})).toThrow(
      `${join(dir, ".env")} holds COLLIE_INSTANCE=collie. Inside this file remove the line: the folder already names the instance collie. ` +
        "An older Collie reads the full name as another instance.",
    );
  });

  test("a folder not named for an instance: the short word only", () => {
    const dir = join(home, "own-config");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, ".env"), "COLLIE_PORT=8790\nCOLLIE_INSTANCE=collie-lab\n", { mode: 0o600 });
    expect(() => load({ HERDR_PLUGIN_CONFIG_DIR: dir })).toThrow(
      `${join(dir, ".env")} holds COLLIE_INSTANCE=collie-lab. Inside this file write COLLIE_INSTANCE=lab. An older Collie reads the full name as another instance.`,
    );
  });

  test("warn mode (the bridge, the hooks, doctor, version, the preflight): the same sentence, and the folder's name", () => {
    const dir = instanceDir("collie-next", "COLLIE_PORT=8788\nCOLLIE_INSTANCE=collie-next\n");
    const { ctx, notes } = load({ HERDR_PLUGIN_CONFIG_DIR: dir, COLLIE_INSTANCE: "next" }, "warn");
    expect(ctx.instance).toBe("collie-next");
    expect(notes.filter((n) => n.startsWith("warning: "))).toEqual([
      `warning: ${join(dir, ".env")} holds COLLIE_INSTANCE=collie-next. Inside this file write COLLIE_INSTANCE=next, or remove the line: ` +
        "the folder already names the instance collie-next. An older Collie reads the full name as another instance.",
    ]);
  });
});

describe("what stays as it was", () => {
  test("a short value and an absent line", () => {
    const dir = instanceDir("collie-next", "COLLIE_PORT=8788\nCOLLIE_INSTANCE=next\n");
    expect(load({ HERDR_PLUGIN_CONFIG_DIR: dir }).ctx.instance).toBe("collie-next");
    writeFileSync(join(dir, ".env"), "COLLIE_PORT=8788\n", { mode: 0o600 });
    expect(load({ HERDR_PLUGIN_CONFIG_DIR: dir }).ctx.instance).toBe("collie-next");
    instanceDir("collie", "COLLIE_PORT=8787\n");
    expect(load({}).ctx.instance).toBe("collie");
  });

  test("an old short word that starts with collie reads the same in both builds", () => {
    const dir = instanceDir("collie-collie-x", "COLLIE_PORT=8802\nCOLLIE_INSTANCE=collie-x\n");
    expect(load({ HERDR_PLUGIN_CONFIG_DIR: dir }).ctx.instance).toBe("collie-collie-x");
  });

  test("the environment, not the file, still takes both forms", () => {
    instanceDir("collie-next", "COLLIE_PORT=8788\n");
    expect(load({ COLLIE_INSTANCE: "collie-next" }).ctx.instance).toBe("collie-next");
    expect(load({ COLLIE_INSTANCE: "next" }).ctx.instance).toBe("collie-next");
  });

  test("COLLIE_INSTANCE=default beside the first instance's folder is the instance 1.31.0 ran as default", () => {
    const dir = instanceDir("collie", "COLLIE_PORT=8791\nCOLLIE_INSTANCE=default\n");
    const { ctx, notes } = load({});
    expect(ctx.instance).toBe("collie-default");
    // 1.31.0's names for it, byte for byte.
    expect(ctx.handlerFile).toBe(join(dir, "tailscale-managed-handler-default"));
    expect(notes.filter((n) => n.includes("COLLIE_INSTANCE"))).toEqual([]);
    expect(bridgeInstanceName({ raw: "default", configDir: dir, injected: true, fileExists: () => true }).name).toBe("collie-default");
  });
});

describe("the bridge follows the folder with the line present, and never stops", () => {
  test("a full name or the short word in its environment: the folder's instance, no warning", () => {
    const dir = cfg("collie-next");
    for (const raw of ["collie-next", "next"]) {
      expect(bridgeInstanceName({ raw, configDir: dir, injected: true, fileExists: () => true })).toEqual({ name: "collie-next", warning: null, trusted: true });
    }
  });
});

describe("which verbs refuse and which run (through the real command table)", () => {
  const KEYS = ["HOME", "XDG_CONFIG_HOME", "XDG_STATE_HOME", "COLLIE_INSTANCE", "HERDR_PLUGIN_CONFIG_DIR", "COLLIE_PORT"] as const;
  let saved: Record<string, string | undefined> = {};
  beforeEach(() => {
    saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
  });
  afterEach(() => {
    for (const k of KEYS) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  });

  function useHome(dir: string): void {
    for (const k of KEYS) delete process.env[k];
    Object.assign(process.env, ambientWith({ HERDR_PLUGIN_CONFIG_DIR: dir }));
  }

  test("`version` runs and names the line; `url` refuses with it", async () => {
    useHome(instanceDir("collie-next", "COLLIE_PORT=18960\nCOLLIE_INSTANCE=collie-next\n"));
    const v = capture();
    expect(await run(["version"], v)).toBe(EXIT.OK);
    expect(v.stdout.join("\n")).not.toBe("");
    expect(v.stderr.join("\n")).toContain("warning: ");
    const u = capture();
    expect(await run(["url"], u)).toBe(EXIT.FAIL);
    expect(u.stdout).toEqual([]);
    expect(u.stderr.join("\n")).toContain("Inside this file write COLLIE_INSTANCE=next, or remove the line");
  });
});
