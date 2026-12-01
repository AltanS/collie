import { describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { diskFolderDeps, instanceListing, loadContext, plainRunAnswer, type Environment, type PlainRunAnswer } from "./context.ts";
import { chooseDoctorInstance } from "./doctor-instance.ts";
import { listInstancesOnDisk } from "./context.ts";
import { capture } from "./fakes.ts";
import { EXIT } from "./io.ts";
import { run } from "./program.ts";
import { isolateTestProcess } from "./test-isolation.ts";

// Round 9 point 1: `--instance collie` where only Herdr knows the first instance's folder (on Windows
// Herdr keeps its config under %APPDATA%, and on any machine Herdr may answer another folder). The
// plain run's own question is asked for the name `collie` only, in one place (`instanceListing`).

const iso = isolateTestProcess("collie-first-herdr-");
const home = (): string => iso.home();
const named = (name: string): string => join(home(), ".config", "herdr", "plugins", "config", `herdr.${name}`);
/** Where Herdr keeps the plugin's folder on Windows; any folder outside the fixed places will do. */
const herdrsOwn = (): string => join(home(), "AppData", "Roaming", "herdr", "plugins", "config", "herdr.collie");

function folder(dir: string, dotenv: string | null): string {
  mkdirSync(dir, { recursive: true });
  if (dotenv !== null) writeFileSync(join(dir, ".env"), dotenv, { mode: 0o600 });
  return dir;
}

/** A fake `herdr` in the scratch HOME's `.local/bin` that answers `dir` to every question. */
function fakeHerdr(dir: string): void {
  const bin = join(home(), ".local", "bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, "herdr"), `#!/bin/sh\necho '${dir}'\n`);
  chmodSync(join(bin, "herdr"), 0o755);
}

/** The scratch machine's environment: no PATH (the fake is found in HOME's `.local/bin`), no core socket. */
const ambient = (): Environment => ({ HOME: home(), XDG_CONFIG_HOME: join(home(), ".config"), XDG_RUNTIME_DIR: join(home(), "run"), COLLIE_MUX: "herdr", PATH: "" });

describe("instanceListing: the plain run's question, for collie only", () => {
  const counted = (answer: PlainRunAnswer) => {
    const calls: string[] = [];
    return { calls, ask: () => (calls.push("asked"), answer) };
  };

  test("another name starts no program, and the list says the first instance was not looked up", () => {
    folder(named("collie-next"), "COLLIE_PORT=18972\nCOLLIE_INSTANCE=next\n");
    const plain = counted({ dir: herdrsOwn(), inUse: true, herdr: herdrsOwn() });
    const listing = instanceListing("collie-next", home(), diskFolderDeps(), plain.ask);
    expect(plain.calls).toEqual([]);
    expect(listing.folders.map((one) => one.name)).toEqual(["collie-next"]);
    expect(listing.firstNote).toBe("The first instance, collie, is not in this list: no folder at a fixed place holds its .env, and only --instance collie asks Herdr for its folder.");
  });

  test("a plain folder at a fixed place: Herdr is not asked, also not for collie", () => {
    folder(named("collie"), "COLLIE_PORT=18971\n");
    const plain = counted({ dir: herdrsOwn(), inUse: true, herdr: herdrsOwn() });
    const listing = instanceListing("collie", home(), diskFolderDeps(), plain.ask);
    expect([plain.calls, listing.folders.map((one) => [one.name, one.dir]), listing.firstNote]).toEqual([[], [["collie", named("collie")]], null]);
  });

  test("plainRunAnswer is resolveConfigDir's answer: Herdr's folder only when it holds a .env", () => {
    folder(herdrsOwn(), "COLLIE_PORT=18971\n");
    expect(plainRunAnswer({ HOME: home(), COLLIE_INSTANCE: "next", HERDR_PLUGIN_CONFIG_DIR: "/elsewhere" }, home(), { fileExists: diskFolderDeps().fileExists, askHerdr: () => `${herdrsOwn()}\n` })).toEqual({ dir: herdrsOwn(), inUse: true, herdr: herdrsOwn() });
    const empty = join(home(), "empty-herdr");
    folder(empty, null);
    expect(plainRunAnswer({ HOME: home() }, home(), { fileExists: diskFolderDeps().fileExists, askHerdr: () => empty })).toEqual({ dir: empty, inUse: false, herdr: empty });
    expect(plainRunAnswer({ HOME: home() }, home(), { fileExists: diskFolderDeps().fileExists, askHerdr: () => null })).toEqual({ dir: join(home(), ".config", "collie"), inUse: false, herdr: null });
  });
});

describe("--instance collie through the real command table, Herdr's folder only", () => {
  test("with a .env: the flag reaches it and the run is named collie", async () => {
    folder(named("collie-next"), "COLLIE_PORT=18972\nCOLLIE_INSTANCE=next\n");
    folder(herdrsOwn(), "COLLIE_PORT=18971\n");
    fakeHerdr(herdrsOwn());
    process.env.COLLIE_MUX = "herdr";
    const io = capture();
    expect(await run(["config", "show", "--instance", "collie"], io)).toBe(EXIT.OK);
    expect(io.stdout.join("\n")).toContain("18971");
    expect(io.stdout.join("\n")).not.toContain("18972");
  });

  test("with no .env: refused, the list says the first instance is missing and names Herdr's folder", async () => {
    folder(named("collie-next"), "COLLIE_PORT=18972\nCOLLIE_INSTANCE=next\n");
    folder(herdrsOwn(), null);
    fakeHerdr(herdrsOwn());
    process.env.COLLIE_MUX = "herdr";
    const io = capture();
    expect(await run(["config", "show", "--instance", "collie"], io)).toBe(EXIT.USAGE);
    expect(io.stderr).toEqual([
      `error: no instance "collie" here. Instances here: collie-next. The first instance, collie, is not in this list: no folder at a fixed place holds its .env, and the folder Herdr names, ${herdrsOwn()}, holds none.`,
    ]);
  });

  test("with a .env that names another instance: the post-condition refuses with both names", async () => {
    folder(named("collie-next"), "COLLIE_PORT=18972\nCOLLIE_INSTANCE=next\n");
    folder(herdrsOwn(), "COLLIE_PORT=18971\nCOLLIE_INSTANCE=next\n");
    fakeHerdr(herdrsOwn());
    process.env.COLLIE_MUX = "herdr";
    const io = capture();
    expect(await run(["config", "show", "--instance", "collie"], io)).not.toBe(EXIT.OK);
    expect(io.stdout).toEqual([]);
    expect(io.stderr.join("\n")).toContain(`--instance collie reached the instance collie-next (config ${herdrsOwn()}). Nothing was run.`);
  });

  test("another name on that machine starts no program: the refusal says the first instance was not looked up", async () => {
    folder(named("collie-next"), "COLLIE_PORT=18972\nCOLLIE_INSTANCE=next\n");
    const marker = join(home(), "herdr-was-asked");
    const bin = join(home(), ".local", "bin");
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, "herdr"), `#!/bin/sh\ntouch '${marker}'\necho '${herdrsOwn()}'\n`);
    chmodSync(join(bin, "herdr"), 0o755);
    const io = capture();
    expect(await run(["config", "show", "--instance", "collie-nope"], io)).toBe(EXIT.USAGE);
    expect(io.stderr).toEqual([
      'error: no instance "collie-nope" here. Instances here: collie-next. The first instance, collie, is not in this list: no folder at a fixed place holds its .env, and only --instance collie asks Herdr for its folder.',
    ]);
    expect(diskFolderDeps().fileExists(marker)).toBe(false);
  });
});

