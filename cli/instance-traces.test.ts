import { describe, expect, test } from "bun:test";
import { join } from "node:path";

import { instanceTraces } from "../bridge/instance-name.ts";
import { managedHandlerPath } from "../bridge/front-door.ts";
import { HOST } from "../bridge/host.ts";
import { agentFilePath, logFileName, pidFileName, taskFilePath, unitFilePath } from "./unit.ts";
import { taskRecordPath } from "./task-scheduler.ts";

// The guard's "1.31.0 ran here" signs (ADR 0194) must be the files the CLI really names for an
// instance; a rename on one side would make the guard stop an install 1.31.0 ran.
describe("instanceTraces names the files the CLI writes for an instance", () => {
  test("unit, agent, pidfile, log, Windows record, serve record and Windows task file", () => {
    for (const name of ["collie", "collie-collie-x"]) {
      expect(instanceTraces("/h", "/c", name)).toEqual([
        unitFilePath("/h", name),
        agentFilePath("/h", name),
        join("/c", pidFileName(name)),
        join("/c", logFileName(name)),
        taskRecordPath("/c", name, HOST),
        managedHandlerPath("/c", name === "collie" ? "" : "-collie-x"),
        taskFilePath("/c", name, HOST),
      ]);
    }
  });
});
