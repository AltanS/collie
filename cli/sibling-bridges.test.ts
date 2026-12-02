import { describe, expect, test } from "bun:test";

import { hostFor } from "../bridge/host.ts";
import { commandLaneOf, commandOf } from "./context.ts";
import { fakeExec, fakeFiles } from "./fakes.ts";
import type { SnapshotRead } from "./history.ts";
import { findSiblingBridges, serviceRunsInstall, type SiblingContext, staleSiblingLines } from "./sibling-bridges.ts";

// The other instances of one checkout, named after an update (VM lab 2026-12-01, finding 1). Read
// only: these tests also hold that nothing here restarts or writes anything.

const HOME = "/home/op";
const CFG = `${HOME}/.config/herdr/plugins/config`;
const UNITS = `${HOME}/.config/systemd/user`;
const ROOT = "/home/op/.collie";

/**
 * Each sibling's own `/api/snapshot`, by port: its `update.current` and its restart verdict. A port with
 * no entry does not answer. Every read is recorded with the sibling it was for.
 */
function snapshotsOf(bridges: Record<number, { current: string; restartNeeded: boolean }>) {
  const asked: SiblingContext[] = [];
  const snapshot = (sibling: SiblingContext): Promise<SnapshotRead> => {
    asked.push(sibling);
    const b = bridges[sibling.port];
    if (b === undefined) return Promise.resolve({ kind: "silent" });
    return Promise.resolve({ kind: "body", text: JSON.stringify({ update: { current: b.current, restartNeeded: b.restartNeeded, restartCommand: "whatever the bridge spells" } }) });
  };
  return { snapshot, asked };
}

const unit = (root: string, instance: string | null): string =>
  `[Service]\nExecStart=${root}/bin/collie _exec-bridge${instance === null ? "" : `\nEnvironment=COLLIE_INSTANCE=${instance}`}\n`;

/** A sibling as `loadContext` resolves it: its folder, its state folder, its port (config files included). */
const sib = (instance: string | null, folder: string, port: number, stateDir = `${HOME}/.local/state/collie`): SiblingContext => ({
  instance,
  configDir: folder,
  home: HOME,
  root: ROOT,
  env: {},
  port,
  stateDir,
});

/** The loader seam: a name with no entry does not load (it throws in the real one), so it is skipped. */
const loads = (by: Record<string, SiblingContext>) => (name: string): SiblingContext | null => by[name] ?? null;

