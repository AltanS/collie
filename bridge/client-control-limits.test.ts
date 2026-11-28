import { describe, expect, test } from "bun:test";

import { idOf } from "./api/ids.ts";
import {
  ClientControl,
  CONTROL_LIVE_PER_TOKEN,
  CONTROL_LIVE_TOTAL,
  CONTROL_REFUSALS,
  CONTROL_START_LIMIT,
  type ClientControlDeps,
  type ControlAnswer,
  type ControlAuditEntry,
  type LaunchOutcome,
} from "./client-control.ts";
import type { Launcher } from "./types.ts";
import { asJsonString } from "../web/src/lib/json.ts";

// The counsel round on a control token (M109 spec 05, build 1): the strict stop against a reused pane id, a revoke
// while a start runs, the live caps, a burst, the refusal sentences, the audit lines of a refusal, and the folder
// that starts with `-`. The first rules are client-control.test.ts.

const MACHINE = "inst-fixture-a1";
const ROWS: readonly Launcher[] = [
  { command: "claude", label: "Claude" },
  { command: "htop", label: "Monitor", cwd: "/srv/pinned" },
];
const A = { id: "aaaaaaaa", name: "bot-a" };
const B = { id: "bbbbbbbb", name: "bot-b" };
const C = { id: "cccccccc", name: "bot-c" };

interface Rig {
  readonly control: ClientControl;
  readonly launches: number;
  readonly closes: string[];
  readonly audits: ControlAuditEntry[];
  /** The live pane list, by pane id, with the instance token each holds. */
  readonly panes: Map<string, string>;
  readonly live: Set<string>;
  /** What the bridge's looks at the panes reach: set by the first start that made a pane. */
  seen: ((paneIds: readonly string[]) => void) | null;
  clock: number;
}

function rig(over: Partial<ClientControlDeps> = {}): Rig {
  let n = 0;
  const made: Omit<Rig, "control" | "launches"> & { launches: number } = {
    launches: 0,
    closes: [],
    audits: [],
    panes: new Map(),
    live: new Set([A.id, B.id, C.id]),
    seen: null,
    clock: 1_800_000_000_000,
  };
  const deps: ClientControlDeps = {
    rows: async () => ROWS,
    launch: async () => {
      made.launches++;
      n++;
      const paneId = `w${String(n)}:p1`;
      made.panes.set(paneId, `i${String(n).padStart(3, "0")}`);
      return { ok: true, muxSession: "main", paneId, replayed: false };
    },
    sessionIdOf: (_muxSession, paneId) => idOf(MACHINE, paneId, made.panes.get(paneId) ?? "zzzz"),
    sessions: {
      machine: () => MACHINE,
      panes: () => [...made.panes.keys()].map((paneId) => ({ muxSession: "main", paneId })),
      instanceOf: (_muxSession, paneId) => made.panes.get(paneId) ?? null,
    },
    close: async (_muxSession, paneId) => {
      made.closes.push(paneId);
      made.panes.delete(paneId);
      return { ok: true };
    },
    live: (tokenId) => made.live.has(tokenId),
    watch: (_muxSession, seen) => {
      made.seen = seen;
    },
    audit: (entry) => made.audits.push(entry),
    now: () => made.clock,
    ...over,
  };
  return Object.assign(made, { control: new ClientControl(deps) });
}

function sessionOf(answer: ControlAnswer): string {
  if (!answer.ok) throw new Error(`refused: ${answer.code}`);
  const session = asJsonString(answer.body.session);
  if (session === undefined) throw new Error("no session");
  return session;
}

const codeOf = (answer: ControlAnswer): string => (answer.ok ? "ok" : answer.code);
const errorOf = (answer: ControlAnswer): string => (answer.ok ? "" : answer.error);
const start = (r: Rig, client: { id: string; name: string }, fields: Record<string, string> = { command: "claude" }) => r.control.start({ client, fields });

