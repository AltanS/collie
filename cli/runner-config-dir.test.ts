import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { childEnvOf, runnerEnvVars } from "../bridge/update.ts";
import { type CliContext, type Environment, loadContext } from "./context.ts";
import { isolateTestProcess } from "./test-isolation.ts";
import { HOST } from "../bridge/host.ts";
import { bridgeProcessEnvironment, execBridgeEnvironment } from "./lifecycle.ts";
import { bridgeEnvironment, serviceSpec, unitName } from "./unit.ts";

// THE RUNNER RESOLVES WHAT THE PROCESS THAT ASKED RESOLVED (VM lab 2026-12-01, finding 2).
//
// The detached update runner gets the config folder its asker resolved, as `HERDR_PLUGIN_CONFIG_DIR`
// (`runnerEnvVars`). An injected folder WINS in `resolveConfigDir`: it skips Herdr's answer, the
// conventional folder and the legacy `~/.config/collie`. So for every layout that works today the
// runner must land where 1.31.0's runner landed, and only the broken one may move. Proved on a scratch
// HOME through the real `loadContext`, never by reading: per layout, the asker's context; the runner
// as 1.31.0 started it (the instance keys alone); the runner as this build starts it (keys + folder).
//
// The asker's environment is the shell's or the bridge's. Both hops forward the same keys from the
// same facts (`cli/update.test.ts`, "a member `crew add --instance` made …"); the bridge's own env also
// holds `HERDR_PLUGIN_CONFIG_DIR`, which 1.31.0 did not forward, so the 1.31.0 column is the same
// for both. Windows takes a release install only and resolves with this same code (no Herdr there):
// its layout is the binary install's row, and its runner is the fork tier, whose whole environment is
// `runnerEnv` (`cli/update.test.ts`, "the setsid child gets the folder too"). The win32 branches of
// `loadContext` cannot run on this host; that half stays unproven here.

// No test here may reach the real Herdr or a real config (staging's rule, `cli/test-isolation.ts`).
isolateTestProcess("collie-runner-config-dir-iso-");