describe("staleSiblingLines", () => {
  test("one line per sibling still on an older bridge; an up to date, newer or silent one gets none", () => {
    const lines = staleSiblingLines(
      [
        { name: "next", running: "1.31.0+22999341e", restartNeeded: true, restart: "COLLIE_INSTANCE=next collie restart" },
        // Its verdict is recomputed at most every 5 s: an older version names it even before the flag.
        { name: "slow", running: "1.31.0", restartNeeded: false, restart: "COLLIE_INSTANCE=slow collie restart" },
        { name: "tree", running: "1.32.0", restartNeeded: false, restart: "COLLIE_INSTANCE=tree collie restart" },
        { name: "lab", running: "1.33.0-edge.1", restartNeeded: true, restart: "COLLIE_INSTANCE=lab collie restart" },
        { name: "off", running: null, restartNeeded: false, restart: "COLLIE_INSTANCE=off collie restart" },
        // The same version, rebuilt: the bridge's own verdict is what tells.
        { name: "same", running: "1.32.0", restartNeeded: true, restart: "COLLIE_INSTANCE=same collie restart" },
      ],
      "1.32.0+abc",
    );
    expect(lines).toEqual([
      "note: the instance next of this install still runs 1.31.0. Restart it onto 1.32.0: COLLIE_INSTANCE=next collie restart",
      "note: the instance slow of this install still runs 1.31.0. Restart it onto 1.32.0: COLLIE_INSTANCE=slow collie restart",
      "note: the instance same of this install still runs a build of 1.32.0 from before this update. Restart it onto 1.32.0: COLLIE_INSTANCE=same collie restart",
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
      default: sib(null, `${CFG}/herdr.collie`, 8787),
      next: sib("next", `${CFG}/herdr.collie-next`, 8788, `${HOME}/.local/state/collie-next`),
      other: sib("other", `${CFG}/herdr.collie-other`, 8789),
    });
    const { snapshot, asked } = snapshotsOf({ 8788: { current: "1.31.0+22999341e", restartNeeded: true }, 8789: { current: "1.31.0", restartNeeded: true } });
    const before = new Map(files.entries);
    const found = await findSiblingBridges({ ctx: ctx(`${CFG}/herdr.collie`), files, exec: fakeExec(), host: hostFor("linux"), load, snapshot }, ROOT);
    // The bridge's own spelling is not the one named: the line carries this install's own binary.
    expect(found).toEqual([{ name: "next", running: "1.31.0+22999341e", restartNeeded: true, restart: `COLLIE_INSTANCE=next ${ROOT}/bin/collie restart` }]);
    expect(asked.map((t) => [t.port, t.stateDir])).toEqual([[8788, `${HOME}/.local/state/collie-next`]]);
    expect(files.entries).toEqual(before);
  });

  test("the member `crew add --instance hc` made is named by its folder, with a restart that finds that folder", async () => {
    const files = fakeFiles({
      [`${CFG}/herdr.collie/.env`]: "COLLIE_INSTANCE=hc\n",
      [`${CFG}/herdr.collie-next/.env`]: "COLLIE_INSTANCE=next\n",
      [`${UNITS}/collie-hc.service`]: unit(ROOT, "hc"),
      [`${UNITS}/collie-next.service`]: unit(ROOT, "next"),
    });
    const load = loads({ default: sib("hc", `${CFG}/herdr.collie`, 8787), next: sib("next", `${CFG}/herdr.collie-next`, 8788) });
    const { snapshot } = snapshotsOf({ 8787: { current: "1.31.0", restartNeeded: true } });
    const found = await findSiblingBridges({ ctx: ctx(`${CFG}/herdr.collie-next`), files, exec: fakeExec(), host: hostFor("linux"), load, snapshot }, `${ROOT}/`);
    expect(found).toEqual([{ name: "hc", running: "1.31.0", restartNeeded: true, restart: `HERDR_PLUGIN_CONFIG_DIR=${CFG}/herdr.collie ${ROOT}/bin/collie restart` }]);
  });

  test("a sibling whose context does not load is skipped without a word; one that gives no verdict gets no line", async () => {
    const files = fakeFiles({
      [`${CFG}/herdr.collie/.env`]: "COLLIE_PORT=8787\n",
      [`${CFG}/herdr.collie-next/.env`]: "COLLIE_INSTANCE=next\n",
      [`${CFG}/herdr.collie-broken/.env`]: "COLLIE_INSTANCE=broken\n",
      [`${UNITS}/collie-next.service`]: unit(ROOT, "next"),
      [`${UNITS}/collie-broken.service`]: unit(ROOT, "broken"),
    });
    const load = loads({ default: sib(null, `${CFG}/herdr.collie`, 8787), next: sib("next", `${CFG}/herdr.collie-next`, 8788) });
    const found = await findSiblingBridges({ ctx: ctx(`${CFG}/herdr.collie`), files, exec: fakeExec(), host: hostFor("linux"), load, snapshot: snapshotsOf({}).snapshot }, ROOT);
    expect(found).toEqual([{ name: "next", running: null, restartNeeded: false, restart: `COLLIE_INSTANCE=next ${ROOT}/bin/collie restart` }]);
    expect(staleSiblingLines(found, "1.32.0")).toEqual([]);
  });

  test("with no service definition on disk to prove the checkout (Task Scheduler, unsupervised), nobody is named", async () => {
    const files = fakeFiles({ [`${CFG}/herdr.collie-next/.env`]: "COLLIE_INSTANCE=next\n" });
    const { snapshot, asked } = snapshotsOf({ 8788: { current: "1.31.0", restartNeeded: true } });
    const load = loads({ next: sib("next", `${CFG}/herdr.collie-next`, 8788) });
    for (const [platform, supervisor] of [["win32", "taskscheduler"], ["linux", "unsupervised"]] as const) {
      const c = { home: HOME, configDir: `${CFG}/herdr.collie`, env: { COLLIE_SUPERVISOR: supervisor } };
      expect(await findSiblingBridges({ ctx: c, files, exec: fakeExec(), host: hostFor(platform), load, snapshot }, ROOT)).toEqual([]);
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
  const ctxWith = (PATH: string | undefined) => ({ instance: "next", configDir: `${CFG}/herdr.collie-next`, home: HOME, root: `${ROOT}/versions/1.32.0`, env: { PATH } });

  test("PATH's collie counts only when it resolves to this install's binary; a version folder names `current`", () => {
    expect(commandOf(ctxWith("/home/op/.local/bin:/usr/bin"), hostFor("linux"), seams(real), "restart")).toBe("COLLIE_INSTANCE=next collie restart");
    // Another install first on PATH, and no collie on PATH at all.
    expect(commandOf(ctxWith("/usr/bin:/home/op/.local/bin"), hostFor("linux"), seams(real), "restart")).toBe(`COLLIE_INSTANCE=next ${own} restart`);
    expect(commandOf(ctxWith(undefined), hostFor("linux"), seams(real), "restart")).toBe(`COLLIE_INSTANCE=next ${own} restart`);
    expect(commandLaneOf(ctxWith(undefined), hostFor("linux"), seams(real))).toMatchObject({ binary: own, onPath: false, platform: "linux" });
  });

  test("a line for the run's record (`--run-id`) names the full path even when PATH's collie is this install", () => {
    const ctx = ctxWith("/home/op/.local/bin");
    expect(commandOf(ctx, hostFor("linux"), seams(real), "restart", { terminal: false })).toBe(`COLLIE_INSTANCE=next ${own} restart`);
  });

  test("a packaged install keeps `collie restart`, with the selector for a named instance, never a path under the package", () => {
    const ctx = { ...ctxWith(undefined), root: "/usr/lib/collie" };
    expect(commandOf(ctx, hostFor("linux"), seams({}), "restart", { packaged: true })).toBe("COLLIE_INSTANCE=next collie restart");
    expect(commandOf({ ...ctx, instance: null, configDir: `${CFG}/herdr.collie` }, hostFor("linux"), seams({}), "restart", { packaged: true })).toBe("collie restart");
  });
});

describe("serviceRunsInstall", () => {
  const deps = (supervisor: string, files: ReturnType<typeof fakeFiles>, platform: "linux" | "win32" = "linux") => ({
    ctx: { home: HOME, configDir: `${CFG}/herdr.collie`, env: { COLLIE_SUPERVISOR: supervisor } },
    files,
    exec: fakeExec(),
    host: hostFor(platform),
  });
  const next = { instance: "next", configDir: `${CFG}/herdr.collie-next` };

  test("null when there is no definition on disk; true or false only when one names a root", () => {
    expect(serviceRunsInstall(deps("systemd", fakeFiles()), next, ROOT)).toBeNull();
    expect(serviceRunsInstall(deps("unsupervised", fakeFiles({ [`${UNITS}/collie-next.service`]: unit(ROOT, "next") })), next, ROOT)).toBeNull();
    expect(serviceRunsInstall(deps("systemd", fakeFiles({ [`${UNITS}/collie-next.service`]: unit(ROOT, "next") })), next, ROOT)).toBe(true);
    expect(serviceRunsInstall(deps("systemd", fakeFiles({ [`${UNITS}/collie-next.service`]: unit("/opt/other", "next") })), next, ROOT)).toBe(false);
  });

  test("Windows: the task file beside `.env` is the definition, and its <Command> names the install root", () => {
    const winRoot = "C:\\Users\\op\\.collie";
    const folder = "C:\\Users\\op\\AppData\\Roaming\\herdr\\plugins\\config\\herdr.collie-next";
    const who = { instance: "next", configDir: folder };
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
