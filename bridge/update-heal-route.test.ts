import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { ActivityLedger } from "./activity.ts";
import { AuditLog } from "./audit.ts";
import { loadConfig } from "./config.ts";
import { NotifyPrefsStore } from "./notify-prefs.ts";
import { filePairingIo, PairingStore } from "./pairing.ts";
import { Push } from "./push.ts";
import { startServer } from "./server.ts";
import { SessionRegistry, type SessionParts } from "./sessions.ts";
import { Snooze } from "./snooze.ts";
import { type ApiTag, UpdateMonitor, type UpdateStore } from "./update.ts";
import { type PreflightReport, updateStartCommand } from "./update-action.ts";
import { restartVerdictOf } from "../cli/snapshot-read.ts";
import { idleRun, reduce } from "../cli/update-run.ts";
import type { UpdateRun } from "./update-run.ts";
import { asJsonObject, parseJsonObject } from "../web/src/lib/json.ts";

// THE STALE SIBLING'S WAY BACK, AT THE ROUTE (VM lab 2026-12-01, finding 1).
//
// Two instances of one checkout. The update started on the other one swapped the shared files to
// 1.32.0 and restarted only that one's service. This bridge booted on 1.31.0 and still runs it. The
// chain the fix relies on, held here on the real front door:
//   1. its monitor still offers the release (it compares what RUNS to the newest release), and says a
//      restart is due (the files on disk name another version). So the app shows BOTH: the footer
//      banner's restart line with the bridge's `restartCommand` (`web/src/components/update-banner.tsx`
//      ranks `restartNeeded` first), and the Updates card's Update button (it reads `releaseAvailable`);
//      `collie status` and the CLI's "nothing to take" path read the same verdict off `/api/snapshot`;
//   2. the Updates card's button (`POST /api/update`) passes the verdict and starts the updater with
//      this confirm's run id, through the builder that hands the runner this bridge's folder;
//   3. that `collie update --run-id` finds the files current and restarts this instance onto them:
//      `cli/update.test.ts`, "the files are current and this instance's bridge runs an older build".

const quietStore: UpdateStore = {
  lastNotified: () => null,
  lastPushedAt: () => null,
  setLastNotified: async () => {},
  dismissedVersion: () => null,
  dismissedCrewVersion: () => null,
  dismissedCrewAt: () => null,
  setDismissed: async () => {},
};

function stubPart<T>(impl: Partial<T>): T {
  // SAFETY: the routes asked here reach only the members each stub names.
  return impl as T;
}

const GREEN: PreflightReport = { schema: 1, verdict: "green", checks: [] };
const FOLDER = "/home/op/.config/herdr/plugins/config/herdr.collie";

