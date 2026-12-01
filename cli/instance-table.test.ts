import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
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
function inLayout<T>(cell: Cell, ran: boolean, body: (home: string, root: string, dirOf: (folder: string) => string) => T): T {
  const home = mkdtempSync(join(tmpdir(), "collie-table-"));
  const root = join(home, ".config", "herdr", "plugins", "config");
  const dirOf = (folder: string): string => (folder === "own" ? join(home, "own") : join(root, folder));
  try {
    for (const folder of cell.set) {
      mkdirSync(dirOf(folder), { recursive: true });
      writeFileSync(join(dirOf(folder), ".env"), `COLLIE_PORT=18990\n${cell.file === "absent" ? "" : `COLLIE_INSTANCE=${cell.file}\n`}`, { mode: 0o600 });
    }
    if (ran) {
      // 1.31.0 ran under the doubled readings before: their unit files exist.
      mkdirSync(join(home, ".config", "systemd", "user"), { recursive: true });
      for (const unit of ["collie-collie", "collie-collie-x"]) writeFileSync(join(home, ".config", "systemd", "user", `${unit}.service`), "[Unit]\n");
    }
    return body(home, root, dirOf);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

function row(cell: Cell, ran: boolean): string {
  return inLayout(cell, ran, (home, root, dirOf) => {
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

  /** The cells where this build differs from 1.31.0, and the cells where the guard fired. */
  interface Comparison {
    readonly differ: string[];
    readonly guardHits: string[];
  }
  function compare(ran: boolean): Comparison {
    const differ: string[] = [];
    const guardHits: string[] = [];
    for (const cell of cells) {
      const old = expected.get(cell.key);
      const now = row(cell, ran);
      if (now === "guard") guardHits.push(cell.key);
      const same = old === now || (old === "stops" && now === "guard");
      if (!same) differ.push(cell.key);
    }
    return { differ, guardHits };
  }

  test("1.31.0 left no trace of its doubled reading: only the 51 guard cells differ", () => {
    const { differ, guardHits } = compare(false);
    // Every difference is a named guard cell, and every named guard cell is a difference.
    expect(differ.toSorted()).toEqual([...guard].toSorted());
    // The guard fires only where the value has the full-name shape (`collie` or `collie-x` here).
    for (const key of guardHits) {
      const [, , file = "", env = ""] = key.split("|");
      expect([file, env].some((v) => v === "collie" || v === "collie-x")).toBe(true);
    }
    expect(guard.size).toBe(51);
  });

  test("1.31.0 ran under its doubled reading (its unit file exists): 0 cells differ, the guard never fires", () => {
    const { differ, guardHits } = compare(true);
    expect(differ).toEqual([]);
    expect(guardHits).toEqual([]);
  });
});

describe("the bridge's reader against 1.31.0's", () => {
  // 1.31.0's bridge (d2f4938f6 bridge/index.ts): `process.env.COLLIE_INSTANCE?.trim() || null`,
  // and every name suffixed with `-<that value>`. Its full name is fullNameOf of the same value.
  const oldBridge = (raw: string | undefined): string => fullNameOf(raw?.trim() || null);

  test("the same name in every cell, except the guard's, where it runs as its folder's instance and says so", () => {
    let guarded = 0;
    for (const [cell, ran] of cells.flatMap((c) => [[c, false], [c, true]] as const)) {
      if (cell.injected === "none") continue;
      // `_exec-bridge` hands the bridge the merged value: the folder's file line over the environment.
      const raw = cell.set.includes(cell.injected) && cell.file !== "absent" ? cell.file : cell.env === "absent" ? undefined : cell.env;
      inLayout(cell, ran, (home, _root, dirOf) => {
        const got = bridgeInstanceName({ raw, configDir: dirOf(cell.injected), home, fileExists: existsSync });
        if (got.warning === null) {
          expect(got.name).toBe(oldBridge(raw));
          return;
        }
        guarded += 1;
        expect(ran).toBe(false);
        expect(`herdr.${got.name}`).toBe(cell.injected);
        expect(raw?.trim() === "collie" || raw?.trim() === "collie-x").toBe(true);
      });
    }
    expect(guarded).toBeGreaterThan(0);
  });
});
