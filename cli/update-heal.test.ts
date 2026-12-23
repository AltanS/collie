import { describe, expect, test } from "bun:test";

import { parseUpdateRun } from "../bridge/update-run.ts";
import type { CommandAudience } from "./context.ts";
import { ROOT, STATE, type Scripted } from "./fakes.ts";
import { EXIT } from "./io.ts";
import { type RestartVerdict, restartVerdictOf, runningVersionOf } from "./snapshot-read.ts";
import { installLockDir } from "./install-lock.ts";
import { markerTrust } from "./sibling-bridges.ts";
import { unitFilePath } from "./unit.ts";
import { applyArgv, cmdApplyUpdate, cmdUpdate } from "./update.ts";
import {
  apiTags,
  BINARY_APPLY,
  binaryHarness,
  CLONE,
  CURRENT,
  DIST,
  FAKE_PID,
  GIT,
  harness,
  type Harness,
  type HealthReply,
  INST,
  LINKED,
  LS_REMOTE,
  MANAGED,
  NEW,
  SHALLOW,
  STAGED_TARGET,
  stagedHarness,
  TAG_REMOTE,
  WT,
} from "./update.rig.ts";

// A SIBLING LEFT ON THE OLD BRIDGE (the VM lab, 2026-12-01, finding 1). Two instances of one install:
// the update started on one swaps the shared files and restarts only its own service. The other one's
// "nothing to take" update now asks its bridge's own restart verdict and restarts onto the files, and
// every update names the siblings still behind. The route half of the chain is
// `bridge/update-heal-route.test.ts`; the status row is in `cli/lifecycle.test.ts`.

const RUN_FILE = `${STATE}/update.json`;

/**
 * This instance's own unit, naming the install at `root`, under a pinned systemd supervisor: the heal
 * restarts a service only when its unit runs this install. `execStart` names another install's binary.
 */
function ownUnit(h: Harness, root: string, execStart = `${root}/bin/collie`): Harness {
  h.files.write(unitFilePath(h.deps.ctx.home, "collie"), `[Service]\nExecStart=${execStart} _exec-bridge\n`);
  h.deps.ctx = { ...h.deps.ctx, env: { ...h.deps.ctx.env, COLLIE_SUPERVISOR: "systemd" } };
  return h;
}
const LOCK_FILE = `${STATE}/update.lock`;

