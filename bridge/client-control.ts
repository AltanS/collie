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
// before anything runs (`launch()` also reads `run`, `shell`, `harness`, `signIn`, `account`, `paneId`, `place`, `row` and
// a starter body; none of them may come from a token). `command` must equal EXACTLY one row of the operator's
// `launchers.toml` that the operator marked `token = true`; an unmarked row answers as no row at all, so a token
// learns nothing of it, and the list shows marked rows only. The bridge, never the token, supplies the line that
// is typed. A marked row with a pinned folder starts only there: a `cwd` that differs is refused. A marked row with
// no pinned folder takes the phone's folder rule, inside `launch()`: no `..`, no control character, a directory on
// this machine's disk; and no `-` at the start. The body handed to `launch()` is built here, {@link launchBodyOf},
// and holds the command, the folder and a request id, nothing more.
//
// THE REQUEST ID. Derived from the token id and a fresh random value ({@link controlRequestId}), never the
// caller's: the launch's receipt store answers a known id with the pane its first request made, and a token
// must never be able to name another caller's id. A start the store answers as `replayed` records no ownership
// and hands out no pane: its pane id may by now be another session's.
//
// OWNERSHIP, IN MEMORY. A start that made a pane records the token id, the full session id and the pane it made:
// multiplexer session, pane id and the pane's instance token. A stop names a session id; one this token did not
// start is `404`, the same answer as an unknown id. The stop resolves STRICTLY, with no grace: the pane must be in
// the live pane list now and hold the exact instance the start recorded, and the record must not have seen its pane
// gone; anything else is `404`, and the record goes. The 30 second grace of bridge/api/ids.ts does not hold here:
// each sweep, and each of the bridge's looks at its panes ({@link ClientControl.observe}), drops a record as soon
// as its pane is not in the live list, so a pane id the multiplexer reuses after that can never be hit. The pane
// is closed through the bridge's close path; no key is pressed, no signal sent. The record also goes when the
// token stops working (revoked, expired, or `collie token off`), and on a bridge restart (stop then answers 404,
// the safe side). A token that stopped working while its start ran owns nothing: the start answers a failure.
//
// THE CAPS. At most 6 starts per token per 10 minutes, in memory; above it `429` with `retry_after_seconds`.
// A start refused before anything ran (a bad body, no such row, the host, the folder rule) costs nothing; a start
// still running counts, so a burst cannot pass the cap. Besides, at most 5 live token-started sessions per token
// and 10 across all tokens, counted from the ownership records after a sweep, and the starts still running; above
// either `429`. A stop frees a live slot; it never refills the start budget.
//
// NO BODY TEXT IN THE AUDIT. The audit lines name the token (`token:<name>`, and the request's client context)
// and carry ids, a state and a code; the start line adds the row's label and whether its pinned folder was used.
// Never the command line, the folder or the body. A refused start and a refused stop write a line too.
//
// LOCAL ONLY IN THIS BUILD. A `?host=` is refused (`400 control.no_host`). The crew form needs a member route for
// the stop and a new client path version (bridge/crew/forward.ts); {@link StartRequest.host} keeps the place.

import { createHash, randomUUID } from "node:crypto";

import type { SessionView } from "./api/ids.ts";
import { decodeSessionId } from "./events/session-id.ts";
import type { JsonObject } from "./json.ts";
import type { Launcher } from "./types.ts";
import { RateLimiter } from "./walky/rate.ts";
import { asJsonString } from "../web/src/lib/json.ts";

/** At most 6 starts per token per 10 minutes. */
export const CONTROL_START_LIMIT = 6;
/** The window of the cap. */
export const CONTROL_WINDOW_MS = 10 * 60 * 1000;
/** At most 5 live sessions one token started, at once. */
export const CONTROL_LIVE_PER_TOKEN = 5;
/** At most 10 live token-started sessions at once, across all tokens of this bridge. */
export const CONTROL_LIVE_TOTAL = 10;
/** A record whose pane was never in the live list is dropped after this long: the pane closed before a look saw it. */
export const CONTROL_UNSEEN_MS = 30_000;
/** The longest folder a start may name, in characters. */
export const CONTROL_CWD_MAX = 4096;
/** The fields a start's body may hold. Every other is refused. */
export const START_FIELDS: readonly string[] = ["command", "cwd"];

