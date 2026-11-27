// A PROGRAM'S ASK ON THE PERSON'S PHONE (M109 spec 04, build 2).
//
// It sits in bridge/hill/, not bridge/api/: nothing under bridge/api/ may reach code that types into a session
// (bridge/api/ask-reach.test.ts), and the Hill's service holds the answer paths. The MCP tool `ask_operator`
// reaches it only through a function the bridge hands it (bridge/server.ts `mcpClientDoor`).
//
// The one module behind `ask.post`, `ask.status` and `ask.withdraw`: the HTTP routes (`POST /api/client/ask`,
// `GET` and `DELETE /api/client/ask/<id>`), `collie api ask post|status|withdraw` (a client of those routes) and
// the MCP tool all call it. Only a client token at level `send` gets here: the rights table and both gates decide
// that before. No operation here answers anything; every answer route stays a paired device's.
//
// WHO ASKS. The authenticated token: its id and its stored name, never a field of the body. A program reads,
// waits on and withdraws only its own asks; another token's ask id answers "not found", as an unknown id does.
//
// WHAT IT CARRIES. A question (at most 90 characters, ending with "?"), up to 240 characters of plain details, 2
// to 5 options (a label, and an optional line of what it does), and an expiry of 1 to 168 hours (24 by default).
// Nothing else: a body that names a file, a link, an image, a view or Markdown is refused whole.
//
// WHERE THE ANSWER GOES. Nowhere but back to this program, as data: the Hill closes the ask with delivery `none`
// and hands it to the token's mailbox (bridge/walky/client-box.ts, an `answer` item); `ask.status` reads it.
//
// ONCE PER REQUEST ID. A post names a `requestId` (`[A-Za-z0-9_-]{8,64}`). The Hill's request id is DERIVED from
// the token id and it, so the same request again, also after a restart, is the same ask. The same id with other
// content is `409 ask.id_reused`.
//
// THE CAPS. 5 open asks per token (the Hill's own cap of a sender) and 10 new posts per token per hour, in memory;
// a replay and a refused post cost nothing.
//
// NO TEXT ANYWHERE ELSE. This module writes no console line. Its audit lines carry ids and lengths; never the
// question, an option or the person's answer.

import { createHash } from "node:crypto";

import { asJsonNumber, asJsonObject, asJsonString } from "../../web/src/lib/json.ts";
import { REQUEST_ID } from "../../web/src/lib/surface/send.ts";
import { HILL_ASK_ID_RE, type HillDecision, type HillState } from "../../web/src/lib/hill/wire.ts";
import type { JsonObject, JsonValue } from "../json.ts";
import { WAIT_MAX_SECONDS } from "../api/limits.ts";
import { askChoiceOf } from "../walky/client-send.ts";
import { CLIENT_OFF } from "../walky/deliver.ts";
import { RateLimiter } from "../walky/rate.ts";
import type { ClientAskAnswer } from "../walky/client-box.ts";
import type { HillClientAskInput, HillClientAskLook, HillClientSender, HillOneAnswer, HillPostAnswer } from "./service.ts";

/** 10 new posts per token per hour. */
export const CLIENT_ASK_LIMIT = 10;
export const CLIENT_ASK_WINDOW_MS = 60 * 60 * 1000;
/** How often a waiting status call reads the ask and the token. */
export const CLIENT_ASK_POLL_MS = 500;
/** The most bytes of a post's body. */
export const CLIENT_ASK_BODY_MAX = 16 * 1024;

/** Every refusal of the three operations: status, code and sentence. */
export const ASK_REFUSALS = {
  "ask.bad_body": { status: 400, error: "the request cannot be read: send JSON with `question` (ending with ?), 2 to 5 `options` of `{label, does?}`, optional `details` and `expiresHours`, and a `requestId` of 8 to 64 of A-Z, a-z, 0-9, _ and -" },
  "ask.not_plain": { status: 400, error: "a program's ask carries no file, link, image, view or Markdown body: put the question, up to 240 characters of plain details and the options" },
  "ask.asks_off": { status: 503, error: "Asks is off on this Collie, so the question cannot reach your person; they can switch it on in Settings, Tricks, on the phone" },
  "ask.not_on_lead": { status: 409, error: "this machine does not hold the crew's Asks; post the ask to the crew's lead" },
  "ask.no_host": { status: 400, error: "an ask goes to this machine's Asks: ?host= is not taken" },
  "ask.too_many_open": { status: 429, error: "this token has 5 open asks; take one back or wait for an answer" },
  "ask.rate_limit": { status: 429, error: "too many asks from this token: at most 10 in an hour; wait, then ask again" },
  "ask.id_reused": { status: 409, error: "this request id was used with another ask; a new ask takes a new id" },
  "ask.unknown": { status: 404, error: "no ask of this token has that id" },
  "ask.closed": { status: 409, error: "that ask is closed; there is nothing to take back" },
  "ask.bad_query": { status: 400, error: `the query cannot be read: wait is 0 to ${String(WAIT_MAX_SECONDS)} seconds` },
  "ask.too_many_waits": { status: 429, error: "too many waits are open for this token (at most 4); let one end first" },
  "ask.unavailable": { status: 503, error: "the ask could not be saved on this machine; nothing was posted" },
} as const;

