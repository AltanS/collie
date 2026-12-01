import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";

import { bridgeInstanceName, fullNameOf } from "../bridge/instance-name.ts";
import { loadContext, type Environment } from "./context.ts";
import fixture from "./fixtures/instance-table-1.31.0.json";
import { unitName } from "./unit.ts";

// ADR 0194: which instance a process is, is decided by 1.31.0's rule, unchanged. This test runs
// this build's loader over the full cross product of a config layout and compares every cell with
// what 1.31.0 resolved there (the fixture, generated once from the 1.31.0 tree; its `_how` says
// how). The only cells that may differ are the one guard's, and the fixture names them.

const INJECTED = ["none", "herdr.collie", "herdr.collie-x", "own"] as const;
const VALUES = ["absent", "x", "default", "", "collie-x", "collie", "V 1"] as const;
const FOLDER_SETS = [
  ["herdr.collie"],
  ["herdr.collie", "herdr.collie-x"],
  ["herdr.collie-x"],
  ["herdr.collie", "herdr.collie-x", "herdr.collie-collie-x"],
  ["own"],
] as const;

interface Cell {
  readonly key: string;
  readonly set: readonly string[];
  readonly injected: string;
  readonly file: string;
  readonly env: string;
}

const cells: Cell[] = FOLDER_SETS.flatMap((set, si) =>
  INJECTED.flatMap((injected) => VALUES.flatMap((file) => VALUES.map((env) => ({ key: `${si}|${injected}|${file}|${env}`, set, injected, file, env })))),
);

/** Builds the cell's layout on a scratch HOME and hands its paths to `body`. */
function inLayout<T>(cell: Cell, body: (home: string, root: string, dirOf: (folder: string) => string) => T): T {
  const home = mkdtempSync(join(tmpdir(), "collie-table-"));
  const root = join(home, ".config", "herdr", "plugins", "config");
  const dirOf = (folder: string): string => (folder === "own" ? join(home, "own") : join(root, folder));
  try {
    for (const folder of cell.set) {
      mkdirSync(dirOf(folder), { recursive: true });
      writeFileSync(join(dirOf(folder), ".env"), `COLLIE_PORT=18990\n${cell.file === "absent" ? "" : `COLLIE_INSTANCE=${cell.file}\n`}`, { mode: 0o600 });
    }
    return body(home, root, dirOf);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

function row(cell: Cell): string {
  return inLayout(cell, (home, root, dirOf) => {
    const ambient: Environment = { HOME: home, XDG_CONFIG_HOME: join(home, ".config"), XDG_STATE_HOME: join(home, ".local", "state"), PATH: "" };
    if (cell.injected !== "none") ambient.HERDR_PLUGIN_CONFIG_DIR = dirOf(cell.injected);
    if (cell.env !== "absent") ambient.COLLIE_INSTANCE = cell.env;
    const short = (p: string): string => (relative(root, p).startsWith("..") ? relative(home, p) : relative(root, p));
    try {
      const c = loadContext(() => {}, { ambient });
      return `${unitName(c.instance)} ${short(c.configDir)} ${relative(home, c.stateDir)} ${short(c.handlerFile)}`;
    } catch (error) {
      return String(error).includes("takes the short word") ? "guard" : "stops";
    }
  });
}

const expected = new Map(Object.entries(fixture.rows));
const guard = new Set(fixture.guard);

describe("the CLI's reader against 1.31.0's, cell by cell", () => {
  test("the fixture covers exactly this cross product", () => {
    expect([...expected.keys()].toSorted()).toEqual(cells.map((c) => c.key).toSorted());
  });

  test("every cell where 1.31.0 resolved gives the same unit, config, state folder and record, except the guard's", () => {
    const differ: string[] = [];
    const guardHits: string[] = [];
    for (const cell of cells) {
      const old = expected.get(cell.key);
      const now = row(cell);
      if (now === "guard") guardHits.push(cell.key);
      const same = old === now || (old === "stops" && now === "guard");
      if (!same) differ.push(cell.key);
    }
    // Every difference is a named guard cell, and every named guard cell is a difference.
    expect(differ.toSorted()).toEqual([...guard].toSorted());
    // The guard fires only where the value has the full-name shape (`collie` or `collie-x` here).
    for (const key of guardHits) {
      const [, , file = "", env = ""] = key.split("|");
      expect([file, env].some((v) => v === "collie" || v === "collie-x")).toBe(true);
    }
    expect(guard.size).toBe(51);
  });
});

describe("the bridge's reader against 1.31.0's", () => {
  // 1.31.0's bridge (d2f4938f6 bridge/index.ts): `process.env.COLLIE_INSTANCE?.trim() || null`,
  // and every name suffixed with `-<that value>`. Its full name is fullNameOf of the same value.
  const oldBridge = (raw: string | undefined): string => fullNameOf(raw?.trim() || null);

  test("the same name in every cell, except the guard's, where it runs as its folder's instance and says so", () => {
    let guarded = 0;
    for (const cell of cells) {
      if (cell.injected === "none") continue;
      // `_exec-bridge` hands the bridge the merged value: the folder's file line over the environment.
      const raw = cell.set.includes(cell.injected) && cell.file !== "absent" ? cell.file : cell.env === "absent" ? undefined : cell.env;
      inLayout(cell, (_home, _root, dirOf) => {
        const got = bridgeInstanceName({ raw, configDir: dirOf(cell.injected), fileExists: (p) => cell.set.some((f) => p === join(dirOf(f), ".env")) });
        if (got.warning === null) {
          expect(got.name).toBe(oldBridge(raw));
          return;
        }
        guarded += 1;
        expect(`herdr.${got.name}`).toBe(cell.injected);
        expect(raw?.trim() === "collie" || raw?.trim() === "collie-x").toBe(true);
      });
    }
    expect(guarded).toBeGreaterThan(0);
  });
});
