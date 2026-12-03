import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { parseJsonObject } from "../../web/src/lib/json.ts";
import type { TricksReply } from "../../web/src/lib/tricks/schema.ts";
import { clientTricksView, localTricksView } from "../local-key.ts";
import type { JsonObject } from "../json.ts";
import type { TrickSessionPanes } from "./panes.ts";
import { get, startReadRig, type Caller, type ReadRig } from "./read.rig.ts";

// A TRICK'S ERROR LINE IS PROGRAM TEXT. `GET /api/tricks` gives every client token, at every level, each trick's
// row without its error line (bridge/local-key.ts `clientTricksView`); the host's own CLI keeps it, byte for
// byte, and a paired phone's reply is unchanged. The same marker is planted in every place a trick's program
// text can sit (the error line, a part's problem, a session part's name, subtitle, badge and action, a pending
// version), and each caller's WHOLE body is searched for it, on the real route of the real front door.

const MARKER = "ZEBRAQUOTE";
const ERROR_LINE = `exit 1: ${MARKER} the session said: deploy key is in notes.md`;

/** The reply the service hands the route: one failing trick and one stale session part, marker everywhere. */
const REPLY: TricksReply = JSON.parse(
  JSON.stringify({
    rev: 1001,
    tricks: [
      {
        host: "lodge",
        id: "legs",
        name: "Browser leg",
        icon: "plug",
        on: true,
        state: "failing",
        places: ["session"],
        error: ERROR_LINE,
        lastRunAt: "2026-12-01T09:00:00Z",
        refusals: [{ path: "parts[0]", reason: `${MARKER} in a refusal` }],
        pending: { hash: "a".repeat(64), note: `${MARKER} in a pending version` },
      },
    ],
    parts: [
      {
        host: "lodge",
        trick: "legs",
        part: "p1",
        place: "session",
        rev: 1001,
        stale: true,
        problem: `${MARKER} in a part's problem`,
        value: { at: "session", id: "p1", subtitle: `${MARKER} subtitle`, view: { kind: "text", text: `${MARKER} body` } },
      },
    ],
    present: ["lodge/legs/session/p1"],
    runsOn: { lead: "lead-1" },
  }),
);

/** The Tricks Space the snapshot carries: one pane whose labels hold the marker. */
const SPACE: TrickSessionPanes = {
  workspace: { workspaceId: "trick:lodge", label: "Tricks", focused: false, activeTabId: "trick:lodge:legs", tabCount: 1, paneCount: 1 },
  tabs: [{ tabId: "trick:lodge:legs", workspaceId: "trick:lodge", label: `${MARKER} tab`, focused: false, paneCount: 1 }],
  panes: [
    {
      paneId: "trick:lodge:legs:p1",
      workspaceId: "trick:lodge",
      workspaceLabel: "Tricks",
      tabId: "trick:lodge:legs",
      agent: "legs",
      status: "idle",
      cwd: "",
      focused: false,
      kind: "trick",
      paneLabel: `${MARKER} name`,
      sessionName: `${MARKER} name`,
      tabLabel: `${MARKER} tab`,
      tabPosition: 0,
      view: "lodge/legs/session/p1",
      subtitle: `${MARKER} subtitle`,
      badge: { text: `${MARKER}` },
      actions: [{ id: "rerun", label: `${MARKER} action` }],
    },
  ],
};

const CLIENTS: readonly Caller[] = ["see", "read", "send", "control", "owner"];