describe("a checkout whose files are current under a bridge that is not", () => {
  /** Stamp the built bundle as `version` — what `web/dist/build-info.json` carries after a build. */
  const stamp = (h: Harness, version: string): void =>
    void h.files.entries.set(`${DIST}/build-info.json`, { text: JSON.stringify({ version, sha: "ab12cd3" }) });
  const built = (h: Harness): boolean => h.exec.calls.some((c) => c.includes("_apply-update"));

  // ── The files are current; the bridge is not (VM lab 2026-12-01, finding 1) ──────
  // Two instances of one checkout: the update started on the other one swapped the shared files and
  // restarted only its own service. This instance's bridge still answers the old version, and 1.31.0's
  // `collie update` said "already current" and restarted nothing, from the phone too.

  /** The bridge's own snapshot verdict, as `restartVerdictOf` reads it. */
  const says = (running: string | null, restartNeeded = true) => () =>
    Promise.resolve({ restartNeeded, running, restartCommand: "herdr plugin action invoke restart --plugin herdr.collie" });

  /** {@link noop}, with this instance's bridge giving `verdict`, then answering `health` in order. */
  const stale = (verdict: (() => Promise<RestartVerdict | null>) | undefined, health: readonly HealthReply[] = [], env: Record<string, string> = {}, extra: NonNullable<Scripted["answers"]> = []): Harness => {
    const h = harness({
      installed: "0.32.0",
      health,
      env,
      answers: [...extra, ...MANAGED, [`${GIT} ls-remote --tags ${TAG_REMOTE}`, { stdout: LS_REMOTE }], [`${GIT} rev-parse HEAD`, { stdout: "b2peeled\n" }]],
    });
    stamp(h, "0.32.0");
    h.deps.bridgeVerdict = verdict;
    return ownUnit(h, ROOT);
  };

  test("the files are current and this instance's bridge runs an older build: it restarts onto the files and the run ends in success", async () => {
    const h = stale(says("0.31.1+a1a1a1a"), [{ version: "0.32.0+ab12cd3" }]);
    let told = 0;
    expect(await cmdUpdate({ ...h.deps, nothingToTake: () => void told++ }, ["--run-id", "run-7"])).toBe(EXIT.OK);
    expect(built(h)).toBe(false);
    expect(h.restarts).toBe(1);
    const out = h.io.stdout.join("\n");
    expect(out).toContain("already current");
    expect(out).toContain("✓ the files were already current; restarted the service onto 0.32.0.");
    // The phone's update screen reads the record: done, this run's id, and the sentence in its log.
    const run = parseUpdateRun(h.files.read(RUN_FILE));
    expect(run).toMatchObject({ state: "done", from: "0.31.1", to: "0.32.0", runId: "run-7" });
    expect(run?.logTail).toBe("the files were already current; restarted the service onto 0.32.0");
    // No record is coming after this one, so a lead's `crew update` is told so, as on any no-op.
    expect(told).toBe(1);
    expect(h.files.read(LOCK_FILE)).toBeNull();
  });

  test("another manager's unit (ADR 0211): it is restarted when it runs these files, and left alone when it does not", async () => {
    const follows = stale(says("0.31.1+a1a1a1a"), [{ version: "0.32.0+ab12cd3" }]);
    follows.files.entryTypes.set(unitFilePath(follows.deps.ctx.home, "collie"), "symlink");
    expect(await cmdUpdate(follows.deps)).toBe(EXIT.OK);
    expect(follows.restarts).toBe(1);

    // By the name `collie link` publishes: this install's too, though the path is not in its folder.
    const byName = ownUnit(stale(says("0.31.1+a1a1a1a"), [{ version: "0.32.0+ab12cd3" }]), ROOT, "/home/pat/.local/bin/collie");
    byName.files.entryTypes.set(unitFilePath(byName.deps.ctx.home, "collie"), "symlink");
    const linked = { ...byName.deps, link: { ...byName.deps.link, probe: (p: string) => (p === "/home/pat/.local/bin/collie" ? { kind: "symlink" as const, target: `${ROOT}/bin/collie` } : byName.deps.link.probe(p)) } };
    expect(await cmdUpdate(linked)).toBe(EXIT.OK);
    expect(byName.restarts).toBe(1);

    const elsewhere = ownUnit(stale(says("0.31.1+a1a1a1a")), ROOT, "/nix/store/abc/bin/collie");
    elsewhere.files.entryTypes.set(unitFilePath(elsewhere.deps.ctx.home, "collie"), "symlink");
    expect(await cmdUpdate(elsewhere.deps)).toBe(EXIT.OK);
    expect(elsewhere.restarts).toBe(0);
    expect(elsewhere.io.stdout.join("\n")).toContain("which Collie does not manage, starts /nix/store/abc/bin/collie, so nothing was restarted.");
  });

  test("a clone that never staged a version (ADR 0211): its files are its own, so another manager's unit on them is restarted", async () => {
    // `current` is not there yet: a line that sends the person to it would take the bridge down.
    const h = stale(says("0.31.1+a1a1a1a"), [{ version: "0.32.0+ab12cd3" }], {}, LINKED);
    h.files.entryTypes.set(unitFilePath(h.deps.ctx.home, "collie"), "symlink");
    expect(await cmdUpdate(h.deps)).toBe(EXIT.OK);
    expect(h.io.stdout.join("\n")).not.toContain("current/bin/collie");
    expect(h.exec.calls).toContain("systemctl --user restart collie");
  });

  test("R2: a crew member whose listener answers nothing on plain HTTP heals off what it runs (its runtime marker)", async () => {
    // Its snapshot is refused (mutual TLS only), its plain health silent; its marker names 0.31.1.
    const marker = { bootedAt: 1, pid: 4711, mode: "peer" as const, roster: [], build: "0.31.1+a1a1a1a", checkpointedAt: 1, anchoredGeneration: null, leadLastDialledAt: null, leadRefusedSecretAt: null, deposed: null, pairingCollision: null };
    const running = runningVersionOf({ health: { kind: "silent" }, marker, trusted: (m) => m.pid === 4711 });
    const h = stale(() => Promise.resolve(restartVerdictOf({ kind: "refused", status: 401 }, running)), [{ version: "0.32.0+ab12cd3" }]);
    expect(await cmdUpdate(h.deps, ["--run-id", "run-r2"])).toBe(EXIT.OK);
    expect(h.restarts).toBe(1);
    expect(h.io.stdout.join("\n")).toContain("✓ the files were already current; restarted the service onto 0.32.0.");
    expect(parseUpdateRun(h.files.read(RUN_FILE))).toMatchObject({ state: "done", from: "0.31.1", runId: "run-r2" });
  });

  describe("round 7, point 1: an update never starts a service a person stopped", () => {
    const BTIME = 1_800_000_000;
    const BOOTED = BTIME * 1000 + 3_600_000;
    const marker = { bootedAt: BOOTED, pid: 4711, mode: "peer" as const, roster: [], build: "0.31.1+a1a1a1a", checkpointedAt: BOOTED, anchoredGeneration: null, leadLastDialledAt: null, leadRefusedSecretAt: null, deposed: null, pairingCollision: null };
    /** The `/proc` files of pid 4711: `argv0`, started `startedMs`. */
    const proc = (h: Harness, argv0: string, startedMs: number): void => {
      const ticks = Math.round((startedMs - BTIME * 1000) / 10);
      h.files.write("/proc/4711/cmdline", `${argv0}\u0000_exec-bridge\u0000`);
      h.files.write("/proc/4711/stat", `4711 (collie) S ${Array.from({ length: 18 }, () => "0").join(" ")} ${String(ticks)} 0 0\n`);
      h.files.write("/proc/stat", `cpu  1\nbtime ${String(BTIME)}\n`);
    };
    /** This instance's verdict as `cli/deps.ts` builds it: a refused snapshot, silent health, the marker through `markerTrust`. */
    const viaMarker = (h: Harness) => () =>
      Promise.resolve(restartVerdictOf({ kind: "refused", status: 401 }, runningVersionOf({ health: { kind: "silent" }, marker, trusted: markerTrust({ files: h.files, host: h.deps.host }, ROOT) })));

    test("the good case still heals: this install's binary, started before the marker", async () => {
      const h = stale(undefined, [{ version: "0.32.0+ab12cd3" }]);
      proc(h, `${ROOT}/bin/collie`, BOOTED - 300);
      h.deps.bridgeVerdict = viaMarker(h);
      expect(await cmdUpdate(h.deps, ["--run-id", "run-r7"])).toBe(EXIT.OK);
      expect(h.restarts).toBe(1);
    });

    test("a reused pid (another program) or a process younger than the marker: no verdict, nothing restarted", async () => {
      for (const [argv0, started] of [["/usr/bin/python3", BOOTED - 300], [`${ROOT}/bin/collie`, BOOTED + 60_000]] as const) {
        const h = stale(undefined);
        proc(h, argv0, started);
        h.deps.bridgeVerdict = viaMarker(h);
        expect(await cmdUpdate(h.deps, ["--run-id", "run-r7"])).toBe(EXIT.OK);
        expect(h.restarts).toBe(0);
        expect(h.io.stdout.join("\n")).toContain("already current");
        expect(h.files.read(RUN_FILE)).toBeNull();
      }
    });

    test("a stopped unit with a stale marker is not restarted, whatever the verdict says", async () => {
      for (const word of ["inactive", "failed"]) {
        const h = stale(says("0.31.1+a1a1a1a"), [], {}, [["systemctl --user is-active collie", { stdout: `${word}\n`, code: 3 }]]);
        proc(h, `${ROOT}/bin/collie`, BOOTED - 300);
        expect(await cmdUpdate(h.deps, ["--run-id", "run-r7"])).toBe(EXIT.OK);
        expect(h.restarts).toBe(0);
        expect(h.files.read(RUN_FILE)).toBeNull();
      }
      // The same unit while it runs heals.
      const h = stale(says("0.31.1+a1a1a1a"), [{ version: "0.32.0+ab12cd3" }], {}, [["systemctl --user is-active collie", { stdout: "active\n" }]]);
      expect(await cmdUpdate(h.deps, ["--run-id", "run-r7"])).toBe(EXIT.OK);
      expect(h.restarts).toBe(1);
    });
  });

  test("no verdict (a bridge that is down, refuses, or is too old to say) and no restart due: the verdict stands, as in 1.31.0", async () => {
    for (const verdict of [undefined, () => Promise.resolve(null), says("0.32.0", false), () => Promise.reject(new Error("socket hang up"))]) {
      const h = stale(verdict);
      expect(await cmdUpdate(h.deps, ["--run-id", "run-8"])).toBe(EXIT.OK);
      expect(h.restarts).toBe(0);
      expect(h.io.stdout.join("\n")).toContain("already current");
      expect(h.files.read(RUN_FILE)).toBeNull();
    }
  });

  test("a rebuild of the same version the bridge flags is restarted too, and named as a build, not a version", async () => {
    const h = stale(says("0.32.0+0ld0ld0"), [{ version: "0.32.0+ab12cd3" }]);
    expect(await cmdUpdate(h.deps)).toBe(EXIT.OK);
    expect(h.restarts).toBe(1);
    expect(h.io.stdout.join("\n")).toContain("but this instance's bridge still runs a build of 0.32.0 older than the files: restarting it…");
  });

  test("a bridge that runs a HIGHER version than the files is left running, with a line", async () => {
    const h = stale(says("1.0.0"));
    expect(await cmdUpdate(h.deps)).toBe(EXIT.OK);
    expect(h.restarts).toBe(0);
    expect(h.io.stdout.join("\n")).toContain("note: this instance's bridge runs 1.0.0, newer than the files here (0.32.0). It was left running.");
    expect(h.files.read(RUN_FILE)).toBeNull();
  });

  test("a restart onto the files that does not pass its health check is stuck, names the restart, and restarts once", async () => {
    const h = stale(says("0.31.1"), [{ version: "0.31.1" }], { COLLIE_UPDATE_HEALTH_TIMEOUT_MS: "1000" });
    expect(await cmdUpdate(h.deps, ["--run-id", "run-9"])).toBe(EXIT.BRIDGE_DOWN);
    expect(h.restarts).toBe(1);
    const run = parseUpdateRun(h.files.read(RUN_FILE));
    expect(run).toMatchObject({ state: "stuck", runId: "run-9", to: "0.32.0" });
    // The budget and the unit's own word beside it (the fake `systemctl is-active` says nothing).
    expect(run?.reason).toContain("the bridge answers 0.31.1, not 0.32.0, after 1 s");
    // The fixture's folder is `/cfg`, not a conventional one, so the line names it, with this install's binary.
    expect(run?.recovery).toBe(`HERDR_PLUGIN_CONFIG_DIR=/cfg ${ROOT}/bin/collie restart`);
    expect(h.io.stderr.join("\n")).toContain("The files are unchanged.");
    expect(h.files.read(LOCK_FILE)).toBeNull();
  });

  test("a service whose unit runs ANOTHER install is not restarted; the line names that install's binary", async () => {
    // A `collie` of another install was first on PATH: the files here are current, the bridge is not
    // this install's at all.
    const h = ownUnit(stale(says("0.31.1"), [{ version: "0.32.0" }]), ROOT, "/home/pat/apps/other/bin/collie");
    expect(await cmdUpdate(h.deps)).toBe(EXIT.OK);
    expect(h.restarts).toBe(0);
    expect(h.io.stdout.join("\n")).toContain(
      `note: this instance's service runs another install, not this one (${ROOT}), so nothing was restarted. Its bridge asks for a restart: HERDR_PLUGIN_CONFIG_DIR=/cfg /home/pat/apps/other/bin/collie restart`,
    );
    expect(h.files.read(RUN_FILE)).toBeNull();
  });

  test("with no service definition to prove which install it runs, nothing is restarted and the line says so", async () => {
    const h = stale(says("0.31.1"), [{ version: "0.32.0" }]);
    h.deps.ctx = { ...h.deps.ctx, env: { ...h.deps.ctx.env, COLLIE_SUPERVISOR: "unsupervised" } };
    expect(await cmdUpdate(h.deps)).toBe(EXIT.OK);
    expect(h.restarts).toBe(0);
    expect(h.io.stdout.join("\n")).toContain(
      `note: this instance's bridge still runs 0.31.1, and nothing on disk shows that its service runs this install (${ROOT}), so nothing was restarted. Restart it onto 0.32.0: HERDR_PLUGIN_CONFIG_DIR=/cfg ${ROOT}/bin/collie restart`,
    );
  });

  test("systemd with no unit file on disk is no definition either: nothing restarted, and a phone run reads the line in its record", async () => {
    const h = stale(says("0.31.1"), [{ version: "0.32.0" }]);
    h.files.remove(unitFilePath(h.deps.ctx.home, "collie"));
    expect(await cmdUpdate(h.deps, ["--run-id", "run-9"])).toBe(EXIT.OK);
    expect(h.restarts).toBe(0);
    const out = h.io.stdout.join("\n");
    expect(out).toContain(`nothing on disk shows that its service runs this install (${ROOT}), so nothing was restarted.`);
    // Printed for the phone: the binary by its full path, never a bare `collie`.
    expect(out).toContain(`HERDR_PLUGIN_CONFIG_DIR=/cfg ${ROOT}/bin/collie restart`);
    expect(out).not.toContain("service runs another install");
    const run = parseUpdateRun(h.files.read(RUN_FILE));
    expect(run).toMatchObject({ state: "idle", runId: "run-9" });
    expect(run?.reason).toContain("nothing on disk shows that its service runs this install");
  });

  test("while another instance of this install holds the install lock, the update stops before it starts and names the holder", async () => {
    const h = stale(says("0.31.1"), [{ version: "0.32.0" }]);
    const dir = installLockDir(h.deps.ctx.home, ROOT, (p) => h.files.realpath(p));
    h.files.write(`${dir}/update.lock`, JSON.stringify({ pid: 999, at: h.deps.now(), instance: "next" }));
    expect(await cmdUpdate(h.deps)).toBe(EXIT.FAIL);
    expect(h.restarts).toBe(0);
    expect(h.exec.calls.join("\n")).not.toContain("fetch");
    expect(h.io.stderr.join("\n")).toContain("error: the instance collie-next of this install is updating it (pid 999). Nothing was changed.");
  });

  test("a lock another instance takes during the run stops the heal's restart: the no-op ends as 1.31.0's did", async () => {
    const h = stale(undefined, [{ version: "0.32.0" }]);
    const dir = installLockDir(h.deps.ctx.home, ROOT, (p) => h.files.realpath(p));
    // The sibling's update starts between this run's check and its heal.
    h.deps.bridgeVerdict = () => {
      h.files.write(`${dir}/update.lock`, JSON.stringify({ pid: 999, at: h.deps.now(), instance: "next" }));
      return Promise.resolve({ restartNeeded: true, running: "0.31.1", restartCommand: null });
    };
    expect(await cmdUpdate(h.deps)).toBe(EXIT.OK);
    expect(h.restarts).toBe(0);
    expect(h.io.stdout.join("\n")).toContain("note: the instance collie-next of this install is updating; run this again when it is done.");
    expect(h.files.read(RUN_FILE)).toBeNull();
    // Its lock is left as it was.
    expect(JSON.parse(h.files.read(`${dir}/update.lock`) ?? "{}")).toMatchObject({ pid: 999, instance: "next" });
  });

  test("a phone's in-place run carries the stale siblings in its record's log; a terminal run does not ask", async () => {
    const answers: NonNullable<Scripted["answers"]> = [
      ...MANAGED,
      [`${GIT} ls-remote --tags ${TAG_REMOTE}`, { stdout: LS_REMOTE }],
      [`${GIT} rev-parse HEAD`, { stdout: "a1a1a1a1\n" }],
      ...SHALLOW,
    ];
    const asked: string[] = [];
    const audiences: CommandAudience[] = [];
    const siblings = (root: string, a: { audience: CommandAudience }) => {
      asked.push(root);
      audiences.push(a.audience);
      return Promise.resolve([{ name: "collie-next", running: "0.31.1+a1a1a1a", restartNeeded: true, restart: "collie restart --instance collie-next" }]);
    };
    const phone = harness({ installed: "0.31.1", answers });
    expect(await cmdUpdate({ ...phone.deps, siblings }, ["--run-id", "r-5"])).toBe(EXIT.OK);
    expect(parseUpdateRun(phone.files.read(`${STATE}/update.json`))?.logTail).toBe(
      `note: the instance collie-next of this install still runs 0.31.1. Restart it onto ${STAGED_TARGET}: collie restart --instance collie-next`,
    );
    expect(asked).toEqual([ROOT]);
    // The `--run-id` run asks for the siblings' lines as the record's reader reads them: full paths.
    expect(audiences).toEqual([{ terminal: false }]);
    // The terminal saw the line from the `_apply-update` child, which runs the new code; the record of a
    // run nobody named needs none.
    const terminal = harness({ installed: "0.31.1", answers });
    expect(await cmdUpdate({ ...terminal.deps, siblings })).toBe(EXIT.OK);
    expect(asked).toEqual([ROOT]);
    expect(parseUpdateRun(terminal.files.read(`${STATE}/update.json`))?.logTail).toBeUndefined();
  });

});

