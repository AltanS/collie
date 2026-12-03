import { describe, expect, test } from "bun:test";

import { win32 } from "node:path";

import { hostFor } from "./host.ts";
import { type CommandLane, instanceCommand, pathCollieIs, posixWord, psString, stableBinaryOf } from "./instance-command.ts";

// The one builder of a command a person types at ONE instance (round 2 of the update scope fix).

const HOME = "/home/op";
const CFG = `${HOME}/.config/herdr/plugins/config`;
const OWN = "/opt/collie/bin/collie";

const lane = (over: Partial<CommandLane> = {}): CommandLane => ({
  instance: "collie",
  configDir: `${CFG}/herdr.collie`,
  home: HOME,
  binary: OWN,
  onPath: true,
  platform: "linux",
  ...over,
});
const none = (): boolean => false;

describe("instanceCommand", () => {
  test("the typed form is the flag with the full name, after the verb and its arguments; the folder only where the flag is not proven", () => {
    expect(instanceCommand(lane({ instance: "collie-next", configDir: `${CFG}/herdr.collie-next` }), none, "restart")).toBe("collie restart --instance collie-next");
    expect(instanceCommand(lane(), none, "restart")).toBe("collie restart");
    expect(instanceCommand(lane({ instance: "collie-next", configDir: `${CFG}/herdr.collie-next` }), none, "update --to-tag v1.31.0 --downgrade")).toBe(
      "collie update --to-tag v1.31.0 --downgrade --instance collie-next",
    );
    // The member `crew add --instance` made (`herdr.collie`, `.env` with `COLLIE_INSTANCE=hc`) keeps the folder.
    expect(instanceCommand(lane({ instance: "collie-hc" }), none, "update --to-tag v1.31.0 --downgrade")).toBe(
      `HERDR_PLUGIN_CONFIG_DIR=${CFG}/herdr.collie collie update --to-tag v1.31.0 --downgrade`,
    );
  });

  test("another install first on PATH: the line names this install's binary by its path", () => {
    expect(instanceCommand(lane({ instance: "collie-next", configDir: `${CFG}/herdr.collie-next`, onPath: false }), none, "restart")).toBe(
      `${OWN} restart --instance collie-next`,
    );
    expect(instanceCommand(lane({ onPath: false }), none, "restart")).toBe(`${OWN} restart`);
  });

  test("a folder or a binary with a space, a quote or a dollar is quoted for a POSIX shell; a plain path is not", () => {
    const odd = instanceCommand(lane({ instance: "collie-hc", configDir: "/home/op/my cfg/it's", binary: "/opt/my $collie/bin/collie", onPath: false }), none, "restart");
    expect(odd).toBe(`HERDR_PLUGIN_CONFIG_DIR='/home/op/my cfg/it'\\''s' '/opt/my $collie/bin/collie' restart`);
    expect(posixWord("/home/op/.collie/bin/collie")).toBe("/home/op/.collie/bin/collie");
    expect(posixWord("C:\\x")).toBe("'C:\\x'");
  });

  test("win32 spells it for PowerShell", () => {
    const win = { platform: "win32", home: "C:\\Users\\op", binary: "C:\\Users\\op\\.collie\\current\\bin\\collie.exe" };
    const winCfg = `C:\\Users\\op\\it's`;
    expect(instanceCommand(lane({ ...win, instance: "collie-hc", configDir: winCfg, onPath: false }), none, "restart")).toBe(
      `$env:HERDR_PLUGIN_CONFIG_DIR='C:\\Users\\op\\it''s'; & 'C:\\Users\\op\\.collie\\current\\bin\\collie.exe' restart`,
    );
    expect(instanceCommand(lane({ ...win, instance: "collie-hc", configDir: winCfg, onPath: true }), none, "restart")).toBe(`$env:HERDR_PLUGIN_CONFIG_DIR='C:\\Users\\op\\it''s'; collie restart`);
    // A named instance in its own folder: the flag, and no `$env:` line.
    const named = win32.join(win.home, ".config", "herdr", "plugins", "config", "herdr.collie-next");
    expect(instanceCommand(lane({ ...win, instance: "collie-next", configDir: named, onPath: false }), none, "restart")).toBe(
      "& 'C:\\Users\\op\\.collie\\current\\bin\\collie.exe' restart --instance collie-next",
    );
    expect(instanceCommand(lane({ ...win, instance: "collie-next", configDir: named, onPath: true }), none, "restart")).toBe("collie restart --instance collie-next");
  });

  test("the legacy folder is plain only when Herdr was asked, its answer cannot out-rank it, and no `herdr.collie` folder exists", () => {
    const legacy = (herdrFolder?: string | null) => lane({ configDir: `${HOME}/.config/collie`, herdrFolder });
    const folderForm = `HERDR_PLUGIN_CONFIG_DIR=${HOME}/.config/collie collie restart`;
    expect(instanceCommand(legacy(null), none, "restart")).toBe("collie restart");
    expect(instanceCommand(legacy(`${HOME}/.config/collie`), none, "restart")).toBe("collie restart");
    expect(instanceCommand(legacy(null), (p) => p === `${CFG}/herdr.collie`, "restart")).toBe(folderForm);
    // Herdr names a third folder: a plain run would resolve that one, so the line names the folder.
    expect(instanceCommand(legacy("/srv/herdr/elsewhere"), none, "restart")).toBe(folderForm);
    // Nobody asked Herdr (the bridge): nothing proves what a plain run resolves.
    expect(instanceCommand(legacy(), none, "restart")).toBe(folderForm);
  });

  test("PowerShell doubles every character it reads as a single quote, the typographic ones too", () => {
    expect(psString("it's")).toBe("'it''s'");
    expect(psString("a\u2018b\u2019c\u201Ad\u201Be")).toBe("'a\u2018\u2018b\u2019\u2019c\u201A\u201Ad\u201B\u201Be'");
  });

  test("a packaged install says `collie`, with the selector, never the package's path", () => {
    expect(instanceCommand(lane({ instance: "collie-next", configDir: `${CFG}/herdr.collie-next`, onPath: false, packaged: true, binary: "/usr/lib/collie/bin/collie" }), none, "restart")).toBe(
      "collie restart --instance collie-next",
    );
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
    return links[p] ?? null;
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

  test("only absolute PATH entries count: an empty or a relative one depends on the folder a shell stands in", () => {
    const disk = realpath({ [OWN]: OWN, "collie": OWN, "bin/collie": OWN, "/usr/bin/collie": OWN });
    expect(pathCollieIs(OWN, { path: ":bin", platform: "linux", realpath: disk })).toBe(false);
    expect(pathCollieIs(OWN, { path: ".:/usr/bin", platform: "linux", realpath: (p) => (p === "./collie" ? "/elsewhere" : disk(p)) })).toBe(true);
    const win = realpath({ "C:\\c\\collie.exe": "C:\\c\\collie.exe", "bin\\collie.exe": "C:\\c\\collie.exe" });
    expect(pathCollieIs("C:\\c\\collie.exe", { path: "bin;C:\\c", platform: "win32", realpath: win })).toBe(true);
    expect(pathCollieIs("C:\\c\\collie.exe", { path: "bin", platform: "win32", realpath: win })).toBe(false);
  });
});