describe("item 1: a stop resolves strictly, with no grace", () => {
  test("a reused pane id inside the grace gives 404 and closes nothing, with the old instance or a new one", async () => {
    for (const instanceAfter of ["i001", "nwx1"]) {
      const r = rig();
      const session = sessionOf(await start(r, A));
      // A look saw the pane; then the pane closed, and a look saw it gone.
      r.control.sweep();
      r.panes.delete("w1:p1");
      r.seen?.([...r.panes.keys()]);
      // Inside the 30 s grace the multiplexer gives the id to a new pane. The registry may still hand it the old
      // instance token (`i001`), or a new one.
      r.panes.set("w1:p1", instanceAfter);
      const stopped = await r.control.stop({ client: A, session });
      expect({ instanceAfter, status: stopped.ok ? 200 : stopped.status, code: codeOf(stopped) }).toEqual({ instanceAfter, status: 404, code: "control.not_found" });
      expect(r.closes).toEqual([]);
      expect(r.control.ownedBy(A.id)).toBe(0);
    }
  });

  test("the sweep alone drops a record as soon as its pane is not in the live list", async () => {
    const r = rig();
    sessionOf(await start(r, A));
    r.control.sweep();
    r.panes.delete("w1:p1");
    r.control.sweep();
    expect(r.control.ownedBy(A.id)).toBe(0);
  });

  test("a look gets the panes once per multiplexer session, and a record no look has seen yet waits for one", async () => {
    let watches = 0;
    const r = rig({
      watch: (_muxSession, seen) => {
        watches++;
        r.seen = seen;
      },
    });
    // The start answered before the engine's list holds the pane: a stop now finds nothing, and the record stays.
    const session = sessionOf(await start(r, A));
    const instance = r.panes.get("w1:p1")!;
    r.panes.delete("w1:p1");
    r.seen?.([]);
    expect(codeOf(await r.control.stop({ client: A, session }))).toBe("control.not_found");
    expect(r.control.ownedBy(A.id)).toBe(1);
    r.panes.set("w1:p1", instance);
    expect(codeOf(await r.control.stop({ client: A, session }))).toBe("ok");
    sessionOf(await start(r, A));
    expect(watches).toBe(1);
    // One never seen goes after 30 s.
    r.panes.delete("w2:p1");
    r.clock += 31_000;
    r.control.sweep();
    expect(r.control.ownedBy(A.id)).toBe(0);
  });
});

describe("item 2: a revoke while a start runs", () => {
  test("the token stopped working before the launch returned: nothing is recorded, a plain failure, the pane stays", async () => {
    const r: Rig = rig({
      launch: async () => {
        r.live.delete(A.id);
        r.panes.set("w1:p1", "i001");
        return { ok: true, muxSession: "main", paneId: "w1:p1", replayed: false };
      },
    });
    const answer = await start(r, A);
    expect({ status: answer.ok ? 200 : answer.status, code: codeOf(answer) }).toEqual({ status: 403, code: "control.token_gone" });
    expect(JSON.stringify(answer)).not.toContain("w1:p1");
    expect(r.control.ownedBy(A.id)).toBe(0);
    expect(r.closes).toEqual([]);
    expect(r.panes.has("w1:p1")).toBe(true);
    expect(r.audits.at(-1)).toMatchObject({ action: "client.session.start", actor: "token:bot-a", paneId: "w1:p1", detail: { state: "refused", code: "control.token_gone" } });
  });
});

describe("item 3: the live caps", () => {
  test("at most 5 live sessions per token; a stop frees a slot", async () => {
    const r = rig();
    const sessions: string[] = [];
    for (let i = 0; i < CONTROL_LIVE_PER_TOKEN; i++) sessions.push(sessionOf(await start(r, A)));
    const over = await start(r, A);
    expect({ status: over.ok ? 200 : over.status, code: codeOf(over) }).toEqual({ status: 429, code: "control.live_limit" });
    expect(errorOf(over)).toContain("at most 5 per token");
    expect(errorOf(over)).toContain("does not refill the start budget");
    expect(r.launches).toBe(CONTROL_LIVE_PER_TOKEN);
    // Another token is not held by A's cap.
    expect(codeOf(await start(r, B))).toBe("ok");
    expect(codeOf(await r.control.stop({ client: A, session: sessions[0]! }))).toBe("ok");
    expect(codeOf(await start(r, A))).toBe("ok");
  });

  test("at most 10 live sessions across all tokens; a stop frees a slot", async () => {
    const r = rig();
    const first: string[] = [];
    for (let i = 0; i < CONTROL_LIVE_PER_TOKEN; i++) first.push(sessionOf(await start(r, A)));
    for (let i = 0; i < CONTROL_LIVE_TOTAL - CONTROL_LIVE_PER_TOKEN; i++) sessionOf(await start(r, B));
    const over = await start(r, C);
    expect({ status: over.ok ? 200 : over.status, code: codeOf(over) }).toEqual({ status: 429, code: "control.live_limit_total" });
    expect(errorOf(over)).toContain("at most 10 at once across all tokens");
    expect(codeOf(await r.control.stop({ client: A, session: first[0]! }))).toBe("ok");
    expect(codeOf(await start(r, C))).toBe("ok");
  });

  test("a session whose pane went frees its slot at the next sweep", async () => {
    const r = rig();
    for (let i = 0; i < CONTROL_LIVE_PER_TOKEN; i++) sessionOf(await start(r, A));
    r.control.sweep();
    r.panes.delete("w1:p1");
    expect(codeOf(await start(r, A))).toBe("ok");
  });
});

