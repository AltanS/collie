import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { bridgeInstanceName } from "../bridge/instance-name.ts";
import { loadContext, type Environment } from "./context.ts";
import { capture } from "./fakes.ts";
import { EXIT } from "./io.ts";
import { isOurBridge } from "./lifecycle.ts";
import { run } from "./program.ts";
import { bridgeCommand, serviceSpec, unitName } from "./unit.ts";
import { runnerEnv } from "./update.ts";

// ADR 0194: which instance a process is, is decided by 1.31.0's rule over the short word; the full
// name is only the spelling at the edges. Whole `loadContext` runs over a scratch HOME.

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

const ambientWith = (env: Environment): Environment => ({ HOME: home, XDG_CONFIG_HOME: join(home, ".config"), XDG_STATE_HOME: join(home, ".local", "state"), ...env });

function load(env: Environment, followSlip = false) {
  const notes: string[] = [];
  const ctx = loadContext((l) => notes.push(l), { ambient: ambientWith(env), followSlip });
  return { ctx, notes };
}

describe("review finding 1: a member made by `crew add --instance`", () => {
  // The layout `crew add --instance collie-hc` leaves on a member (cli/remote.ts configureScript):
  // the member's folder is the unsuffixed `herdr.collie`, and its `.env` says `COLLIE_INSTANCE=hc`.
  test("the CLI and the bridge both read collie-hc, with 1.31.0's unit, matcher and runner values", () => {
    const dir = instanceDir("collie", "COLLIE_PORT=9000\nCOLLIE_INSTANCE=hc\n");
    const { ctx } = load({ HERDR_PLUGIN_CONFIG_DIR: dir });
    expect(ctx.instance).toBe("collie-hc");
    expect(load({}).ctx.instance).toBe("collie-hc");
    expect(bridgeInstanceName({ raw: "hc", configDir: dir, home, fileExists: () => true }).name).toBe("collie-hc");
    expect(unitName(ctx.instance)).toBe("collie-hc");
    const spec = serviceSpec(ctx);
    expect(isOurBridge(bridgeCommand(spec).join(" "), spec.binary, ctx.instance)).toBe(true);
    expect(bridgeCommand(spec).slice(-2)).toEqual(["--instance", "hc"]);
    expect(runnerEnv(ctx.env).COLLIE_INSTANCE).toBe("hc");
  });
});

describe("the one guard: a full name written into COLLIE_INSTANCE", () => {
  test("in the file, under the injected folder: an ordinary verb stops with the fix and the file", () => {
    const dir = instanceDir("collie-next", "COLLIE_PORT=8788\nCOLLIE_INSTANCE=collie-next\n");
    expect(() => load({ HERDR_PLUGIN_CONFIG_DIR: dir })).toThrow(
      `COLLIE_INSTANCE takes the short word, the part after \`collie-\`. In ${join(dir, ".env")}, write \`COLLIE_INSTANCE=next\`, not \`collie-next\`.`,
    );
  });
  test("in the shell: the existing no-config stop gains the fix", () => {
    instanceDir("collie-next", "COLLIE_PORT=8788\n");
    expect(() => load({ COLLIE_INSTANCE: "collie-next" })).toThrow(
      "COLLIE_INSTANCE takes the short word, the part after `collie-`. Set `COLLIE_INSTANCE=next`, not `collie-next`, or use `--instance collie-next`.",
    );
  });
  test("the first instance, in the file: remove that line", () => {
    const dir = instanceDir("collie", "COLLIE_PORT=8787\nCOLLIE_INSTANCE=collie\n");
    expect(() => load({})).toThrow(`COLLIE_INSTANCE takes the short word, the part after \`collie-\`, and the first instance has none. In ${join(dir, ".env")}, remove the line \`COLLIE_INSTANCE=collie\`.`);
  });
  test("the bridge start, the hooks and the statusline (followSlip) run as the folder's instance, with one line", () => {
    const dir = instanceDir("collie-next", "COLLIE_PORT=8788\nCOLLIE_INSTANCE=collie-next\n");
    const { ctx, notes } = load({ HERDR_PLUGIN_CONFIG_DIR: dir }, true);
    expect(ctx.instance).toBe("collie-next");
    expect(ctx.env.COLLIE_INSTANCE).toBe("next");
    expect(notes.filter((n) => n.includes("takes the short word"))).toHaveLength(1);
    instanceDir("collie-other", "COLLIE_PORT=8790\n");
    expect(load({ COLLIE_INSTANCE: "collie-other" }, true).ctx.instance).toBe("collie-other");
  });
  test("an install 1.31.0 really ran under the doubled name: nothing stops, every name is 1.31.0's", () => {
    const dir = instanceDir("collie-x", "COLLIE_PORT=8788\nCOLLIE_INSTANCE=collie-x\n");
    mkdirSync(join(home, ".config", "systemd", "user"), { recursive: true });
    writeFileSync(join(home, ".config", "systemd", "user", "collie-collie-x.service"), "[Unit]\n");
    for (const followSlip of [false, true]) {
      const { ctx } = load({ HERDR_PLUGIN_CONFIG_DIR: dir }, followSlip);
      expect(ctx.instance).toBe("collie-collie-x");
      expect(ctx.env.COLLIE_INSTANCE).toBe("collie-x");
      expect(ctx.handlerFile).toBe(join(dir, "tailscale-managed-handler-collie-x"));
    }
    expect(bridgeInstanceName({ raw: "collie-x", configDir: dir, home, fileExists: existsSync })).toEqual({ name: "collie-collie-x", warning: null });
  });
  test("not the guard's case: 1.31.0's reading stands (an old short word that starts with collie)", () => {
    const dir = instanceDir("collie-collie-x", "COLLIE_PORT=8802\nCOLLIE_INSTANCE=collie-x\n");
    expect(load({ HERDR_PLUGIN_CONFIG_DIR: dir }).ctx.instance).toBe("collie-collie-x");
  });
});

