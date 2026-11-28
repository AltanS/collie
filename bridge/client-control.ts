// A PROGRAM STARTS A SESSION, AND STOPS ONE IT STARTED (M109 spec 05, build 1). Experimental.
//
// It sits beside bridge/server.ts, not under bridge/api/: a start types a row's line into a fresh shell, and
// nothing under bridge/api/ may reach code that types into a session (bridge/api/ask-reach.test.ts). The MCP
// tools reach it only through a door the bridge hands them (bridge/api/mcp-tools.ts, `McpWorld.control`).
//
// The one module behind `launchers.list`, `session.start` and `session.stop`: the HTTP routes
// (`GET /api/client/launchers`, `POST /api/client/session`, `POST /api/client/session/<id>/stop`) and the MCP
// tools `list_launchers`, `start_session` and `stop_session` all call it. Only a client token at level `control`
// gets here: the rights table and both gates decide that before (bridge/api/http-routes.ts, `apiFrontGate`,
// `guard`). No token holds `control` until a person mints one in a shell, and `collie token off` refuses every
// token: that is the whole switch.
//
// WHAT A TOKEN MAY NAME. A start's body is `{ command, cwd? }` and nothing else: every other field is refused
// before anything runs (`launch()` also reads `run`, `shell`, `harness`, `signIn`, `account`, `paneId`, `row` and
// a starter body; none of them may come from a token). `command` must equal one row of the operator's
// `launchers.toml` EXACTLY; the bridge, never the token, supplies the line that is typed. The folder rule is the
// phone's, and it runs inside `launch()`: no `..`, no control character, a directory on this machine's disk; a
// row's pinned folder wins. The body handed to `launch()` is built here, {@link launchBodyOf}, and holds the
// command, the folder and a request id, nothing more.
//
// THE REQUEST ID. Derived from the token id and a fresh random value ({@link controlRequestId}), never the
// caller's: the launch's receipt store answers a known id with the pane its first request made, and a token
// must never be able to name another caller's id. A start the store answers as `replayed` records no ownership
// and hands out no pane: its pane id may by now be another session's.
//
// OWNERSHIP, IN MEMORY. A start that made a pane records the token id and the full session id
// (bridge/api/ids.ts). A stop names a session id; one this token did not start is `404`, the same answer as an
// unknown id. At the stop the id is resolved again, and the pane closed through the bridge's close path; no key
// is pressed, no signal sent. The record goes on the stop, when the token stops working (revoked, expired, or
// `collie token off`), and on a bridge restart (stop then answers 404, the safe side). The 30 second grace of
// ids.ts holds here too: a pane id the multiplexer reused inside it can be hit by an old id.
//
// THE CAP. At most 6 starts per token per 10 minutes, in memory; above it `429` with `retry_after_seconds`.
// A start refused before anything ran (a bad body, no such row, the host, the folder rule) costs nothing; a start
// still running counts, so a burst cannot pass the cap.
//
// NO BODY TEXT IN THE AUDIT. The audit lines name the token (`token:<name>`, and the request's client context)
// and carry ids and a state; never the command line or the folder.
//
// LOCAL ONLY IN THIS BUILD. A `?host=` is refused (`400 control.no_host`). The crew form needs a member route for
// the stop and a new client path version (bridge/crew/forward.ts); {@link StartRequest.host} keeps the place.

import { createHash, randomUUID } from "node:crypto";

import { resolveSession, type SessionView } from "./api/ids.ts";
import type { JsonObject } from "./json.ts";
import type { Launcher } from "./types.ts";
import { RateLimiter } from "./walky/rate.ts";
import { asJsonString } from "../web/src/lib/json.ts";

/** At most 6 starts per token per 10 minutes. */
export const CONTROL_START_LIMIT = 6;
/** The window of the cap. */
export const CONTROL_WINDOW_MS = 10 * 60 * 1000;
/** The most sessions one token's record keeps; the oldest goes first. */
export const CONTROL_OWNED_MAX = 64;
/** The longest folder a start may name, in characters. */
export const CONTROL_CWD_MAX = 4096;
/** The fields a start's body may hold. Every other is refused. */
export const START_FIELDS: readonly string[] = ["command", "cwd"];

