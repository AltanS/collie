import { describe, expect, test } from "bun:test";

import { hostFor } from "../bridge/host.ts";
import { healthBody } from "../bridge/server.ts";
import { commandLaneOf, commandOf } from "./context.ts";
import { fakeExec, fakeFiles } from "./fakes.ts";
import type { SnapshotRead } from "./history.ts";
import type { InstanceFolder } from "./context.ts";
import { healthVersionOf } from "./snapshot-read.ts";
import { runsBehind } from "./bridge-behind.ts";
import { findSiblingBridges, isInstallBinary, MARKER_START_SLACK_MS, markerTrust, serviceBinary, serviceRunsInstall, type SiblingContext, staleSiblingLines } from "./sibling-bridges.ts";
import { agentFilePath, launchAgentPlist, type ServiceSpec, systemdUnit, taskFilePath, taskXml, unitFilePath } from "./unit.ts";

// The other instances of one checkout, named after an update (VM lab 2026-12-01, finding 1). Read
// only: these tests also hold that nothing here restarts or writes anything.

const HOME = "/home/op";
const CFG = `${HOME}/.config/herdr/plugins/config`;
const UNITS = `${HOME}/.config/systemd/user`;
const ROOT = "/home/op/.collie";

/**
 * Each sibling's own `/api/health`, by port, built by the REAL builder the bridge answers with
 * (`healthBody` in `bridge/server.ts`). A port with no entry does not answer. Every read is recorded.
 */
function healthsOf(bridges: Record<number, string>) {
  const asked: SiblingContext[] = [];
  const health = (sibling: SiblingContext): Promise<SnapshotRead> => {
    asked.push(sibling);
    const version = bridges[sibling.port];
    if (version === undefined) return Promise.resolve({ kind: "silent" });
    return Promise.resolve({ kind: "body", text: JSON.stringify(healthBody(version, "solo")) });
  };
  return { health, asked };
}

/** The files' version in these tests: a release build of 1.32.0 with its stamp. */
const FILES = "1.32.0+0315867f38";

/** Boot time of the fake machine (epoch seconds, `/proc/stat` `btime`) and the marker's `bootedAt`. */
const BTIME = 1_800_000_000;
const BOOTED = BTIME * 1000 + 3_600_000;
/** A runtime marker as a bridge writes it at boot. */
const markerAt = (pid: number, build: string | null) => ({
  bootedAt: BOOTED, pid, mode: "peer" as const, roster: [], build, checkpointedAt: BOOTED,
  anchoredGeneration: null, leadLastDialledAt: null, leadRefusedSecretAt: null, deposed: null, pairingCollision: null,
});
/** The three `/proc` files `markerTrust` reads, for a process at `pid` that runs `argv0` and started at `startedMs`. */
const procOf = (pid: number, argv0: string, startedMs: number) => {
  const ticks = Math.round((startedMs - BTIME * 1000) / 10);
  const fields = ["S", ...Array.from({ length: 18 }, () => "0"), String(ticks), "0", "0"];
  return {
    [`/proc/${String(pid)}/cmdline`]: `${argv0}\u0000_exec-bridge\u0000`,
    [`/proc/${String(pid)}/stat`]: `${String(pid)} (collie) ${fields.join(" ")}\n`,
    "/proc/stat": `cpu  1 2 3\nbtime ${String(BTIME)}\nprocesses 9\n`,
  };
};
const unit = (root: string, instance: string | null): string =>
  `[Service]\nExecStart=${root}/bin/collie _exec-bridge${instance === null ? "" : `\nEnvironment=COLLIE_INSTANCE=${instance}`}\n`;

/** A sibling as `loadContext` resolves it: its folder, its state folder, its port (config files included). */
const sib = (instance: string, folder: string, port: number, stateDir = `${HOME}/.local/state/collie`): SiblingContext => ({
  instance,
  configDir: folder,
  home: HOME,
  root: ROOT,
  env: {},
  port,
  stateDir,
});

/** The loader seam: a name with no entry does not load (it throws in the real one), so it is skipped. */
/** Keyed by the folder's full name (`instanceFolders`). */
const loads = (by: Record<string, SiblingContext>) => (folder: InstanceFolder): SiblingContext | null => by[folder.name] ?? null;

