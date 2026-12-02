import { describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { hostFor } from "../bridge/host.ts";
import { type CliContext, commandOf, loadContext } from "./context.ts";
import { capture } from "./fakes.ts";
import { EXIT } from "./io.ts";
import { type Command, run } from "./program.ts";
import { isolateTestProcess } from "./test-isolation.ts";
import { unitName } from "./unit.ts";

// EVERY PRINTED COMMAND RUNS WHAT IT SAYS, AND LANDS ON THE INSTANCE IT WAS PRINTED FOR (the merge of the
// update fixes onto the instance full name, decision 2). Per layout, on a scratch HOME: the instance's
// own context, the line `commandOf` prints for it, and then the resolution that line implies, RUN
// through staging's own road: the early `--instance` flag through `run()` (its listing, `folderOnDisk`,
// the post-condition in `loadContext`), the injected folder, or the plain run. The verb is a stand-in
// named `restart` whose body only loads the context, so nothing restarts; the flag is read by the real
// command table's `restart` row, whose mark is `lane`.

const iso = isolateTestProcess("collie-printed-command-");
const configRoot = (): string => join(iso.home(), ".config", "herdr", "plugins", "config");

function write(dir: string, dotenv: string): string {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, ".env"), dotenv, { mode: 0o600 });
  return dir;
}

/** The three names that decide which instance a verb touches. */
const landing = (ctx: CliContext) => ({ configDir: ctx.configDir, stateDir: ctx.stateDir, unit: unitName(ctx.instance) });

/** The line this build prints to restart `ctx`'s instance, with this install's binary by its path. */
const printed = (ctx: CliContext): string =>
  commandOf(ctx, hostFor("linux"), { exists: existsSync, realpath: () => null }, "restart", { terminal: false });

/**
 * Runs the resolution `line` implies: `HERDR_PLUGIN_CONFIG_DIR=<folder>` in front sets that variable;
 * `--instance <name>` after the verb goes through the early flag; nothing is the plain run. Returns the
 * context the stand-in verb loaded, or the refusal the run printed.
 */
async function runLine(line: string): Promise<{ readonly ok: true; readonly ctx: CliContext } | { readonly ok: false; readonly message: string; readonly ran: boolean }> {
  const words = line.split(" ");
  const folder = words[0]?.startsWith("HERDR_PLUGIN_CONFIG_DIR=") === true ? (words.shift() ?? "").slice("HERDR_PLUGIN_CONFIG_DIR=".length) : null;
  const argv = words.slice(1); // past the binary
  let got: CliContext | null = null;
  const standIn: Command = {
    name: "restart",
    summary: "stand-in",
    instanceFlag: "lane",
    run: () => {
      got = loadContext(() => {});
      return EXIT.OK;
    },
  };
  const before = process.env.HERDR_PLUGIN_CONFIG_DIR;
  if (folder !== null) process.env.HERDR_PLUGIN_CONFIG_DIR = folder;
  try {
    const io = capture();
    const code = await run(argv, io, [standIn]);
    const loaded: CliContext | null = got;
    return code === EXIT.OK && loaded !== null ? { ok: true, ctx: loaded } : { ok: false, message: io.stderr.join("\n"), ran: loaded !== null };
  } finally {
    if (before === undefined) delete process.env.HERDR_PLUGIN_CONFIG_DIR;
    else process.env.HERDR_PLUGIN_CONFIG_DIR = before;
  }
}

/** The instance's own context, as its bridge resolves it (the unit's folder and lane in the environment). */
function own(ambient: Record<string, string>): CliContext {
  return loadContext(() => {}, { ambient: { ...process.env, ...ambient } });
}