/** Every refusal of the three operations: status, code and sentence. */
export const CONTROL_REFUSALS = {
  "control.bad_body": { status: 400, error: "the request cannot be read: send JSON with `command`, one row's command from GET /api/client/launchers, and an optional `cwd`, and no other field" },
  "control.no_host": { status: 400, error: "a control token starts and stops sessions on this machine only in this build: leave out ?host=" },
  "control.bad_query": { status: 400, error: "this route takes no query" },
  "control.not_a_row": { status: 403, error: "that command is no row of launchers.toml on this machine: name one from GET /api/client/launchers, exactly as it is listed" },
  "control.rate_limit": { status: 429, error: "too many starts from this token: at most 6 in 10 minutes; wait, then start again" },
  "control.replayed": { status: 409, error: "this start's request id was used before, so nothing was started; start again" },
  "control.not_found": { status: 404, error: "no session this token started has that id; a token stops only its own sessions" },
  "control.start_failed": { status: 502, error: "the session could not be started" },
  "control.stop_failed": { status: 502, error: "the session could not be stopped; try again" },
} as const;

export type ControlRefusal = keyof typeof CONTROL_REFUSALS;

/** The answer of one operation: a body, or a refusal with its code. */
export type ControlAnswer =
  | { readonly ok: true; readonly body: JsonObject }
  | { readonly ok: false; readonly code: string; readonly status: number; readonly error: string; readonly retryAfterSeconds?: number; readonly detail?: JsonObject };

/** A refusal's answer. */
export function controlRefusal(code: ControlRefusal, retryAfterSeconds?: number): ControlAnswer {
  const { status, error } = CONTROL_REFUSALS[code];
  if (retryAfterSeconds === undefined) return { ok: false, code, status, error };
  return { ok: false, code, status, error, retryAfterSeconds };
}

/** The JSON body of a refusal: `{ok, error, code}`, `retry_after_seconds` on the cap, and the launch's detail. */
export function controlRefusalBody(answer: Extract<ControlAnswer, { ok: false }>): JsonObject {
  const body: JsonObject = { ok: false, error: answer.error, code: answer.code };
  if (answer.retryAfterSeconds !== undefined) body.retry_after_seconds = answer.retryAfterSeconds;
  if (answer.detail !== undefined) body.detail = answer.detail;
  return body;
}

/** The answer of `GET /api/client/launchers` (the shape, for the reference page). */
export interface ControlLaunchersAnswer {
  readonly ok: true;
  readonly launchers: readonly { readonly label: string; readonly command: string; readonly cwd?: string }[];
}

/** The answer of `POST /api/client/session` (the shape, for the reference page). */
export interface ControlStartAnswer {
  readonly ok: true;
  /** The new session's id, as the read tools name it. */
  readonly session: string;
  readonly paneId: string;
  /** `token:<name>`: who started it. */
  readonly actor: string;
}

/** The answer of `POST /api/client/session/<session id>/stop` (the shape, for the reference page). */
export interface ControlStopAnswer {
  readonly ok: true;
  readonly session: string;
  readonly stopped: true;
  readonly actor: string;
}

/** The token a request came with, as the gates admitted it. */
export interface ControllingClient {
  readonly id: string;
  readonly name: string;
}

/** The actor a token is in an audit line and on an answer. `:` is in no token name. */
export function actorOf(client: ControllingClient): string {
  return `token:${client.name}`;
}

/** The launch body a token's start becomes: these three fields and no other, ever. */
export interface ControlLaunchBody {
  readonly command: string;
  readonly cwd?: string;
  readonly requestId: string;
}

/** The body handed to `launch()` (bridge/server.ts): built here, from checked values only. */
export function launchBodyOf(command: string, cwd: string | undefined, requestId: string): ControlLaunchBody {
  return cwd === undefined ? { command, requestId } : { command, cwd, requestId };
}

/**
 * A start's request id: the token's own space, so no token can name another caller's id. In the launch receipts'
 * shape, a UUID's (bridge/worktree-receipts.ts), from 128 bits of a hash of the token id and a fresh value.
 */
