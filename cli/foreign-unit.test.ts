// A SYSTEMD UNIT ANOTHER MANAGER OWNS (ADR 0211). Home Manager links the unit in from the Nix store, or a
// person keeps a unit this user may not write. Up to 1.33.3 `restart` and the update's restart ran
// `systemctl disable --now` first. On a linked unit that deletes the link, and Collie then wrote its own
// file in the place of the declared one; on a read-only file the write failed after the stop, and the
// bridge stayed down. Both were run against a real systemd user manager on 2026-12-23. No systemd
// answers here: what is pinned is which calls go out, and that the unit file is never touched.

import { describe, expect, test } from "bun:test";
import { join } from "node:path";

import { CONFIG, fakeLinkFs, HOME, ROOT, STATE, type Scripted } from "./fakes.ts";
import { hostFor } from "../bridge/host.ts";
import { parseUpdateRun } from "../bridge/update-run.ts";
import { EXIT } from "./io.ts";
import { cmdRestart, cmdStart, cmdStop, cmdUninstall, foreignUnit } from "./lifecycle.ts";
import { harness, type Harness, type HarnessOptions } from "./lifecycle.rig.ts";
import { serviceBinary, serviceRunsInstall, unitElsewhere } from "./sibling-bridges.ts";
import { APPLY_UNHEALTHY, cmdApplyUpdate, cmdUpdate } from "./update.ts";
import {
  BINARY_APPLY,
  binaryHarness,
  type BinaryOptions,
  GIT,
  harness as updateHarness,
  LS_REMOTE,
  MANAGED,
  runner,
  SHALLOW,
  STAGED_TARGET,
  TAG_REMOTE,
} from "./update.rig.ts";

const UNIT = join(HOME, ".config", "systemd", "user", "collie.service");
/** A unit as a person declares it, with systemd's `%h` for the home folder. */
const unitOf = (binary: string): string => `[Service]\nWorkingDirectory=%h\nExecStart=${binary} _exec-bridge\nRestart=on-failure\n`;
const DECLARED = unitOf(`${ROOT}/bin/collie`);

type UnitFile = "link" | "read-only file";
const OWNED_ELSEWHERE: readonly UnitFile[] = ["link", "read-only file"];

/** Give the unit in `files` one of the two forms that are not Collie's. */
const makeForeign = (files: Harness["files"], unitFile: UnitFile): void => {
  if (unitFile === "link") files.entryTypes.set(UNIT, "symlink");
  else files.readOnly.add(UNIT);
};
const foreign = (unitFile: UnitFile, over: HarnessOptions = {}): Harness => {
  const h = harness({ ...over, files: { [UNIT]: DECLARED, ...over.files } });
  makeForeign(h.files, unitFile);
  return h;
};
/** The systemctl calls that change something: everything but the reads. */
const changes = (calls: readonly string[]): string[] =>
  calls.filter((c) => c.startsWith("systemctl ") && !/ (show-environment|is-active|show) ?/.test(c));
const RELOAD = "systemctl --user daemon-reload";
/** {@link changes} without the reload, which reads the unit files again and changes nothing. */
const driven = (calls: readonly string[]): string[] => changes(calls).filter((c) => c !== RELOAD);

describe("which unit is another manager's", () => {
  test("a symlink, a symlink whose target is gone, and a file this user may not write", () => {
    const mine = { unit: "collie", file: UNIT };
    for (const unitFile of OWNED_ELSEWHERE) expect(foreignUnit(foreign(unitFile).deps)).toEqual(mine);
    const dangling = harness();
    dangling.files.entryTypes.set(UNIT, "symlink");
    expect(foreignUnit(dangling.deps)).toEqual(mine);
  });

  test("Collie's own regular file, and no file at all, are not, and cost no extra call", () => {
    for (const h of [harness({ files: { [UNIT]: DECLARED } }), harness()]) {
      expect(foreignUnit(h.deps)).toBeNull();
      expect(h.exec.calls).toEqual([]);
    }
  });

  test("a probe that cannot answer is not a no", () => {
    const h = harness({ files: { [UNIT]: DECLARED } });
    const files = { ...h.files, writable: () => null };
    expect(foreignUnit({ ...h.deps, files })).toBeNull();
  });

  test("a named instance asks about its own unit only", () => {
    expect(foreignUnit(foreign("link", { instance: "collie-next" }).deps)).toBeNull();
  });

  test("off systemd the file decides nothing", () => {
    expect(foreignUnit(foreign("link", { answers: [["systemctl --user show-environment", { code: 1 }]] }).deps)).toBeNull();
    expect(foreignUnit(foreign("link", { host: hostFor("darwin") }).deps)).toBeNull();
  });
});