export type AskRefusal = keyof typeof ASK_REFUSALS;

/** The answer of one operation: a body, or a refusal with its code. */
export type AskAnswer =
  | { readonly ok: true; readonly body: JsonObject }
  | { readonly ok: false; readonly code: AskRefusal; readonly status: number; readonly error: string; readonly retryAfterSeconds?: number; readonly reason?: string };

/** A refusal's answer. */
export function askRefusal(code: AskRefusal, extra: { readonly retryAfterSeconds?: number; readonly reason?: string } = {}): AskAnswer {
  const { status, error } = ASK_REFUSALS[code];
  return { ok: false, code, status, error, ...extra };
}

/** The token a request came with, as the gates admitted it. */
export interface AskingClient {
  readonly id: string;
  readonly name: string;
}

/** What the operations need of the bridge. */
export interface ClientAsksDeps {
  readonly hill: {
    postClient(client: HillClientSender, input: HillClientAskInput): HillPostAnswer;
    clientPosted(client: HillClientSender, requestId: string): boolean;
    clientLook(client: HillClientSender, id: string): HillClientAskLook;
    clientWithdraw(client: HillClientSender, id: string): HillOneAnswer;
  };
  /** The token's mailbox: the answer to one of its asks, and whether the token still works. */
  readonly boxes: {
    answerOf(tokenId: string, askId: string): ClientAskAnswer | null;
    isLive(tokenId: string): boolean;
  };
  readonly now?: () => number;
  readonly audit?: (action: string, detail: JsonObject) => void;
  /** The pause of a waiting status call. A test hands its own. */
  readonly sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
}

/** The keys a post's body may hold. */
const POST_KEYS = new Set(["question", "details", "options", "expiresHours", "requestId"]);
/** The keys that name what a program's ask never carries: refused with their own sentence. */
const NOT_PLAIN_KEYS = new Set(["body", "file", "files", "link", "links", "image", "images", "media", "view", "url", "href", "markdown", "about", "replyTo", "session"]);
const OPTION_KEYS = new Set(["label", "does"]);

