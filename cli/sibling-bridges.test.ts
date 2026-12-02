import { describe, expect, test } from "bun:test";

import { hostFor } from "../bridge/host.ts";
import { restartCommandOf } from "./context.ts";
import { fakeExec, fakeFiles } from "./fakes.ts";
import type { SnapshotRead } from "./history.ts";
import { findSiblingBridges, type SiblingTarget, staleSiblingLines } from "./sibling-bridges.ts";

// The other instances of one checkout, named after an update (VM lab 2026-12-01, finding 1). Read
// only: these tests also hold that nothing here restarts or writes anything.

const HOME = "/home/op";
const CFG = `${HOME}/.config/herdr/plugins/config`;
const UNITS = `${HOME}/.config/systemd/user`;
const ROOT = "/home/op/.collie";

/**
 * Each sibling's own `/api/snapshot`, by port: its `update.current` and its restart verdict. A port with
 * no entry does not answer. Every read is recorded with the state folder its credential comes from.
 */
function snapshotsOf(bridges: Record<number, { current: string; restartNeeded: boolean }>) {
  const asked: SiblingTarget[] = [];
  const snapshot = (target: SiblingTarget): Promise<SnapshotRead> => {
    asked.push(target);
    const b = bridges[target.port];
    if (b === undefined) return Promise.resolve({ kind: "silent" });
    return Promise.resolve({ kind: "body", text: JSON.stringify({ update: { current: b.current, restartNeeded: b.restartNeeded, restartCommand: "herdr plugin action invoke restart --plugin herdr.collie-next" } }) });
  };
  return { snapshot, asked };
}