for (const unitFile of OWNED_ELSEWHERE) {
  describe(`the verbs on a unit that is a ${unitFile}`, () => {
    /** Whatever ran: the file is as declared, and no call added or deleted a link. */
    const untouched = (h: Harness): void => {
      expect(h.files.read(UNIT)).toBe(DECLARED);
      expect(h.files.ops.filter((op) => op.includes("collie.service"))).toEqual([]);
      expect(h.exec.calls.filter((c) => /systemctl --user (enable|disable)/.test(c))).toEqual([]);
    };

    test("restart reloads an edited unit, then is one systemctl restart, and the banner follows", async () => {
      const h = foreign(unitFile);
      expect(await cmdRestart(h.deps)).toBe(EXIT.OK);
      expect(changes(h.exec.calls)).toEqual([RELOAD, "systemctl --user restart collie"]);
      expect(h.io.stdout).toContain("bridge restarted (systemd --user: collie, a unit Collie does not manage)");
      expect(h.io.stdout).not.toContain("bridge stopped");
      expect(h.io.stdout.join("\n")).toContain("Collie is running");
      untouched(h);
    });

    test("start is one systemctl start", async () => {
      const h = foreign(unitFile);
      expect(await cmdStart(h.deps)).toBe(EXIT.OK);
      expect(changes(h.exec.calls)).toEqual([RELOAD, "systemctl --user start collie"]);
      untouched(h);
    });

    test("stop is one systemctl stop, and says that the next login can start it again", async () => {
      const h = foreign(unitFile);
      expect(await cmdStop(h.deps)).toBe(EXIT.OK);
      expect(changes(h.exec.calls)).toEqual(["systemctl --user stop collie"]);
      expect(h.io.stdout.join("\n")).toContain(`Collie does not manage the unit collie (${UNIT}), so it was stopped and not disabled.`);
      expect(h.io.stdout).toContain("bridge stopped");
      untouched(h);
    });

    test("uninstall stops it, keeps the unit, and does not claim it removed or disabled it", async () => {
      const h = foreign(unitFile, { files: { [`${CONFIG}/collie.pid`]: "999\n" } });
      expect(await cmdUninstall(h.deps)).toBe(EXIT.OK);
      expect(changes(h.exec.calls)).toEqual(["systemctl --user stop collie"]);
      const out = h.io.stdout.join("\n");
      expect(out).toContain("✓ uninstalled: service stopped, Collie's tailscale serve mapping removed");
      expect(out).toContain(`kept: ${UNIT}, a service definition Collie does not manage.`);
      expect(out).not.toContain("definition removed");
      expect(h.files.exists(`${CONFIG}/collie.pid`)).toBe(false);
      untouched(h);
    });

    test("a refused restart prints systemd's reason and fails, with nothing stopped first", async () => {
      const h = foreign(unitFile, { answers: [["systemctl --user restart collie", { code: 1, stderr: "Unit collie.service is masked.\n" }]] });
      expect(await cmdRestart(h.deps)).toBe(EXIT.FAIL);
      expect(driven(h.exec.calls)).toEqual(["systemctl --user restart collie"]);
      expect(h.io.stderr).toContain("Unit collie.service is masked.");
      expect(h.io.stderr.join("\n")).toContain(`Collie does not manage this unit (${UNIT}): it is a link, or a file you cannot write.`);
      expect(h.io.stderr.join("\n")).toContain("remove that file and run `collie start`");
      untouched(h);
    });
  });
}

test("a unit systemd does not know is already stopped, so uninstall goes on", async () => {
  const h = foreign("link", { answers: [["systemctl --user stop collie", { code: 5, stderr: "Unit collie.service not loaded.\n" }]] });
  expect(await cmdUninstall(h.deps)).toBe(EXIT.OK);
  expect(h.io.stderr).toEqual([]);
});

test("Collie's own unit: restart stops, writes and enables it as before", async () => {
  const h = harness({ files: { [UNIT]: DECLARED } });
  expect(await cmdRestart(h.deps)).toBe(EXIT.OK);
  expect(changes(h.exec.calls)).toEqual([
    "systemctl --user disable --now collie",
    "systemctl --user daemon-reload",
    "systemctl --user enable --now collie",
  ]);
  expect(h.files.read(UNIT)).not.toBe(DECLARED);
});

