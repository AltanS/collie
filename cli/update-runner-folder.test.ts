import { describe, expect, test } from "bun:test";

import { hostFor } from "../bridge/host.ts";
import { updateStartCommand } from "../bridge/update-action.ts";
import { type Scripted } from "./fakes.ts";
import { EXIT } from "./io.ts";
import { cmdUpdate } from "./update.ts";
import { launchPlan } from "./update-run.ts";
import { binaryHarness } from "./update.rig.ts";

// THE RUNNER GETS THE FOLDER ITS ASKER RESOLVED (the VM lab, 2026-12-01, finding 2), on both hops
// and on every tier. The layouts are the table in `cli/runner-config-dir.test.ts`.

describe("the runner's environment names the asker's folder", () => {
  const base = { binary: "/inst/current/bin/collie", args: ["_apply-update", "--to", "1.1.0"], unit: "collie", stamp: "abc", env: {}, configDir: null };
  const NO_BUS: Scripted["answers"] = [["systemctl --user show-environment", { code: 1 }]];

  // The VM lab, 2026-12-01: 1.31.0's own `crew add <host> --instance hc` keeps the folder `herdr.collie`
  // and writes `COLLIE_INSTANCE=hc` into its `.env`; the unit is `collie-hc.service`. The runner got the
  // instance and not the folder, looked for `herdr.collie-hc/.env` and refused. Literals from the lab.
  const MEMBER_FOLDER = "/home/op/.config/herdr/plugins/config/herdr.collie";
  const memberEnv = {
    HOME: "/home/op",
    PATH: "/home/op/.bun/bin:/usr/local/bin:/usr/bin:/bin",
    XDG_RUNTIME_DIR: "/run/user/1000",
    COLLIE_INSTANCE: "hc",
    COLLIE_MUX: "tmux",
    COLLIE_PLUGIN_ROOT: "/home/op/.collie",
    COLLIE_PORT: "8787",
    COLLIE_HOST: "0.0.0.0",
  };
  const MEMBER_SETENV_1_31_0 = [
    "--setenv=HOME=/home/op",
    "--setenv=PATH=/home/op/.bun/bin:/usr/local/bin:/usr/bin:/bin",
    "--setenv=XDG_RUNTIME_DIR=/run/user/1000",
    "--setenv=COLLIE_INSTANCE=hc",
    "--setenv=COLLIE_MUX=tmux",
    "--setenv=COLLIE_PLUGIN_ROOT=/home/op/.collie",
    "--setenv=COLLIE_PORT=8787",
  ];

  test("a member `crew add --instance` made hands its runner the folder it resolved, on both hops", () => {
    const handoff = launchPlan({ ...base, unit: "collie-hc", env: memberEnv, configDir: MEMBER_FOLDER, host: hostFor("linux"), hasSystemdRun: true, hasSetsid: true });
    // 1.31.0's line, plus the one argument it lacked, after the list and before the binary.
    expect(handoff.command).toEqual([
      "systemd-run", "--user", "--collect", "--unit", "collie-hc-update-abc",
      ...MEMBER_SETENV_1_31_0,
      `--setenv=HERDR_PLUGIN_CONFIG_DIR=${MEMBER_FOLDER}`,
      base.binary, ...base.args,
    ]);
    // The phone's hop (and the member's follow of its lead) builds the same arguments from the same facts.
    const api = updateStartCommand({ platform: "linux", binary: base.binary, major: false, stamp: "abc", hasSystemdRun: true, hasSetsid: true, env: memberEnv, configDir: MEMBER_FOLDER, toTag: "v1.32.0" });
    expect(api.command.filter((p) => p.startsWith("--setenv="))).toEqual(handoff.command.filter((p) => p.startsWith("--setenv=")));
    expect(api.command.slice(-3)).toEqual(["update", "--to-tag", "v1.32.0"]);
    // Without a folder the line is 1.31.0's own, argument for argument: nothing else moved.
    const old = launchPlan({ ...base, unit: "collie-hc", env: memberEnv, configDir: null, host: hostFor("linux"), hasSystemdRun: true, hasSetsid: true });
    expect(old.command.filter((p) => p.startsWith("--setenv="))).toEqual(MEMBER_SETENV_1_31_0);
  });

  test("the folder the caller resolved wins over one its environment carries, and is passed once", () => {
    const plan = launchPlan({ ...base, env: { ...memberEnv, HERDR_PLUGIN_CONFIG_DIR: "/somewhere/else" }, configDir: MEMBER_FOLDER, host: hostFor("linux"), hasSystemdRun: true, hasSetsid: true });
    expect(plan.command.filter((p) => p.startsWith("--setenv=HERDR_PLUGIN_CONFIG_DIR="))).toEqual([`--setenv=HERDR_PLUGIN_CONFIG_DIR=${MEMBER_FOLDER}`]);
  });

  test("a handoff passes this context's folder to the systemd unit and to the client", async () => {
    const h = binaryHarness({ env: { COLLIE_INSTANCE: "hc", COLLIE_PORT: "8787" } });
    await cmdUpdate({ ...h.deps, ctx: { ...h.deps.ctx, instance: "collie-hc", configDir: MEMBER_FOLDER } });
    const client = h.exec.ran.at(-1);
    expect(client?.command[4]?.startsWith("collie-hc-update-")).toBe(true);
    expect(client?.command).toContain(`--setenv=HERDR_PLUGIN_CONFIG_DIR=${MEMBER_FOLDER}`);
    expect(client?.env.HERDR_PLUGIN_CONFIG_DIR).toBe(MEMBER_FOLDER);
  });
  test("the setsid child gets the folder too: its environment is the runner's whole environment", async () => {
    // macOS, or Linux with no reachable manager: the spawn REPLACES the environment, so a member made by
    // `crew add --instance` would hand its child `COLLIE_INSTANCE=hc` alone, exactly as the unit did.
    const h = binaryHarness({ others: ["0.9.0"], answers: NO_BUS, env: { COLLIE_INSTANCE: "hc", COLLIE_PORT: "8787", OPENROUTER_API_KEY: "x" } });
    h.files.write("/proc/self/cgroup", "0::/user.slice/user-1000.slice/session-3.scope\n");
    const folder = "/home/op/.config/herdr/plugins/config/herdr.collie";
    expect(await cmdUpdate({ ...h.deps, ctx: { ...h.deps.ctx, instance: "collie-hc", configDir: folder } })).toBe(EXIT.OK);
    const env = h.exec.spawned[0]?.env ?? {};
    expect(env.HERDR_PLUGIN_CONFIG_DIR).toBe(folder);
    expect(env.COLLIE_INSTANCE).toBe("hc");
    expect(Object.keys(env)).not.toContain("OPENROUTER_API_KEY");
  });
});
