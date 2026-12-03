// The cells of the instance-resolution table (ADR 0194), shared by the generator
// (`cli/fixtures/instance-table.gen.ts`, run once against the 1.31.0 tree) and the test
// (`cli/instance-table.test.ts`). Each cell is one config layout on a scratch HOME; `rowOf` runs a
// tree's own loader over it and writes the result as `unit config state record`, or `stops`.

import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, sep } from "node:path";

import { HOST } from "../../bridge/host.ts";
import type { Environment } from "../context.ts";

export const INJECTED = ["none", "herdr.collie", "herdr.collie-x", "own"] as const;
export const VALUES = ["absent", "x", "default", "", "collie-x", "collie", "V 1"] as const;
export const FOLDER_SETS: readonly (readonly string[])[] = [
  ["herdr.collie"],
  ["herdr.collie", "herdr.collie-x"],
  ["herdr.collie-x"],
  ["herdr.collie", "herdr.collie-x", "herdr.collie-collie-x"],
  ["own"],
  ["legacy"],
  ["legacy", "herdr.collie-x"],
];
/** What a fake `herdr plugin config-dir herdr.collie` answers: nothing (no herdr), or a folder. */
export const HERDR = ["none", "herdr.collie", "own"] as const;
/** Where `COLLIE_STATE_DIR` is set: nowhere, in the process environment, or in each `.env`. */
export const STATE = ["none", "env", "file"] as const;
/** The file 1.31.0 left when it ran under a doubled name (`collie-collie`, `collie-collie-x`), one at a time. */
export const TRACES = ["none", "unit", "agent", "pid", "log", "record", "task", "handler"] as const;

export interface Cell {
  readonly key: string;
  readonly set: readonly string[];
  readonly injected: string;
  readonly file: string;
  readonly env: string;
  readonly herdr: string;
  readonly state: string;
}

function cell(si: number, injected: string, file: string, env: string, herdr = "none", state = "none"): Cell {
  return { key: `${si}|${injected}|${file}|${env}|${herdr}|${state}`, set: FOLDER_SETS[si] ?? [], injected, file, env, herdr, state };
}

/**
 * The cells: the whole cross product of folder set, injected folder, file value and environment
 * value; Herdr's answer where it is asked (no injected folder, no usable environment value); and
 * `COLLIE_STATE_DIR` in the environment or the file over a smaller set.
 */
export function tableCells(): Cell[] {
  const out: Cell[] = [];
  FOLDER_SETS.forEach((_set, si) => {
    for (const injected of INJECTED) for (const file of VALUES) for (const env of VALUES) out.push(cell(si, injected, file, env));
    for (const herdr of HERDR.slice(1)) for (const file of VALUES) for (const env of ["absent", "", "V 1"]) out.push(cell(si, "none", file, env, herdr));
    for (const state of STATE.slice(1)) for (const injected of ["none", "herdr.collie-x"]) for (const file of VALUES) for (const env of ["absent", "x"]) out.push(cell(si, injected, file, env, "none", state));
  });
  return out;
}

/** The paths of one cell's scratch HOME. */
/** A process environment, as the loaders take it (a type only: nothing of this tree runs here). */
export type Ambient = Environment;

export interface Layout {
  readonly home: string;
  readonly root: string;
  readonly dirOf: (folder: string) => string;
  readonly ambient: Ambient;
}