describe("the running version comes from /api/health, which every bridge serves", () => {
  test("the real builder's body and a 1.31.0 bridge's body both name it; the rule never calls a release behind itself", () => {
    // A 1.31.0 bridge's `/api/health`, from that release's `healthBody` (`{ ok, version, deposed, mode }`,
    // `version` = `collieVersionBare`, the build stamp included).
    const v131 = '{"ok":true,"version":"1.31.0+22999341e","deposed":false,"mode":"solo"}';
    expect(healthVersionOf({ kind: "body", text: v131 })).toBe("1.31.0+22999341e");
    expect(healthVersionOf({ kind: "body", text: JSON.stringify(healthBody("1.33.0+0315867f38", "lead")) })).toBe("1.33.0+0315867f38");
    expect(healthVersionOf({ kind: "silent" })).toBeNull();
    expect(runsBehind("1.31.0+22999341e", FILES)).toBe(true);
    // A release build against its own files, and either side with no stamp: not behind.
    expect(runsBehind(FILES, FILES)).toBe(false);
    expect(runsBehind("1.32.0", FILES)).toBe(false);
    expect(runsBehind(FILES, "1.32.0")).toBe(false);
    // A rebuild of the same version (`-dev+<sha>`): behind only when both stamps exist and differ.
    expect(runsBehind("1.32.0-dev+aaa", "1.32.0-dev+bbb")).toBe(true);
    expect(runsBehind("1.32.0-dev+aaa", "1.32.0+aaa")).toBe(false);
    // Newer than the files, or unknown: not behind.
    expect(runsBehind("1.33.0", FILES)).toBe(false);
    expect(runsBehind("unknown", FILES)).toBe(false);
  });
});

describe("runsBehind with staging's version forms (the merge onto the instance full name)", () => {
  test("a staging health body (`1.31.0-dev+<sha>`, from the real builder) against staging's files", () => {
    const running = healthVersionOf({ kind: "body", text: JSON.stringify(healthBody("1.31.0-dev+aaa1111", "solo")) });
    expect(running).toBe("1.31.0-dev+aaa1111");
    const at = running ?? "";
    // The same build as the files: not behind. Another build of the same version: behind.
    expect(runsBehind(at, "1.31.0-dev+aaa1111")).toBe(false);
    expect(runsBehind(at, "1.31.0-dev+bbb2222")).toBe(true);
    // Files with no stamp, or a release of the same core: not behind. An older core: behind; a newer: not.
    expect(runsBehind(at, "1.31.0")).toBe(false);
    expect(runsBehind(at, "1.31.0+aaa1111")).toBe(false);
    expect(runsBehind("1.30.2+abc", "1.31.0-dev+aaa1111")).toBe(true);
    expect(runsBehind("1.32.0-dev+ccc", "1.31.0-dev+aaa1111")).toBe(false);
  });
});

describe("staleSiblingLines", () => {
  test("one line per sibling still on an older bridge; an up to date, newer or silent one gets none", () => {
    const lines = staleSiblingLines(
      [
        { name: "collie-next", running: "1.31.0+22999341e", restartNeeded: true, restart: "collie restart --instance collie-next" },
        // Its verdict is recomputed at most every 5 s: an older version names it even before the flag.
        { name: "collie-slow", running: "1.31.0", restartNeeded: false, restart: "collie restart --instance collie-slow" },
        { name: "collie-tree", running: "1.32.0", restartNeeded: false, restart: "collie restart --instance collie-tree" },
        { name: "collie-lab", running: "1.33.0-edge.1", restartNeeded: true, restart: "collie restart --instance collie-lab" },
        { name: "collie-off", running: null, restartNeeded: false, restart: "collie restart --instance collie-off" },
        // The same version, rebuilt: the bridge's own verdict is what tells.
        { name: "collie-same", running: "1.32.0", restartNeeded: true, restart: "collie restart --instance collie-same" },
      ],
      "1.32.0+abc",
    );
    expect(lines).toEqual([
      "note: the instance collie-next of this install still runs 1.31.0. Restart it onto 1.32.0: collie restart --instance collie-next",
      "note: the instance collie-slow of this install still runs 1.31.0. Restart it onto 1.32.0: collie restart --instance collie-slow",
      "note: the instance collie-same of this install still runs a build of 1.32.0 from before this update. Restart it onto 1.32.0: collie restart --instance collie-same",
    ]);
  });
});

