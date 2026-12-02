import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { hostFor } from "../bridge/host.ts";
import { CONFIG_DIR_ENV } from "../bridge/update.ts";
import { contextExec, isOwnCollie } from "./sys.ts";

// Round 7, point 7: round 5's U3 gave every child of a run the folder it resolved
// (`HERDR_PLUGIN_CONFIG_DIR`), `herdr`, harness programs and `systemctl` included. Only a child of
// Collie's own binary needs it; every other child gets the caller's environment unchanged.

const scratch: string[] = [];
afterEach(() => {
  for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A script at `path` that prints the folder variable it was started with. */
function printer(path: string): string {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, `#!/bin/sh\nprintf '%s' "\${${CONFIG_DIR_ENV}:-<none>}"\n`);
  chmodSync(path, 0o755);
  return path;
}

describe.skipIf(process.platform === "win32")("contextExec hands the folder to Collie's own binary only", () => {
  const world = () => {
    const dir = mkdtempSync(join(tmpdir(), "collie-ctx-exec-"));
    scratch.push(dir);
    const root = join(dir, "install");
    const ctx = { env: { PATH: `${join(dir, "path")}:/usr/bin:/bin`, COLLIE_INSTANCE: "hc" }, home: dir, configDir: join(dir, "cfg", "herdr.collie"), root };
    return { dir, root, ctx };
  };

  test("a `herdr` or `systemctl` child gets the caller's environment unchanged", () => {
    const { dir, ctx } = world();
    printer(join(dir, "path", "herdr"));
    printer(join(dir, "path", "systemctl"));
    const exec = contextExec(ctx);
    expect(exec.capture("herdr", ["plugin", "list"]).stdout).toBe("<none>");
    expect(exec.capture("systemctl", ["--user", "is-active", "collie-hc"]).stdout).toBe("<none>");
  });

  test("this install's `bin/collie` (U3) and `current/bin/collie` still get the folder this run resolved", () => {
    const { root, ctx } = world();
    const exec = contextExec(ctx);
    expect(exec.capture(printer(join(root, "bin", "collie")), ["_apply-update"]).stdout).toBe(ctx.configDir);
    expect(exec.capture(printer(join(root, "current", "bin", "collie")), ["restart"]).stdout).toBe(ctx.configDir);
  });

  test("a folder the caller's env names already is kept, for every child", () => {
    const { dir, root, ctx } = world();
    const exec = contextExec({ ...ctx, env: { ...ctx.env, [CONFIG_DIR_ENV]: "/cfg/named" } });
    expect(exec.capture(printer(join(dir, "path", "herdr")), []).stdout).toBe("/cfg/named");
    expect(exec.capture(printer(join(root, "bin", "collie")), []).stdout).toBe("/cfg/named");
  });
});

describe("isOwnCollie: what counts as Collie's own binary", () => {
  const linux = hostFor("linux");
  test("the install's three binary places and Bun running this checkout's `cli/main.ts`", () => {
    expect(isOwnCollie("/opt/c", "/opt/c/bin/collie", [], linux)).toBe(true);
    expect(isOwnCollie("/opt/c", "/opt/c/current/bin/collie", [], linux)).toBe(true);
    expect(isOwnCollie("/opt/c/versions/1.2.3", "/opt/c/versions/1.2.4/bin/collie", [], linux)).toBe(true);
    expect(isOwnCollie("/opt/c", "/home/op/.bun/bin/bun", ["/opt/c/cli/main.ts", "_apply-update"], linux)).toBe(true);
  });

  test("anything else is not: herdr, systemctl, another install's collie, a nested checkout", () => {
    expect(isOwnCollie("/opt/c", "/usr/bin/herdr", [], linux)).toBe(false);
    expect(isOwnCollie("/opt/c", "/usr/bin/systemctl", ["--user", "restart", "collie"], linux)).toBe(false);
    expect(isOwnCollie("/opt/c", "/opt/c-old/bin/collie", [], linux)).toBe(false);
    expect(isOwnCollie("/opt/c", "/opt/c/worktrees/x/bin/collie", [], linux)).toBe(false);
    expect(isOwnCollie("/opt/c", "/home/op/.bun/bin/bun", ["/elsewhere/cli/main.ts"], linux)).toBe(false);
  });

  test("on Windows the name is collie.exe and case and slash kind do not matter", () => {
    const win = hostFor("win32");
    expect(isOwnCollie("C:\\Users\\op\\collie", "c:/users/op/collie/bin/COLLIE.EXE", [], win)).toBe(true);
    expect(isOwnCollie("C:\\Users\\op\\collie", "C:\\Users\\op\\collie\\bin\\herdr.exe", [], win)).toBe(false);
  });
});