describe("a sibling left on the old bridge heals through the Updates card's own button", () => {
  const stateDir = mkdtempSync(join(tmpdir(), "collie-update-heal-route-"));
  const started: { major: boolean; runId: string; command: string[] }[] = [];
  let base = "";
  let phone = "";
  let stop: () => void = () => undefined;
  let monitor: UpdateMonitor;
  // The per-install lock another instance of this install holds, as the bridge reads it.
  let holder: string | null = null;
  // The run record on disk: the heal the start began writes its own at once (R4).
  let record: UpdateRun | null = null;

  beforeAll(async () => {
    const cfg = { ...loadConfig({ HOME: stateDir, COLLIE_STATE_DIR: stateDir }), host: "127.0.0.1", port: 0 };
    const pairing = new PairingStore(filePairingIo(stateDir));
    phone = (await pairing.enrolApproved("phone")).token;
    monitor = new UpdateMonitor({
      repo: "AltanS/collie",
      current: "1.31.0",
      installKind: "detached-checkout",
      // The member `crew add --instance hc` made: its folder is `herdr.collie`, its name `hc`.
      restartLane: { instance: "collie-hc", configDir: FOLDER, home: "/home/op", binary: "/home/op/.collie/bin/collie", onPath: false, platform: "linux" },
      packageCommand: null,
      bootVersion: "1.31.0",
      // The files under this process were swapped by the other instance's update.
      liveVersion: () => "1.32.0",
      exeReplaced: () => true,
      startupStamp: "S",
      fetchTags: async (): Promise<ApiTag[]> => [
        { name: "v1.31.0", sha: "a" },
        { name: "v1.32.0", sha: "b" },
      ],
      crewProtocol: 2,
      crewMode: () => "solo",
      fetchReleaseReading: async () => null,
      bridgeStamp: () => "S",
      store: quietStore,
      runState: () => record,
      now: () => new Date(2026, 11, 1, 10).getTime(),
      updatesEnabled: () => false,
      notify: () => {},
    });
    await monitor.checkRelease();
    // An empty machine: the snapshot reads the engine's view, and nothing here reaches a pane.
    const parts = (): SessionParts => ({
      herdr: stubPart<SessionParts["herdr"]>({}),
      engine: stubPart<SessionParts["engine"]>({
        current: () => ({ agents: [], shellPanes: [], workspaces: [], tabs: [], bridge: "connected" }),
        noteAttention: () => undefined,
        onUpdate: () => () => undefined,
        pokeNow: () => undefined,
        stop: () => undefined,
      }),
      poker: stubPart<SessionParts["poker"]>({ stop: () => undefined }),
      notifications: stubPart<SessionParts["notifications"]>({ clearAll: () => undefined }),
    });
    const server = startServer({
      cfg,
      registry: new SessionRegistry({ configRoot: stateDir, primarySocketPath: join(stateDir, "herdr.sock"), factory: parts, multiSession: false }),
      push: new Push(cfg),
      snooze: new Snooze(cfg),
      notifyPrefs: new NotifyPrefsStore(cfg),
      updateMonitor: monitor,
      version: "1.31.0+22999341e",
      audit: new AuditLog(() => undefined),
      activity: new ActivityLedger(cfg),
      crew: { mode: "solo", peerServesBrowser: false, conflict: null, trickReads: false },
      pairing,
      updateAction: {
        preflight: async () => GREEN,
        lockHeld: () => false,
        lockHolder: () => holder,
        newRunId: () => "run-heal-1",
        // What `bridge/index.ts` does, minus the spawn: build the command from this bridge's folder.
        start: ({ major, runId }) => {
          const { command } = updateStartCommand({
            platform: "linux",
            binary: "/home/op/.collie/bin/collie",
            major,
            stamp: "1",
            runId,
            hasSystemdRun: true,
            hasSetsid: true,
            env: { HOME: "/home/op", COLLIE_INSTANCE: "hc", COLLIE_PORT: "8787" },
            configDir: FOLDER,
          });
          started.push({ major, runId, command });
          // The heal's record, as `restartOntoFiles` writes it under this run id, already done.
          const begun = reduce(idleRun(1), { kind: "begin", from: "1.31.0", to: "1.32.0", pid: 7, runId }, 1);
          record = reduce(reduce(reduce(reduce(begun, { kind: "stage" }, 2), { kind: "restart" }, 2), { kind: "verify" }, 3), { kind: "pass" }, 4);
          return { ok: true };
        },
      },
    });
    base = `http://127.0.0.1:${String(server.port)}`;
    stop = () => void server.stop(true);
  });

  afterAll(() => {
    stop();
    rmSync(stateDir, { recursive: true, force: true });
  });

  test("the snapshot carries the one restart verdict, and the CLI's reader reads it off the wire", async () => {
    const res = await fetch(`${base}/api/snapshot`, { headers: { authorization: `Bearer ${phone}` } });
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(asJsonObject(asJsonObject(parseJsonObject(text))?.update ?? null)).toMatchObject({ current: "1.31.0", latest: "1.32.0", releaseAvailable: true, restartNeeded: true });
    // The banner's command reaches this member: its folder and this install's own binary. It used to
    // be `herdr plugin action invoke restart --plugin herdr.collie-hc`, a plugin id Herdr never
    // registers (one plugin per checkout).
    expect(restartVerdictOf({ kind: "body", text })).toEqual({
      restartNeeded: true,
      running: "1.31.0",
      restartCommand: `HERDR_PLUGIN_CONFIG_DIR=${FOLDER} /home/op/.collie/bin/collie restart`,
    });
  });

  test("the card still offers 1.32.0 and says a restart is due; the button starts the updater for this instance", async () => {
    expect(monitor.status()).toMatchObject({ current: "1.31.0", latest: "1.32.0", releaseAvailable: true, restartNeeded: true });
    const res = await fetch(`${base}/api/update`, {
      method: "POST",
      headers: { authorization: `Bearer ${phone}`, "content-type": "application/json" },
      body: JSON.stringify({ confirm: true, target: "1.32.0" }),
    });
    expect(res.status).toBe(202);
    const answer = asJsonObject(parseJsonObject(await res.text()));
    expect(answer).toMatchObject({ ok: true, to: "1.32.0", runId: "run-heal-1" });
    // R4: the answer names the run this confirm began, which the heal's record carries; it was `null`.
    expect(asJsonObject(answer?.run ?? null)).toMatchObject({ runId: "run-heal-1", state: "done" });
    expect(started).toHaveLength(1);
    expect(started[0]).toMatchObject({ major: false, runId: "run-heal-1" });
    const command = started[0]?.command ?? [];
    expect(command).toContain(`--setenv=HERDR_PLUGIN_CONFIG_DIR=${FOLDER}`);
    expect(command).toContain("--setenv=COLLIE_INSTANCE=hc");
    expect(command.slice(-3)).toEqual(["update", "--run-id", "run-heal-1"]);
  });

  test("while another instance of this install holds the install lock, the button is refused with 409 and the phone reads who", async () => {
    holder = "the instance collie-next of this install is updating";
    const res = await fetch(`${base}/api/update`, {
      method: "POST",
      headers: { authorization: `Bearer ${phone}`, "content-type": "application/json" },
      body: JSON.stringify({ confirm: true, target: "1.32.0" }),
    });
    holder = null;
    expect(res.status).toBe(409);
    expect(asJsonObject(parseJsonObject(await res.text()))).toMatchObject({
      code: "update.in_progress",
      detail: { state: "the instance collie-next of this install is updating" },
    });
    // Nothing was started.
    expect(started).toHaveLength(1);
  });
});
