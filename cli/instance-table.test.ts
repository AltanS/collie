import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";

import { bridgeInstanceName } from "../bridge/instance-name.ts";
import { HOST } from "../bridge/host.ts";
import { loadContext } from "./context.ts";
import { inLayout, rowOf, tableCells, TRACES, type Cell, type Loader } from "./fixtures/instance-table-cells.ts";
import fixture from "./fixtures/instance-table-1.31.0.json";
import { execBridgeEnvironment } from "./lifecycle.ts";
import { unitName } from "./unit.ts";
import { isolateTestProcess } from "./test-isolation.ts";

// A scratch HOME and no Herdr for every test here (round 9 point 2, cli/test-isolation.ts).
isolateTestProcess();

// ADR 0194: which instance a process is, is decided by 1.31.0's rule, unchanged. This test runs this
// build over the cells of `fixtures/instance-table-cells.ts` and compares each with what 1.31.0
// resolved there (the fixture, generated from the 1.31.0 tree; its `_how` says how to regenerate it).
// The only cells that may differ are the one guard's, and the fixture names them.

// Each sweep builds a scratch HOME per cell (2,058 of them); a Windows runner needs about 15 s for one.
const SWEEP_MS = 60_000;

const now: Loader = { loadContext: (warn, opts) => loadContext(warn, opts), unitName: (instance) => unitName(instance ?? "collie") };
const cells = tableCells();
const expected = new Map(Object.entries(fixture.rows));
const guard = new Set(fixture.guard);
const same = (old: string | undefined, row: string): boolean => old === row || (old === "stops" && row === "guard");

/** The cells where this build differs from 1.31.0 with a trace present, and those where the guard fired. */
interface Comparison {
  readonly differ: string[];
  readonly guardHits: string[];
}

function compare(over: readonly Cell[], trace: string): Comparison {
  const differ: string[] = [];
  const guardHits: string[] = [];
  for (const c of over) {
    const row = inLayout(c, trace, (layout) => rowOf(now, layout));
    if (row === "guard") guardHits.push(c.key);
    if (!same(expected.get(c.key), row)) differ.push(c.key);
  }
  return { differ, guardHits };
}

describe("the CLI's reader against 1.31.0's, cell by cell", () => {
  test("the fixture covers exactly these cells: folders (with the legacy one), Herdr's answer, COLLIE_STATE_DIR", () => {
    expect([...expected.keys()].toSorted()).toEqual(cells.map((c) => c.key).toSorted());
    expect(cells.length).toBe(2058);
  });

  test("1.31.0 left no trace of its doubled reading: only the 102 guard cells differ", () => {
    const { differ, guardHits } = compare(cells, "none");
    expect(differ.toSorted()).toEqual([...guard].toSorted());
    expect(guard.size).toBe(102);
    // The guard fires only where a value has the full-name shape (`collie` or `collie-x` here).
    for (const key of guardHits) {
      const [, , file = "", env = ""] = key.split("|");
      expect([file, env].some((v) => v === "collie" || v === "collie-x")).toBe(true);
    }
  }, SWEEP_MS);

  test("1.31.0 ran under its doubled reading (its unit file exists): 0 cells differ", () => {
    const { differ, guardHits } = compare(cells, "unit");
    expect(differ).toEqual([]);
    expect(guardHits).toEqual([]);
  }, SWEEP_MS);

  test("each trace on its own stops the guard in every guard cell: unit, agent, pidfile, log, record, task file, serve record", () => {
    const guardCells = cells.filter((c) => guard.has(c.key));
    for (const trace of TRACES.slice(1)) expect({ trace, ...compare(guardCells, trace) }).toEqual({ trace, differ: [], guardHits: [] });
  }, SWEEP_MS);
});

const REACHED = 26;
const TWO = 28;

describe("--instance <the name a layout shows> lands where the layout lands (1.31.0's rows)", () => {
  // Each folder of a layout, reached the way 1.31.0 reaches it: the plain folder by a plain run, a
  // folder `herdr.collie-<w>` by `COLLIE_INSTANCE=<w>`. Its row is the fixture's.
  test("the same unit, config folder, state folder and record, or the refusal of two folders that are one instance", () => {
    let reached = 0;
    let two = 0;
    for (const c of cells.filter((one) => one.injected === "none" && one.herdr === "none" && one.state === "none")) {
      const folder = c.env === "absent" ? c.set.find((f) => f === "herdr.collie" || f === "legacy") : c.set.find((f) => f === `herdr.collie-${c.env}`);
      if (folder === undefined) continue;
      if (c.env === "absent" && c.set.includes("herdr.collie") && folder !== "herdr.collie") continue;
      const old = expected.get(c.key) ?? "stops";
      if (old === "stops" || guard.has(c.key)) continue;
      const name = old.split(" ")[0] ?? "";
      const plain = { ...c, env: "absent", key: `${c.key}|flag` };
      const row = inLayout(plain, "none", (layout) => rowOf(now, layout, name));
      if (row === "two") {
        // Real: at least two folders of this layout are that instance by 1.31.0's own rows.
        const natural = c.set.map((f) => {
          const env = f === "herdr.collie" || f === "legacy" ? "absent" : f.startsWith("herdr.collie-") ? f.slice("herdr.collie-".length) : "";
          return expected.get(c.key.split("|").map((part, i) => (i === 3 ? env : part)).join("|")) ?? "stops";
        });
        expect(natural.filter((one) => one.split(" ")[0] === name).length).toBeGreaterThanOrEqual(2);
        two += 1;
        continue;
      }
      expect({ key: c.key, row }).toEqual({ key: c.key, row: old });
      reached += 1;
    }
    expect({ reached, two }).toEqual({ reached: REACHED, two: TWO });
  }, SWEEP_MS);
});

describe("the bridge's half, through _exec-bridge's environment, against 1.31.0's rows", () => {
  // `_exec-bridge` loads the context (following the guard's case) and hands the bridge
  // `execBridgeEnvironment`; the bridge reads its own name from that. 1.31.0's bridge name is the unit
  // name of 1.31.0's row.
  test("the same name in every cell where 1.31.0 started, except the guard's, where it runs as its folder's instance", () => {
    let guarded = 0;
    for (const c of cells) {
      const old = expected.get(c.key) ?? "stops";
      if (old === "stops") continue;
      inLayout(c, "none", (layout) => {
        const ctx = loadContext(() => {}, { ambient: layout.ambient, followSlip: true });
        const env = execBridgeEnvironment(ctx, "", HOST);
        const got = bridgeInstanceName({ raw: env.COLLIE_INSTANCE, configDir: env.HERDR_PLUGIN_CONFIG_DIR ?? "", home: layout.home, fileExists: existsSync });
        if (!guard.has(c.key)) {
          expect({ key: c.key, unit: unitName(got.name) }).toEqual({ key: c.key, unit: old.split(" ")[0] ?? "" });
          return;
        }
        guarded += 1;
        expect(`herdr.${got.name}`).toBe(c.injected === "none" ? `herdr.${got.name}` : c.injected);
        expect(got.name === "collie" || got.name === "collie-x").toBe(true);
      });
    }
    expect(guarded).toBe(102);
  }, SWEEP_MS);
});