describe("findSiblingBridges", () => {
  const ctx = (configDir: string) => ({ home: HOME, configDir, env: { COLLIE_SUPERVISOR: "systemd" } });

  test("names the instances whose unit runs THIS checkout, as their own context resolves them, and skips itself", async () => {
    const files = fakeFiles({
      [`${CFG}/herdr.collie/.env`]: "COLLIE_PORT=8787\n",
      [`${CFG}/herdr.collie-next/.env`]: "COLLIE_INSTANCE=next\n",
      [`${CFG}/herdr.collie-other/.env`]: "COLLIE_INSTANCE=other\n",
      [`${UNITS}/collie.service`]: unit(ROOT, null),
      [`${UNITS}/collie-next.service`]: unit(ROOT, "next"),
      // Another checkout on the same machine: a restart there would change nothing here.
      [`${UNITS}/collie-other.service`]: unit("/home/op/apps/collie-other", "other"),
    });
    // The port and the state folder come from each one's resolved context (its config.toml set them).
    const load = loads({
      collie: sib("collie", `${CFG}/herdr.collie`, 8787),
      "collie-next": sib("collie-next", `${CFG}/herdr.collie-next`, 8788, `${HOME}/.local/state/collie-next`),
      "collie-other": sib("collie-other", `${CFG}/herdr.collie-other`, 8789),
    });
    const { health, asked } = healthsOf({ 8788: "1.31.0+22999341e", 8789: "1.31.0" });
    const before = new Map(files.entries);
    const found = await findSiblingBridges({ ctx: ctx(`${CFG}/herdr.collie`), files, exec: fakeExec(), host: hostFor("linux"), load, health }, ROOT, { installed: FILES });
    // The bridge's own spelling is not the one named: the line carries this install's own binary.
    expect(found).toEqual([{ name: "collie-next", running: "1.31.0+22999341e", restartNeeded: true, restart: `${ROOT}/bin/collie restart --instance collie-next` }]);
    expect(asked.map((t) => [t.port, t.stateDir])).toEqual([[8788, `${HOME}/.local/state/collie-next`]]);
    expect(files.entries).toEqual(before);
  });

  test("R2: a crew member that answers no plain health is read off its runtime marker while it names its bridge, and named", async () => {
    const memberState = `${HOME}/.local/state/collie-hc`;
    const files = fakeFiles({
      [`${CFG}/herdr.collie-hc/.env`]: "COLLIE_INSTANCE=hc\n",
      [`${UNITS}/collie-hc.service`]: unit(ROOT, "hc"),
      [`${memberState}/crew-runtime.json`]: JSON.stringify(markerAt(4711, "1.31.0+22999341e")),
      ...procOf(4711, `${ROOT}/bin/collie`, BOOTED - 300),
    });
    const load = loads({ "collie-hc": sib("collie-hc", `${CFG}/herdr.collie-hc`, 8795, memberState) });
    const deps = { ctx: ctx(`${CFG}/herdr.collie`), files, exec: fakeExec(), host: hostFor("linux"), load, health: healthsOf({}).health };
    const found = await findSiblingBridges(deps, ROOT, { installed: FILES });
    expect(found).toEqual([{ name: "collie-hc", running: "1.31.0+22999341e", restartNeeded: true, restart: `${ROOT}/bin/collie restart --instance collie-hc` }]);
    expect(staleSiblingLines(found, FILES)).toEqual([`note: the instance collie-hc of this install still runs 1.31.0. Restart it onto 1.32.0: ${ROOT}/bin/collie restart --instance collie-hc`]);
    // The pid gone: the marker is a dead bridge's, and nothing is claimed.
    files.remove(`/proc/4711/cmdline`);
    files.remove(`/proc/4711/stat`);
    const gone = await findSiblingBridges(deps, ROOT, { installed: FILES });
    expect(gone[0]?.running).toBeNull();
  });

  describe("round 7, point 1: a stale marker never makes a stopped member \"behind\"", () => {
    const memberState = `${HOME}/.local/state/collie-hc`;
    const world = (proc: Record<string, string>) =>
      fakeFiles({
        [`${CFG}/herdr.collie-hc/.env`]: "COLLIE_INSTANCE=hc\n",
        [`${UNITS}/collie-hc.service`]: unit(ROOT, "hc"),
        [`${memberState}/crew-runtime.json`]: JSON.stringify(markerAt(4711, "1.31.0+22999341e")),
        ...proc,
      });
    const find = (files: ReturnType<typeof fakeFiles>, exec = fakeExec()) =>
      findSiblingBridges({ ctx: ctx(`${CFG}/herdr.collie`), files, exec, host: hostFor("linux"), load: loads({ "collie-hc": sib("collie-hc", `${CFG}/herdr.collie-hc`, 8795, memberState) }), health: healthsOf({}).health }, ROOT, { installed: FILES });

    test("a reused pid: another program holds it now, so the marker says nothing", async () => {
      const found = await find(world(procOf(4711, "/usr/bin/python3", BOOTED - 300)));
      expect(found[0]?.running).toBeNull();
      expect(staleSiblingLines(found, FILES)).toEqual([]);
    });

    test("a reused pid by a Collie binary of ANOTHER install says nothing either", async () => {
      const found = await find(world(procOf(4711, `${ROOT}-old/bin/collie`, BOOTED - 300)));
      expect(found[0]?.running).toBeNull();
    });

    test("a process younger than the marker is not the bridge that wrote it, also when it runs this install's binary", async () => {
      const found = await find(world(procOf(4711, `${ROOT}/bin/collie`, BOOTED + 60_000)));
      expect(found[0]?.running).toBeNull();
      expect(staleSiblingLines(found, FILES)).toEqual([]);
      // Inside the slack `btime`'s whole seconds need, it still counts.
      expect((await find(world(procOf(4711, `${ROOT}/bin/collie`, BOOTED + MARKER_START_SLACK_MS - 10))))[0]?.running).toBe("1.31.0+22999341e");
    });

    test("a stopped unit gets no sibling line, even with a marker that looks good", async () => {
      const files = world(procOf(4711, `${ROOT}/bin/collie`, BOOTED - 300));
      for (const word of ["inactive", "failed"]) {
        const exec = fakeExec({ answers: [["systemctl --user is-active collie-hc", { stdout: `${word}\n`, code: 3 }]] });
        expect(await find(files, exec)).toEqual([]);
      }
      const running = fakeExec({ answers: [["systemctl --user is-active collie-hc", { stdout: "active\n" }]] });
      const active = await find(files, running);
      expect(active[0]?.running).toBe("1.31.0+22999341e");
      // An instance that IS active keeps staging's printed form, in the record and the line.
      expect(active[0]?.restart).toBe(`${ROOT}/bin/collie restart --instance collie-hc`);
      expect(staleSiblingLines(active, FILES)).toEqual([`note: the instance collie-hc of this install still runs 1.31.0. Restart it onto 1.32.0: ${ROOT}/bin/collie restart --instance collie-hc`]);
    });

    test("off Linux the marker is never read: no verdict from it, never \"behind\"", () => {
      const files = world(procOf(4711, `${ROOT}/bin/collie`, BOOTED - 300));
      for (const platform of ["darwin", "win32"] as const) {
        expect(markerTrust({ files, host: hostFor(platform) }, ROOT)(markerAt(4711, "1.31.0+22999341e"))).toBe(false);
      }
      expect(markerTrust({ files, host: hostFor("linux") }, ROOT)(markerAt(4711, "1.31.0+22999341e"))).toBe(true);
      // An unreadable stat (a namespace that hides it) fails the same way.
      files.remove("/proc/4711/stat");
      expect(markerTrust({ files, host: hostFor("linux") }, ROOT)(markerAt(4711, "1.31.0+22999341e"))).toBe(false);
    });
  });

  test("a line for a run's record names the full path in every sibling line, also when PATH's collie is this install", async () => {
    const files = fakeFiles({
      [`${CFG}/herdr.collie-next/.env`]: "COLLIE_INSTANCE=next\n",
      [`${CFG}/herdr.collie-tree/.env`]: "COLLIE_INSTANCE=tree\n",
      [`${UNITS}/collie-next.service`]: unit(ROOT, "next"),
      [`${UNITS}/collie-tree.service`]: unit(ROOT, "tree"),
      [`${ROOT}/bin/collie`]: "",
      [`${HOME}/.local/bin/collie`]: "",
    });
    files.realPaths.set(`${HOME}/.local/bin/collie`, `${ROOT}/bin/collie`);
    const onPath = (s: SiblingContext): SiblingContext => ({ ...s, env: { PATH: `${HOME}/.local/bin:/usr/bin` } });
    const load = loads({ "collie-next": onPath(sib("collie-next", `${CFG}/herdr.collie-next`, 8788)), "collie-tree": onPath(sib("collie-tree", `${CFG}/herdr.collie-tree`, 8793)) });
    const { health } = healthsOf({ 8788: "1.31.0", 8793: "1.31.0" });
    const deps = { ctx: ctx(`${CFG}/herdr.collie`), files, exec: fakeExec(), host: hostFor("linux"), load, health };
    const forRecord = await findSiblingBridges(deps, ROOT, { audience: { terminal: false }, installed: FILES });
    expect(forRecord.map((b) => b.restart)).toEqual([`${ROOT}/bin/collie restart --instance collie-next`, `${ROOT}/bin/collie restart --instance collie-tree`]);
    // The terminal that ran the command may lean on its PATH.
    const forTerminal = await findSiblingBridges(deps, ROOT, { audience: { terminal: true }, installed: FILES });
    expect(forTerminal.map((b) => b.restart)).toEqual(["collie restart --instance collie-next", "collie restart --instance collie-tree"]);
  });

  test("the member `crew add --instance hc` made is named by its folder, with a restart that finds that folder", async () => {
    const files = fakeFiles({
      [`${CFG}/herdr.collie/.env`]: "COLLIE_INSTANCE=hc\n",
      [`${CFG}/herdr.collie-next/.env`]: "COLLIE_INSTANCE=next\n",
      [`${UNITS}/collie-hc.service`]: unit(ROOT, "hc"),
      [`${UNITS}/collie-next.service`]: unit(ROOT, "next"),
    });
    const load = loads({ "collie-hc": sib("collie-hc", `${CFG}/herdr.collie`, 8787), "collie-next": sib("collie-next", `${CFG}/herdr.collie-next`, 8788) });
    const { health } = healthsOf({ 8787: "1.31.0" });
    const found = await findSiblingBridges({ ctx: ctx(`${CFG}/herdr.collie-next`), files, exec: fakeExec(), host: hostFor("linux"), load, health }, `${ROOT}/`, { installed: FILES });
    expect(found).toEqual([{ name: "collie-hc", running: "1.31.0", restartNeeded: true, restart: `HERDR_PLUGIN_CONFIG_DIR=${CFG}/herdr.collie ${ROOT}/bin/collie restart` }]);
  });

  test("a sibling whose context does not load is skipped without a word; one that gives no verdict gets no line", async () => {
    const files = fakeFiles({
      [`${CFG}/herdr.collie/.env`]: "COLLIE_PORT=8787\n",
      [`${CFG}/herdr.collie-next/.env`]: "COLLIE_INSTANCE=next\n",
      [`${CFG}/herdr.collie-broken/.env`]: "COLLIE_INSTANCE=broken\n",
      [`${UNITS}/collie-next.service`]: unit(ROOT, "next"),
      [`${UNITS}/collie-broken.service`]: unit(ROOT, "broken"),
    });
    const load = loads({ collie: sib("collie", `${CFG}/herdr.collie`, 8787), "collie-next": sib("collie-next", `${CFG}/herdr.collie-next`, 8788) });
    const found = await findSiblingBridges({ ctx: ctx(`${CFG}/herdr.collie`), files, exec: fakeExec(), host: hostFor("linux"), load, health: healthsOf({}).health }, ROOT, { installed: FILES });
    expect(found).toEqual([{ name: "collie-next", running: null, restartNeeded: false, restart: `${ROOT}/bin/collie restart --instance collie-next` }]);
    expect(staleSiblingLines(found, "1.32.0")).toEqual([]);
  });

  test("with no service definition on disk to prove the checkout (Task Scheduler, unsupervised), nobody is named", async () => {
    const files = fakeFiles({ [`${CFG}/herdr.collie-next/.env`]: "COLLIE_INSTANCE=next\n" });
    const { health, asked } = healthsOf({ 8788: "1.31.0" });
    const load = loads({ "collie-next": sib("collie-next", `${CFG}/herdr.collie-next`, 8788) });
    for (const [platform, supervisor] of [["win32", "taskscheduler"], ["linux", "unsupervised"]] as const) {
      const c = { home: HOME, configDir: `${CFG}/herdr.collie`, env: { COLLIE_SUPERVISOR: supervisor } };
      expect(await findSiblingBridges({ ctx: c, files, exec: fakeExec(), host: hostFor(platform), load, health }, ROOT, { installed: FILES })).toEqual([]);
    }
    expect(asked).toEqual([]);
  });
});