describe("lab finding 7: the bridge start says the slip once", () => {
  test("the line in the file, also in the unit's environment (EnvironmentFile): one sentence, the file's, and no shadow note", () => {
    const dir = instanceDir("collie-next", "COLLIE_PORT=8788\nCOLLIE_INSTANCE=collie-next\n");
    const { ctx, notes } = load({ HERDR_PLUGIN_CONFIG_DIR: dir, COLLIE_INSTANCE: "collie-next" }, true);
    expect(ctx.instance).toBe("collie-next");
    expect(notes.filter((line) => line.includes("takes the short word"))).toEqual([
      `note: COLLIE_INSTANCE takes the short word, the part after \`collie-\`. In ${join(dir, ".env")}, write \`COLLIE_INSTANCE=next\`, not \`collie-next\`.`,
    ]);
    expect(notes.filter((line) => line.includes("shadowed"))).toEqual([]);
  });
  test("the slip only in the environment: one sentence, the environment's", () => {
    const dir = instanceDir("collie-next", "COLLIE_PORT=8788\n");
    const { ctx, notes } = load({ HERDR_PLUGIN_CONFIG_DIR: dir, COLLIE_INSTANCE: "collie-next" }, true);
    expect(ctx.instance).toBe("collie-next");
    expect(notes.filter((line) => line.includes("takes the short word"))).toEqual([
      "note: COLLIE_INSTANCE takes the short word, the part after `collie-`. Set `COLLIE_INSTANCE=next`, not `collie-next`, or use `--instance collie-next`.",
    ]);
  });
});

describe("--instance <full name> on any verb that acts on an instance (through the real command table)", () => {
  const KEYS = ["HOME", "XDG_CONFIG_HOME", "XDG_STATE_HOME", "COLLIE_INSTANCE", "HERDR_PLUGIN_CONFIG_DIR", "COLLIE_PORT", "COLLIE_STATE_DIR"] as const;
  let saved: Record<string, string | undefined> = {};
  beforeEach(() => {
    saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
    for (const k of KEYS) delete process.env[k];
    Object.assign(process.env, ambientWith({}));
  });
  afterEach(() => {
    for (const k of KEYS) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  });

  test("`config show --instance collie-next` runs as COLLIE_INSTANCE=next; a short word is refused with the list", async () => {
    instanceDir("collie", "COLLIE_PORT=18961\n");
    instanceDir("collie-next", "COLLIE_PORT=18962\nCOLLIE_INSTANCE=next\n");
    const ok = capture();
    expect(await run(["config", "show", "--instance", "collie-next"], ok)).toBe(EXIT.OK);
    expect(ok.stdout.join("\n")).toContain("18962");
    expect(process.env.COLLIE_INSTANCE).toBeUndefined();
    const bad = capture();
    expect(await run(["config", "show", "--instance", "next"], bad)).toBe(EXIT.USAGE);
    expect(bad.stderr).toEqual(['error: no instance "next" here. Its name is collie-next: use --instance collie-next. Instances here: collie, collie-next.']);
  });
});