describe("the lane readers (doctor, door, api, mcp) take the same way", () => {
  test("their name check accepts collie, and their context is Herdr's folder", () => {
    folder(named("collie-next"), "COLLIE_PORT=18972\nCOLLIE_INSTANCE=next\n");
    folder(herdrsOwn(), "COLLIE_PORT=18971\n");
    fakeHerdr(herdrsOwn());
    const env = ambient();
    const chosen = chooseDoctorInstance(["--instance", "collie", "--json"], (asked) => listInstancesOnDisk(env, asked));
    expect(chosen).toEqual({ ok: true, instance: "collie", rest: ["--json"] });
    const ctx = loadContext(() => {}, { ambient: env, instance: "collie" });
    expect([ctx.instance, ctx.configDir, ctx.port]).toEqual(["collie", herdrsOwn(), 18971]);
  });

  test("no .env in Herdr's folder: the name check refuses with the same sentence", () => {
    folder(named("collie-next"), "COLLIE_PORT=18972\nCOLLIE_INSTANCE=next\n");
    folder(herdrsOwn(), null);
    fakeHerdr(herdrsOwn());
    const env = ambient();
    const chosen = chooseDoctorInstance(["--instance", "collie"], (asked) => listInstancesOnDisk(env, asked));
    expect(chosen).toEqual({
      ok: false,
      message: `error: no instance "collie" here. Instances here: collie-next. The first instance, collie, is not in this list: no folder at a fixed place holds its .env, and the folder Herdr names, ${herdrsOwn()}, holds none.`,
    });
  });

  test("a host whose instance drives the core never asks Herdr: refused, Herdr named no folder", () => {
    folder(named("collie-next"), "COLLIE_PORT=18972\nCOLLIE_INSTANCE=next\n");
    folder(herdrsOwn(), "COLLIE_PORT=18971\n");
    fakeHerdr(herdrsOwn());
    const env: Environment = { ...ambient(), COLLIE_MUX: "herdr-core" };
    const chosen = chooseDoctorInstance(["--instance", "collie"], (asked) => listInstancesOnDisk(env, asked));
    expect(chosen.ok).toBe(false);
    expect(chosen.ok ? "" : chosen.message).toContain("and Herdr names no folder for it.");
  });
});