describe("commandLaneOf", () => {
  const seams = (real: Record<string, string>) => ({
    exists: () => false,
    realpath: (p: string) => real[p] ?? null,
  });
  const own = `${ROOT}/current/bin/collie`;
  const real = { [own]: `${ROOT}/versions/1.32.0/bin/collie`, "/home/op/.local/bin/collie": `${ROOT}/versions/1.32.0/bin/collie`, "/usr/bin/collie": "/usr/lib/collie/collie" };
  const ctxWith = (PATH: string | undefined) => ({ instance: "collie-next", configDir: `${CFG}/herdr.collie-next`, home: HOME, root: `${ROOT}/versions/1.32.0`, env: { PATH } });

  test("PATH's collie counts only when it resolves to this install's binary; a version folder names `current`", () => {
    expect(commandOf(ctxWith("/home/op/.local/bin:/usr/bin"), hostFor("linux"), seams(real), "restart")).toBe("collie restart --instance collie-next");
    // Another install first on PATH, and no collie on PATH at all.
    expect(commandOf(ctxWith("/usr/bin:/home/op/.local/bin"), hostFor("linux"), seams(real), "restart")).toBe(`${own} restart --instance collie-next`);
    expect(commandOf(ctxWith(undefined), hostFor("linux"), seams(real), "restart")).toBe(`${own} restart --instance collie-next`);
    expect(commandLaneOf(ctxWith(undefined), hostFor("linux"), seams(real))).toMatchObject({ binary: own, onPath: false, platform: "linux" });
  });

  test("a line for the run's record (`--run-id`) names the full path even when PATH's collie is this install", () => {
    const ctx = ctxWith("/home/op/.local/bin");
    expect(commandOf(ctx, hostFor("linux"), seams(real), "restart", { terminal: false })).toBe(`${own} restart --instance collie-next`);
  });

  test("a packaged install keeps `collie restart`, with the selector for a named instance, never a path under the package", () => {
    const ctx = { ...ctxWith(undefined), root: "/usr/lib/collie" };
    expect(commandOf(ctx, hostFor("linux"), seams({}), "restart", { packaged: true })).toBe("collie restart --instance collie-next");
    expect(commandOf({ ...ctx, instance: "collie", configDir: `${CFG}/herdr.collie` }, hostFor("linux"), seams({}), "restart", { packaged: true })).toBe("collie restart");
  });
});