describe("the binary a declared unit starts", () => {
  const SHOW = "systemctl --user show collie -p ExecStart -p Environment -p WorkingDirectory -p MainPID -p NeedDaemonReload";
  /** `shown` is what systemd says it runs; without it systemd does not know the unit, and the file is read. */
  const deps = (binary: string, links: Parameters<typeof fakeLinkFs>[0] = {}, shown = "") => {
    const h = foreign("link", { files: { [UNIT]: unitOf(binary) }, answers: [[SHOW, { stdout: shown }]] });
    return { ...h.deps, link: fakeLinkFs(links), files: h.files };
  };
  /** `systemctl show`'s lines, as systemd 255 prints them. */
  const shows = (path: string, over: { env?: string; pid?: number } = {}): string =>
    `MainPID=${over.pid ?? 0}\nExecStart={ path=${path} ; argv[]=${path} _exec-bridge ; ignore_errors=no ; start_time=[n/a] ; stop_time=[n/a] ; pid=0 ; code=(null) ; status=0/0 }\nEnvironment=${over.env ?? ""}\n`;

  test("%h is the home folder", () => {
    const d = deps("%h/apps/collie/bin/collie");
    expect(serviceBinary(d, d.ctx)).toBe(`${HOME}/apps/collie/bin/collie`);
    expect(serviceRunsInstall(d, d.ctx, `${HOME}/apps/collie`)).toBe(true);
  });

  test("the published binary, by its own path, through a linked folder, or by the name `collie link` publishes", () => {
    const published = `${ROOT}/bin/collie`;
    expect(unitElsewhere(deps(published), published)).toBeNull();
    const aliased = deps("%h/collie/bin/collie");
    aliased.files.entries.set(`${HOME}/collie/bin/collie`, { text: "" });
    aliased.files.realPaths.set(`${HOME}/collie`, ROOT);
    expect(unitElsewhere(aliased, published)).toBeNull();
    const named = deps("%h/.local/bin/collie", { [`${HOME}/.local/bin/collie`]: { kind: "symlink", target: published } });
    expect(unitElsewhere(named, published)).toBeNull();
  });

  test("another binary, and a version folder that `current` still names, are elsewhere", () => {
    const store = "/nix/store/abc-collie/bin/collie";
    expect(unitElsewhere(deps(store), `${ROOT}/bin/collie`)).toEqual({ unit: "collie", file: UNIT, binary: store, root: null, folder: null });
    const pinned = deps("/inst/versions/1.0.0/bin/collie");
    pinned.files.entries.set("/inst/current/bin/collie", { text: "" });
    pinned.files.entries.set("/inst/versions/1.0.0/bin/collie", { text: "" });
    pinned.files.realPaths.set("/inst/current", "/inst/versions/1.0.0");
    expect(unitElsewhere(pinned, "/inst/current/bin/collie")?.binary).toBe("/inst/versions/1.0.0/bin/collie");
    expect(unitElsewhere(deps("/inst/current/bin/collie"), "/inst/current/bin/collie")).toBeNull();
  });

  test("systemd's own answer decides over the file: a drop-in, quotes, a prefix", () => {
    const published = `${ROOT}/bin/collie`;
    expect(unitElsewhere(deps(published, {}, shows("/opt/other/bin/collie")), published)?.binary).toBe("/opt/other/bin/collie");
    expect(unitElsewhere(deps(`-"${published}"`, {}, shows(published)), published)).toBeNull();
  });

  test("a unit edited since systemd read it is judged by the file, which is what the restart runs", () => {
    const published = `${ROOT}/bin/collie`;
    const old = shows("/nix/store/abc-collie/bin/collie");
    expect(unitElsewhere(deps(published, {}, `${old}NeedDaemonReload=no\n`), published)?.binary).toBe("/nix/store/abc-collie/bin/collie");
    expect(unitElsewhere(deps(published, {}, `${old}NeedDaemonReload=yes\n`), published)).toBeNull();
  });

  test("a wrapper is judged by the process it became, and one that shows nothing is left to the health check", () => {
    const published = `${ROOT}/bin/collie`;
    const wrapped = (argv0: string | null) => {
      const d = deps("/usr/bin/env", {}, shows("/usr/bin/env", { pid: 4711 }));
      if (argv0 !== null) d.files.entries.set("/proc/4711/cmdline", { text: `${argv0}\u0000_exec-bridge\u0000` });
      return d;
    };
    expect(unitElsewhere(wrapped(published), published)).toBeNull();
    expect(unitElsewhere(wrapped("/nix/store/abc-collie/bin/collie"), published)?.binary).toBe("/nix/store/abc-collie/bin/collie");
    expect(unitElsewhere(wrapped("/bin/sh"), published)).toBeNull();
    expect(unitElsewhere(wrapped(null), published)).toBeNull();
  });

  test("an ExecStart that names a collie decides over the process, which may be from before an edit", () => {
    const published = `${ROOT}/bin/collie`;
    const d = deps(published, {}, shows("/opt/other/bin/collie", { pid: 4711 }));
    d.files.entries.set("/proc/4711/cmdline", { text: `${published}\u0000_exec-bridge\u0000` });
    expect(unitElsewhere(d, published)?.binary).toBe("/opt/other/bin/collie");
  });

  test("a COLLIE_PLUGIN_ROOT that names another folder is in the way too: the bridge reads its version there", () => {
    const current = "/inst/current/bin/collie";
    const rooted = (root: string) => unitElsewhere(deps(current, {}, shows(current, { env: `PATH=/usr/bin ${root} COLLIE_PORT=8787` })), current);
    expect(rooted("COLLIE_PLUGIN_ROOT=/inst/versions/1.0.0")).toEqual({ unit: "collie", file: UNIT, binary: null, root: "/inst/versions/1.0.0", folder: null });
    expect(rooted('"COLLIE_PLUGIN_ROOT=/in st/versions/1.0.0"')?.root).toBe("/in st/versions/1.0.0");
    expect(rooted("COLLIE_PLUGIN_ROOT=/inst/current")).toBeNull();
    // Set and empty is not set, for the bridge too.
    expect(rooted("COLLIE_PLUGIN_ROOT=")).toBeNull();
    const inPlace = `${ROOT}/bin/collie`;
    expect(unitElsewhere(deps(inPlace, {}, shows(inPlace, { env: `COLLIE_PLUGIN_ROOT=${ROOT}` })), inPlace)).toBeNull();
  });

  test("a WorkingDirectory in one of the install's version folders is in the way: a later update removes it", () => {
    const current = "/inst/current/bin/collie";
    const runsIn = (folder: string) => {
      const d = deps(current, {}, `${shows(current)}WorkingDirectory=${folder}\n`);
      d.files.entries.set("/inst/versions/1.0.0/bin/collie", { text: "" });
      return unitElsewhere(d, current);
    };
    expect(runsIn("/inst/versions/1.0.0")).toEqual({ unit: "collie", file: UNIT, binary: null, root: null, folder: "/inst/versions/1.0.0" });
    // `!`: declared with a `-`, so a missing folder stops no start.
    for (const fine of ["!/inst/versions/1.0.0", "/inst/current", "/inst", HOME, "/srv/versions/other", ""]) expect(runsIn(fine)).toBeNull();
  });

  test("Collie's own unit is never elsewhere: the restart writes it again", () => {
    const h = harness({ files: { [UNIT]: unitOf("/elsewhere/bin/collie") } });
    expect(unitElsewhere({ ...h.deps, link: fakeLinkFs() }, `${ROOT}/bin/collie`)).toBeNull();
  });
});