describe("the binary install's no-op and its done run", () => {
  test("already current on a binary install with an older bridge restarts this instance only, and names the siblings", async () => {
    const h = ownUnit(binaryHarness({ tags: apiTags("v1.0.0"), health: [{ version: "1.0.0" }] }), INST, `${INST}/current/bin/collie`);
    h.deps.bridgeVerdict = () => Promise.resolve({ restartNeeded: true, running: "0.9.0", restartCommand: "collie restart" });
    const asked: string[] = [];
    const siblings = (root: string) => {
      asked.push(root);
      return Promise.resolve([
        { name: "collie-next", running: "0.9.0+abc", restartNeeded: true, restart: "collie restart --instance collie-next" },
        { name: "collie-lab", running: null, restartNeeded: false, restart: "collie restart --instance collie-lab" },
        { name: "collie-tree", running: "1.0.0", restartNeeded: false, restart: "collie restart --instance collie-tree" },
      ]);
    };
    expect(await cmdUpdate({ ...h.deps, siblings }, ["--run-id", "run-3"])).toBe(EXIT.OK);
    // One restart, this instance's own, through `current` as a binary update restarts (#283).
    expect(h.restarts).toBe(0);
    expect(h.exec.calls.filter((c) => c.endsWith("restart"))).toEqual([`${INST}$ ${INST}/current/bin/collie restart`]);
    expect(asked).toEqual([INST]);
    const line = "note: the instance collie-next of this install still runs 0.9.0. Restart it onto 1.0.0: collie restart --instance collie-next";
    expect(h.io.stdout.filter((l) => l === line)).toHaveLength(1);
    expect(h.io.stdout.join("\n")).not.toContain("instance lab");
    expect(h.io.stdout.join("\n")).not.toContain("instance tree");
    expect(parseUpdateRun(h.files.read(RUN_FILE))?.logTail).toBe(
      `the files were already current; restarted the service onto 1.0.0\n${line}`,
    );
  });

  test("from inside its own service the no-op names the restart and does not run it", async () => {
    const h = binaryHarness({ tags: apiTags("v1.0.0") });
    h.deps.bridgeVerdict = () => Promise.resolve({ restartNeeded: true, running: "0.9.0", restartCommand: "collie restart" });
    h.files.write("/proc/self/cgroup", "0::/user.slice/user-1000.slice/user@1000.service/app.slice/collie.service\n");
    expect(await cmdUpdate(h.deps)).toBe(EXIT.OK);
    expect(h.restarts).toBe(0);
    expect(h.io.stdout.join("\n")).toContain(`note: this instance's bridge still runs 0.9.0. Restart it onto 1.0.0: HERDR_PLUGIN_CONFIG_DIR=/cfg ${INST}/current/bin/collie restart`);
  });

  test("a done update names the siblings still on the old bridge, in its output and its record, and restarts none", async () => {
    const h = binaryHarness({ others: ["0.9.0"] });
    const siblings = () => Promise.resolve([{ name: "collie-next", running: "1.0.0+abc", restartNeeded: true, restart: "collie restart --instance collie-next" }]);
    expect(await cmdApplyUpdate({ ...h.deps, siblings }, applyArgv({ ...BINARY_APPLY, handoff: FAKE_PID }))).toBe(EXIT.OK);
    const line = `note: the instance collie-next of this install still runs 1.0.0. Restart it onto ${NEW}: collie restart --instance collie-next`;
    expect(h.io.stdout).toContain(line);
    const run = parseUpdateRun(h.files.read(RUN_FILE));
    expect(run?.state).toBe("done");
    expect(run?.logTail).toBe(line);
    // The runner's one restart is its own, through `current`. Nothing names the sibling's unit.
    expect(h.exec.calls.filter((c) => c.includes("restart"))).toEqual([`${INST}$ ${INST}/current/bin/collie restart`]);
  });

});