/** The Hill's request id of a program's request id: a UUID derived from the token and it, the same after a restart. */
export function hillRequestIdOf(tokenId: string, requestId: string): string {
  const hex = createHash("sha256").update(`collie client ask\u0000${tokenId}\u0000${requestId}`, "utf8").digest("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/** A post's body read strictly: the Hill's input, or the refusal. Lengths and rules are the Hill's (service.ts). */
export function readAskPost(fields: JsonObject, tokenId: string): { readonly ok: true; readonly input: HillClientAskInput; readonly requestId: string } | { readonly ok: false; readonly code: "ask.bad_body" | "ask.not_plain" } {
  const keys = Object.keys(fields);
  if (keys.some((key) => NOT_PLAIN_KEYS.has(key))) return { ok: false, code: "ask.not_plain" };
  if (keys.some((key) => !POST_KEYS.has(key))) return { ok: false, code: "ask.bad_body" };
  const question = asJsonString(fields.question);
  const requestId = asJsonString(fields.requestId);
  const details = fields.details === undefined || fields.details === null ? undefined : asJsonString(fields.details);
  if (question === undefined || requestId === undefined || !REQUEST_ID.test(requestId) || (fields.details !== undefined && fields.details !== null && details === undefined)) return { ok: false, code: "ask.bad_body" };
  const hours = fields.expiresHours === undefined || fields.expiresHours === null ? undefined : asJsonNumber(fields.expiresHours);
  if (fields.expiresHours !== undefined && fields.expiresHours !== null && (hours === undefined || !Number.isSafeInteger(hours))) return { ok: false, code: "ask.bad_body" };
  if (!Array.isArray(fields.options)) return { ok: false, code: "ask.bad_body" };
  const options: Array<{ label: string; does?: string }> = [];
  for (const raw of fields.options) {
    const option = readOption(raw);
    if (option === "not plain") return { ok: false, code: "ask.not_plain" };
    if (option === null) return { ok: false, code: "ask.bad_body" };
    options.push(option);
  }
  const base: HillClientAskInput = { requestId: hillRequestIdOf(tokenId, requestId), question, options };
  const withDetails = details === undefined ? base : { ...base, details };
  return { ok: true, input: hours === undefined ? withDetails : { ...withDetails, expiresHours: hours }, requestId };
}

function readOption(raw: JsonValue): { label: string; does?: string } | "not plain" | null {
  const row = asJsonObject(raw);
  if (row === undefined) return null;
  const keys = Object.keys(row);
  if (keys.some((key) => NOT_PLAIN_KEYS.has(key))) return "not plain";
  if (keys.some((key) => !OPTION_KEYS.has(key))) return null;
  const label = asJsonString(row.label);
  const does = row.does === undefined || row.does === null ? undefined : asJsonString(row.does);
  if (label === undefined || (row.does !== undefined && row.does !== null && does === undefined)) return null;
  return does === undefined ? { label } : { label, does };
}

/** The Hill's refusal codes as this API spells them. */
function refusalOfPost(answer: Extract<HillPostAnswer, { ok: false }>): AskAnswer {
  switch (answer.code) {
    case "hill_off":
      return askRefusal("ask.asks_off");
    case "not_on_lead":
      return askRefusal("ask.not_on_lead");
    case "too_many_open":
      return askRefusal("ask.too_many_open", { reason: answer.error });
    case "request_id_reused":
      return askRefusal("ask.id_reused");
    case null:
      // A cleared ask's request id again, an id mint or a write that failed, or a bridge with no token check.
      return answer.error.includes("cleared") ? askRefusal("ask.id_reused", { reason: answer.error }) : askRefusal("ask.unavailable");
    default:
      // A rule of an ask (the question's length or its "?", the options, the details): the Hill's own words,
      // which name only the caller's own input.
      return askRefusal("ask.bad_body", { reason: answer.error });
  }
}

/** One option as a program reads it back: its number and label. */
function optionsOf(decision: HillDecision): JsonObject[] {
  return decision.options.map((option, at) => {
    const row: JsonObject = { option: at + 1, label: option.label };
    if (option.detail !== undefined) row.does = option.detail;
    return row;
  });
}

function iso(ms: number | null): string | null {
  return ms === null ? null : new Date(ms).toISOString();
}

/** The state a program reads: the Hill's, with `undeliverable` and `superseded` (which no program's ask reaches) as `withdrawn`. */
function stateOf(state: HillState): "open" | "answered" | "dismissed" | "withdrawn" | "expired" {
  if (state === "open" || state === "answered" || state === "dismissed" || state === "expired") return state;
  return "withdrawn";
}

/** A held ask as a program reads it: the question, the options, the state, and the answer once there is one. */
function askBodyOf(decision: HillDecision, boxed: ClientAskAnswer | null): JsonObject {
  const body: JsonObject = { id: decision.id, state: stateOf(decision.state), question: decision.title, options: optionsOf(decision), at: iso(decision.at), expiresAt: iso(decision.expiresAt) };
  if (decision.summary !== "") body.details = decision.summary;
  if (decision.state !== "open") body.closedAt = iso(decision.closedAt);
  if (decision.closedReason !== null) body.closedReason = decision.closedReason;
  const answer = decision.answer;
  if (answer !== null && (decision.state === "answered" || decision.state === "dismissed")) body.answer = { ...askChoiceOf(decision.state, answer.intent, answer.label, answer.text), at: iso(answer.at) };
  else if (boxed !== null) body.answer = { ...askChoiceOf(boxed.state, boxed.intent, boxed.label, boxed.text), at: iso(boxed.at) };
  return body;
}

/** An ask that left Asks (the person cleared it, or it cleared itself): its state, and the answer the mailbox kept. */
function leftBodyOf(id: string, state: HillState, boxed: ClientAskAnswer | null): JsonObject {
  const body: JsonObject = { id, state: stateOf(state), cleared: true };
  if (boxed !== null) body.answer = { ...askChoiceOf(boxed.state, boxed.intent, boxed.label, boxed.text), at: iso(boxed.at) };
  return body;
}

function sleepFor(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  const { promise, resolve } = Promise.withResolvers<void>();
  const done = (): void => {
    clearTimeout(timer);
    signal.removeEventListener("abort", done);
    resolve();
  };
  const timer = setTimeout(done, ms);
  timer.unref?.();
  signal.addEventListener("abort", done, { once: true });
  return promise;
}

/** The operations `ask.post`, `ask.status` and `ask.withdraw`. One per bridge. */
export class ClientAsks {
  private readonly perToken = new RateLimiter(CLIENT_ASK_LIMIT, CLIENT_ASK_WINDOW_MS);

  constructor(private readonly deps: ClientAsksDeps) {}

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  /** `ask.post`: the program's question on the person's phone. The answer names the ask and where it stands. */
  post(input: { readonly client: AskingClient; readonly fields: JsonObject }): AskAnswer {
    const read = readAskPost(input.fields, input.client.id);
    if (!read.ok) return askRefusal(read.code);
    const sender: HillClientSender = { kind: "client", tokenId: input.client.id, name: input.client.name };
    // A repeat is answered as stored and counts nothing; only a new post takes from the hour's ten.
    const repeat = this.deps.hill.clientPosted(sender, read.input.requestId);
    const now = this.now();
    if (!repeat && !this.perToken.room(input.client.id, now)) return askRefusal("ask.rate_limit", { retryAfterSeconds: 60 });
    const posted = this.deps.hill.postClient(sender, read.input);
    if (!posted.ok) return refusalOfPost(posted);
    if (!repeat) this.perToken.take(input.client.id, now);
    // Ids and lengths only: never the question, an option or the token's name.
    if (!repeat) this.deps.audit?.("client.ask", { ask: posted.decision.id, options: posted.decision.options.length, questionChars: [...posted.decision.title].length, detailsChars: [...posted.decision.summary].length });
    return { ok: true, body: { ok: true, ask: askBodyOf(posted.decision, null) } };
  }

  /**
   * `ask.status`: where the token's own ask stands, waiting up to `wait` seconds while it is open. A wait ends at
   * the answer, a close, the time, the signal, or when the token stops working (`ended`). `claimWait` counts a
   * wait in the token's four.
   */
  async status(input: { readonly client: AskingClient; readonly id: string; readonly wait: string | null; readonly signal: AbortSignal; readonly claimWait: () => (() => void) | null }): Promise<AskAnswer> {
    if (!HILL_ASK_ID_RE.test(input.id)) return askRefusal("ask.unknown");
    const wait = input.wait === null || input.wait === "" ? 0 : /^\d{1,2}$/u.test(input.wait) ? Number(input.wait) : null;
    if (wait === null || wait > WAIT_MAX_SECONDS) return askRefusal("ask.bad_query");
    const sender: HillClientSender = { kind: "client", tokenId: input.client.id, name: input.client.name };
    const first = this.look(sender, input.id);
    if (first === null) return askRefusal("ask.unknown");
    if (wait === 0 || first.state !== "open") return { ok: true, body: { ok: true, ask: first } };
    const release = input.claimWait();
    if (release === null) return askRefusal("ask.too_many_waits", { retryAfterSeconds: 1 });
    try {
      const until = this.now() + wait * 1000;
      const sleep = this.deps.sleep ?? sleepFor;
      for (;;) {
        if (!this.deps.boxes.isLive(input.client.id)) return { ok: true, body: { ok: true, ask: this.look(sender, input.id) ?? first, ended: CLIENT_OFF } };
        const left = until - this.now();
        if (left <= 0 || input.signal.aborted) return { ok: true, body: { ok: true, ask: this.look(sender, input.id) ?? first, timedOut: true } };
        await sleep(Math.min(CLIENT_ASK_POLL_MS, left), input.signal);
        const now = this.look(sender, input.id);
        if (now === null) return askRefusal("ask.unknown");
        if (now.state !== "open") return { ok: true, body: { ok: true, ask: now } };
      }
    } finally {
      release();
    }
  }

  /** `ask.withdraw`: the token takes its own open ask back. */
  withdraw(input: { readonly client: AskingClient; readonly id: string }): AskAnswer {
    if (!HILL_ASK_ID_RE.test(input.id)) return askRefusal("ask.unknown");
    const sender: HillClientSender = { kind: "client", tokenId: input.client.id, name: input.client.name };
    const answer = this.deps.hill.clientWithdraw(sender, input.id);
    if (!answer.ok) return answer.missing ? askRefusal("ask.unknown") : askRefusal("ask.closed", { reason: answer.error });
    this.deps.audit?.("client.ask.withdraw", { ask: input.id });
    return { ok: true, body: { ok: true, ask: askBodyOf(answer.decision, null) } };
  }

  /** The token's own ask as it reads now, or null when it is not the token's (or unknown). */
  private look(sender: HillClientSender, id: string): JsonObject | null {
    const look = this.deps.hill.clientLook(sender, id);
    if (look.kind === "missing") return null;
    const boxed = this.deps.boxes.answerOf(sender.tokenId, id);
    return look.kind === "held" ? askBodyOf(look.decision, boxed) : leftBodyOf(id, look.state, boxed);
  }
}