describe("decision 2: each printed command reaches its instance", () => {
  test("the first instance in herdr.collie: the plain line, and a plain run lands there", async () => {
    const dir = write(join(configRoot(), "herdr.collie"), "COLLIE_PORT=18901\n");
    const ctx = own({});
    expect(ctx.configDir).toBe(dir);
    const line = printed(ctx);
    expect(line).toBe(`${ctx.root}/bin/collie restart`);
    expect(landing(await runLineCtx(line))).toEqual(landing(ctx));
  });

  test("a named instance in herdr.collie-next: the flag with the full name, through the early flag's road", async () => {
    write(join(configRoot(), "herdr.collie"), "COLLIE_PORT=18901\n");
    const dir = write(join(configRoot(), "herdr.collie-next"), `COLLIE_INSTANCE=next\nCOLLIE_PORT=18902\nCOLLIE_STATE_DIR=${join(iso.home(), "state-next")}\n`);
    const ctx = own({ COLLIE_INSTANCE: "next", COLLIE_PORT: "18902", HERDR_PLUGIN_CONFIG_DIR: dir });
    const line = printed(ctx);
    expect(line).toBe(`${ctx.root}/bin/collie restart --instance collie-next`);
    const reached = await runLineCtx(line);
    expect(landing(reached)).toEqual({ configDir: dir, stateDir: join(iso.home(), "state-next"), unit: "collie-next" });
    expect(reached.instance).toBe("collie-next");
  });

  test("the member `crew add --instance` made (herdr.collie, COLLIE_INSTANCE=hc): the folder line lands there", async () => {
    const dir = write(join(configRoot(), "herdr.collie"), "COLLIE_PORT=18903\nCOLLIE_INSTANCE=hc\n");
    const ctx = own({ COLLIE_INSTANCE: "hc", COLLIE_PORT: "18903", HERDR_PLUGIN_CONFIG_DIR: dir });
    const line = printed(ctx);
    expect(line).toBe(`HERDR_PLUGIN_CONFIG_DIR=${dir} ${ctx.root}/bin/collie restart`);
    expect(landing(await runLineCtx(line))).toEqual({ ...landing(ctx), unit: "collie-hc" });
    // What the flag would do here on this build (the brief keeps the folder line for this layout): the
    // listing names `herdr.collie` collie-hc by its `.env`, so `--instance collie-hc` reaches it too.
    expect(landing(await runLineCtx(`${ctx.root}/bin/collie restart --instance collie-hc`))).toEqual(landing(ctx));
  });

  test("the legacy folder beside a herdr.collie folder that holds no .env: the folder line lands there", async () => {
    mkdirSync(join(configRoot(), "herdr.collie"), { recursive: true });
    const dir = write(join(iso.home(), ".config", "collie"), "COLLIE_PORT=18904\n");
    const ctx = own({});
    expect(ctx.configDir).toBe(dir);
    const line = printed(ctx);
    expect(line).toBe(`HERDR_PLUGIN_CONFIG_DIR=${dir} ${ctx.root}/bin/collie restart`);
    expect(landing(await runLineCtx(line))).toEqual(landing(ctx));
  });

  test("a folder Herdr answered that is neither conventional nor legacy: the folder line lands there", async () => {
    const elsewhere = write(join(iso.home(), "herdr-says"), "COLLIE_PORT=18905\n");
    // A stand-in `herdr` on PATH that answers that folder; the real one is never on PATH here.
    const bin = join(iso.home(), "fake-bin");
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, "herdr"), `#!/bin/sh\necho '${elsewhere}'\n`);
    chmodSync(join(bin, "herdr"), 0o755);
    process.env.PATH = `${bin}:${process.env.PATH ?? ""}`;
    const ctx = loadContext(() => {});
    expect(ctx.configDir).toBe(elsewhere);
    expect(ctx.herdrFolder).toBe(elsewhere);
    const line = printed(ctx);
    expect(line).toBe(`HERDR_PLUGIN_CONFIG_DIR=${elsewhere} ${ctx.root}/bin/collie restart`);
    expect(landing(await runLineCtx(line))).toEqual(landing(ctx));
  });
});

describe("decision 2: where the printed line is refused, nothing runs", () => {
  test("two folders that claim one instance: the flag line ends in staging's refusal, and the verb never runs", async () => {
    const first = write(join(configRoot(), "herdr.collie"), "COLLIE_PORT=18906\nCOLLIE_INSTANCE=next\n");
    const dir = write(join(configRoot(), "herdr.collie-next"), "COLLIE_INSTANCE=next\nCOLLIE_PORT=18907\n");
    const ctx = own({ COLLIE_INSTANCE: "next", COLLIE_PORT: "18907", HERDR_PLUGIN_CONFIG_DIR: dir });
    const line = printed(ctx);
    expect(line).toBe(`${ctx.root}/bin/collie restart --instance collie-next`);
    const out = await runLine(line);
    expect(out).toEqual({
      ok: false,
      ran: false,
      message: `error: two config folders here are the instance collie-next: ${first} and ${dir}. Remove the COLLIE_INSTANCE line from the one that should not be.`,
    });
  });
});

/** {@link runLine}, failing the test with the refusal when the line did not run. */
async function runLineCtx(line: string): Promise<CliContext> {
  const out = await runLine(line);
  if (!out.ok) throw new Error(`the line did not run: ${line}\n${out.message}`);
  return out.ctx;
}