/** Builds the cell's layout, with the trace `trace` of both doubled names, and hands it to `body`. */
export function inLayout<T>(c: Cell, trace: string, body: (layout: Layout) => T): T {
  // The long real path: Windows runners hand out an 8.3 short temp folder (`RUNNER~1`).
  const home = realpathSync.native(mkdtempSync(join(tmpdir(), "collie-table-")));
  const root = join(home, ".config", "herdr", "plugins", "config");
  const dirOf = (folder: string): string => {
    if (folder === "own") return join(home, "own");
    if (folder === "legacy") return join(home, ".config", "collie");
    return join(root, folder);
  };
  try {
    const state = c.state === "file" ? "COLLIE_STATE_DIR=/scratch/state-file\n" : "";
    for (const folder of c.set) {
      mkdirSync(dirOf(folder), { recursive: true });
      writeFileSync(join(dirOf(folder), ".env"), `COLLIE_PORT=18990\n${state}${c.file === "absent" ? "" : `COLLIE_INSTANCE=${c.file}\n`}`);
    }
    if (c.herdr !== "none") {
      const bin = join(home, ".local", "bin");
      mkdirSync(bin, { recursive: true });
      // Windows cannot start a `#!/bin/sh` file: there the stand-in is the `.cmd` shim `findTool` takes.
      if (HOST.platform === "win32") {
        writeFileSync(join(bin, "herdr.cmd"), `@echo off\r\necho ${dirOf(c.herdr)}\r\n`);
      } else {
        writeFileSync(join(bin, "herdr"), `#!/bin/sh\necho '${dirOf(c.herdr)}'\n`);
        chmodSync(join(bin, "herdr"), 0o755);
      }
    }
    plantTrace(home, c.set.map(dirOf), trace);
    // `COLLIE_MUX` and `XDG_RUNTIME_DIR` keep this machine's own sockets out: a Herdr core running here
    // would otherwise stop the loaders from asking the fake `herdr`.
    const ambient: Ambient = {
      HOME: home,
      XDG_CONFIG_HOME: join(home, ".config"),
      XDG_STATE_HOME: join(home, ".local", "state"),
      XDG_RUNTIME_DIR: join(home, "run"),
      COLLIE_MUX: "herdr",
      PATH: "",
    };
    if (c.injected !== "none") ambient.HERDR_PLUGIN_CONFIG_DIR = dirOf(c.injected);
    if (c.env !== "absent") ambient.COLLIE_INSTANCE = c.env;
    if (c.state === "env") ambient.COLLIE_STATE_DIR = "/scratch/state-env";
    return body({ home, root, dirOf, ambient });
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

/** Where the trace `trace` of the doubled name with `suffix` sits: in HOME, or in each config folder. */
function tracePaths(home: string, dirs: readonly string[], trace: string, suffix: string): string[] {
  switch (trace) {
    case "unit":
      return [join(home, ".config", "systemd", "user", `collie${suffix}.service`)];
    case "agent":
      return [join(home, "Library", "LaunchAgents", `herdr.collie${suffix}.plist`)];
    case "pid":
      return dirs.map((dir) => join(dir, `collie${suffix}.pid`));
    case "log":
      return dirs.map((dir) => join(dir, `collie${suffix}.log`));
    case "record":
      return dirs.map((dir) => join(dir, `collie${suffix}-processes`));
    case "task":
      return dirs.map((dir) => join(dir, `herdr.collie${suffix}.task.xml`));
    case "handler":
      return dirs.map((dir) => join(dir, `tailscale-managed-handler${suffix}`));
    default:
      throw new Error(`no trace "${trace}"`);
  }
}

function plantTrace(home: string, dirs: readonly string[], trace: string): void {
  if (trace === "none") return;
  for (const suffix of ["-collie", "-collie-x"]) {
    for (const path of tracePaths(home, dirs, trace, suffix)) {
      mkdirSync(join(path, ".."), { recursive: true });
      writeFileSync(path, "trace\n");
    }
  }
}

/** The two parts of a tree the table reads. */
export interface Loader {
  readonly loadContext: (warn: (line: string) => void, opts: { ambient: Ambient; instance?: string }) => {
    readonly instance: string | null;
    readonly configDir: string;
    readonly stateDir: string;
    readonly handlerFile: string;
  };
  readonly unitName: (instance: string | null) => string;
}

/** A relative path with `/` between its parts, on every host. */
const slashed = (p: string): string => p.split(sep).join("/");

/**
 * The row of one run: `unit config state record`, paths relative to the config root or HOME (with `/`
 * on every host, as the fixture was written), else absolute as the loader gave them.
 */
export function rowOf(loader: Loader, layout: Layout, instance?: string): string {
  // Under `from` only: on Windows a path on another drive comes back absolute, not as `..`.
  const under = (from: string, p: string): string | null => {
    const rel = relative(from, p);
    return rel.startsWith("..") || isAbsolute(rel) ? null : slashed(rel);
  };
  const short = (p: string): string => under(layout.root, p) ?? under(layout.home, p) ?? p;
  try {
    const opts = instance === undefined ? { ambient: layout.ambient } : { ambient: layout.ambient, instance };
    const c = loader.loadContext(() => {}, opts);
    return `${loader.unitName(c.instance)} ${short(c.configDir)} ${short(c.stateDir)} ${short(c.handlerFile)}`;
  } catch (error) {
    if (String(error).includes("takes the short word")) return "guard";
    if (String(error).includes("two config folders here")) return "two";
    return "stops";
  }
}
