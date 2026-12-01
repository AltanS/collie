import { describe, expect, test } from "bun:test";

import { hostFor } from "../bridge/host.ts";
import { bridgeProcessEnv, isOurBridge } from "./lifecycle.ts";
import { isOwnWindowsProcess, isTaskBridge, isTaskLauncher } from "./task-scheduler.ts";
import { bridgeCommand, superviseArgs, type ServiceSpec } from "./unit.ts";

// ADR 0194: the service definition keeps the 1.31.0 marker, so an older build's `stop` finds the
// bridge this build started, and this build's matchers are exactly the 1.31.0 rule again.

/** The 1.31.0 matchers, copied literally (cli/lifecycle.ts and cli/task-scheduler.ts at 1.31.0), over the short word or null. */
const OLD_POSIX = (commandLine: string, instance: string | null): boolean =>
  instance === null ? !/--instance(\s|=)/.test(commandLine) : new RegExp(`--instance(\\s+|=)${instance}(\\s|$)`).test(commandLine);
const OLD_WINDOWS = (commandLine: string, instance: string | null): boolean =>
  instance === null ? !/--instance(\s|=)/.test(commandLine) : new RegExp(`--instance(\\s+|=)"?${instance}"?(\\s|$)`).test(commandLine);

const BIN = "/opt/collie/bin/collie";
const WIN_ROOT = "C:\\c";
const WIN_BIN = "C:\\c\\bin\\collie.exe";
const win = hostFor("win32");

const spec = (instance: string): ServiceSpec => ({
  root: "/opt/collie",
  instance,
  binary: BIN,
  configDir: "/cfg",
  socket: "/h/herdr.sock",
  port: 8790,
  tailscaleHosts: "",
  core: null,
  partsDir: null,
});

describe("an older build's matcher finds what this build writes", () => {
  test("a named instance: the 1.31.0 rule for v1 matches this build's argv for collie-v1, on both platforms", () => {
    const argv = bridgeCommand(spec("collie-v1")).join(" ");
    expect(argv).toBe(`${BIN} _exec-bridge --instance v1`);
    expect(OLD_POSIX(argv, "v1")).toBe(true);
    expect(OLD_POSIX(argv, null)).toBe(false);
    const launcher = `${WIN_BIN} ${superviseArgs({ ...spec("collie-v1"), root: WIN_ROOT, binary: WIN_BIN }).join(" ")}`;
    expect(OLD_WINDOWS(launcher, "v1")).toBe(true);
    expect(OLD_WINDOWS(launcher, null)).toBe(false);
  });
  test("the first instance: the 1.31.0 rule for no instance matches, and no named rule does", () => {
    const argv = bridgeCommand(spec("collie")).join(" ");
    expect(argv).toBe(`${BIN} _exec-bridge`);
    expect(OLD_POSIX(argv, null)).toBe(true);
    expect(OLD_POSIX(argv, "v1")).toBe(false);
  });
});

describe("this build's matchers are the 1.31.0 rule", () => {
  test("pidfile tier: the short marker only, and no marker for collie", () => {
    expect(isOurBridge(`${BIN} _exec-bridge --instance next`, BIN, "collie-next")).toBe(true);
    expect(isOurBridge(`${BIN} _exec-bridge --instance collie-next`, BIN, "collie-next")).toBe(false);
    expect(isOurBridge(`${BIN} _exec-bridge --instance next`, BIN, "collie")).toBe(false);
    expect(isOurBridge(`${BIN} _exec-bridge`, BIN, "collie")).toBe(true);
  });
  test("no overlap between collie-x and collie-collie-x: each matches only its own short marker", () => {
    expect(isOurBridge(`${BIN} _exec-bridge --instance collie-x`, BIN, "collie-x")).toBe(false);
    expect(isOurBridge(`${BIN} _exec-bridge --instance collie-x`, BIN, "collie-collie-x")).toBe(true);
    expect(isOurBridge(`${BIN} _exec-bridge --instance x`, BIN, "collie-x")).toBe(true);
  });
  test("Windows: the launcher and the bridge a task started", () => {
    const launcher = `"${WIN_BIN}" _supervise --instance next COLLIE_PORT=8790 HERDR_PLUGIN_CONFIG_DIR=C:\\cfg COLLIE_PLUGIN_ROOT=${WIN_ROOT} COLLIE_INSTANCE=next`;
    expect(isOwnWindowsProcess(launcher, WIN_BIN, "_supervise", "collie-next")).toBe(true);
    expect(isTaskLauncher(launcher, 2, WIN_ROOT, "collie-next", win)).toBe(true);
    expect(isTaskBridge(`"${WIN_BIN}" _exec-bridge --instance next`, WIN_ROOT, "collie-next", win)).toBe(true);
    expect(isTaskBridge(`"${WIN_BIN}" _exec-bridge --instance collie-next`, WIN_ROOT, "collie-next", win)).toBe(false);
    expect(isTaskLauncher(launcher, 2, WIN_ROOT, "collie", win)).toBe(false);
  });
});

describe("the environment _exec-bridge hands the bridge is the 1.31.0 form", () => {
  test("a named instance: the short word, over a full name a person wrote into the .env", () => {
    expect(bridgeProcessEnv({ COLLIE_INSTANCE: "collie-v1" }, spec("collie-v1")).COLLIE_INSTANCE).toBe("v1");
  });
  test("the first instance: no COLLIE_INSTANCE, also when the .env says collie", () => {
    expect(bridgeProcessEnv({ COLLIE_INSTANCE: "collie" }, spec("collie")).COLLIE_INSTANCE).toBeUndefined();
  });
});
