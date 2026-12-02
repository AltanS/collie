import { describe, expect, test } from "bun:test";

import { crewTurnStart, parseUpdateRun } from "../bridge/update-run.ts";
import { HOME, ROOT, STATE, type Scripted } from "./fakes.ts";
import { EXIT } from "./io.ts";
import { APPLY_UNHEALTHY, cmdApplyUpdate, cmdUpdate } from "./update.ts";
import { GIT, harness, LINKED, LS_REMOTE, MANAGED, SHALLOW, STAGED_TARGET, TAG_REMOTE } from "./update.rig.ts";

// AN IN-PLACE UPDATE WAITS FOR ITS BRIDGE (the VM lab, 2026-12-01, finding 6). The child waits for
// health after its restart, with the staged runner's budget and rules; the parent ends a run whose
// bridge did not come up as failed, with a `stuck` record and the command that goes back.

const RUN_FILE = `${STATE}/update.json`;

describe("_apply-update waits for health", () => {
  // The VM lab, 2026-12-01 (finding 6): a unit that fails in `ExecStartPre` for the new version still
  // returns 0 from `systemctl --user enable --now`, so "bridge started" and "✓ update complete" were
  // printed over a bridge in a restart loop. The child now waits for health as the staged runner does.
  test("a restart whose bridge never answers the new version is no ✓: the child exits APPLY_UNHEALTHY", async () => {
    for (const health of [[{ down: true }], [{ version: "0.31.1" }], [{ version: "0.32.0", deposed: true }]] as const) {
      const h = harness({ installed: "0.32.0", answers: [...LINKED, ...SHALLOW], health, env: { COLLIE_UPDATE_HEALTH_TIMEOUT_MS: "3000" } });
      expect(await cmdApplyUpdate(h.deps)).toBe(APPLY_UNHEALTHY);
      expect(h.restarts).toBe(1);
      expect(h.io.stdout.join("\n")).not.toContain("update complete");
      expect(h.io.stderr.join("\n")).toContain("error: the bridge did not come up on 0.32.0 after the restart:");
    }
  });

  test("its own exit code, the budget and the unit's word in the line, and the three file steps still run", async () => {
    const h = harness({
      installed: "0.32.0",
      answers: [...LINKED, ...SHALLOW, ["systemctl --user is-active collie", { code: 3, stdout: "activating\n" }]],
      health: [{ down: true }],
      env: { COLLIE_UPDATE_HEALTH_TIMEOUT_MS: "3000", COLLIE_SUPERVISOR: "systemd" },
    });
    expect(APPLY_UNHEALTHY).toBe(EXIT.BRIDGE_DOWN);
    expect(EXIT.BRIDGE_DOWN).not.toBe(EXIT.STATE);
    expect(await cmdApplyUpdate(h.deps)).toBe(EXIT.BRIDGE_DOWN);
    expect(h.io.stderr.join("\n")).toContain("error: the bridge did not come up on 0.32.0 after the restart: the bridge did not answer in 3 s (the service is activating).");
    // The hooks nudge, the skill sync and the harness parts touch files only: a slow start reported as
    // failed does not leave them undone. (No harness is linked here, so `harness sync` is not asked.)
    const calls = h.exec.calls.join("\n");
    expect(calls).toContain("hooks status --check");
    expect(calls).toContain("skill sync --json");
  });

  test("a bridge that answers the new version within the budget ends on the ✓, as before", async () => {
    const h = harness({ installed: "0.32.0", answers: [...LINKED, ...SHALLOW], health: [{ down: true }, { down: true }, { version: "0.32.0+ab12cd3" }] });
    expect(await cmdApplyUpdate(h.deps)).toBe(EXIT.OK);
    expect(h.io.stdout.join("\n")).toContain("✓ update complete");
  });
});