describe("serviceRunsInstall", () => {
  const deps = (supervisor: string, files: ReturnType<typeof fakeFiles>, platform: "linux" | "win32" = "linux") => ({
    ctx: { home: HOME, configDir: `${CFG}/herdr.collie`, env: { COLLIE_SUPERVISOR: supervisor } },
    files,
    exec: fakeExec(),
    host: hostFor(platform),
  });
  const next = { instance: "collie-next", configDir: `${CFG}/herdr.collie-next` };

  test("null when there is no definition on disk; true or false only when one names a root", () => {
    expect(serviceRunsInstall(deps("systemd", fakeFiles()), next, ROOT)).toBeNull();
    expect(serviceRunsInstall(deps("unsupervised", fakeFiles({ [`${UNITS}/collie-next.service`]: unit(ROOT, "next") })), next, ROOT)).toBeNull();
    expect(serviceRunsInstall(deps("systemd", fakeFiles({ [`${UNITS}/collie-next.service`]: unit(ROOT, "next") })), next, ROOT)).toBe(true);
    expect(serviceRunsInstall(deps("systemd", fakeFiles({ [`${UNITS}/collie-next.service`]: unit("/opt/other", "next") })), next, ROOT)).toBe(false);
  });

  test("Windows: the task file beside `.env` is the definition, and its <Command> names the install root", () => {
    const winRoot = "C:\\Users\\op\\.collie";
    const folder = "C:\\Users\\op\\AppData\\Roaming\\herdr\\plugins\\config\\herdr.collie-next";
    const who = { instance: "collie-next", configDir: folder };
    const task = (binary: string): string =>
      `<Task version="1.2"><Actions Context="Author"><Exec><Command>${binary}</Command><Arguments>_supervise --instance next</Arguments></Exec></Actions><Settings><Enabled>true</Enabled></Settings></Task>`;
    const file = `${folder}\\herdr.collie-next.task.xml`;
    const at = (xml: string | null) => deps("taskscheduler", fakeFiles(xml === null ? {} : { [file]: xml }), "win32");
    expect(serviceRunsInstall(at(null), who, winRoot)).toBeNull();
    // Windows compares paths without case.
    expect(serviceRunsInstall(at(task("c:\\users\\OP\\.collie\\current\\bin\\collie.exe")), who, winRoot)).toBe(true);
    expect(serviceRunsInstall(at(task("C:\\Tools\\collie\\current\\bin\\collie.exe")), who, winRoot)).toBe(false);
  });
});