const unit = (root: string, instance: string | null): string =>
  `[Service]\nExecStart=${root}/bin/collie _exec-bridge${instance === null ? "" : `\nEnvironment=COLLIE_INSTANCE=${instance}`}\n`;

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
  test("names the instances whose unit runs THIS checkout, with what each answers, and skips itself", async () => {
    const files = fakeFiles({
      [`${CFG}/herdr.collie/.env`]: "COLLIE_PORT=8787\n",
      [`${CFG}/herdr.collie-next/.env`]: `COLLIE_INSTANCE=next\nCOLLIE_PORT=8788\nCOLLIE_STATE_DIR=${HOME}/.local/state/collie-next\n`,
      [`${CFG}/herdr.collie-other/.env`]: "COLLIE_INSTANCE=other\nCOLLIE_PORT=8789\n",
      [`${UNITS}/collie.service`]: unit(ROOT, null),
      [`${UNITS}/collie-next.service`]: unit(ROOT, "next"),
      // Another checkout on the same machine: a restart there would change nothing here.
      [`${UNITS}/collie-other.service`]: unit("/home/op/apps/collie-other", "other"),
    });
    const { snapshot, asked } = snapshotsOf({ 8788: { current: "1.31.0+22999341e", restartNeeded: true }, 8789: { current: "1.31.0", restartNeeded: true } });
    const ctx = { home: HOME, configDir: `${CFG}/herdr.collie`, env: { COLLIE_SUPERVISOR: "systemd" } };
    const before = new Map(files.entries);
    const found = await findSiblingBridges({ ctx, files, exec: fakeExec(), snapshot, host: hostFor("linux") }, ROOT);
    // The bridge's own command (a Herdr action for a plugin id Herdr does not register) is not the one
    // named: the line carries the shell command that resolves this sibling.
    expect(found).toEqual([{ name: "next", running: "1.31.0+22999341e", restartNeeded: true, restart: "COLLIE_INSTANCE=next collie restart" }]);
    // Its own state folder, so the read carries its own local credential.
    expect(asked.map((t) => [t.port, t.stateDir])).toEqual([[8788, `${HOME}/.local/state/collie-next`]]);
    expect(files.entries).toEqual(before);
  });

  test("the member `crew add --instance hc` made is named by its folder, with a restart that finds that folder", async () => {
    const files = fakeFiles({
      [`${CFG}/herdr.collie/.env`]: "COLLIE_HOST=0.0.0.0\nCOLLIE_PORT=8787\nCOLLIE_INSTANCE=hc\n",
      [`${CFG}/herdr.collie-next/.env`]: "COLLIE_INSTANCE=next\nCOLLIE_PORT=8788\n",
      [`${UNITS}/collie-hc.service`]: unit(ROOT, "hc"),
      [`${UNITS}/collie-next.service`]: unit(ROOT, "next"),
    });
    const { snapshot } = snapshotsOf({ 8787: { current: "1.31.0", restartNeeded: true } });
    const ctx = { home: HOME, configDir: `${CFG}/herdr.collie-next`, env: { COLLIE_SUPERVISOR: "systemd" } };
    const found = await findSiblingBridges({ ctx, files, exec: fakeExec(), snapshot, host: hostFor("linux") }, `${ROOT}/`);
    expect(found).toEqual([{ name: "hc", running: "1.31.0", restartNeeded: true, restart: `HERDR_PLUGIN_CONFIG_DIR=${CFG}/herdr.collie collie restart` }]);
  });

  test("a sibling that gives no verdict is listed with no version, and gets no line", async () => {
    const files = fakeFiles({
      [`${CFG}/herdr.collie/.env`]: "COLLIE_PORT=8787\n",
      [`${CFG}/herdr.collie-next/.env`]: "COLLIE_INSTANCE=next\nCOLLIE_PORT=8788\n",
      [`${UNITS}/collie-next.service`]: unit(ROOT, "next"),
    });
    const ctx = { home: HOME, configDir: `${CFG}/herdr.collie`, env: { COLLIE_SUPERVISOR: "systemd" } };
    const found = await findSiblingBridges({ ctx, files, exec: fakeExec(), snapshot: snapshotsOf({}).snapshot, host: hostFor("linux") }, ROOT);
    expect(found).toEqual([{ name: "next", running: null, restartNeeded: false, restart: "COLLIE_INSTANCE=next collie restart" }]);
    expect(staleSiblingLines(found, "1.32.0")).toEqual([]);
  });

  test("with no service definition on disk to prove the checkout (Task Scheduler, unsupervised), nobody is named", async () => {
    const files = fakeFiles({ [`${CFG}/herdr.collie-next/.env`]: "COLLIE_INSTANCE=next\nCOLLIE_PORT=8788\n" });
    const { snapshot, asked } = snapshotsOf({ 8788: { current: "1.31.0", restartNeeded: true } });
    for (const [platform, supervisor] of [["win32", "taskscheduler"], ["linux", "unsupervised"]] as const) {
      const ctx = { home: HOME, configDir: `${CFG}/herdr.collie`, env: { COLLIE_SUPERVISOR: supervisor } };
      expect(await findSiblingBridges({ ctx, files, exec: fakeExec(), snapshot, host: hostFor(platform) }, ROOT)).toEqual([]);
    }
    expect(asked).toEqual([]);
  });
});

describe("restartCommandOf", () => {
  const has = (...paths: string[]) => (p: string) => paths.includes(p);

  test("each layout gets the shortest command that resolves to it", () => {
    // A named instance in its own folder: main's form.
    expect(restartCommandOf({ instance: "next", configDir: `${CFG}/herdr.collie-next`, home: HOME }, has())).toBe("COLLIE_INSTANCE=next collie restart");
    // The first instance, conventional or legacy.
    expect(restartCommandOf({ instance: null, configDir: `${CFG}/herdr.collie`, home: HOME }, has())).toBe("collie restart");
    expect(restartCommandOf({ instance: null, configDir: `${HOME}/.config/collie`, home: HOME }, has())).toBe("collie restart");
    // Legacy beside a conventional `.env`: a bare `collie restart` would resolve the conventional one.
    expect(restartCommandOf({ instance: null, configDir: `${HOME}/.config/collie`, home: HOME }, has(`${CFG}/herdr.collie/.env`))).toBe(
      `HERDR_PLUGIN_CONFIG_DIR=${HOME}/.config/collie collie restart`,
    );
    // The `crew add --instance hc` member: `COLLIE_INSTANCE=hc` alone looks for `herdr.collie-hc`.
    expect(restartCommandOf({ instance: "hc", configDir: `${CFG}/herdr.collie`, home: HOME }, has())).toBe(`HERDR_PLUGIN_CONFIG_DIR=${CFG}/herdr.collie collie restart`);
  });
});
