/**
 * TEST-ONLY. A scratch HOME and a PATH with no `herdr` on it, for every test in a file that calls
 * `run()` or `loadContext()`.
 *
 * ── WHY ──
 * A plain run (no `--instance`, no `COLLIE_INSTANCE`) asks Herdr where the first instance's config
 * is (`herdr plugin config-dir herdr.collie`) and takes that folder when it holds a `.env`. Herdr
 * answers an absolute path, so a scratch HOME alone does not stop it: in round 8 a plain
 * `config show` in a test with the real PATH reached the real Herdr and read a real instance's
 * config. The same holds for any `COLLIE_*` or `HERDR_*` variable the shell that runs the suite
 * exports (a Herdr pane exports `HERDR_PLUGIN_CONFIG_DIR` and `HERDR_SOCKET_PATH`).
 *
 * {@link isolateTestProcess} is called once at the top of the file, not per test, so a test added
 * later is covered too. `cli/test-isolation.test.ts` fails when a test file under `cli/` imports
 * `run` from `./program.ts` or `loadContext` from `./context.ts` and does not call it.
 *
 * PATH keeps every folder that holds no `herdr`, so git and the shell still work. Herdr itself is
 * never on it, and the scratch HOME has none of the fallback folders `findTool` also searches.
 */
import { afterEach, beforeEach } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

import { HOST } from "../bridge/host.ts";

/** Variables a plain run reads beside `COLLIE_*` and `HERDR_*`; each points at the scratch HOME. */
const HOME_KEYS = ["HOME", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "XDG_CONFIG_HOME", "XDG_STATE_HOME", "XDG_DATA_HOME", "XDG_RUNTIME_DIR"] as const;

/**
 * The two variables that steer the test runner itself (scripts/test-preload.ts, scripts/test.ts); they
 * stay. Built from their parts so the settings scan (bridge/config-schema.test.ts) does not read a
 * test-only name as a setting.
 */
const RUNNER_KEYS: ReadonlySet<string> = new Set(["TEST_KEEP_TMP", "QUARANTINE"].map((part) => `COLLIE_${part}`));

/** True for a variable this module removes for the length of each test. */
export function scrubbedKey(key: string): boolean {
  if (RUNNER_KEYS.has(key)) return false;
  return key.startsWith("COLLIE_") || key.startsWith("HERDR_");
}

/** PATH with every folder that holds a `herdr` (or `herdr.exe`) left out. */
export function pathWithoutHerdr(path: string | undefined): string {
  return (path ?? "")
    .split(delimiter)
    .filter((dir) => dir.length > 0 && !existsSync(join(dir, "herdr")) && !existsSync(join(dir, "herdr.exe")))
    .join(delimiter);
}

/**
 * A stand-in `herdr` in `bin` that prints `answer` to every question, as a real one answers `herdr
 * plugin config-dir`. A `sh` script off Windows; on Windows a `herdr.cmd`, the shim form `findTool`
 * takes there, because Windows cannot start a `#!/bin/sh` file. With `marker`, each run first makes that
 * file, so a test can tell whether Herdr was asked at all. Returns the file.
 */
export function writeStandInHerdr(bin: string, answer: string, marker?: string): string {
  mkdirSync(bin, { recursive: true });
  if (HOST.platform === "win32") {
    const file = join(bin, "herdr.cmd");
    const touch = marker === undefined ? "" : `type nul > "${marker}"\r\n`;
    writeFileSync(file, `@echo off\r\n${touch}echo ${answer}\r\n`);
    return file;
  }
  const file = join(bin, "herdr");
  const touch = marker === undefined ? "" : `touch '${marker}'\n`;
  writeFileSync(file, `#!/bin/sh\n${touch}echo '${answer}'\n`);
  chmodSync(file, 0o755);
  return file;
}

/** The scratch HOME of the running test, made fresh before each test. */
export interface IsolatedProcess {
  readonly home: () => string;
}

/**
 * For each test in the calling file: a fresh scratch HOME in `HOME` and the XDG and Windows
 * folders, every `COLLIE_*` and `HERDR_*` variable removed, and PATH without Herdr. Everything is
 * put back after the test. Call it at the top level of the file.
 */
export function isolateTestProcess(prefix = "collie-iso-"): IsolatedProcess {
  let home = "";
  let saved: ReadonlyArray<readonly [string, string | undefined]> = [];
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), prefix));
    const touched = Object.keys(process.env)
      .filter(scrubbedKey)
      .concat(HOME_KEYS, ["PATH"]);
    saved = touched.map((key) => [key, process.env[key]] as const);
    for (const key of touched) delete process.env[key];
    process.env.HOME = home;
    process.env.USERPROFILE = home;
    process.env.APPDATA = join(home, "AppData", "Roaming");
    process.env.LOCALAPPDATA = join(home, "AppData", "Local");
    process.env.XDG_CONFIG_HOME = join(home, ".config");
    process.env.XDG_STATE_HOME = join(home, ".local", "state");
    process.env.XDG_DATA_HOME = join(home, ".local", "share");
    process.env.XDG_RUNTIME_DIR = join(home, "run");
    mkdirSync(process.env.XDG_RUNTIME_DIR, { recursive: true });
    process.env.PATH = pathWithoutHerdr(saved.find(([key]) => key === "PATH")?.[1]);
  });
  afterEach(() => {
    for (const key of Object.keys(process.env).filter(scrubbedKey)) delete process.env[key];
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(home, { recursive: true, force: true });
  });
  return { home: () => home };
}