describe("the run of an in-place update whose bridge did not come up", () => {
  const MOVES: NonNullable<Scripted["answers"]> = [
    ...MANAGED,
    [`${GIT} ls-remote --tags ${TAG_REMOTE}`, { stdout: LS_REMOTE }],
    [`${GIT} rev-parse HEAD`, { stdout: "a1a1a1a1\n" }],
    ...SHALLOW,
  ];
  const CHILD = `${ROOT}$ PATH=/fake:$PATH /fake/bun ${ROOT}/cli/main.ts _apply-update`;

  test("a child whose bridge did not come up ends the run FAILED: exit, a stuck record, and the way back", async () => {
    const h = harness({ installed: "0.31.1", answers: [...MOVES, [CHILD, { code: APPLY_UNHEALTHY }]] });
    expect(await cmdUpdate(h.deps, ["--run-id", "r-6"])).toBe(EXIT.BRIDGE_DOWN);
    const run = parseUpdateRun(h.files.read(RUN_FILE));
    expect(run).toMatchObject({ state: "stuck", runId: "r-6", from: "0.31.1", to: STAGED_TARGET });
    // The child saw what its wait answered and printed it; this process did not, so the reason points there.
    expect(run?.reason).toBe("the bridge did not come up on 0.32.0 after the update: the update's own lines above say what it answered");
    // The fixture's folder is not a conventional one, so the command names it, with this install's binary.
    expect(run?.recovery).toBe(`HERDR_PLUGIN_CONFIG_DIR=/cfg ${ROOT}/bin/collie update --to-tag v0.31.1 --downgrade`);
    const err = h.io.stderr.join("\n");
    expect(err).toContain("error: the update failed: the bridge did not come up on 0.32.0 after the update");
    expect(h.io.stderr.at(-1)).toBe(
      `       The checkout stays on 0.32.0; nothing was rolled back. To go back to 0.31.1: HERDR_PLUGIN_CONFIG_DIR=/cfg ${ROOT}/bin/collie update --to-tag v0.31.1 --downgrade`,
    );
    expect(h.io.stdout.join("\n")).not.toContain("Crew turn recorded");
    // No turn for a crew: the lead did not land.
    expect(crewTurnStart(run)).toBeNull();
  });

  test("an unversioned checkout has no tag to go back to: the way back is the restart, never `--to-tag vnot-a-version`", async () => {
    const h = harness({ installed: "not-a-version", answers: [...MOVES, [CHILD, { code: APPLY_UNHEALTHY }]] });
    expect(await cmdUpdate(h.deps, ["--run-id", "r-7"])).toBe(EXIT.BRIDGE_DOWN);
    const run = parseUpdateRun(h.files.read(RUN_FILE));
    expect(run?.state).toBe("stuck");
    expect(run?.recovery).toBe(`HERDR_PLUGIN_CONFIG_DIR=/cfg ${ROOT}/bin/collie restart`);
    expect(h.io.stderr.join("\n")).not.toContain("--to-tag");
    expect(h.io.stderr.at(-1)).toContain(`nothing was rolled back. Look with \`collie logs\`, then: HERDR_PLUGIN_CONFIG_DIR=/cfg ${ROOT}/bin/collie restart`);
  });

  test("an older child that ended clean over a bridge that is not up is caught by the parent's own wait", async () => {
    const named = `${HOME}/.config/herdr/plugins/config/herdr.collie-next`;
    const h = harness({ installed: "0.31.1", answers: MOVES, health: [{ down: true }], env: { COLLIE_INSTANCE: "next", COLLIE_UPDATE_HEALTH_TIMEOUT_MS: "3000" } });
    expect(await cmdUpdate({ ...h.deps, ctx: { ...h.deps.ctx, instance: "collie-next", configDir: named } })).toBe(EXIT.BRIDGE_DOWN);
    const run = parseUpdateRun(h.files.read(RUN_FILE));
    expect(run?.state).toBe("stuck");
    // Main's form for a named instance in its own folder.
    expect(run?.recovery).toBe(`${ROOT}/bin/collie update --to-tag v0.31.1 --downgrade --instance collie-next`);
  });

  test("the way back it names runs: `--to-tag v<from> --downgrade` moves the checkout down and builds", async () => {
    const h = harness({
      installed: "0.32.0",
      health: [{ version: "0.31.1" }],
      answers: [...MANAGED, [`${GIT} ls-remote --tags ${TAG_REMOTE}`, { stdout: LS_REMOTE }], [`${GIT} rev-parse HEAD`, { stdout: "b2peeled\n" }], ...SHALLOW],
    });
    expect(await cmdUpdate(h.deps, ["--to-tag", "v0.31.1", "--downgrade"])).toBe(EXIT.OK);
    expect(h.exec.calls).toContain(CHILD);
    expect(parseUpdateRun(h.files.read(RUN_FILE))).toMatchObject({ state: "done", from: "0.32.0", to: "0.31.1" });
    // Without the consent the same tag is refused.
    const plain = harness({
      installed: "0.32.0",
      answers: [...MANAGED, [`${GIT} ls-remote --tags ${TAG_REMOTE}`, { stdout: LS_REMOTE }], [`${GIT} rev-parse HEAD`, { stdout: "b2peeled\n" }], ...SHALLOW],
    });
    expect(await cmdUpdate(plain.deps, ["--to-tag", "v0.31.1"])).toBe(EXIT.FAIL);
    expect(plain.io.stderr.join("\n")).toContain("never downgrades without `--downgrade`");
  });

});