describe("the staged checkout's no-op", () => {
  test("a staged install that is already current, under a bridge that is not, restarts onto `current`", async () => {
    const h = stagedHarness({
      answers: [[`git -C ${WT("v1.0.0")} ls-remote --tags ${TAG_REMOTE}`, { stdout: LS_REMOTE }]],
      health: [{ version: "1.0.0" }],
    });
    ownUnit(h, CLONE);
    h.deps.bridgeVerdict = () => Promise.resolve({ restartNeeded: true, running: "0.32.0", restartCommand: null });
    expect(await cmdUpdate(h.deps)).toBe(EXIT.OK);
    expect(h.exec.calls).toContain(`${CLONE}$ ${CURRENT}/bin/collie restart`);
    expect(h.exec.calls.join("\n")).not.toContain("worktree add");
    expect(h.io.stdout.join("\n")).toContain("✓ the files were already current; restarted the service onto 1.0.0.");
    expect(parseUpdateRun(h.files.read(RUN_FILE))?.state).toBe("done");
  });

  test("U2: a sibling whose bridge runs an older version folder heals, though its own signal says no restart", async () => {
    // The lab's case C: `current` moved to v1.0.0 under a bridge on `versions/v0.9.0`. That bridge sees
    // no change under its own folder (`restartNeeded: false`); its `/api/health` names 0.9.0.
    const h = stagedHarness({
      versions: { "v0.9.0": "0.9.0", "v1.0.0": "1.0.0" },
      current: "v1.0.0",
      answers: [[`git -C ${WT("v1.0.0")} ls-remote --tags ${TAG_REMOTE}`, { stdout: LS_REMOTE }]],
      health: [{ version: "1.0.0" }],
    });
    h.files.write(`${WT("v1.0.0")}/web/dist/build-info.json`, JSON.stringify({ version: "1.0.0", sha: "bbb2222" }));
    ownUnit(h, CLONE);
    h.deps.bridgeVerdict = () => Promise.resolve({ restartNeeded: false, running: "0.9.0+aaa1111", restartCommand: null });
    expect(await cmdUpdate(h.deps, ["--run-id", "r-u2"])).toBe(EXIT.OK);
    expect(h.exec.calls).toContain(`${CLONE}$ ${CURRENT}/bin/collie restart`);
    expect(h.io.stdout.join("\n")).toContain("✓ the files were already current; restarted the service onto 1.0.0.");
    const run = parseUpdateRun(h.files.read(RUN_FILE));
    expect(run?.state).toBe("done");
    expect(run?.runId).toBe("r-u2");
    // The same bridge on the files' own build is left alone: a release never reads as behind itself.
    const same = stagedHarness({ answers: [[`git -C ${WT("v1.0.0")} ls-remote --tags ${TAG_REMOTE}`, { stdout: LS_REMOTE }]] });
    ownUnit(same, CLONE);
    same.deps.bridgeVerdict = () => Promise.resolve({ restartNeeded: false, running: "1.0.0", restartCommand: null });
    expect(await cmdUpdate(same.deps)).toBe(EXIT.OK);
    expect(same.exec.calls.join("\n")).not.toContain("collie restart");
  });

});