describe("the tricks list and a trick's program text, per caller, on the real route", () => {
  let rig: ReadRig;
  beforeAll(async () => {
    rig = await startReadRig({ rev: 1001, tricks: [], parts: [], order: [] }, REPLY);
    rig.tricks.sessionPanes = SPACE;
  });
  afterAll(() => rig.stop());

  async function bodyOf(path: string, who: Caller): Promise<{ status: number; text: string; body: JsonObject }> {
    const res = await get(rig, path, who);
    const text = await res.text();
    return { status: res.status, text, body: parseJsonObject(text) ?? {} };
  }

  test("every client token, at every level, gets the rows with no error line and no marker anywhere", async () => {
    const expected = clientTricksView(parseJsonObject(JSON.stringify(REPLY)) ?? {});
    expect(expected).toEqual({ tricks: [{ id: "legs", on: true, state: "failing", lastRunAt: "2026-12-01T09:00:00Z", pending: {} }], runsOn: { lead: "lead-1" } });
    for (const who of CLIENTS) {
      const got = await bodyOf("/api/tricks", who);
      expect({ who, status: got.status, marker: got.text.includes(MARKER), error: got.text.includes('"error"') }).toEqual({ who, status: 200, marker: false, error: false });
      expect({ who, body: got.body }).toEqual({ who, body: expected });
    }
  });

  test("the host's own CLI keeps the error line byte for byte", async () => {
    const got = await bodyOf("/api/tricks", "local");
    expect(got.status).toBe(200);
    expect(got.body).toEqual(localTricksView(parseJsonObject(JSON.stringify(REPLY)) ?? {}));
    const rows = Array.isArray(got.body.tricks) ? got.body.tricks : [];
    expect(rows).toEqual([{ id: "legs", on: true, state: "failing", lastRunAt: "2026-12-01T09:00:00Z", error: ERROR_LINE, pending: {} }]);
  });

  test("a paired phone's reply is unchanged: the whole reply, the error line in it", async () => {
    const got = await bodyOf("/api/tricks", "phone");
    expect(got.status).toBe(200);
    expect(got.body).toEqual(parseJsonObject(JSON.stringify(REPLY)) ?? {});
    expect(got.text).toContain(ERROR_LINE);
  });

  test("the snapshot's `see` view carries the trick's pane by id and state, and no marker", async () => {
    // The plant reaches the snapshot: a paired phone and a `read` token read the trick pane's labels in full.
    for (const who of ["phone", "read"] as const) {
      const full = await bodyOf("/api/snapshot", who);
      expect({ who, status: full.status, marker: full.text.includes(MARKER) }).toEqual({ who, status: 200, marker: true });
    }
    for (const who of ["see", "local"] as const) {
      const got = await bodyOf("/api/snapshot", who);
      expect({ who, status: got.status, marker: got.text.includes(MARKER) }).toEqual({ who, status: 200, marker: false });
      const panes = Array.isArray(got.body.agents) ? got.body.agents : [];
      expect(panes).toEqual([{ paneId: "trick:lodge:legs:p1", kind: "trick", agent: "legs", status: "idle", workspaceLabel: "Tricks", workspaceNumber: 1 }]);
    }
  });

  test("a crew `?host=` buys a client nothing: the list stays this machine's own client view, or a refusal, never the line", async () => {
    // A reader's full snapshot holds the trick pane's labels by design, so the snapshot is asked at `see` only.
    const asks: [Caller, string][] = [
      ...CLIENTS.flatMap((who): [Caller, string][] => [
        [who, "/api/tricks?host=member-1"],
        [who, "/api/tricks?host=lodge"],
      ]),
      ["see", "/api/snapshot?host=member-1"],
      ["see", "/api/snapshot?sessions=all"],
    ];
    for (const [who, path] of asks) {
      const got = await bodyOf(path, who);
      expect({ who, path, marker: got.text.includes(MARKER), error: got.text.includes(ERROR_LINE) }).toEqual({ who, path, marker: false, error: false });
    }
  });

  test("a client below `read` reaches no other trick route: the parts, the code, the hill and the agent views are refused", async () => {
    for (const path of ["/api/tricks/parts?tier=text&schema=1", "/api/tricks/lodge/legs/code", "/api/hill", "/api/trick-views", "/api/tricks/official"]) {
      const got = await bodyOf(path, "see");
      expect({ path, status: got.status, marker: got.text.includes(MARKER) }).toEqual({ path, status: 403, marker: false });
    }
  });
});
