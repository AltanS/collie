import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { parseUpdateRun, updateRunPath, type UpdateRun } from "../bridge/update-run.ts";
import { realFiles } from "./sys.ts";
import { recordUnloadedRun } from "./update.ts";
import { idleRun, reduce, writeRun } from "./update-run.ts";

// Round 9 point 5: `recordUnloadedRun` writes into the state folder `COLLIE_STATE_DIR` or the default
// gives, and two instances may share the default state folder (1.31.0 allows it). A record of ANOTHER
// run id that is still in flight there belongs to that run's updater: nothing is written over it.

const NOW = 1_800_000_000_000;
const OTHER_PID = 4242;
let root = "";
let stateDir = "";

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "collie-unloaded-run-"));
  stateDir = join(root, "state");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

/** A record of run `runId` in `state`, written by the updater with `OTHER_PID`, last moved at `at`. */
function onDisk(runId: string, steps: ReadonlyArray<"stage" | "restart" | "verify" | "pass">, at = NOW): string {
  let record: UpdateRun = reduce(idleRun(at), { kind: "begin", from: "v1.31.0", to: "v1.31.1", pid: OTHER_PID, runId }, at);
  for (const kind of steps) record = reduce(record, { kind }, at);
  writeRun(realFiles, stateDir, record);
  return readFileSync(updateRunPath(stateDir), "utf8");
}

const record = (runId: string, alive: boolean) =>
  recordUnloadedRun({ runId, reason: "the config does not load", env: { HOME: join(root, "home"), COLLIE_STATE_DIR: stateDir }, files: realFiles, now: NOW + 1000, pid: 99, alive: () => alive });

const read = (): UpdateRun | null => parseUpdateRun(readFileSync(updateRunPath(stateDir), "utf8"));

describe("recordUnloadedRun never replaces another run's record that is in flight", () => {
  test("another run id, in flight, its updater alive: nothing is written, the file is the same bytes", () => {
    for (const steps of [[], ["stage"], ["stage", "restart"], ["stage", "restart", "verify"]] as const) {
      const before = onDisk("run-other", steps);
      expect(record("run-mine", true)).toBe(false);
      expect(readFileSync(updateRunPath(stateDir), "utf8")).toBe(before);
    }
  });

  test("another run id that is finished: the record is written", () => {
    onDisk("run-other", ["stage", "restart", "verify", "pass"]);
    expect(record("run-mine", true)).toBe(true);
    expect(read()).toMatchObject({ state: "idle", runId: "run-mine", reason: "the config does not load" });
  });

  test("another run id whose updater is gone and that has not moved for long: it reads as interrupted, and the record is written", () => {
    onDisk("run-other", ["stage"], NOW - 60 * 60 * 1000);
    expect(record("run-mine", false)).toBe(true);
    expect(read()).toMatchObject({ state: "idle", runId: "run-mine" });
  });

  test("the same run id in flight is this run's own record: written", () => {
    onDisk("run-mine", []);
    expect(record("run-mine", true)).toBe(true);
    expect(read()).toMatchObject({ state: "idle", runId: "run-mine" });
  });

  test("no record at all: written", () => {
    expect(record("run-mine", true)).toBe(true);
    expect(read()).toMatchObject({ state: "idle", runId: "run-mine" });
  });
});