describe("an in-place update under another manager's unit", () => {
  const MOVES: NonNullable<Scripted["answers"]> = [
    ...MANAGED,
    [`${GIT} ls-remote --tags ${TAG_REMOTE}`, { stdout: LS_REMOTE }],
    [`${GIT} rev-parse HEAD`, { stdout: "a1a1a1a1\n" }],
    ...SHALLOW,
  ];
  const update = (unit: string, health: NonNullable<Parameters<typeof updateHarness>[0]>["health"]) => {
    const h = updateHarness({ installed: "0.31.1", answers: MOVES, health, env: { COLLIE_UPDATE_HEALTH_TIMEOUT_MS: "3000" } });
    h.files.entries.set(UNIT, { text: unit });
    h.files.entryTypes.set(UNIT, "symlink");
    return h;
  };

  test("a unit that starts this install is restarted by the child, as Collie's own is", async () => {
    const h = update(DECLARED, [{ version: "0.31.1" }]);
    expect(await cmdApplyUpdate(h.deps)).toBe(EXIT.OK);
    expect(h.restarts).toBe(1);
    expect(h.io.stdout).toContain("✓ update complete");
  });

  const ELSEWHERE = `its unit collie (${UNIT}), which Collie does not manage, starts /nix/store/abc-collie/bin/collie, so nothing was restarted.`;
  const NEXT = `point the unit's ExecStart at ${ROOT}/bin/collie where you declare it, then run: systemctl --user daemon-reload && systemctl --user restart collie`;

  test("a unit that starts another binary: the child restarts nothing and says so, whatever started it", async () => {
    // A parent of 1.33.3 knows nothing of the rule, so the words cannot be left to it.
    const h = update(unitOf("/nix/store/abc-collie/bin/collie"), [{ down: true }]);
    expect(await cmdApplyUpdate(h.deps)).toBe(EXIT.OK);
    expect(h.restarts).toBe(0);
    expect(driven(h.exec.calls)).toEqual([]);
    const out = h.io.stdout.join("\n");
    expect(out).toContain(ELSEWHERE);
    expect(out).toContain(NEXT);
    expect(out).not.toContain("update complete");
  });

  test("a unit that starts another binary: the parent waits for nothing, and the record ends idle with the reason", async () => {
    const h = update(unitOf("/nix/store/abc-collie/bin/collie"), [{ down: true }]);
    expect(await cmdUpdate(h.deps, ["--run-id", "r-nix"])).toBe(EXIT.OK);
    // The child, a fake here, said the lines already.
    expect(h.io.stdout.join("\n")).not.toContain("which Collie does not manage");
    expect(driven(h.exec.calls)).toEqual([]);
    expect(h.restarts).toBe(0);
    const run = parseUpdateRun(h.files.read(`${STATE}/update.json`));
    expect(run).toMatchObject({ state: "idle", runId: "r-nix", from: "0.31.1", to: STAGED_TARGET });
    expect(run?.reason).toContain(`this instance's bridge still runs 0.31.1, and ${ELSEWHERE}`);
    expect(run?.reason).toContain(`To run ${STAGED_TARGET}, ${NEXT}`);
  });

  test("a child that restarted the unit and saw it fail is a failed update, whatever the unit shows now", async () => {
    const h = updateHarness({ installed: "0.31.1", answers: [[`${ROOT}$ PATH=/fake:$PATH /fake/bun ${ROOT}/cli/main.ts _apply-update`, { code: APPLY_UNHEALTHY }], ...MOVES], health: [{ down: true }] });
    h.files.entries.set(UNIT, { text: unitOf("/nix/store/abc-collie/bin/collie") });
    h.files.entryTypes.set(UNIT, "symlink");
    expect(await cmdUpdate(h.deps, ["--run-id", "r-bad"])).toBe(EXIT.BRIDGE_DOWN);
    expect(parseUpdateRun(h.files.read(`${STATE}/update.json`))?.state).toBe("stuck");
  });

  // 1.33.3's own code builds and restarts on the way down to it: it would take the unit over.
  test("--to-tag to a build from before the rule is refused before anything moves", async () => {
    for (const [unitFile, tag] of [["link", "v0.31.1"], ["link", "0.31.1"], ["read-only file", "v0.31.1"]] as const) {
      const h = update(DECLARED, [{ version: "0.31.1" }]);
      h.files.entryTypes.delete(UNIT);
      makeForeign(h.files, unitFile);
      expect(await cmdUpdate(h.deps, ["--to-tag", tag, "--downgrade", "--run-id", "r-down"])).toBe(EXIT.FAIL);
      expect(h.io.stderr.join("\n")).toContain("v0.31.1 would replace the unit collie, which Collie does not manage, or leave the bridge stopped.");
      expect(h.io.stderr.join("\n")).toContain("git checkout --detach v0.31.1");
      expect(h.exec.calls.filter((c) => c.startsWith(`${GIT} fetch`) || c.startsWith(`${GIT} checkout`) || c.includes("_apply-update"))).toEqual([]);
      expect(driven(h.exec.calls)).toEqual([]);
      expect(parseUpdateRun(h.files.read(`${STATE}/update.json`))).toMatchObject({ state: "idle", runId: "r-down" });
    }
  });

  test("Collie's own unit goes down to such a build as before", async () => {
    const h = updateHarness({ installed: "0.32.0", answers: MOVES, health: [{ version: "0.31.1" }] });
    h.files.entries.set(UNIT, { text: DECLARED });
    await cmdUpdate(h.deps, ["--to-tag", "v0.31.1", "--downgrade"]);
    expect(h.io.stderr.join("\n")).not.toContain("which Collie does not manage");
    expect(h.exec.calls.some((c) => c.includes("_apply-update"))).toBe(true);
  });

  test("a bridge that does not come up is not told to go back to a build from before the rule", async () => {
    const h = update(DECLARED, [{ down: true }]);
    expect(await cmdUpdate(h.deps)).toBe(EXIT.BRIDGE_DOWN);
    expect(h.io.stderr.join("\n")).not.toContain("--to-tag");
    expect(h.io.stderr.join("\n")).toContain("nothing was rolled back. Look with `collie logs`");
  });
});