export function controlRequestId(tokenId: string, nonce: string): string {
  const hex = createHash("sha256").update(`control\n${tokenId}\n${nonce}`, "utf8").digest("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

/** What the bridge's launch did with one body. */
export type LaunchOutcome =
  | { readonly ok: true; readonly muxSession: string; readonly paneId: string; readonly replayed: boolean }
  | { readonly ok: false; readonly status: number; readonly code: string; readonly error: string; readonly detail?: JsonObject };

/** What the bridge's close path did with one pane. */
export type CloseOutcome = { readonly ok: true } | { readonly ok: false; readonly error: string };

/** One audit line: ids and a state, never a command line or a folder. */
export interface ControlAuditEntry {
  readonly action: "client.session.start" | "client.session.stop";
  readonly actor: string;
  readonly muxSession?: string;
  readonly paneId?: string;
  readonly detail: JsonObject;
}

export interface ClientControlDeps {
  /** The rows of the operator's `launchers.toml`, read now. Never a phone's added row or a crew copy. */
  readonly rows: () => Promise<readonly Launcher[]>;
  /** Run one launch on this machine's primary session with exactly this body, as `actor`. */
  readonly launch: (body: ControlLaunchBody, actor: string) => Promise<LaunchOutcome>;
  /** The session id of a pane the launch made, as the read tools name it (its instance token minted when new). */
  readonly sessionIdOf: (muxSession: string, paneId: string) => string;
  /** Every pane of this machine, any kind, for resolving an owned id at the stop. Mints nothing. */
  readonly sessions: SessionView;
  /** Close one pane through the bridge's close path, as `actor`. */
  readonly close: (muxSession: string, paneId: string, actor: string) => Promise<CloseOutcome>;
  /** Whether the token with this id still works at level `control`. */
  readonly live: (tokenId: string) => boolean;
  readonly audit?: (entry: ControlAuditEntry) => void;
  readonly now?: () => number;
  /** A fresh random value per start. Absent: a UUID. */
  readonly nonce?: (() => string) | undefined;
}

/** One `session.start`, as the route read it. */
export interface StartRequest {
  readonly client: ControllingClient;
  /** The JSON body, unchecked. */
  readonly fields: JsonObject;
  /** A crew member the caller named (`?host=`); always refused in build 1. */
  readonly host?: string | null;
}

/** The fields of a start, checked: the command named, and the folder when one is. */
function startFieldsOf(fields: JsonObject): { readonly command: string; readonly cwd: string | undefined } | null {
  if (!Object.keys(fields).every((key) => START_FIELDS.includes(key))) return null;
  const command = asJsonString(fields.command);
  if (command === undefined || command === "") return null;
  if (fields.cwd === undefined) return { command, cwd: undefined };
  const cwd = asJsonString(fields.cwd);
  if (cwd === undefined || [...cwd].length > CONTROL_CWD_MAX) return null;
  return { command, cwd };
}

/** The operations `launchers.list`, `session.start` and `session.stop`. One per bridge. */
export class ClientControl {
  private readonly now: () => number;
  private readonly nonce: () => string;
  private readonly starts = new RateLimiter(CONTROL_START_LIMIT, CONTROL_WINDOW_MS);
  /** The starts each token has running now: counted against the cap until they end. */
  private readonly running = new Map<string, number>();
  /** Token id to the session ids it started, oldest first. */
  private readonly owned = new Map<string, Set<string>>();

  constructor(private readonly deps: ClientControlDeps) {
    this.now = deps.now ?? Date.now;
    this.nonce = deps.nonce ?? randomUUID;
  }

  /** `launchers.list`: label, command and pinned folder of each row, nothing else. */
  async launchers(): Promise<ControlAnswer> {
    this.sweep();
    const rows = await this.deps.rows();
    return {
      ok: true,
      body: {
        ok: true,
        launchers: rows.map((row) => {
          const out: JsonObject = { label: row.label, command: row.command };
          if (row.cwd !== undefined) out.cwd = row.cwd;
          return out;
        }),
      },
    };
  }

  /** `session.start`: one row's command, in a folder, as the program the token names. */
  async start(req: StartRequest): Promise<ControlAnswer> {
    this.sweep();
    if (req.host !== undefined && req.host !== null) return controlRefusal("control.no_host");
    const asked = startFieldsOf(req.fields);
    if (asked === null) return controlRefusal("control.bad_body");
    const rows = await this.deps.rows();
    if (!rows.some((row) => row.command === asked.command)) return controlRefusal("control.not_a_row");
    const tokenId = req.client.id;
    const running = this.running.get(tokenId) ?? 0;
    if (!this.starts.room(tokenId, this.now(), running + 1)) return controlRefusal("control.rate_limit", Math.max(1, Math.ceil(this.starts.retryAfterMs(tokenId, this.now()) / 1000)));
    const actor = actorOf(req.client);
    const requestId = controlRequestId(tokenId, this.nonce());
    this.running.set(tokenId, running + 1);
    let made: LaunchOutcome;
    try {
      made = await this.deps.launch(launchBodyOf(asked.command, asked.cwd, requestId), actor);
    } finally {
      const left = (this.running.get(tokenId) ?? 1) - 1;
      if (left <= 0) this.running.delete(tokenId);
      else this.running.set(tokenId, left);
    }
    // A refusal of the launch's own (4xx: the folder rule, a row gone) ran nothing and costs nothing; anything else
    // may have made a pane, and counts.
    if (made.ok || made.status >= 500) this.starts.take(tokenId, this.now());
    if (!made.ok) {
      this.deps.audit?.({ action: "client.session.start", actor, detail: { requestId, state: made.code } });
      const failed: ControlAnswer = { ok: false, status: made.status, code: made.code, error: made.error };
      return made.detail === undefined ? failed : { ...failed, detail: made.detail };
    }
    // A known id answered with an earlier pane: nothing ran, nothing is owned, and no pane id goes out.
    if (made.replayed) {
      this.deps.audit?.({ action: "client.session.start", actor, detail: { requestId, state: "replayed" } });
      return controlRefusal("control.replayed");
    }
    const session = this.deps.sessionIdOf(made.muxSession, made.paneId);
    this.own(req.client.id, session);
    this.deps.audit?.({ action: "client.session.start", actor, muxSession: made.muxSession, paneId: made.paneId, detail: { requestId, session, state: "started" } });
    return { ok: true, body: { ok: true, session, paneId: made.paneId, actor } };
  }

  /** `session.stop`: close the pane of one session this token started. Any other id is 404. */
  async stop(input: { readonly client: ControllingClient; readonly session: string; readonly host?: string | null }): Promise<ControlAnswer> {
    this.sweep();
    if (input.host !== undefined && input.host !== null) return controlRefusal("control.no_host");
    const mine = this.owned.get(input.client.id);
    if (mine === undefined || !mine.has(input.session)) return controlRefusal("control.not_found");
    const actor = actorOf(input.client);
    const resolved = resolveSession(input.session, this.deps.sessions);
    if (!resolved.ok) {
      // Gone, or its pane holds another session now: the record goes, and the answer is an unknown id's.
      this.disown(input.client.id, input.session);
      this.deps.audit?.({ action: "client.session.stop", actor, detail: { session: input.session, state: resolved.code } });
      return controlRefusal("control.not_found");
    }
    const closed = await this.deps.close(resolved.muxSession, resolved.paneId, actor);
    if (!closed.ok) {
      this.deps.audit?.({ action: "client.session.stop", actor, muxSession: resolved.muxSession, paneId: resolved.paneId, detail: { session: input.session, state: "failed" } });
      return controlRefusal("control.stop_failed");
    }
    this.disown(input.client.id, input.session);
    this.deps.audit?.({ action: "client.session.stop", actor, muxSession: resolved.muxSession, paneId: resolved.paneId, detail: { session: input.session, state: "stopped" } });
    return { ok: true, body: { ok: true, session: input.session, stopped: true, actor } };
  }

  /** Drop the records of every token that stopped working (revoked, expired, or every token off). */
  sweep(): void {
    // Deleting the entry being visited is safe in a Map's iteration.
    for (const tokenId of this.owned.keys()) {
      if (!this.deps.live(tokenId)) this.owned.delete(tokenId);
    }
  }

  /** Drop one token's records now. */
  forget(tokenId: string): void {
    this.owned.delete(tokenId);
  }

  /** How many sessions a token's record holds (a test reads it). */
  ownedBy(tokenId: string): number {
    return this.owned.get(tokenId)?.size ?? 0;
  }

  private own(tokenId: string, session: string): void {
    const mine = this.owned.get(tokenId) ?? new Set<string>();
    mine.delete(session);
    mine.add(session);
    while (mine.size > CONTROL_OWNED_MAX) {
      const oldest = mine.values().next().value;
      if (oldest === undefined) break;
      mine.delete(oldest);
    }
    this.owned.set(tokenId, mine);
  }

  private disown(tokenId: string, session: string): void {
    const mine = this.owned.get(tokenId);
    if (mine === undefined) return;
    mine.delete(session);
    if (mine.size === 0) this.owned.delete(tokenId);
  }
}