describe("serviceRunsInstall is exact: only the places this install's layout puts its binary", () => {
  const spec = (root: string, binary: string): ServiceSpec => ({
    root,
    instance: "collie-next",
    binary,
    configDir: `${CFG}/herdr.collie-next`,
    socket: `${HOME}/.config/herdr/herdr.sock`,
    port: 8788,
    tailscaleHosts: "",
    core: null,
  });
  const next = { instance: "collie-next", configDir: `${CFG}/herdr.collie-next` };
  const on = (supervisor: string, file: string, text: string) => ({
    ctx: { home: HOME, configDir: `${CFG}/herdr.collie`, env: { COLLIE_SUPERVISOR: supervisor } },
    files: fakeFiles({ [file]: text }),
    exec: fakeExec(),
    host: hostFor("linux"),
  });
  const unitFor = (root: string, binary: string) => on("systemd", unitFilePath(HOME, "collie-next"), systemdUnit(spec(root, binary)));
  const agentFor = (root: string, binary: string) => on("launchd", agentFilePath(HOME, "collie-next"), launchAgentPlist(spec(root, binary)));

  test("each real layout's unit and agent text, as Collie writes them, reads as this install", () => {
    for (const make of [unitFor, agentFor]) {
      // A checkout, a staged or binary install through `current`, and one pinned to a version folder.
      expect(serviceRunsInstall(make(ROOT, `${ROOT}/bin/collie`), next, ROOT)).toBe(true);
      expect(serviceRunsInstall(make(`${ROOT}/current`, `${ROOT}/current/bin/collie`), next, ROOT)).toBe(true);
      expect(serviceRunsInstall(make(`${ROOT}/versions/1.32.0`, `${ROOT}/versions/1.32.0/bin/collie`), next, `${ROOT}/`)).toBe(true);
    }
  });

  test("an agent under either launchd label (ADR 0196) is the instance's; the written label's wins when both are on disk", () => {
    const literal = (label: string, binary: string) =>
      `<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0">\n<dict>\n  <key>Label</key>\n  <string>${label}</string>\n  <key>ProgramArguments</key>\n  <array>\n    <string>${binary}</string>\n    <string>_exec-bridge</string>\n  </array>\n</dict>\n</plist>\n`;
    const old = `${HOME}/Library/LaunchAgents/herdr.collie-next.plist`;
    const other = `${HOME}/Library/LaunchAgents/dev.colliepwa.collie-next.plist`;
    const at = (files: Record<string, string>) => ({ ...on("launchd", old, ""), files: fakeFiles(files) });
    expect(serviceRunsInstall(at({ [old]: literal("herdr.collie-next", `${ROOT}/bin/collie`) }), next, ROOT)).toBe(true);
    expect(serviceRunsInstall(at({ [other]: literal("dev.colliepwa.collie-next", `${ROOT}/current/bin/collie`) }), next, ROOT)).toBe(true);
    const both = at({ [old]: literal("herdr.collie-next", `${ROOT}/bin/collie`), [other]: literal("dev.colliepwa.collie-next", `${ROOT}-old/bin/collie`) });
    expect(serviceBinary(both, next)).toBe(`${ROOT}/bin/collie`);
    // Another instance's agent under the new label is not this one's.
    expect(serviceRunsInstall(at({ [`${HOME}/Library/LaunchAgents/dev.colliepwa.collie.plist`]: literal("dev.colliepwa.collie", `${ROOT}/bin/collie`) }), next, ROOT)).toBeNull();
  });

  test("a checkout nested in this one, and a sibling root that shares a prefix, are another install", () => {
    for (const make of [unitFor, agentFor]) {
      expect(serviceRunsInstall(make(`${ROOT}/worktrees/x`, `${ROOT}/worktrees/x/bin/collie`), next, ROOT)).toBe(false);
      expect(serviceRunsInstall(make(`${ROOT}-old`, `${ROOT}-old/bin/collie`), next, ROOT)).toBe(false);
      expect(serviceRunsInstall(make(`${ROOT}/versions/1.32.0/x`, `${ROOT}/versions/1.32.0/x/bin/collie`), next, ROOT)).toBe(false);
    }
  });

  test("Windows: the task Collie registers names the exact launcher, compared without case; a nested or prefixed root is another install", () => {
    const winRoot = "C:\\Users\\op\\.collie";
    const folder = "C:\\Users\\op\\AppData\\Roaming\\herdr\\plugins\\config\\herdr.collie-next";
    const who = { instance: "collie-next", configDir: folder };
    const host = hostFor("win32");
    const task = (root: string) =>
      taskXml({ ...spec(root, `${root}\\bin\\collie.exe`), configDir: folder, socket: "\\\\.\\pipe\\herdr" }, { user: "desk\\op", runLevel: "LeastPrivilege", conhost: "C:\\WINDOWS\\system32\\conhost.exe" });
    const at = (root: string) => ({
      ctx: { home: "C:\\Users\\op", configDir: folder, env: { COLLIE_SUPERVISOR: "taskscheduler" } },
      files: fakeFiles({ [taskFilePath(folder, "collie-next", host)]: task(root) }),
      exec: fakeExec(),
      host,
    });
    expect(serviceRunsInstall(at(`${winRoot}\\current`), who, "c:\\users\\OP\\.collie")).toBe(true);
    expect(serviceRunsInstall(at(`${winRoot}\\worktrees\\x`), who, winRoot)).toBe(false);
    expect(serviceRunsInstall(at(`${winRoot}-old`), who, winRoot)).toBe(false);
  });

  test("isInstallBinary names the three places and nothing else", () => {
    const linux = hostFor("linux");
    expect(isInstallBinary(`${ROOT}/versions/1.32.0/bin/collie`, ROOT, linux)).toBe(true);
    expect(isInstallBinary(`${ROOT}/versions//bin/collie`, ROOT, linux)).toBe(false);
    expect(isInstallBinary(`${ROOT}/bin/collie-old`, ROOT, linux)).toBe(false);
    expect(isInstallBinary(`${ROOT}/current/bin/collie.exe`, ROOT, linux)).toBe(false);
  });
});