/** Every refusal of the three operations: status, code and sentence. */
export const CONTROL_REFUSALS = {
  "control.bad_body": { status: 400, error: "the request cannot be read: send JSON with `command`, one row's command from GET /api/client/launchers, and an optional `cwd`, and no other field" },
  "control.bad_folder": { status: 400, error: "a folder may not start with -: name it as an absolute path, or under home with ~/" },
  "control.fixed_folder": { status: 400, error: "this row has a fixed folder; leave cwd out" },
  "control.no_host": { status: 400, error: "control works on this machine only in this build; use that machine's own bridge" },
  "control.bad_query": { status: 400, error: "this route takes no query" },
  "control.not_a_row": { status: 403, error: "no launcher row has this command; call list_launchers (GET /api/client/launchers) for the exact strings" },
  "control.rate_limit": { status: 429, error: "too many starts from this token: at most 6 starts per token in 10 minutes; wait retry_after_seconds, then start again; stopping a session does not refill the start budget" },
  "control.live_limit": { status: 429, error: "this token has 5 sessions open that it started: at most 5 per token at once; stop one with POST /api/client/session/<id>/stop (stop_session) to free a slot; stopping does not refill the start budget of 6 starts in 10 minutes" },
  "control.live_limit_total": { status: 429, error: "control tokens have 10 sessions open that they started: at most 10 at once across all tokens on this machine; stop one to free a slot; stopping does not refill the start budget of 6 starts in 10 minutes" },
  "control.token_gone": { status: 403, error: "this token stopped working while the session started, so it does not own it; the session is open: close it from the phone" },
  "control.replayed": { status: 409, error: "this start's request id was used before, so nothing was started; start again" },
  "control.not_found": { status: 404, error: "no session with this id that this token started; a bridge restart forgets earlier starts, close those from the phone" },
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

/** One audit line: ids, a state and a code, the row's label; never a command line, a folder or body text. */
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
  /** Every pane of this machine, any kind: the live pane list the sweep and the stop read. Mints nothing. */
  readonly sessions: SessionView;
  /** Close one pane through the bridge's close path, as `actor`. */
  readonly close: (muxSession: string, paneId: string, actor: string) => Promise<CloseOutcome>;
  /** Whether the token with this id still works at level `control`. */
  readonly live: (tokenId: string) => boolean;
  /**
   * Hand {@link ClientControl.observe} each look the bridge takes at the panes of one multiplexer session, so a
   * record goes as soon as its pane is seen gone, between two operations too. Called once per multiplexer session,
   * on the first start that made a pane there. Absent: only the sweep of each operation looks.
   */
  readonly watch?: (muxSession: string, seen: (paneIds: readonly string[]) => void) => void;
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

/** A start's body, checked: the command named, the row it names, and the folder when one is; or the refusal. */
type CheckedStart =
  | { readonly ok: true; readonly command: string; readonly cwd: string | undefined; readonly row: Launcher }
  | { readonly ok: false; readonly code: ControlRefusal };

/**
 * THE ONE CHECK of what a start names: the body's fields, the folder and the row. Every rule about which rows
 * and folders a token may use lives here, and only here; a later rule (a per-row flag, a folder list) is added
 * here too. The folder's own rule (no `..`, no control character, a directory) runs after it, inside `launch()`.
 */
function checkStart(fields: JsonObject, rows: readonly Launcher[]): CheckedStart {
  if (!Object.keys(fields).every((key) => START_FIELDS.includes(key))) return { ok: false, code: "control.bad_body" };
  const command = asJsonString(fields.command);
  if (command === undefined || command === "") return { ok: false, code: "control.bad_body" };
  let cwd: string | undefined;
  if (fields.cwd !== undefined) {
    cwd = asJsonString(fields.cwd);
    if (cwd === undefined || [...cwd].length > CONTROL_CWD_MAX) return { ok: false, code: "control.bad_body" };
    // A multiplexer takes the folder as its own argument (`-c`, `--cwd`); one that starts with `-` could read as a flag.
    if (cwd.startsWith("-")) return { ok: false, code: "control.bad_folder" };
  }
  // An unmarked row answers exactly as no row: the same code and the same body.
  const row = rows.find((one) => one.command === command && tokenMay(one));
  if (row === undefined) return { ok: false, code: "control.not_a_row" };
  // A row with a fixed folder starts only there.
  if (row.cwd !== undefined && cwd !== undefined && cwd !== row.cwd) return { ok: false, code: "control.fixed_folder" };
  return { ok: true, command, cwd, row };
}

/** Whether a token may list and start this row: the operator marked it `token = true` in launchers.toml. */
export function tokenMay(row: Launcher): boolean {
  return row.token === true;
}

/** The pane one start made, as its record keeps it. */
interface OwnedPane {
  readonly muxSession: string;
  readonly paneId: string;
  /** The pane's instance token when the start made it: the stop needs exactly this one. */
  readonly instance: string;
  /** When the start recorded it. */
  readonly at: number;
  /** Whether a look has had the pane in the live list yet. Until then its absence is no proof it went. */
  seen: boolean;
}

/** The operations `launchers.list`, `session.start` and `session.stop`. One per bridge. */
export class ClientControl {
  private readonly now: () => number;
  private readonly nonce: () => string;
  private readonly starts = new RateLimiter(CONTROL_START_LIMIT, CONTROL_WINDOW_MS);
  /** The starts each token has running now: counted against the caps until they end. */
  private readonly running = new Map<string, number>();
  /** Token id to the sessions it started, by session id. */
  private readonly owned = new Map<string, Map<string, OwnedPane>>();
  /** The multiplexer sessions whose looks reach {@link observe}. */
  private readonly watched = new Set<string>();

  constructor(private readonly deps: ClientControlDeps) {
    this.now = deps.now ?? Date.now;
    this.nonce = deps.nonce ?? randomUUID;
  }

  /** `launchers.list`: label, command and pinned folder of each row marked `token = true`, nothing else. */
  async launchers(): Promise<ControlAnswer> {
    this.sweep();
    const rows = (await this.deps.rows()).filter(tokenMay);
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
    const actor = actorOf(req.client);
    if (req.host !== undefined && req.host !== null) return this.refuseStart(actor, "control.no_host");
    const checked = checkStart(req.fields, await this.deps.rows());
    if (!checked.ok) return this.refuseStart(actor, checked.code);
    const tokenId = req.client.id;
    const running = this.running.get(tokenId) ?? 0;
    // The live caps count what is open now and what is still starting, so a burst cannot pass them either.
    if (this.ownedBy(tokenId) + running >= CONTROL_LIVE_PER_TOKEN) return this.refuseStart(actor, "control.live_limit");
    if (this.liveTotal() >= CONTROL_LIVE_TOTAL) return this.refuseStart(actor, "control.live_limit_total");
    if (!this.starts.room(tokenId, this.now(), running + 1)) {
      return this.refuseStart(actor, "control.rate_limit", Math.max(1, Math.ceil(this.starts.retryAfterMs(tokenId, this.now()) / 1000)));
    }
    const requestId = controlRequestId(tokenId, this.nonce());
    // The row's label and whether its pinned folder was used (a pinned folder wins over the one named); never the command.
    const row = { label: checked.row.label, pinnedFolder: checked.row.cwd !== undefined };
    this.running.set(tokenId, running + 1);
    let made: LaunchOutcome;
    try {
      made = await this.deps.launch(launchBodyOf(checked.command, checked.cwd, requestId), actor);
    } finally {
      const left = (this.running.get(tokenId) ?? 1) - 1;
      if (left <= 0) this.running.delete(tokenId);
      else this.running.set(tokenId, left);
    }
    // A refusal of the launch's own (4xx: the folder rule, a row gone) ran nothing and costs nothing; anything else
    // may have made a pane, and counts.
    if (made.ok || made.status >= 500) this.starts.take(tokenId, this.now());
    if (!made.ok) {
      const state = made.status < 500 ? "refused" : "failed";
      this.deps.audit?.({ action: "client.session.start", actor, detail: { requestId, ...row, state, code: made.code } });
      const failed: ControlAnswer = { ok: false, status: made.status, code: made.code, error: made.error };
      return made.detail === undefined ? failed : { ...failed, detail: made.detail };
    }
    // A known id answered with an earlier pane: nothing ran, nothing is owned, and no pane id goes out.
    if (made.replayed) {
      this.deps.audit?.({ action: "client.session.start", actor, detail: { requestId, ...row, state: "replayed", code: "control.replayed" } });
      return controlRefusal("control.replayed");
    }
    // The token stopped working while the launch ran (revoked, expired, every token off): it owns nothing. The pane
    // stays, for the person to close; the line says so.
    if (!this.deps.live(tokenId)) {
      this.deps.audit?.({ action: "client.session.start", actor, muxSession: made.muxSession, paneId: made.paneId, detail: { requestId, ...row, state: "refused", code: "control.token_gone" } });
      return controlRefusal("control.token_gone");
    }
    const session = this.deps.sessionIdOf(made.muxSession, made.paneId);
    const instance = decodeSessionId(session)?.instance;
    if (instance === undefined) {
      this.deps.audit?.({ action: "client.session.start", actor, muxSession: made.muxSession, paneId: made.paneId, detail: { requestId, ...row, state: "failed", code: "control.start_failed" } });
      return controlRefusal("control.start_failed");
    }
    this.own(tokenId, session, { muxSession: made.muxSession, paneId: made.paneId, instance, at: this.now(), seen: false });
    this.deps.audit?.({ action: "client.session.start", actor, muxSession: made.muxSession, paneId: made.paneId, detail: { requestId, session, ...row, state: "started" } });
    return { ok: true, body: { ok: true, session, paneId: made.paneId, actor } };
  }

  /** `session.stop`: close the pane of one session this token started. Any other id is 404. */
  async stop(input: { readonly client: ControllingClient; readonly session: string; readonly host?: string | null }): Promise<ControlAnswer> {
    this.sweep();
    const actor = actorOf(input.client);
    if (input.host !== undefined && input.host !== null) return this.refuseStop(actor, input.session, "control.no_host");
    const pane = this.owned.get(input.client.id)?.get(input.session);
    if (pane === undefined) return this.refuseStop(actor, input.session, "control.not_found");
    // Strict, with no grace: the pane is in the live list now and holds exactly the instance the start recorded.
    if (!this.holds(pane)) {
      // A pane no look has seen yet may just not be in the list yet: its record stays, and the sweep settles it.
      if (pane.seen || this.now() - pane.at > CONTROL_UNSEEN_MS) this.disown(input.client.id, input.session);
      return this.refuseStop(actor, input.session, "control.not_found");
    }
    const closed = await this.deps.close(pane.muxSession, pane.paneId, actor);
    if (!closed.ok) {
      this.deps.audit?.({ action: "client.session.stop", actor, muxSession: pane.muxSession, paneId: pane.paneId, detail: { session: input.session, state: "failed", code: "control.stop_failed" } });
      return controlRefusal("control.stop_failed");
    }
    this.disown(input.client.id, input.session);
    this.deps.audit?.({ action: "client.session.stop", actor, muxSession: pane.muxSession, paneId: pane.paneId, detail: { session: input.session, state: "stopped" } });
    return { ok: true, body: { ok: true, session: input.session, stopped: true, actor } };
  }

  /**
   * Drop the records of every token that stopped working (revoked, expired, or every token off), and every record
   * whose pane is gone from the live pane list, or holds another instance now.
   */
  sweep(): void {
    const live = new Set(this.deps.sessions.panes().map((pane) => paneKey(pane.muxSession, pane.paneId)));
    // Deleting the entry being visited is safe in a Map's iteration.
    for (const [tokenId, mine] of this.owned) {
      if (!this.deps.live(tokenId)) {
        this.owned.delete(tokenId);
        continue;
      }
      for (const [session, pane] of mine) {
        if (live.has(paneKey(pane.muxSession, pane.paneId)) && this.deps.sessions.instanceOf(pane.muxSession, pane.paneId) === pane.instance) pane.seen = true;
        else if (pane.seen || this.now() - pane.at > CONTROL_UNSEEN_MS) mine.delete(session);
      }
      if (mine.size === 0) this.owned.delete(tokenId);
    }
  }

  /** One look the bridge took at the panes of `muxSession`: a record whose pane is not among them goes now. */
  observe(muxSession: string, paneIds: readonly string[]): void {
    const present = new Set(paneIds);
    for (const [tokenId, mine] of this.owned) {
      for (const [session, pane] of mine) {
        if (pane.muxSession !== muxSession) continue;
        if (present.has(pane.paneId)) pane.seen = true;
        else if (pane.seen || this.now() - pane.at > CONTROL_UNSEEN_MS) mine.delete(session);
      }
      if (mine.size === 0) this.owned.delete(tokenId);
    }
  }

  /** Drop one token's records now. */
  forget(tokenId: string): void {
    this.owned.delete(tokenId);
  }

  /** How many live sessions a token's record holds (a test reads it, and the cap). */
  ownedBy(tokenId: string): number {
    return this.owned.get(tokenId)?.size ?? 0;
  }

  /** The live token-started sessions of every token, and the starts still running. */
  private liveTotal(): number {
    let total = 0;
    for (const mine of this.owned.values()) total += mine.size;
    for (const count of this.running.values()) total += count;
    return total;
  }

  /** Whether the pane is in the live list now, holds exactly the recorded instance, and was not seen gone. */
  private holds(pane: OwnedPane): boolean {
    const there = this.deps.sessions.panes().some((one) => one.muxSession === pane.muxSession && one.paneId === pane.paneId);
    return there && this.deps.sessions.instanceOf(pane.muxSession, pane.paneId) === pane.instance;
  }

  /** A refused start: its audit line (the token and a code, nothing of the body), then the refusal. */
  private refuseStart(actor: string, code: ControlRefusal, retryAfterSeconds?: number): ControlAnswer {
    this.deps.audit?.({ action: "client.session.start", actor, detail: { state: "refused", code } });
    return controlRefusal(code, retryAfterSeconds);
  }

  /** A refused stop: its audit line (the session id when it is one, and a code), then the refusal. */
  private refuseStop(actor: string, session: string, code: ControlRefusal): ControlAnswer {
    // Only a well-formed session id goes into the line; any other text the caller sent stays out.
    const detail: JsonObject = decodeSessionId(session) === null ? { state: "refused", code } : { session, state: "refused", code };
    this.deps.audit?.({ action: "client.session.stop", actor, detail });
    return controlRefusal(code);
  }

  private own(tokenId: string, session: string, pane: OwnedPane): void {
    const mine = this.owned.get(tokenId) ?? new Map<string, OwnedPane>();
    mine.set(session, pane);
    this.owned.set(tokenId, mine);
    if (this.watched.has(pane.muxSession) || this.deps.watch === undefined) return;
    this.watched.add(pane.muxSession);
    this.deps.watch(pane.muxSession, (paneIds) => this.observe(pane.muxSession, paneIds));
  }

  private disown(tokenId: string, session: string): void {
    const mine = this.owned.get(tokenId);
    if (mine === undefined) return;
    mine.delete(session);
    if (mine.size === 0) this.owned.delete(tokenId);
  }
}

function paneKey(muxSession: string, paneId: string): string {
  return `${muxSession}\u0000${paneId}`;
}