// The detached runner of a staged or release install: flip `current`, restart, wait, one roll back.
describe("the staged runner under another manager's unit", () => {
  const CURRENT = "/inst/current/bin/collie";
  const staged = (binary: string, over: BinaryOptions = {}) => {
    const h = binaryHarness({ others: ["0.9.0"], env: { COLLIE_UPDATE_HEALTH_TIMEOUT_MS: "2000" }, ...over });
    h.files.entries.set(UNIT, { text: unitOf(binary) });
    h.files.entryTypes.set(UNIT, "symlink");
    return h;
  };
  /** The new binary's own `restart`: an older build behind `current` would take the unit over in it. */
  const throughCurrent = (calls: readonly string[]): string[] => calls.filter((c) => c.endsWith("current/bin/collie restart"));

  test("a unit that starts `current` is restarted by systemctl, and the health check decides", async () => {
    const h = staged(CURRENT);
    expect(await runner(h, BINARY_APPLY)).toBe(EXIT.OK);
    expect(driven(h.exec.calls)).toEqual(["systemctl --user restart collie"]);
    expect(throughCurrent(h.exec.calls)).toEqual([]);
    expect(parseUpdateRun(h.files.read(`${STATE}/update.json`))?.state).toBe("done");
  });

  test("a failed health check rolls back with a second systemctl restart, never with the old build's own", async () => {
    const h = staged(CURRENT, { health: [{ version: "1.0.0" }] });
    expect(await runner(h, BINARY_APPLY)).toBe(EXIT.FAIL);
    expect(driven(h.exec.calls)).toEqual(["systemctl --user restart collie", "systemctl --user restart collie"]);
    expect(throughCurrent(h.exec.calls)).toEqual([]);
    expect(parseUpdateRun(h.files.read(`${STATE}/update.json`))?.state).toBe("rolled-back");
  });

  test("a unit pinned to a version folder: `current` moves, nothing restarts, and the run is not a failed one", async () => {
    const h = staged("/inst/versions/1.0.0/bin/collie", { health: [{ down: true }] });
    await runner(h, BINARY_APPLY);
    expect(driven(h.exec.calls)).toEqual([]);
    expect(h.link.ops.filter((op) => op.startsWith("symlink"))).toEqual(["symlink versions/1.1.0 /inst/.current.new"]);
    const run = parseUpdateRun(h.files.read(`${STATE}/update.json`));
    expect(run?.state).toBe("idle");
    expect(run?.reason).toContain(`point the unit's ExecStart at ${CURRENT} where you declare it`);
  });

  test("a terminal roll back under such a unit moves the files and does not claim the bridge runs them", async () => {
    const pinned = staged("/inst/versions/1.0.0/bin/collie", { currentSays: "0.9.0" });
    expect(await cmdUpdate(pinned.deps, ["--rollback"])).toBe(EXIT.OK);
    expect(pinned.restarts).toBe(0);
    const out = pinned.io.stdout.join("\n");
    expect(out).toContain("✓ the files are back on 0.9.0");
    expect(out).not.toContain("✓ rolled back to");
    expect(out).toContain("starts /inst/versions/1.0.0/bin/collie, so nothing was restarted.");

    const follows = staged(CURRENT, { currentSays: "0.9.0" });
    expect(await cmdUpdate(follows.deps, ["--rollback"])).toBe(EXIT.OK);
    expect(follows.restarts).toBe(1);
    expect(follows.io.stdout).toContain("✓ rolled back to 0.9.0");
  });
});