const scratch = mkdtempSync(join(tmpdir(), "collie-runner-config-dir-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

/** What the runner resolved, in the five fields that decide which instance an update touches. */
interface Resolved {
  readonly configDir: string;
  /** The full name (ADR 0194). */
  readonly instance: string;
  readonly unit: string;
  readonly stateDir: string;
  readonly port: number;
  /** The legacy note `resolveConfigDir` computes beside the folder. */
  readonly legacyNote: boolean;
}

/** `loadContext` over `ambient`, as a runner process would resolve it; a refusal is the error text. */
function resolve(ambient: Environment): Resolved | string {
  const warnings: string[] = [];
  let ctx: CliContext;
  try {
    ctx = loadContext((line) => warnings.push(line), { ambient });
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
  return {
    configDir: ctx.configDir,
    instance: ctx.instance,
    unit: unitName(ctx.instance),
    stateDir: ctx.stateDir,
    port: ctx.port,
    legacyNote: warnings.some((line) => line.startsWith("note: ignoring legacy")),
  };
}

let n = 0;
/** A fresh HOME with the given `.env` files (paths relative to it), and an empty PATH folder. */
function home(envs: Record<string, string>) {
  const h = join(scratch, `home-${String(++n)}`);
  const bin = join(h, "empty-bin");
  mkdirSync(bin, { recursive: true });
  for (const [rel, text] of Object.entries(envs)) {
    mkdirSync(join(h, rel, ".."), { recursive: true });
    writeFileSync(join(h, rel), text, { mode: 0o600 });
  }
  return { home: h, path: bin, at: (rel: string) => join(h, rel) };
}

const HERDR = ".config/herdr/plugins/config";

/** Asker, 1.31.0's runner, this build's runner, for one layout. */
function table(ambient: Environment) {
  const asker = loadContext(() => undefined, { ambient });
  const base = { HOME: ambient.HOME ?? "", PATH: ambient.PATH ?? "" };
  const old = resolve({ ...base, ...runnerEnvVars({ env: asker.env, configDir: null }) });
  const now = resolve({ ...base, ...runnerEnvVars({ env: asker.env, configDir: asker.configDir }) });
  const want: Resolved = {
    configDir: asker.configDir,
    instance: asker.instance,
    unit: unitName(asker.instance),
    stateDir: asker.stateDir,
    port: asker.port,
    legacyNote: false,
  };
  return { asker: want, old, now };
}

describe("the update runner resolves the instance that asked, in every layout", () => {
  test("the first instance in herdr.collie: the same before and now", () => {
    const h = home({ [`${HERDR}/herdr.collie/.env`]: "COLLIE_PORT=8787\nCOLLIE_MUX=tmux\n" });
    const t = table({ HOME: h.home, PATH: h.path });
    expect(t.asker).toMatchObject({ configDir: h.at(`${HERDR}/herdr.collie`), instance: "collie", unit: "collie", port: 8787 });
    expect(t.old).toEqual(t.asker);
    expect(t.now).toEqual(t.asker);
  });

  test("a named instance in herdr.collie-next, from a shell and from its bridge: the same before and now", () => {
    const h = home({
      [`${HERDR}/herdr.collie/.env`]: "COLLIE_PORT=8787\n",
      [`${HERDR}/herdr.collie-next/.env`]: `COLLIE_INSTANCE=next\nCOLLIE_PORT=8788\nCOLLIE_STATE_DIR=${join(scratch, "state-next")}\n`,
    });
    const folder = h.at(`${HERDR}/herdr.collie-next`);
    for (const ambient of [
      { HOME: h.home, PATH: h.path, COLLIE_INSTANCE: "next" },
      // The bridge's environment as `_exec-bridge` sets it from the unit.
      { HOME: h.home, PATH: h.path, COLLIE_INSTANCE: "next", COLLIE_PORT: "8788", HERDR_PLUGIN_CONFIG_DIR: folder },
    ]) {
      const t = table(ambient);
      expect(t.asker).toMatchObject({ configDir: folder, instance: "collie-next", unit: "collie-next", port: 8788, stateDir: join(scratch, "state-next") });
      expect(t.old).toEqual(t.asker);
      expect(t.now).toEqual(t.asker);
    }
  });

  test("a binary install with ~/.config/collie/.env (and Windows, which resolves the same way): the same before and now", () => {
    const h = home({ ".config/collie/.env": "COLLIE_PORT=8790\n" });
    const t = table({ HOME: h.home, PATH: h.path });
    expect(t.asker).toMatchObject({ configDir: h.at(".config/collie"), instance: "collie", unit: "collie", port: 8790 });
    expect(t.old).toEqual(t.asker);
    expect(t.now).toEqual(t.asker);
  });

  test("the first instance beside a leftover legacy .env: the same folder, and the legacy note as before", () => {
    const h = home({ [`${HERDR}/herdr.collie/.env`]: "COLLIE_PORT=8787\n", ".config/collie/.env": "COLLIE_PORT=9999\n" });
    const t = table({ HOME: h.home, PATH: h.path });
    const withNote = { ...t.asker, legacyNote: true };
    expect(t.asker.configDir).toBe(h.at(`${HERDR}/herdr.collie`));
    expect(t.old).toEqual(withNote);
    expect(t.now).toEqual(withNote);
  });

  test("a member `crew add --instance hc` made: 1.31.0's runner refused, this build's resolves the member", () => {
    const h = home({ [`${HERDR}/herdr.collie/.env`]: "COLLIE_HOST=0.0.0.0\nCOLLIE_PORT=8787\nCOLLIE_MUX=tmux\nCOLLIE_INSTANCE=hc\n" });
    const folder = h.at(`${HERDR}/herdr.collie`);
    // The member's bridge, as its unit starts it (the lab's `collie-hc.service`).
    const t = table({ HOME: h.home, PATH: h.path, COLLIE_INSTANCE: "hc", COLLIE_PORT: "8787", HERDR_PLUGIN_CONFIG_DIR: folder });
    expect(t.asker).toMatchObject({ configDir: folder, instance: "collie-hc", unit: "collie-hc", port: 8787 });
    expect(t.old).toContain(`COLLIE_INSTANCE="hc" but no config at ${h.at(`${HERDR}/herdr.collie-hc/.env`)}`);
    expect(t.old).toContain("Refusing to fall back to another instance's config.");
    expect(t.now).toEqual(t.asker);
  });

  test("that member's `collie update` typed in a shell resolves it with no variable at all", () => {
    // The way a member still on 1.31.0 takes this fix by itself: its checkout updates in place, and the
    // `_apply-update` child inherits the shell's environment, so no runner hop is involved.
    const h = home({ [`${HERDR}/herdr.collie/.env`]: "COLLIE_PORT=8787\nCOLLIE_MUX=tmux\nCOLLIE_INSTANCE=hc\n" });
    const shell = resolve({ HOME: h.home, PATH: h.path });
    expect(shell).toMatchObject({ configDir: h.at(`${HERDR}/herdr.collie`), instance: "collie-hc", unit: "collie-hc", port: 8787 });
    // With both variables named, the same answer.
    expect(resolve({ HOME: h.home, PATH: h.path, COLLIE_INSTANCE: "hc", HERDR_PLUGIN_CONFIG_DIR: h.at(`${HERDR}/herdr.collie`) })).toEqual(shell);
  });
});

// THE BRIDGE'S ENVIRONMENT AND THE RUNNER'S VALUES AGREE (the merge onto the instance full name,
// decision 4). The runner's `--setenv` values are the fix branch's (`runnerEnvVars`), the short word in
// `COLLIE_INSTANCE`; the environment the bridge inherits is staging's rule (`bridgeEnvironment` in the
// unit, then `bridgeProcessEnvironment` in `_exec-bridge`). Per layout: the unit `collie start` writes
// for the instance, the bridge's process environment after `_exec-bridge`, the runner's values from it
// and the bridge's folder, and the runner's resolution through this build's `loadContext`.
describe("the runner started by the bridge resolves the bridge's own instance, in every layout", () => {
  function chain(asker: CliContext, base: { readonly HOME: string; readonly PATH: string }) {
    const unit: Environment = { ...base, ...bridgeEnvironment(serviceSpec(asker, "", HOST)) };
    const bridgeCtx = loadContext(() => undefined, { ambient: unit, followSlip: true });
    const bridgeEnv = bridgeProcessEnvironment(unit, execBridgeEnvironment(bridgeCtx, "", HOST));
    const values = runnerEnvVars({ env: bridgeEnv, configDir: bridgeCtx.configDir });
    return { values, runner: resolve({ ...base, ...values }) };
  }
  const want = (ctx: CliContext): Resolved => ({ configDir: ctx.configDir, instance: ctx.instance, unit: unitName(ctx.instance), stateDir: ctx.stateDir, port: ctx.port, legacyNote: false });

  test("first instance, named instance, binary install, legacy leftover, `crew add --instance` member", () => {
    const layouts: { readonly envs: Record<string, string>; readonly ambient: (h: ReturnType<typeof home>) => Environment; readonly short: string | undefined; readonly legacyNote?: boolean }[] = [
      { envs: { [`${HERDR}/herdr.collie/.env`]: "COLLIE_PORT=8787\nCOLLIE_MUX=tmux\n" }, ambient: () => ({}), short: undefined },
      {
        envs: { [`${HERDR}/herdr.collie/.env`]: "COLLIE_PORT=8787\n", [`${HERDR}/herdr.collie-next/.env`]: `COLLIE_INSTANCE=next\nCOLLIE_PORT=8788\nCOLLIE_STATE_DIR=${join(scratch, "state-next-2")}\n` },
        ambient: () => ({ COLLIE_INSTANCE: "next" }),
        short: "next",
      },
      { envs: { ".config/collie/.env": "COLLIE_PORT=8790\n" }, ambient: () => ({}), short: undefined },
      { envs: { [`${HERDR}/herdr.collie/.env`]: "COLLIE_PORT=8787\n", ".config/collie/.env": "COLLIE_PORT=9999\n" }, ambient: () => ({}), short: undefined, legacyNote: true },
      {
        envs: { [`${HERDR}/herdr.collie/.env`]: "COLLIE_HOST=0.0.0.0\nCOLLIE_PORT=8787\nCOLLIE_MUX=tmux\nCOLLIE_INSTANCE=hc\n" },
        ambient: () => ({}),
        short: "hc",
      },
    ];
    for (const layout of layouts) {
      const h = home(layout.envs);
      const base = { HOME: h.home, PATH: h.path };
      const asker = loadContext(() => undefined, { ambient: { ...base, ...layout.ambient(h) } });
      const { values, runner } = chain(asker, base);
      // Stored and passed forms: the short word, or none for the first instance; the folder as a path.
      expect(values.COLLIE_INSTANCE).toBe(layout.short);
      expect(values.HERDR_PLUGIN_CONFIG_DIR).toBe(asker.configDir);
      expect(runner).toEqual({ ...want(asker), legacyNote: layout.legacyNote === true });
    }
  });
});

// EVERY CHILD OF A CLI RUN RESOLVES THE RUN'S OWN INSTANCE (round 5, `childEnvOf`, merged onto the
// instance full name). The child's environment keeps the short word in `COLLIE_INSTANCE` (staging's
// rule) and gets the folder whenever it names an instance. Per layout of the table above.
describe("a child started with childEnvOf resolves the asker's instance, in every layout", () => {
  test("first instance, named instance, binary install, legacy leftover, `crew add --instance` member", () => {
    const layouts: { readonly envs: Record<string, string>; readonly ambient: Environment; readonly short: string | undefined; readonly folder: boolean; readonly legacyNote?: boolean }[] = [
      { envs: { [`${HERDR}/herdr.collie/.env`]: "COLLIE_PORT=8787\nCOLLIE_MUX=tmux\n" }, ambient: {}, short: undefined, folder: false },
      {
        envs: { [`${HERDR}/herdr.collie/.env`]: "COLLIE_PORT=8787\n", [`${HERDR}/herdr.collie-next/.env`]: `COLLIE_INSTANCE=next\nCOLLIE_PORT=8788\nCOLLIE_STATE_DIR=${join(scratch, "state-next-3")}\n` },
        ambient: { COLLIE_INSTANCE: "next" },
        short: "next",
        folder: true,
      },
      { envs: { ".config/collie/.env": "COLLIE_PORT=8790\n" }, ambient: {}, short: undefined, folder: false },
      { envs: { [`${HERDR}/herdr.collie/.env`]: "COLLIE_PORT=8787\n", ".config/collie/.env": "COLLIE_PORT=9999\n" }, ambient: {}, short: undefined, folder: false, legacyNote: true },
      { envs: { [`${HERDR}/herdr.collie/.env`]: "COLLIE_HOST=0.0.0.0\nCOLLIE_PORT=8787\nCOLLIE_MUX=tmux\nCOLLIE_INSTANCE=hc\n" }, ambient: {}, short: "hc", folder: true },
    ];
    for (const layout of layouts) {
      const h = home(layout.envs);
      const asker = loadContext(() => undefined, { ambient: { HOME: h.home, PATH: h.path, ...layout.ambient } });
      const child = childEnvOf(asker.env, asker.configDir);
      expect(child.COLLIE_INSTANCE).toBe(layout.short);
      expect(child.HERDR_PLUGIN_CONFIG_DIR).toBe(layout.folder ? asker.configDir : undefined);
      expect(resolve(child)).toEqual({ configDir: asker.configDir, instance: asker.instance, unit: unitName(asker.instance), stateDir: asker.stateDir, port: asker.port, legacyNote: layout.legacyNote === true });
    }
  });
});
