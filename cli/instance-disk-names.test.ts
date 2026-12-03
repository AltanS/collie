import { describe, expect, test } from "bun:test";
import { join } from "node:path";

import { pluginIdFor } from "../bridge/front-door.ts";
import { hostFor } from "../bridge/host.ts";
import { instanceSuffix } from "./context.ts";
import { context } from "./fakes.ts";
import { logFilePath, pidFilePath } from "./lifecycle.ts";
import { supervisePipeName, taskRecordPath, taskRestartPath } from "./task-scheduler.ts";
import {
  agentFilePath,
  agentLabel,
  launchAgentPlist,
  logFileName,
  otherAgentFilePath,
  otherAgentLabel,
  pidFileName,
  scheduledTaskName,
  serviceSpec,
  systemdUnit,
  taskFilePath,
  taskXml,
  unitFilePath,
  unitName,
  type ServiceSpec,
} from "./unit.ts";

// ADR 0194: nothing on disk is renamed, and the service definition keeps the 1.31.0 form. Every expected value below is a LITERAL taken from the 1.31.0
// code, where the input was the short name (`v1`) or none (`null`). The input is now the full name;
// the file, unit, label, pipe and record names must come out byte for byte the same, or an updated
// machine would lose track of its own running service, its ownership record or its Windows launcher.
// A folder path is the 1.31.0 literal joined with the host's separator (`join`), as 1.31.0 joined it.

const win = hostFor("win32");

/** [full name today, the 1.31.0 literal] for every on-disk name, for one instance. */
function names(instance: string) {
  return {
    unit: unitName(instance),
    label: agentLabel(instance),
    pid: pidFileName(instance),
    log: logFileName(instance),
    unitFile: unitFilePath("/h", instance),
    agentFile: agentFilePath("/h", instance),
    // The label step 2 of ADR 0196 writes: this build only reads it, with the same suffix rule.
    otherLabel: otherAgentLabel(instance),
    otherAgentFile: otherAgentFilePath("/h", instance),
    task: scheduledTaskName(instance),
    taskFile: taskFilePath("C:\\cfg", instance, win),
    pidPath: pidFilePath("/cfg", instance),
    logPath: logFilePath("/cfg", instance),
    record: taskRecordPath("C:\\cfg", instance, win),
    restart: taskRestartPath("C:\\cfg", instance, win),
    pipe: supervisePipeName("C:\\cfg\\collie-processes", instance),
    handler: `tailscale-managed-handler${instanceSuffix(instance)}`,
    plugin: pluginIdFor(instance),
  };
}

describe("on-disk names: the full name gives the 1.31.0 names", () => {
  test("a named instance (1.31.0 input: v1)", () => {
    expect(names("collie-v1")).toEqual({
      unit: "collie-v1",
      label: "herdr.collie-v1",
      pid: "collie-v1.pid",
      log: "collie-v1.log",
      unitFile: join("/h", ".config", "systemd", "user", "collie-v1.service"),
      agentFile: join("/h", "Library", "LaunchAgents", "herdr.collie-v1.plist"),
      otherLabel: "dev.colliepwa.collie-v1",
      otherAgentFile: join("/h", "Library", "LaunchAgents", "dev.colliepwa.collie-v1.plist"),
      task: "herdr.collie-v1",
      taskFile: "C:\\cfg\\herdr.collie-v1.task.xml",
      pidPath: join("/cfg", "collie-v1.pid"),
      logPath: join("/cfg", "collie-v1.log"),
      record: "C:\\cfg\\collie-v1-processes",
      restart: "C:\\cfg\\collie-v1-restart",
      pipe: "\\\\.\\pipe\\collie-supervise-v1-3cf14552cdaf",
      handler: "tailscale-managed-handler-v1",
      plugin: "herdr.collie-v1",
    });
  });

  test("the first instance (1.31.0 input: null)", () => {
    expect(names("collie")).toEqual({
      unit: "collie",
      label: "herdr.collie",
      pid: "collie.pid",
      log: "collie.log",
      unitFile: join("/h", ".config", "systemd", "user", "collie.service"),
      agentFile: join("/h", "Library", "LaunchAgents", "herdr.collie.plist"),
      otherLabel: "dev.colliepwa.collie",
      otherAgentFile: join("/h", "Library", "LaunchAgents", "dev.colliepwa.collie.plist"),
      task: "herdr.collie",
      taskFile: "C:\\cfg\\herdr.collie.task.xml",
      pidPath: join("/cfg", "collie.pid"),
      logPath: join("/cfg", "collie.log"),
      record: "C:\\cfg\\collie-processes",
      restart: "C:\\cfg\\collie-restart",
      pipe: "\\\\.\\pipe\\collie-supervise-default-3cf14552cdaf",
      handler: "tailscale-managed-handler",
      plugin: "herdr.collie",
    });
  });

  test("the ownership record keeps its name through the context, for a named and the first instance", () => {
    expect(context({}, { instance: "collie-next" }).handlerFile).toBe("/cfg/tailscale-managed-handler-next");
    expect(context({}).handlerFile).toBe("/cfg/tailscale-managed-handler");
  });
});

