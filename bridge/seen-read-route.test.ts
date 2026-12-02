import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { ActivityLedger } from "./activity.ts";
import { AuditLog } from "./audit.ts";
import { loadConfig } from "./config.ts";
import { declareCapabilities } from "./mux/capabilities.ts";
import { muxRefused } from "./mux/types.ts";
import { NotifyPrefsStore } from "./notify-prefs.ts";
import { filePairingIo, PairingStore } from "./pairing.ts";
import { Push } from "./push.ts";
import { SEEN_HEADER, startServer } from "./server.ts";
import { SessionRegistry, type SessionParts } from "./sessions.ts";
import { Snooze } from "./snooze.ts";
import type { AgentView } from "./types.ts";
import type { UpdateMonitor } from "./update.ts";

// What marks a pane seen, on the real front door (ADR 0201, ADR 0003): a read with the seen header clears an
// unseen state the pane reached by itself, but never a mark a person set by hand ("Mark unseen"); only a write
// to the pane clears that one (the seen route, keys, a send). A client that reads its focused pane with the
// header on every poll (the terminal client) so keeps a person's mark.

function stubPart<T>(impl: Partial<T>): T {
  // SAFETY: the routes asked here reach only the members each stub names.
  return impl as T;
}

// SAFETY: the routes asked here read only these fields of a pane.
const PANE = { paneId: "w1:p1", tabId: "w1:t1", workspaceId: "w1", workspaceNumber: 1, agent: "claude", kind: "agent", status: "done" } as AgentView;

function parts(): SessionParts {
  return {
    herdr: stubPart<SessionParts["herdr"]>({
      capabilities: declareCapabilities({ supports: [], topologyLatency: { kind: "push" } }),
      // A multiplexer that refuses the rename: the write is answered, and nothing else of the pane is asked.
      renamePane: async () => muxRefused("not in this test"),
    }),
    engine: stubPart<SessionParts["engine"]>({
      current: () => ({ agents: [PANE], shellPanes: [], workspaces: [], tabs: [], bridge: "connected" }),
      noteAttention: () => undefined,
      noteInput: () => undefined,
      onUpdate: () => () => undefined,
      pokeNow: () => undefined,
      stop: () => undefined,
    }),
    poker: stubPart<SessionParts["poker"]>({ stop: () => undefined }),
    notifications: stubPart<SessionParts["notifications"]>({ clearAll: () => undefined }),
  };
}

const updateMonitor: Pick<UpdateMonitor, "status"> = {
  status: () => ({ current: "1.0.0", latest: "1.0.0", latestUrl: null, releaseAvailable: false, majorAvailable: null, majorUrl: null, installKind: "binary", dismissedVersion: null, dismissedCrewVersion: null, bridgeStale: false, restartNeeded: false, checkedAt: null }),
};

describe("a read with the seen header never clears a hand-set unseen mark", () => {
  const stateDir = mkdtempSync(join(tmpdir(), "collie-seen-read-route-"));
  let clock = 1_000;
  let activity: ActivityLedger;
  let base = "";
  let phone = "";
  let stop = () => {};

  beforeAll(async () => {
    const cfg = { ...loadConfig({ HOME: stateDir, COLLIE_STATE_DIR: stateDir }), host: "127.0.0.1", port: 0 };
    const pairing = new PairingStore(filePairingIo(stateDir));
    phone = (await pairing.enrolApproved("phone")).token;
    activity = new ActivityLedger(cfg, () => clock, 60_000);
    const server = startServer({
      cfg,
      registry: new SessionRegistry({ configRoot: stateDir, primarySocketPath: join(stateDir, "herdr.sock"), factory: parts, multiSession: false }),
      push: new Push(cfg),
      snooze: new Snooze(cfg),
      notifyPrefs: new NotifyPrefsStore(cfg),
      // SAFETY: the routes asked here never read the monitor.
      updateMonitor: updateMonitor as UpdateMonitor,
      version: "1.0.0",
      audit: new AuditLog(() => {}),
      activity,
      crew: { mode: "solo", peerServesBrowser: false, conflict: null, trickReads: false },
      pairing,
    });
    base = `http://127.0.0.1:${String(server.port)}`;
    stop = () => void server.stop(true);
  });

  afterAll(() => {
    stop();
    rmSync(stateDir, { recursive: true, force: true });
  });

  const headers = (more: Record<string, string> = {}) => ({ authorization: `Bearer ${phone}`, origin: base, ...more });
  const read = async (seen: boolean, action = "") => {
    const res = await fetch(`${base}/api/pane/w1%3Ap1${action}`, { headers: headers(seen ? { [SEEN_HEADER]: "1" } : {}) });
    await res.body?.cancel();
  };
  const unseen = () => {
    const entry = activity.get("default", "w1:p1");
    return entry !== undefined && entry.activeAt > entry.seenAt;
  };
  const manual = () => unseen() && activity.get("default", "w1:p1")?.unreadAt !== undefined;

  /** A finished turn the person has looked at, then marked unseen by hand. */
  const markedByHand = () => {
    clock += 10;
    activity.noteActive("default", "w1:p1");
    clock += 10;
    activity.noteSeen("default", "w1:p1");
    clock += 10;
    expect(activity.setSeen("default", "w1:p1", false)).toBe(true);
    expect(manual()).toBe(true);
  };

  test("the mirror, its history and its Chat, read with the header, leave the hand-set mark", async () => {
    markedByHand();
    clock += 10;
    await read(true);
    await read(true, "/history");
    await read(true, "/chat");
    expect(manual()).toBe(true);
  });

  test("the seen route clears it", async () => {
    markedByHand();
    const res = await fetch(`${base}/api/pane/w1%3Ap1/seen`, { method: "POST", headers: headers({ "content-type": "application/json" }), body: JSON.stringify({ seen: true }) });
    expect(res.status).toBe(200);
    expect(unseen()).toBe(false);
  });

  test("a write to the pane route clears it, whatever the write answers", async () => {
    markedByHand();
    // The stub multiplexer refuses the rename; the mark is cleared before the write runs.
    const res = await fetch(`${base}/api/pane/w1%3Ap1/rename`, { method: "POST", headers: headers({ "content-type": "application/json" }), body: JSON.stringify({ label: "x" }) });
    await res.body?.cancel();
    expect(unseen()).toBe(false);
  });

  test("an unseen state the pane reached by itself is cleared by a read with the header, as before", async () => {
    clock += 10;
    activity.noteSeen("default", "w1:p1");
    clock += 10;
    activity.noteActive("default", "w1:p1");
    expect(unseen()).toBe(true);
    expect(manual()).toBe(false);
    await read(false);
    expect(unseen()).toBe(true);
    await read(true);
    expect(unseen()).toBe(false);
  });
});
