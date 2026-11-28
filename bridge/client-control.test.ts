import { describe, expect, test } from "bun:test";

import { idOf } from "./api/ids.ts";
import { AuditLog } from "./audit.ts";
import { runAsClient } from "./client-mark.ts";
import {
  ClientControl,
  CONTROL_LIVE_PER_TOKEN,
  CONTROL_START_LIMIT,
  CONTROL_WINDOW_MS,
  controlRefusalBody,
  controlRequestId,
  type ClientControlDeps,
  type ControlAnswer,
  type ControlAuditEntry,
  type ControlLaunchBody,
  type LaunchOutcome,
} from "./client-control.ts";
import type { JsonObject } from "./json.ts";
import type { Launcher } from "./types.ts";
import { asJsonString } from "../web/src/lib/json.ts";

// The three operations of a `control` token (M109 spec 05, build 1) over fake bridge parts: what a start may name,
// the request id, who owns what, the stop, the cap, the host, and the audit line. The real launch behind it is
// client-control-launch.test.ts; the routes and their gates are client-control-server.test.ts.

const MACHINE = "inst-fixture-a1";
const ROWS: readonly Launcher[] = [
  { command: "claude", label: "Claude", token: true },
  { command: "htop", label: "Monitor", cwd: "/srv/pinned", token: true },
];
const BOT = { id: "aaaaaaaa", name: "build-bot" };
const OTHER = { id: "bbbbbbbb", name: "other-bot" };

interface Rig {
  readonly control: ClientControl;
  readonly launches: { readonly body: ControlLaunchBody; readonly actor: string }[];
  readonly closes: { readonly muxSession: string; readonly paneId: string; readonly actor: string }[];
  readonly audits: ControlAuditEntry[];
  /** The panes the bridge sees now, by pane id, with their instance token. */
  readonly panes: Map<string, string>;
  readonly live: Set<string>;
  next: LaunchOutcome | null;
  clock: number;
}