describe("the service definitions keep the 1.31.0 marker and value", () => {
  const spec = (instance: string): ServiceSpec => ({
    root: "/opt/collie",
    instance,
    binary: "/opt/collie/bin/collie",
    configDir: "/cfg",
    socket: "/h/herdr.sock",
    port: 8790,
    tailscaleHosts: "",
    core: null,
    partsDir: null,
  });
  const winSpec = (instance: string): ServiceSpec => ({ ...spec(instance), root: "C:\\c", binary: "C:\\c\\bin\\collie.exe", configDir: "C:\\cfg" });
  const task = (instance: string) => taskXml(winSpec(instance), { user: "HOST\\tester", runLevel: "LeastPrivilege", conhost: null });

  // Copied from what 1.31.0 wrote for `COLLIE_INSTANCE=v1` (the same spec). Only the Description may
  // say the full name; nothing matches on it.
  const UNIT_1_31 = [
    "ExecStart=/opt/collie/bin/collie _exec-bridge --instance v1",
    "Environment=HERDR_SOCKET_PATH=/h/herdr.sock",
    "Environment=COLLIE_PORT=8790",
    "Environment=HERDR_PLUGIN_CONFIG_DIR=/cfg",
    "Environment=COLLIE_PLUGIN_ROOT=/opt/collie",
    "Environment=COLLIE_INSTANCE=v1",
    `EnvironmentFile=-${join("/cfg", ".env")}`
  ];
  const TASK_ARGUMENTS_1_31 = "<Arguments>_supervise --instance v1 HERDR_SOCKET_PATH=/h/herdr.sock COLLIE_PORT=8790 HERDR_PLUGIN_CONFIG_DIR=C:\\cfg COLLIE_PLUGIN_ROOT=C:\\c COLLIE_INSTANCE=v1</Arguments>";
  // The log path is joined with the host separator, as 1.31.0 joined it.
  // The plist is the 1.31.0 literal plus the one later launchd-only key, ProcessType Interactive (cli/unit.ts); the instance marker and value are what this pins.
  const PLIST_1_31 = "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<!DOCTYPE plist PUBLIC \"-//Apple//DTD PLIST 1.0//EN\" \"http://www.apple.com/DTDs/PropertyList-1.0.dtd\">\n<plist version=\"1.0\">\n<dict>\n    <key>Label</key>\n    <string>herdr.collie-v1</string>\n    <key>ProgramArguments</key>\n    <array>\n        <string>/opt/collie/bin/collie</string>\n        <string>_exec-bridge</string>\n        <string>--instance</string>\n        <string>v1</string>\n    </array>\n    <key>WorkingDirectory</key>\n    <string>/opt/collie</string>\n    <key>EnvironmentVariables</key>\n    <dict>\n        <key>HERDR_SOCKET_PATH</key>\n        <string>/h/herdr.sock</string>\n        <key>COLLIE_PORT</key>\n        <string>8790</string>\n        <key>HERDR_PLUGIN_CONFIG_DIR</key>\n        <string>/cfg</string>\n        <key>COLLIE_PLUGIN_ROOT</key>\n        <string>/opt/collie</string>\n        <key>COLLIE_INSTANCE</key>\n        <string>v1</string>\n    </dict>\n    <key>RunAtLoad</key>\n    <true/>\n    <key>KeepAlive</key>\n    <dict>\n        <key>SuccessfulExit</key>\n        <false/>\n    </dict>\n    <key>ThrottleInterval</key>\n    <integer>5</integer>\n    <key>ProcessType</key>\n    <string>Interactive</string>\n    <key>StandardOutPath</key>\n    <string>/cfg/collie-v1.log</string>\n    <key>StandardErrorPath</key>\n    <string>/cfg/collie-v1.log</string>\n</dict>\n</plist>\n".replaceAll("/cfg/collie-v1.log", join("/cfg", "collie-v1.log"));

  test("a named instance's unit: ExecStart and every Environment line byte for byte as 1.31.0", () => {
    const unit = systemdUnit(spec("collie-v1"));
    expect(unit.split("\n").filter((l) => l.startsWith("ExecStart=") || l.startsWith("Environment"))).toEqual(UNIT_1_31);
    expect(unit).toContain("Description=Collie (instance collie-v1)\n");
  });

  test("a named instance's plist and task: byte for byte as 1.31.0", () => {
    expect(launchAgentPlist(spec("collie-v1"))).toBe(PLIST_1_31);
    const xml = task("collie-v1");
    expect(xml).toContain(TASK_ARGUMENTS_1_31);
    expect(xml).toContain("<Description>Collie (instance collie-v1)</Description>");
  });

  test("the first instance's definitions name no instance at all, exactly as in 1.31.0", () => {
    const unit = systemdUnit(spec("collie"));
    expect(unit).toContain("Description=Collie\n");
    expect(unit).toContain("ExecStart=/opt/collie/bin/collie _exec-bridge\n");
    for (const text of [unit, launchAgentPlist(spec("collie")), task("collie")]) {
      expect(text).not.toContain("COLLIE_INSTANCE");
      expect(text).not.toContain("--instance");
    }
    expect(task("collie")).toContain("<Description>Collie</Description>");
  });

  test("serviceSpec takes the context's full name as it is", () => {
    expect(serviceSpec(context({}, { instance: "collie-v1" })).instance).toBe("collie-v1");
    expect(serviceSpec(context({})).instance).toBe("collie");
  });
});
