import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { AGENT_LABEL, instanceTraces, otherAgentFilePath, TASK_NAME } from "../bridge/instance-files.ts";
import { bridgeInstanceName } from "../bridge/instance-name.ts";
import { loadContext, type Environment } from "./context.ts";
import { managedHandlerPath, PLUGIN_ID } from "../bridge/front-door.ts";
import { HOST } from "../bridge/host.ts";
import { agentFilePath, logFileName, pidFileName, taskFilePath, unitFilePath } from "./unit.ts";
import { taskRecordPath } from "./task-scheduler.ts";
import { isolateTestProcess } from "./test-isolation.ts";

// A scratch HOME and no Herdr for every test here (round 9 point 2, cli/test-isolation.ts).
isolateTestProcess();

// The guard's "1.31.0 ran here" signs (ADR 0194) must be the files the CLI really names for an
// instance; a rename on one side would make the guard stop an install 1.31.0 ran.
describe("instanceTraces names the files the CLI writes for an instance", () => {
  test("the launchd label this build writes and the Windows task's name are the plugin id, and the module loads on its own in a fresh process", () => {
    expect(AGENT_LABEL).toBe(PLUGIN_ID);
    expect(TASK_NAME).toBe(PLUGIN_ID);
    for (const entry of ["cli/sys.ts", "bridge/front-door.ts", "bridge/instance-files.ts", "bridge/instance-name.ts", "cli/unit.ts"]) {
      const r = Bun.spawnSync([process.execPath, "-e", `await import(${JSON.stringify(join(import.meta.dir, "..", entry))});`], { stdout: "pipe", stderr: "pipe" });
      expect([entry, r.exitCode, r.stderr.toString()]).toEqual([entry, 0, ""]);
    }
  }, 30_000);


  test("unit, agent under either label (ADR 0196), pidfile, log, Windows record, serve record and Windows task file", () => {
    for (const name of ["collie", "collie-collie-x"]) {
      expect(instanceTraces("/h", "/c", name)).toEqual([
        unitFilePath("/h", name),
        agentFilePath("/h", name),
        otherAgentFilePath("/h", name),
        join("/c", pidFileName(name)),
        join("/c", logFileName(name)),
        taskRecordPath("/c", name, HOST),
        managedHandlerPath("/c", name === "collie" ? "" : "-collie-x"),
        taskFilePath("/c", name, HOST),
      ]);
    }
  });
});

// The bridge reads the same evidence as the CLI (ADR 0194): an injected folder outside the default
// root, and the XDG folders moved elsewhere, change nothing about where a writer wrote.
describe("the CLI and the bridge read the same evidence", () => {
  const scratch = (): string => mkdtempSync(join(tmpdir(), "collie-traces-"));
  const write = (path: string, text: string): void => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
  };
  const ambient = (home: string, injected: string): Environment => ({
    HOME: home,
    PATH: "",
    HERDR_PLUGIN_CONFIG_DIR: injected,
    XDG_CONFIG_HOME: join(home, "elsewhere", "config"),
    XDG_STATE_HOME: join(home, "elsewhere", "state"),
    XDG_RUNTIME_DIR: join(home, "elsewhere", "run"),
  });
  const cli = (env: Environment): string => loadContext(() => {}, { ambient: env, followSlip: true }).instance;
  const bridge = (home: string, dir: string): string => bridgeInstanceName({ raw: "collie-x", configDir: dir, home, fileExists: existsSync }).name;

  test("an injected folder outside the default root: 1.31.0's config for the doubled reading is looked for under the home", () => {
    const home = scratch();
    try {
      const dir = join(home, "srv", "herdr.collie-x");
      write(join(dir, ".env"), "COLLIE_PORT=18990\nCOLLIE_INSTANCE=collie-x\n");
      // The guard's case first: nothing of the doubled reading anywhere.
      expect(cli(ambient(home, dir))).toBe("collie-x");
      expect(bridge(home, dir)).toBe("collie-x");
      // A config of the doubled reading under the home's root: both keep 1.31.0's reading.
      write(join(home, ".config", "herdr", "plugins", "config", "herdr.collie-collie-x", ".env"), "COLLIE_PORT=18991\n");
      expect(cli(ambient(home, dir))).toBe("collie-collie-x");
      expect(bridge(home, dir)).toBe("collie-collie-x");
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("with XDG_CONFIG_HOME, XDG_STATE_HOME and XDG_RUNTIME_DIR moved, the unit is where every Collie wrote it", () => {
    const home = scratch();
    try {
      const dir = join(home, ".config", "herdr", "plugins", "config", "herdr.collie-x");
      write(join(dir, ".env"), "COLLIE_PORT=18992\nCOLLIE_INSTANCE=collie-x\n");
      // A unit under the moved XDG_CONFIG_HOME is not a Collie writer's file: no sign.
      write(join(home, "elsewhere", "config", "systemd", "user", "collie-collie-x.service"), "[Unit]\n");
      expect(cli(ambient(home, dir))).toBe("collie-x");
      expect(bridge(home, dir)).toBe("collie-x");
      write(unitFilePath(home, "collie-collie-x"), "[Unit]\n");
      expect(cli(ambient(home, dir))).toBe("collie-collie-x");
      expect(bridge(home, dir)).toBe("collie-collie-x");
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("an agent of the doubled reading under either launchd label counts (ADR 0196)", () => {
    for (const plist of [agentFilePath, otherAgentFilePath]) {
      const home = scratch();
      try {
        const dir = join(home, "srv", "herdr.collie-x");
        write(join(dir, ".env"), "COLLIE_PORT=18994\nCOLLIE_INSTANCE=collie-x\n");
        write(plist(home, "collie-collie-x"), "<plist/>\n");
        expect([plist.name, cli(ambient(home, dir))]).toEqual([plist.name, "collie-collie-x"]);
        expect([plist.name, bridge(home, dir)]).toEqual([plist.name, "collie-collie-x"]);
      } finally {
        rmSync(home, { recursive: true, force: true });
      }
    }
  });

  test("each trace a writer leaves in the config folder counts, for an injected folder outside the root", () => {
    const dirOf = (home: string): string => join(home, "srv", "herdr.collie-x");
    const traces: readonly (readonly [string, (dir: string) => string])[] = [
      ["pid", (dir) => join(dir, pidFileName("collie-collie-x"))],
      ["log", (dir) => join(dir, logFileName("collie-collie-x"))],
      ["record", (dir) => taskRecordPath(dir, "collie-collie-x", HOST)],
      ["handler", (dir) => managedHandlerPath(dir, "-collie-x")],
      ["task", (dir) => taskFilePath(dir, "collie-collie-x", HOST)],
    ];
    for (const [trace, pathIn] of traces) {
      const home = scratch();
      try {
        const dir = dirOf(home);
        write(join(dir, ".env"), "COLLIE_PORT=18993\nCOLLIE_INSTANCE=collie-x\n");
        write(pathIn(dir), "x\n");
        expect([trace, cli(ambient(home, dir))]).toEqual([trace, "collie-collie-x"]);
        expect([trace, bridge(home, dir)]).toEqual([trace, "collie-collie-x"]);
      } finally {
        rmSync(home, { recursive: true, force: true });
      }
    }
  });
});