function rig(over: Partial<ClientControlDeps> = {}, nonces?: () => string): Rig {
  let n = 0;
  const made: Omit<Rig, "control"> = {
    launches: [],
    closes: [],
    audits: [],
    panes: new Map(),
    live: new Set([BOT.id, OTHER.id]),
    next: null,
    clock: 1_800_000_000_000,
  };
  const deps: ClientControlDeps = {
    rows: async () => ROWS,
    launch: async (body, actor) => {
      made.launches.push({ body, actor });
      if (made.next !== null) return made.next;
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
    close: async (muxSession, paneId, actor) => {
      made.closes.push({ muxSession, paneId, actor });
      made.panes.delete(paneId);
      return { ok: true };
    },
    live: (tokenId) => made.live.has(tokenId),
    audit: (entry) => made.audits.push(entry),
    now: () => made.clock,
    nonce: nonces ?? (() => `nonce-${String(made.launches.length)}`),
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
const statusOf = (answer: ControlAnswer): number => (answer.ok ? 200 : answer.status);

describe("launchers.list", () => {
  test("the rows carry label, command and pinned folder only", async () => {
    const r = rig({ rows: async () => [{ command: "claude", label: "Claude", source: "operator", kind: "agent", harness: "claude", noPrompts: true, token: true }, ROWS[1]!] });
    const answer = await r.control.launchers();
    expect(answer).toEqual({ ok: true, body: { ok: true, launchers: [{ label: "Claude", command: "claude" }, { label: "Monitor", command: "htop", cwd: "/srv/pinned" }] } });
  });
});

describe("session.start", () => {
  test("every launch body field other than command and cwd is refused, and nothing is launched", async () => {
    const r = rig();
    const fields = ["run", "shell", "harness", "signIn", "account", "paneId", "row", "requestId", "starter", "program", "args", "env", "host", "session", "label"];
    for (const field of fields) {
      const answer = await r.control.start({ client: BOT, fields: { command: "claude", [field]: field === "shell" || field === "signIn" ? true : "x" } });
      expect({ field, status: statusOf(answer), code: codeOf(answer) }).toEqual({ field, status: 400, code: "control.bad_body" });
    }
    // A body that names no command, or names one that is no text, is refused the same way.
    const bodies: JsonObject[] = [{}, { command: "" }, { command: 7 }, { command: ["claude"] }, { command: "claude", cwd: 3 }, { command: "claude", cwd: "x".repeat(4097) }];
    for (const body of bodies) {
      expect(codeOf(await r.control.start({ client: BOT, fields: body }))).toBe("control.bad_body");
    }
    expect(r.launches).toEqual([]);
  });

  test("a command that is no row is refused, also one that differs only by space or case", async () => {
    const r = rig();
    for (const command of ["bash", "claude --dangerously-skip-permissions", " claude", "claude ", "Claude", "htop; rm -rf ~", "CLAUDE"]) {
      const answer = await r.control.start({ client: BOT, fields: { command } });
      expect({ command, status: statusOf(answer), code: codeOf(answer) }).toEqual({ command, status: 403, code: "control.not_a_row" });
    }
    expect(r.launches).toEqual([]);
  });

  test("the launch body is command, cwd and a request id derived from the token, and nothing else", async () => {
    const r = rig();
    const first = await r.control.start({ client: BOT, fields: { command: "claude", cwd: "~/repo" } });
    expect(first).toEqual({ ok: true, body: { ok: true, session: idOf(MACHINE, "w1:p1", "i001"), paneId: "w1:p1", actor: "token:build-bot" } });
    await r.control.start({ client: BOT, fields: { command: "htop" } });
    expect(r.launches.map((one) => Object.keys(one.body).toSorted())).toEqual([["command", "cwd", "requestId"], ["command", "requestId"]]);
    expect(r.launches[0]).toEqual({ body: { command: "claude", cwd: "~/repo", requestId: controlRequestId(BOT.id, "nonce-0") }, actor: "token:build-bot" });
    // The id is the token's own: the same nonce under another token is another id, and both fit the receipts' rule.
    expect(controlRequestId(BOT.id, "n")).not.toBe(controlRequestId(OTHER.id, "n"));
    expect(controlRequestId(BOT.id, "n")).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u);
    // Two starts never share an id.
    expect(r.launches[0]!.body.requestId).not.toBe(r.launches[1]!.body.requestId);
  });

  test("a replayed start records no ownership and hands out no pane", async () => {
    // The receipt store answered a known id: its pane may now be anyone's.
    const r = rig();
    r.next = { ok: true, muxSession: "main", paneId: "w9:p1", replayed: true };
    r.panes.set("w9:p1", "phon");
    const answer = await r.control.start({ client: BOT, fields: { command: "claude" } });
    expect({ status: statusOf(answer), code: codeOf(answer) }).toEqual({ status: 409, code: "control.replayed" });
    expect(JSON.stringify(answer)).not.toContain("w9:p1");
    expect(r.control.ownedBy(BOT.id)).toBe(0);
    // So the pane the replay named cannot be stopped by this token.
    expect(codeOf(await r.control.stop({ client: BOT, session: idOf(MACHINE, "w9:p1", "phon") }))).toBe("control.not_found");
    expect(r.closes).toEqual([]);
  });

  test("a launch that failed records nothing and answers the launch's own code", async () => {
    const r = rig();
    r.next = { ok: false, status: 400, code: "launch.bad_folder", error: "that is no folder" };
    const answer = await r.control.start({ client: BOT, fields: { command: "claude", cwd: "../x" } });
    expect({ status: statusOf(answer), code: codeOf(answer) }).toEqual({ status: 400, code: "launch.bad_folder" });
    expect(r.control.ownedBy(BOT.id)).toBe(0);
  });

  test("the rate limit: 6 starts per token per 10 minutes, then 429 with retry_after_seconds; a stop does not refill it", async () => {
    const r = rig();
    // Each session is stopped again, so the live cap of 5 never bites: only the start budget counts.
    for (let i = 0; i < CONTROL_START_LIMIT; i++) {
      const started = await r.control.start({ client: BOT, fields: { command: "claude" } });
      expect(codeOf(started)).toBe("ok");
      expect(codeOf(await r.control.stop({ client: BOT, session: sessionOf(started) }))).toBe("ok");
    }
    r.clock += 60_000;
    const over = await r.control.start({ client: BOT, fields: { command: "claude" } });
    expect({ status: statusOf(over), code: codeOf(over) }).toEqual({ status: 429, code: "control.rate_limit" });
    if (over.ok) throw new Error("not limited");
    expect(over.retryAfterSeconds).toBe((CONTROL_WINDOW_MS - 60_000) / 1000);
    expect(controlRefusalBody(over)).toMatchObject({ ok: false, code: "control.rate_limit", retry_after_seconds: 540 });
    expect(r.launches).toHaveLength(CONTROL_START_LIMIT);
    // Another token has its own count; a refused body costs nothing.
    expect(codeOf(await r.control.start({ client: OTHER, fields: { command: "claude" } }))).toBe("ok");
    // Once the window has passed, the token starts again.
    r.clock += CONTROL_WINDOW_MS;
    expect(codeOf(await r.control.start({ client: BOT, fields: { command: "claude" } }))).toBe("ok");
  });

  test("a refused body, command or folder costs no start; a start still running counts", async () => {
    const r = rig();
    for (let i = 0; i < 20; i++) await r.control.start({ client: BOT, fields: { command: "bash" } });
    for (let i = 0; i < 20; i++) await r.control.start({ client: BOT, fields: { command: "claude", run: "x" } });
    r.next = { ok: false, status: 400, code: "launch.bad_folder", error: "no folder" };
    for (let i = 0; i < 20; i++) await r.control.start({ client: BOT, fields: { command: "claude", cwd: "../x" } });
    // A launch that failed past the refusals may have made a pane: it counts.
    r.next = { ok: false, status: 504, code: "write_outcome_unknown", error: "unknown" };
    await r.control.start({ client: BOT, fields: { command: "claude" } });
    r.next = null;
    expect(codeOf(await r.control.start({ client: BOT, fields: { command: "claude" } }))).toBe("ok");
    // A burst of starts at once cannot pass the caps: the running ones count, here against the live cap of 5.
    const burst = rig({ launch: () => new Promise((resolve) => setTimeout(() => resolve({ ok: true, muxSession: "main", paneId: "w1:p1", replayed: false }), 5)) });
    const answers = await Promise.all(Array.from({ length: 10 }, () => burst.control.start({ client: BOT, fields: { command: "claude" } })));
    expect(answers.filter((answer) => answer.ok)).toHaveLength(CONTROL_LIVE_PER_TOKEN);
    expect(answers.filter((answer) => codeOf(answer) === "control.live_limit")).toHaveLength(10 - CONTROL_LIVE_PER_TOKEN);
  });

  test("host is refused, on a start and on a stop, before anything runs", async () => {
    const r = rig();
    const start = await r.control.start({ client: BOT, fields: { command: "claude" }, host: "inst-member-b2" });
    expect({ status: statusOf(start), code: codeOf(start) }).toEqual({ status: 400, code: "control.no_host" });
    const stop = await r.control.stop({ client: BOT, session: idOf(MACHINE, "w1:p1", "i001"), host: "inst-member-b2" });
    expect({ status: statusOf(stop), code: codeOf(stop) }).toEqual({ status: 400, code: "control.no_host" });
    expect(r.launches).toEqual([]);
  });
});

describe("session.stop", () => {
  test("a token stops a session it started, through the close path, once", async () => {
    const r = rig();
    const session = sessionOf(await r.control.start({ client: BOT, fields: { command: "claude" } }));
    const stopped = await r.control.stop({ client: BOT, session });
    expect(stopped).toEqual({ ok: true, body: { ok: true, session, stopped: true, actor: "token:build-bot" } });
    expect(r.closes).toEqual([{ muxSession: "main", paneId: "w1:p1", actor: "token:build-bot" }]);
    // The record went with the stop: a second stop is not found and closes nothing.
    expect(codeOf(await r.control.stop({ client: BOT, session }))).toBe("control.not_found");
    expect(r.closes).toHaveLength(1);
  });

  test("another token's session and an unknown session are both 404, the same answer", async () => {
    const r = rig();
    const theirs = sessionOf(await r.control.start({ client: OTHER, fields: { command: "claude" } }));
    // A pane the person opened: in sight, with an instance token, started by nobody's token.
    r.panes.set("w7:p3", "pers");
    const unknowns = [theirs, idOf(MACHINE, "w7:p3", "pers"), idOf(MACHINE, "w8:p8", "none"), idOf("inst-other-c3", "w1:p1", "i001"), "ses_garbage", ""];
    const answers = await Promise.all(unknowns.map((session) => r.control.stop({ client: BOT, session })));
    expect(answers.map((answer) => [statusOf(answer), codeOf(answer)])).toEqual(unknowns.map(() => [404, "control.not_found"]));
    expect(JSON.stringify(answers[0])).toBe(JSON.stringify(answers[2]));
    expect(r.closes).toEqual([]);
    // The other token still stops its own.
    expect(codeOf(await r.control.stop({ client: OTHER, session: theirs }))).toBe("ok");
  });

  test("a session whose pane now holds another session is 404, and the record goes", async () => {
    const r = rig();
    const session = sessionOf(await r.control.start({ client: BOT, fields: { command: "claude" } }));
    // A look saw the pane with the start's instance; now it holds another.
    r.control.sweep();
    r.panes.set("w1:p1", "newx");
    expect(codeOf(await r.control.stop({ client: BOT, session }))).toBe("control.not_found");
    expect(r.closes).toEqual([]);
    expect(r.control.ownedBy(BOT.id)).toBe(0);
  });

  test("after a bridge restart a stop is 404: the record is in memory only", async () => {
    const before = rig();
    const session = sessionOf(await before.control.start({ client: BOT, fields: { command: "claude" } }));
    // The same machine and the same pane, a new process: a new ClientControl over the same panes.
    const after = rig();
    for (const [paneId, instance] of before.panes) after.panes.set(paneId, instance);
    expect(codeOf(await after.control.stop({ client: BOT, session }))).toBe("control.not_found");
    expect(after.closes).toEqual([]);
  });

  test("revoke drops the records: a token that stopped working owns nothing", async () => {
    const r = rig();
    const mine = sessionOf(await r.control.start({ client: BOT, fields: { command: "claude" } }));
    sessionOf(await r.control.start({ client: OTHER, fields: { command: "claude" } }));
    expect([r.control.ownedBy(BOT.id), r.control.ownedBy(OTHER.id)]).toEqual([1, 1]);
    r.live.delete(BOT.id);
    r.control.sweep();
    expect([r.control.ownedBy(BOT.id), r.control.ownedBy(OTHER.id)]).toEqual([0, 1]);
    // Should the same id work again (it cannot: a revoked id is gone), it would still own nothing.
    r.live.add(BOT.id);
    expect(codeOf(await r.control.stop({ client: BOT, session: mine }))).toBe("control.not_found");
    expect(r.closes).toEqual([]);
    // Any operation sweeps first.
    r.live.delete(OTHER.id);
    await r.control.launchers();
    expect(r.control.ownedBy(OTHER.id)).toBe(0);
  });

  test("a close that failed keeps the record, so the token may try again", async () => {
    let fail = true;
    const r = rig({ close: async () => (fail ? { ok: false, error: "pane busy" } : { ok: true }) });
    const session = sessionOf(await r.control.start({ client: BOT, fields: { command: "claude" } }));
    const first = await r.control.stop({ client: BOT, session });
    expect({ status: statusOf(first), code: codeOf(first) }).toEqual({ status: 502, code: "control.stop_failed" });
    fail = false;
    expect(codeOf(await r.control.stop({ client: BOT, session }))).toBe("ok");
  });
});

describe("the audit line", () => {
  test("names the token and holds no body text", async () => {
    const lines: string[] = [];
    const audit = new AuditLog((line) => {
      lines.push(line);
    });
    const r = rig({
      audit: (entry) => {
        const line: Parameters<AuditLog["record"]>[0] = { action: entry.action, device: entry.actor, detail: entry.detail };
        if (entry.paneId !== undefined) line.paneId = entry.paneId;
        if (entry.muxSession !== undefined) line.session = entry.muxSession;
        audit.record(line);
      },
    });
    const folder = "/srv/secret-project-folder";
    await runAsClient({ name: BOT.name, id: BOT.id }, async () => {
      const session = sessionOf(await r.control.start({ client: BOT, fields: { command: "htop" } }));
      await r.control.stop({ client: BOT, session });
      r.next = { ok: false, status: 400, code: "launch.folder_missing", error: `no folder ${folder}` };
      await r.control.start({ client: BOT, fields: { command: "claude", cwd: folder } });
    });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(lines).toHaveLength(3);
    for (const line of lines) {
      expect(line).toContain('"device":"token:build-bot"');
      expect(line).toContain('"via":"token"');
      expect(line).toContain('"name":"build-bot"');
      expect(line).not.toContain("htop");
      expect(line).not.toContain("secret-project-folder");
    }
    expect(lines.map((line) => JSON.parse(line).action)).toEqual(["client.session.start", "client.session.stop", "client.session.start"]);
  });
});
