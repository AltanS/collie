import { describe, expect, test } from "bun:test";

import { hostFor } from "./host.ts";
import { type CommandLane, instanceCommand, pathCollieIs, posixWord, stableBinaryOf } from "./instance-command.ts";

// The one builder of a command a person types at ONE instance (round 2 of the update scope fix).

const HOME = "/home/op";
const CFG = `${HOME}/.config/herdr/plugins/config`;
const OWN = "/opt/collie/bin/collie";

const lane = (over: Partial<CommandLane> = {}): CommandLane => ({
  instance: null,
  configDir: `${CFG}/herdr.collie`,
  home: HOME,
  binary: OWN,
  onPath: true,
  platform: "linux",
  ...over,
});
const none = (): boolean => false;

describe("instanceCommand", () => {
  test("today's typed form is a variable prefix; this test pins it until the `--instance` branch moves it", () => {
    expect(instanceCommand(lane({ instance: "next", configDir: `${CFG}/herdr.collie-next` }), none, "restart")).toBe("COLLIE_INSTANCE=next collie restart");
    expect(instanceCommand(lane(), none, "restart")).toBe("collie restart");
    expect(instanceCommand(lane({ instance: "hc" }), none, "update --to-tag v1.31.0 --downgrade")).toBe(
      `HERDR_PLUGIN_CONFIG_DIR=${CFG}/herdr.collie collie update --to-tag v1.31.0 --downgrade`,
    );
  });

  test("another install first on PATH: the line names this install's binary by its path", () => {
    expect(instanceCommand(lane({ instance: "next", configDir: `${CFG}/herdr.collie-next`, onPath: false }), none, "restart")).toBe(
      `COLLIE_INSTANCE=next ${OWN} restart`,
    );
    expect(instanceCommand(lane({ onPath: false }), none, "restart")).toBe(`${OWN} restart`);
  });

  test("a folder or a binary with a space, a quote or a dollar is quoted for a POSIX shell; a plain path is not", () => {
    const odd = instanceCommand(lane({ instance: "hc", configDir: "/home/op/my cfg/it's", binary: "/opt/my $collie/bin/collie", onPath: false }), none, "restart");
    expect(odd).toBe(`HERDR_PLUGIN_CONFIG_DIR='/home/op/my cfg/it'\\''s' '/opt/my $collie/bin/collie' restart`);
    expect(posixWord("/home/op/.collie/bin/collie")).toBe("/home/op/.collie/bin/collie");
    expect(posixWord("C:\\x")).toBe("'C:\\x'");
  });

  test("win32 spells it for PowerShell", () => {
    const win = { platform: "win32", home: "C:\\Users\\op", binary: "C:\\Users\\op\\.collie\\current\\bin\\collie.exe" };
    const winCfg = `C:\\Users\\op\\it's`;
    expect(instanceCommand(lane({ ...win, instance: "hc", configDir: winCfg, onPath: false }), none, "restart")).toBe(
      `$env:HERDR_PLUGIN_CONFIG_DIR='C:\\Users\\op\\it''s'; & 'C:\\Users\\op\\.collie\\current\\bin\\collie.exe' restart`,
    );
    expect(instanceCommand(lane({ ...win, instance: "hc", configDir: winCfg, onPath: true }), none, "restart")).toBe(`$env:HERDR_PLUGIN_CONFIG_DIR='C:\\Users\\op\\it''s'; collie restart`);
  });

  test("the legacy folder is plain only when no `herdr.collie` folder could out-rank it", () => {
    const legacy = lane({ configDir: `${HOME}/.config/collie` });
    expect(instanceCommand(legacy, none, "restart")).toBe("collie restart");
    expect(instanceCommand(legacy, (p) => p === `${CFG}/herdr.collie`, "restart")).toBe(`HERDR_PLUGIN_CONFIG_DIR=${HOME}/.config/collie collie restart`);
  });
});

describe("stableBinaryOf", () => {
  test("a process in a version folder names `current`; a checkout names its own bin", () => {
    const linux = hostFor("linux");
    expect(stableBinaryOf("/home/op/.collie/versions/1.32.0", linux)).toBe("/home/op/.collie/current/bin/collie");
    expect(stableBinaryOf("/home/op/apps/collie", linux)).toBe("/home/op/apps/collie/bin/collie");
    expect(stableBinaryOf("C:\\Users\\op\\.collie\\versions\\1.32.0", hostFor("win32"))).toBe("C:\\Users\\op\\.collie\\current\\bin\\collie.exe");
  });
});

describe("pathCollieIs", () => {
  const realpath = (links: Record<string, string>) => (p: string) => {
    const hit = links[p];
    if (hit === undefined) throw new Error("ENOENT");
    return hit;
  };

  test("true only when the FIRST collie on PATH resolves to this binary", () => {
    const disk = realpath({ [OWN]: "/opt/collie/versions/1.32.0/bin/collie", "/home/op/.local/bin/collie": "/opt/collie/versions/1.32.0/bin/collie", "/usr/bin/collie": "/usr/lib/collie/collie" });
    expect(pathCollieIs(OWN, { path: "/home/op/.local/bin:/usr/bin", platform: "linux", realpath: disk })).toBe(true);
    // Another install first on PATH.
    expect(pathCollieIs(OWN, { path: "/usr/bin:/home/op/.local/bin", platform: "linux", realpath: disk })).toBe(false);
    // No collie on PATH, an empty PATH, and a binary that is not there.
    expect(pathCollieIs(OWN, { path: "/bin", platform: "linux", realpath: disk })).toBe(false);
    expect(pathCollieIs(OWN, { path: undefined, platform: "linux", realpath: disk })).toBe(false);
    expect(pathCollieIs("/gone/collie", { path: "/home/op/.local/bin", platform: "linux", realpath: disk })).toBe(false);
  });
});