describe("item 4: a burst", () => {
  test("8 parallel starts from one token make at most 6 launch calls", async () => {
    let calls = 0;
    let n = 0;
    const r = rig({
      launch: () =>
        new Promise<LaunchOutcome>((resolve) => {
          calls++;
          n++;
          const paneId = `w${String(n)}:p1`;
          setTimeout(() => {
            r.panes.set(paneId, `b${String(n).padStart(3, "0")}`);
            resolve({ ok: true, muxSession: "main", paneId, replayed: false });
          }, 5);
        }),
    });
    const answers = await Promise.all(Array.from({ length: 8 }, () => start(r, A)));
    expect(calls).toBeLessThanOrEqual(CONTROL_START_LIMIT);
    expect(answers.filter((answer) => answer.ok)).toHaveLength(calls);
  });
});

describe("item 5: the refusal sentences", () => {
  test("not a row, no host, not found, and the caps name what to do", async () => {
    const r = rig();
    expect(errorOf(await start(r, A, { command: "bash" }))).toBe("no launcher row has this command; call list_launchers (GET /api/client/launchers) for the exact strings");
    expect(errorOf(await r.control.start({ client: A, fields: { command: "claude" }, host: "inst-member-b2" }))).toBe("control works on this machine only in this build; use that machine's own bridge");
    const mine = sessionOf(await start(r, B));
    const theirs = await r.control.stop({ client: A, session: mine });
    const unknown = await r.control.stop({ client: A, session: idOf(MACHINE, "w9:p9", "zzzz") });
    expect(errorOf(unknown)).toBe("no session with this id that this token started; a bridge restart forgets earlier starts, close those from the phone");
    expect(theirs).toEqual(unknown);
    expect(CONTROL_REFUSALS["control.rate_limit"].error).toContain("at most 6 starts per token in 10 minutes");
    expect(CONTROL_REFUSALS["control.rate_limit"].error).toContain("does not refill the start budget");
  });
});

describe("item 6: the audit lines", () => {
  test("a start names the row's label and the pinned folder, never the command or the folder", async () => {
    const r = rig();
    sessionOf(await start(r, A, { command: "htop", cwd: "/srv/private-place" }));
    sessionOf(await start(r, A, { command: "claude", cwd: "/srv/private-place" }));
    expect(r.audits.map((entry) => entry.detail)).toEqual([
      expect.objectContaining({ label: "Monitor", pinnedFolder: true, state: "started" }),
      expect.objectContaining({ label: "Claude", pinnedFolder: false, state: "started" }),
    ]);
    const text = JSON.stringify(r.audits);
    expect(text).not.toContain("htop");
    expect(text).not.toContain("private-place");
  });

  test("refused starts and refused stops write a line with ids and a code only", async () => {
    const r = rig();
    await start(r, A, { command: "claude", run: "echo secret-body" });
    await start(r, A, { command: "rm -rf secret-row" });
    await start(r, A, { command: "claude", cwd: "-secret-flag" });
    for (let i = 0; i < CONTROL_LIVE_PER_TOKEN; i++) sessionOf(await start(r, A));
    await start(r, A);
    r.audits.length = 0;
    await start(r, A);
    await r.control.stop({ client: A, session: idOf(MACHINE, "w9:p9", "zzzz") });
    await r.control.stop({ client: A, session: "secret-garbage" });
    expect(r.audits.map((entry) => [entry.action, entry.detail])).toEqual([
      ["client.session.start", { state: "refused", code: "control.live_limit" }],
      ["client.session.stop", { session: idOf(MACHINE, "w9:p9", "zzzz"), state: "refused", code: "control.not_found" }],
      ["client.session.stop", { state: "refused", code: "control.not_found" }],
    ]);
    const all = rig();
    await start(all, A, { command: "claude", run: "echo secret-body" });
    await start(all, A, { command: "rm -rf secret-row" });
    await start(all, A, { command: "claude", cwd: "-secret-flag" });
    expect(all.audits.map((entry) => entry.detail)).toEqual([
      { state: "refused", code: "control.bad_body" },
      { state: "refused", code: "control.not_a_row" },
      { state: "refused", code: "control.bad_folder" },
    ]);
    expect(JSON.stringify([r.audits, all.audits])).not.toContain("secret");
  });
});

describe("item 7: a folder that starts with -", () => {
  test("is refused before anything runs", async () => {
    const r = rig();
    for (const cwd of ["-", "-c", "--cwd=/etc", "-rf"]) {
      const answer = await start(r, A, { command: "claude", cwd });
      expect({ cwd, status: answer.ok ? 200 : answer.status, code: codeOf(answer) }).toEqual({ cwd, status: 400, code: "control.bad_folder" });
    }
    expect(r.launches).toBe(0);
  });
});
