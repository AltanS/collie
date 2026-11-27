// A PROGRAM'S MESSAGE TO ONE AGENT SESSION, AND ITS MAILBOX (M109 spec 04, build 1).
//
// It sits in bridge/walky/, not bridge/api/: nothing under bridge/api/ may reach code that types into a session
// (bridge/api/ask-reach.test.ts). The MCP tools reach it only through a function the bridge hands them.
//
// The one module behind `message.send` and `message.inbox`: the HTTP routes (`POST /api/pane/<session id>/message`,
// `GET /api/client/inbox`), `collie api message send|inbox` (a client of those routes) and the MCP tools
// `send_message` and `inbox` (bridge/api/mcp-tools.ts) all call it. Only a client token at level `send` gets here:
// the rights table and both gates decide that before (bridge/api/http-routes.ts, `apiFrontGate`, `guard`).
//
// WHO SPEAKS. The message is a WalkyTalky message of the sender kind `client` (bridge/walky/types.ts): the
// header an agent sees is built by the bridge from the token's STORED name, and the caller gives only the body
// and an optional subject, both cleaned and capped by the walky service. It is never the operator's form: no
// path here builds a sender of kind `operator`, writes the Send Protocol's `via`, or marks `fromPhone`.
//
// WHERE IT GOES. To exactly one session, named by its session id (bridge/api/ids.ts), on this machine; a session
// of a crew member goes through the lead by the client path (`?host=<member>`, the crew route). The delivery is
// the walky delivery an agent's message takes (bridge/walky/deliver.ts): a shell gets nothing, a dialog or a
// running turn holds it, the session's off switch refuses it. Stricter is allowed, never looser.
//
// THE TYPED FORM (decision 1). The nudge where the walky socket runs; the inline form (header, mark, body, closing
// line) on a bridge with no socket, body at most 1,000 characters (`413 send.too_long_inline`). The answer says
// which form went.
//
// ONCE PER REQUEST ID. A send names a `requestId` (`[A-Za-z0-9_-]{8,64}`). The message id is DERIVED from the token
// id and the request id, so the same request again, also after a restart, is the same walky message, which the
// delivery types once. In memory, for a day, the first answer is kept and repeated; the same id with another
// payload is `409 send.id_reused`.
//
// THE CAPS. 30 messages per token per 10 minutes, 12 per token and session (decided), counted on the lead for every
// machine of the crew; a refused send costs nothing. The walky caps of this machine count as well.
//
// THE RECORD (decision 2). Before the message is handed on, the token's box records it (bridge/walky/client-box.ts):
// a reply enters the box only when it answers a message recorded there, from the pane it went to.
//
// NO BODY ANYWHERE ELSE. This module writes no console line. Its audit line carries ids, a state and lengths.

import { createHash } from "node:crypto";

import { REQUEST_ID } from "../../web/src/lib/surface/send.ts";
import { asJsonNumber, asJsonString } from "../../web/src/lib/json.ts";
import { decodeSessionId } from "../events/session-id.ts";
import type { JsonObject, JsonValue } from "../json.ts";
import { paneAddress } from "./address.ts";
import { READ_MAX, type ClientAskAnswer, type ClientBoxes, type ClientReply } from "./client-box.ts";
import { CLIENT_OFF } from "./deliver.ts";
import { RateLimiter } from "./rate.ts";
import { CLIENT_INLINE_TOO_LONG, type WalkyService } from "./service.ts";
import { BODY_TOO_LONG } from "./clean.ts";
import { CLIENT_INLINE_MAX, WALKY_BODY_MAX, type WalkyReceipt } from "./types.ts";
import { resolveSession, type SessionView } from "../api/ids.ts";
import { WAIT_MAX_SECONDS } from "../api/limits.ts";

/** 30 messages per token per 10 minutes. */
export const CLIENT_SEND_LIMIT = 30;
/** 12 messages per token and session per 10 minutes. */
export const CLIENT_PAIR_LIMIT = 12;
/** The window of both caps. */
export const CLIENT_WINDOW_MS = 10 * 60 * 1000;
/** How long a send waits for its first outcome before it answers `accepted`. */
export const SETTLE_MS = 15_000;
/** How often it reads the outcome meanwhile. */
const SETTLE_POLL_MS = 200;
/** How long the first answer of a request id is repeated. */
export const REPLAY_KEEP_MS = 24 * 60 * 60 * 1000;
/** The most answers kept for repeats. */
const REPLAY_MAX = 5000;
/** A message id the lead derived ({@link messageIdOf}). */
const LEAD_MESSAGE_ID = /^wt_[0-9a-f]{12}$/u;
/** The default and the most replies one `inbox` call answers. */
export const INBOX_DEFAULT = 20;

/** Every refusal of the two operations: status, code and sentence. */
export const SEND_REFUSALS = {
  "send.bad_body": { status: 400, error: "the request cannot be read: send JSON with `text` (1 to 4,000 characters), an optional `subject` and a `requestId` of 8 to 64 of A-Z, a-z, 0-9, _ and -" },
  "send.too_long_inline": { status: 413, error: "over 1,000 characters: this machine types a program's message whole, so shorten it" },
  "send.not_an_agent": { status: 409, error: "that session runs no agent: a program's message goes only to an agent" },
  "send.id_reused": { status: 409, error: "this request id was used with another message in the last day; a new message takes a new id" },
  "send.rate_limit": { status: 429, error: "too many messages from this token: at most 30 in 10 minutes, and 12 to one session; wait, then send again" },
  "send.walky_off": { status: 503, error: "WalkyTalky is off on this machine (COLLIE_WALKY=off), so no program's message goes in" },
  "send.member_too_old": { status: 409, error: "this crew member runs an older Collie that does not take a program's message from its lead; update Collie on that member" },
  "send.no_crew": { status: 404, error: "this machine leads no crew member of that name" },
  "send.unknown_machine": { status: 404, error: "that session id names no machine of this crew; list the sessions again for the ids of now" },
  "send.member_unreachable": { status: 502, error: "the crew member that holds this session did not answer; try again later" },
  "api.session_unknown": { status: 404, error: "no session on this machine has that id; list the sessions again for the ids of now" },
  "api.session_replaced": { status: 409, error: "that session has ended and its pane now holds another one; list the sessions again for the ids of now" },
  "inbox.bad_query": { status: 400, error: `the query cannot be read: after is a cursor this answer gave, wait is 0 to ${String(WAIT_MAX_SECONDS)} seconds, limit is 1 to ${String(READ_MAX)}` },
  "inbox.too_many_waits": { status: 429, error: "too many waits are open for this token (at most 4); let one end first" },
} as const;

export type SendRefusal = keyof typeof SEND_REFUSALS;

/** The answer of one operation: a body, or a refusal with its code. */
export type ClientAnswer =
  | { readonly ok: true; readonly body: JsonObject }
  | { readonly ok: false; readonly code: SendRefusal; readonly status: number; readonly error: string; readonly retryAfterSeconds?: number; readonly reason?: string };

/** A refusal's answer. */
export function refusal(code: SendRefusal, extra: { readonly retryAfterSeconds?: number; readonly reason?: string } = {}): ClientAnswer {
  const { status, error } = SEND_REFUSALS[code];
  return { ok: false, code, status, error, ...extra };
}

/** The JSON body of a refusal, as the HTTP route sends it: `{ok, error, code}` and the walky reason when one decided. */
export function refusalBody(answer: Extract<ClientAnswer, { ok: false }>): JsonObject {
  const body: JsonObject = { ok: false, error: answer.error, code: answer.code };
  if (answer.reason !== undefined) body.reason = answer.reason;
  return body;
}

/** The answer of `POST /api/pane/<session id>/message` (the shape, for the reference page). */
export interface ClientMessageAnswer {
  readonly ok: true;
  /** The message's WalkyTalky id, derived from the token and the request id. */
  readonly id: string;
  readonly session: string;
  /** `accepted` (still on its way, or held: `reason` says by what), `delivered`, `inbox-only` or `refused`. */
  readonly state: string;
  readonly reason?: string;
  readonly form: "nudge" | "inline";
}

/** The answer of `GET /api/client/inbox` (the shape, for the reference page). */
export interface ClientInboxAnswer {
  readonly ok: true;
  readonly items: readonly { readonly kind: "reply"; readonly id: string; readonly replyTo: string; readonly session: string; readonly from: string; readonly subject: string | null; readonly text: string; readonly at: string; readonly cursor: string }[];
  readonly cursor: string;
  readonly timedOut: boolean;
  /** Set when the token stopped working during the wait. */
  readonly ended?: string;
}

/** The token a request came with, as the gates admitted it. */
export interface SendingClient {
  readonly id: string;
  readonly name: string;
}

/** One `message.send`. Every field but the client is the caller's and is checked here. */
export interface SendRequest {
  readonly client: SendingClient;
  /** The session id the path named. */
  readonly session: string;
  /** A crew member's id (`?host=`), or null for this machine. */
  readonly host: string | null;
  readonly text?: JsonValue | undefined;
  readonly subject?: JsonValue | undefined;
  readonly requestId?: JsonValue | undefined;
}

/** What the lead hands a member for a message to one of its sessions (the crew route). */
export interface MemberSend {
  readonly member: string;
  readonly session: string;
  /** The pane id inside the session id: the route's segment on the member. */
  readonly paneId: string;
  readonly id: string;
  readonly text: string;
  readonly subject: string | null;
  readonly client: SendingClient;
}

export interface ClientSendDeps {
  /** This machine's sessions, as the local API resolves an id. */
  readonly sessions: SessionView;
  /** This bridge's member id on the crew, null on a solo install. */
  readonly memberId: () => string | null;
  readonly walky: Pick<WalkyService, "send" | "status" | "paneAt">;
  /** False with COLLIE_WALKY=off. */
  readonly enabled: () => boolean;
  readonly boxes: ClientBoxes;
  /** True on a bridge with no WalkyTalky socket (Windows): the inline form. */
  readonly inline: () => boolean;
  /**
   * On a lead, the message to one member's session by the client path (the crew route): the member's answer, or
   * a refusal. Absent: this machine leads no crew, and `?host=` names no member.
   */
  readonly toMember?: (send: MemberSend) => Promise<ClientAnswer>;
  /** Whether this lead knows that member (a refusal before any dial). */
  readonly knowsMember?: (member: string) => boolean;
  /** Whether that member's last hello announced client path version 2 (a refusal before the caps and any dial). */
  readonly memberTakes?: (member: string) => boolean;
  /**
   * On a lead, the take-back across the crew (decision 6): tell one member, by the client path, that this client
   * stopped working. Its held messages from the client are taken back there at their next check.
   */
  readonly offToMember?: (member: string, client: SendingClient, paneId: string) => Promise<boolean>;
  /** One audit line: ids, a state and lengths, never text. */
  readonly audit?: (action: string, detail: JsonObject) => void;
  readonly now?: () => number;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly settleMs?: number;
}

/** The walky id of one request of one token: the same request is the same message, also after a restart. */
export function messageIdOf(tokenId: string, requestId: string): string {
  return `wt_${createHash("sha256").update(`client\n${tokenId}\n${requestId}`, "utf8").digest("hex").slice(0, 12)}`;
}

/** The body of a send's answer. */
function sentBody(id: string, session: string, receipt: WalkyReceipt | undefined, form: "nudge" | "inline"): JsonObject {
  const body: JsonObject = { ok: true, id, session, state: receipt?.state ?? "accepted", form };
  if (receipt?.reason !== undefined) body.reason = receipt.reason;
  return body;
}

/** The walky refusals that are a refusal of the request, and the code each is. Any other is a `refused` answer with its reason. */
function refusalOfReason(reason: string | undefined): SendRefusal | null {
  switch (reason) {
    case "rate limit":
    case "pair limit":
      return "send.rate_limit";
    case "not an agent pane":
      return "send.not_an_agent";
    case "off":
      return "send.walky_off";
    case "id reused":
      return "send.id_reused";
    case CLIENT_INLINE_TOO_LONG:
      return "send.too_long_inline";
    case BODY_TOO_LONG:
      return "send.bad_body";
    default:
      return null;
  }
}

/** The longest a held message waits (deliver.ts, 60 minutes), and a minute more: how long the lead watches one on a member. */
const REMOTE_WATCH_MS = 61 * 60 * 1000;
/** The most messages on members the lead watches for a take-back. */
const REMOTE_WATCH_MAX = 1000;

/** A message on a member that was not typed yet when the member answered: watched for a take-back. */
interface RemoteOpen {
  readonly member: string;
  readonly paneId: string;
  readonly client: SendingClient;
  readonly at: number;
}

/** A message the lead sent this member on the client path (M109 spec 04): the body's fields, unchecked. */
export interface FromLead {
  /** The lead's member id, from the crew dial. */
  readonly lead: string;
  /** The client as the lead's label names it. */
  readonly client: SendingClient;
  /** The pane id the route names. */
  readonly paneId: string;
  readonly fields: JsonObject;
}

interface Replay {
  readonly digest: string;
  readonly answer: ClientAnswer;
  readonly at: number;
}

/** The operations `message.send` and `message.inbox`. One per bridge. */
export class ClientSend {
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly perToken = new RateLimiter(CLIENT_SEND_LIMIT, CLIENT_WINDOW_MS);
  private readonly perPair = new RateLimiter(CLIENT_PAIR_LIMIT, CLIENT_WINDOW_MS);
  private readonly replays = new Map<string, Replay>();
  /** The request ids a send runs for now: a second ask while the first runs waits for it. */
  private readonly running = new Map<string, Promise<ClientAnswer>>();
  /** On a lead: the messages on members that were not typed yet, by message id. */
  private readonly remoteOpen = new Map<string, RemoteOpen>();

  constructor(private readonly deps: ClientSendDeps) {
    this.now = deps.now ?? Date.now;
    this.sleep = deps.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  }

  /**
   * `message.send` by the session id alone (the MCP tool `send_message`, build 2): the bridge finds the machine
   * from the id. This machine's own session goes here; a session of a crew member this lead knows goes there by
   * the client path; an id of no known machine is refused before anything else (`404 send.unknown_machine`).
   */
  async sendBySession(req: Omit<SendRequest, "host">): Promise<ClientAnswer> {
    const session = asJsonString(req.session);
    const parts = session === undefined ? null : decodeSessionId(session);
    if (parts === null) return refusal("api.session_unknown");
    if (parts.machine === this.deps.sessions.machine()) return this.send({ ...req, host: null });
    if (this.deps.toMember !== undefined && this.deps.knowsMember?.(parts.machine) === true) return this.send({ ...req, host: parts.machine });
    return refusal("send.unknown_machine");
  }

  /** `message.send`: one message into one session, as the program the token names. */
  async send(req: SendRequest): Promise<ClientAnswer> {
    const requestId = asJsonString(req.requestId);
    const text = asJsonString(req.text);
    const subjectRaw = req.subject === undefined || req.subject === null ? null : asJsonString(req.subject);
    if (requestId === undefined || !REQUEST_ID.test(requestId) || text === undefined || text.trim() === "" || [...text].length > WALKY_BODY_MAX || subjectRaw === undefined) return refusal("send.bad_body");
    const key = `${req.client.id}\n${requestId}`;
    const digest = createHash("sha256").update(JSON.stringify([req.session, req.host, text, subjectRaw]), "utf8").digest("hex");
    // A second ask while the first runs waits for it, then reads the answer it kept.
    const first = this.running.get(key);
    if (first !== undefined) await first.catch(() => undefined);
    const held = this.replayOf(key);
    if (held !== null) return held.digest === digest ? held.answer : refusal("send.id_reused");
    const run = this.sendOnce(req, requestId, text, subjectRaw);
    this.running.set(key, run);
    try {
      const answer = await run;
      // A refusal that cost nothing (a cap, a bad body) may be asked again; an answer is kept.
      if (answer.ok || (answer.code !== "send.rate_limit" && answer.code !== "send.bad_body" && answer.code !== "send.walky_off")) this.keep(key, digest, answer);
      return answer;
    } finally {
      this.running.delete(key);
    }
  }

  private replayOf(key: string): Replay | null {
    const held = this.replays.get(key);
    if (held === undefined) return null;
    if (this.now() - held.at < REPLAY_KEEP_MS) return held;
    this.replays.delete(key);
    return null;
  }

  private keep(key: string, digest: string, answer: ClientAnswer): void {
    this.replays.delete(key);
    this.replays.set(key, { digest, answer, at: this.now() });
    while (this.replays.size > REPLAY_MAX) {
      const oldest = this.replays.keys().next().value;
      if (oldest === undefined) break;
      this.replays.delete(oldest);
    }
  }

  /** The caps of one send, checked together and taken together. */
  private capped(tokenId: string, target: string): ClientAnswer | null {
    const now = this.now();
    const pair = `${tokenId}\n${target}`;
    if (!this.perToken.room(tokenId, now) || !this.perPair.room(pair, now)) return refusal("send.rate_limit", { retryAfterSeconds: 60 });
    this.perToken.take(tokenId, now);
    this.perPair.take(pair, now);
    return null;
  }

  private async sendOnce(req: SendRequest, requestId: string, text: string, subject: string | null): Promise<ClientAnswer> {
    const id = messageIdOf(req.client.id, requestId);
    const answer = req.host === null ? await this.sendHere(req, id, text, subject) : await this.sendToMember(req, req.host, id, text, subject);
    const state = answer.ok ? (asJsonString(answer.body.state) ?? "accepted") : answer.code;
    const detail: JsonObject = { id, session: req.session, state, chars: [...text].length, subjectChars: subject === null ? 0 : [...subject].length };
    if (req.host !== null) detail.host = req.host;
    this.deps.audit?.("client.message", detail);
    return answer;
  }

  private async sendHere(req: SendRequest, id: string, text: string, subject: string | null): Promise<ClientAnswer> {
    const resolved = resolveSession(req.session, this.deps.sessions);
    if (!resolved.ok) return refusal(resolved.code);
    return this.deliverHere({ id, session: req.session, text, subject, resolved, sender: { home: this.deps.memberId(), tokenId: req.client.id, name: req.client.name }, caps: req.client.id });
  }

  /**
   * One message into one session of this machine, by the walky delivery. `caps`: the token whose caps count here
   * and whose box records the message (this machine's own client), or null for a lead's client, which the lead
   * counted and recorded.
   */
  private async deliverHere(input: {
    readonly id: string;
    readonly session: string;
    readonly text: string;
    readonly subject: string | null;
    readonly resolved: Extract<ReturnType<typeof resolveSession>, { ok: true }>;
    readonly sender: { readonly home: string | null; readonly tokenId: string; readonly name: string };
    readonly caps: string | null;
  }): Promise<ClientAnswer> {
    const { id, text, subject, resolved } = input;
    const pane = this.deps.walky.paneAt(resolved.muxSession, resolved.paneId);
    if (pane === null || pane.instance !== resolved.instance) return refusal("api.session_replaced");
    if (!pane.agent) return refusal("send.not_an_agent");
    if (!this.deps.enabled()) return refusal("send.walky_off");
    const inline = this.deps.inline();
    if (inline && [...text].length > CLIENT_INLINE_MAX) return refusal("send.too_long_inline");
    const memberId = this.deps.memberId();
    const target = paneAddress(memberId, resolved.paneId);
    // The same message again (a request id repeated after a restart) is not counted twice: the walky log knows it.
    const again = this.deps.walky.status(id).receipts.length > 0;
    if (input.caps !== null) {
      if (!again) {
        const capped = this.capped(input.caps, target);
        if (capped !== null) return capped;
      }
      this.deps.boxes.noteSent(input.caps, { id, target, session: input.session, at: this.now() });
    }
    const sent = await this.deps.walky.send({ id, to: paneAddress(memberId, resolved.paneId, resolved.instance), body: text, subject, replyTo: null, inline }, { kind: "client", client: input.sender });
    if (!sent.ok) return refusal("send.bad_body");
    const first = sent.receipts[0];
    if (first?.state === "refused") {
      const code = refusalOfReason(first.reason);
      if (code !== null) return refusal(code, code === "send.rate_limit" ? { retryAfterSeconds: 60, reason: first.reason } : { reason: first.reason });
    }
    const settled = first?.state === "accepted" ? await this.settle(id, first.target) : first;
    return { ok: true, body: sentBody(id, input.session, settled, inline ? "inline" : "nudge") };
  }

  /** Wait up to {@link SETTLE_MS} for the message's first outcome: typed, held with its reason, or ended. */
  private async settle(id: string, target: string): Promise<WalkyReceipt | undefined> {
    const until = this.now() + (this.deps.settleMs ?? SETTLE_MS);
    let receipt = this.deps.walky.status(id).receipts.find((one) => one.target === target);
    while (receipt !== undefined && receipt.state === "accepted" && receipt.reason === undefined && this.now() < until) {
      await this.sleep(SETTLE_POLL_MS);
      receipt = this.deps.walky.status(id).receipts.find((one) => one.target === target) ?? receipt;
    }
    return receipt;
  }

  private async sendToMember(req: SendRequest, member: string, id: string, text: string, subject: string | null): Promise<ClientAnswer> {
    if (this.deps.toMember === undefined || this.deps.knowsMember?.(member) !== true) return refusal("send.no_crew");
    if (this.deps.memberTakes?.(member) !== true) return refusal("send.member_too_old");
    const paneId = paneIdOf(req.session);
    if (paneId === null) return refusal("api.session_unknown");
    const target = paneAddress(member, paneId);
    const capped = this.capped(req.client.id, target);
    if (capped !== null) return capped;
    this.deps.boxes.noteSent(req.client.id, { id, target, session: req.session, at: this.now() });
    const answer = await this.deps.toMember({ member, session: req.session, paneId, id, text, subject, client: req.client });
    // Not typed yet (held, or still on its way): watched, so a token that stops takes it back there too.
    if (answer.ok && answer.body.state === "accepted") this.watchRemote(id, { member, paneId, client: req.client, at: this.now() });
    return answer;
  }

  private watchRemote(id: string, open: RemoteOpen): void {
    this.remoteOpen.delete(id);
    this.remoteOpen.set(id, open);
    while (this.remoteOpen.size > REMOTE_WATCH_MAX) {
      const oldest = this.remoteOpen.keys().next().value;
      if (oldest === undefined) break;
      this.remoteOpen.delete(oldest);
    }
  }

  /**
   * On a lead, one look at the messages on members that were not typed yet (decision 6): a message past the
   * hold's end is forgotten; for a client that stopped working, each member that holds one of its messages is
   * told once, by the client path, and those messages are forgotten. No dial while every client still works.
   * Answers the number of members told.
   */
  async sweepRemote(): Promise<number> {
    const now = this.now();
    const tell = new Map<string, { readonly member: string; readonly client: SendingClient; readonly paneId: string }>();
    for (const [id, open] of this.remoteOpen) {
      if (now - open.at > REMOTE_WATCH_MS) {
        this.remoteOpen.delete(id);
        continue;
      }
      if (this.deps.boxes.isLive(open.client.id)) continue;
      this.remoteOpen.delete(id);
      tell.set(`${open.member}\n${open.client.id}`, { member: open.member, client: open.client, paneId: open.paneId });
    }
    const offToMember = this.deps.offToMember;
    if (offToMember === undefined) return 0;
    let told = 0;
    for (const one of tell.values()) {
      const ok = await offToMember(one.member, one.client, one.paneId).catch(() => false);
      this.deps.audit?.("client.off", { host: one.member, told: ok });
      if (ok) told++;
    }
    return told;
  }

  /** How many messages on members the lead watches (a test reads it). */
  watchedRemote(): number {
    return this.remoteOpen.size;
  }

  /**
   * On a member: a program's message its lead sent by the client path (M109 spec 04). The lead counted the caps
   * and wrote the record; this machine resolves the session, checks it as for its own client, and types it by the
   * same delivery. The sender is the lead's client: its home is the lead, from the crew dial, and its name is the
   * lead's label. `{off: true}` instead is the lead's word that this client stopped working: its held messages here
   * are taken back at their next check.
   */
  async fromLead(input: FromLead): Promise<ClientAnswer> {
    if (input.fields.off === true) {
      this.deps.boxes.noteLeadOff(input.lead, input.client.id);
      this.deps.audit?.("client.off", { lead: input.lead });
      return { ok: true, body: { ok: true, off: true } };
    }
    const id = asJsonString(input.fields.id);
    const session = asJsonString(input.fields.session);
    const text = asJsonString(input.fields.text);
    const subjectRaw = input.fields.subject === undefined || input.fields.subject === null ? null : asJsonString(input.fields.subject);
    if (id === undefined || !LEAD_MESSAGE_ID.test(id) || session === undefined || text === undefined || text.trim() === "" || [...text].length > WALKY_BODY_MAX || subjectRaw === undefined) return refusal("send.bad_body");
    const resolved = resolveSession(session, this.deps.sessions);
    if (!resolved.ok) return refusal(resolved.code);
    // The route and the session name the same pane: a lead never names one and means another.
    if (resolved.paneId !== input.paneId) return refusal("api.session_unknown");
    const answer = await this.deliverHere({ id, session, text, subject: subjectRaw, resolved, sender: { home: input.lead, tokenId: input.client.id, name: input.client.name }, caps: null });
    const state = answer.ok ? (asJsonString(answer.body.state) ?? "accepted") : answer.code;
    this.deps.audit?.("client.message", { id, session, state, chars: [...text].length, subjectChars: subjectRaw === null ? 0 : [...subjectRaw].length, lead: input.lead });
    return answer;
  }

  /**
   * `message.inbox`: the replies in the token's own box after the cursor, waiting up to `wait` seconds for one.
   * The box is the authenticated token's; no caller value names another. `claimWait` counts a wait in the
   * token's four; `stillValid` ends a wait once the token stops working.
   */
  async inbox(input: {
    readonly client: SendingClient;
    readonly after: string | null;
    readonly wait: string | null;
    readonly limit: string | null;
    readonly signal: AbortSignal;
    readonly claimWait: () => (() => void) | null;
  }): Promise<ClientAnswer> {
    const after = input.after === null || input.after === "" ? 0 : wholeOf(input.after, 0, Number.MAX_SAFE_INTEGER);
    const wait = input.wait === null || input.wait === "" ? 0 : wholeOf(input.wait, 0, WAIT_MAX_SECONDS);
    const limit = input.limit === null || input.limit === "" ? INBOX_DEFAULT : wholeOf(input.limit, 1, READ_MAX);
    if (after === null || wait === null || limit === null) return refusal("inbox.bad_query");
    const release = wait > 0 ? input.claimWait() : () => undefined;
    if (release === null) return refusal("inbox.too_many_waits", { retryAfterSeconds: 1 });
    try {
      const read = await this.deps.boxes.wait(input.client.id, after, wait * 1000, input.signal);
      // Replies and answers (build 2) under one counter, oldest first.
      const items = [...read.replies.map((reply) => ({ seq: reply.seq, item: itemOf(reply) })), ...read.answers.map((answer) => ({ seq: answer.seq, item: answerItemOf(answer) }))].toSorted((a, b) => a.seq - b.seq).slice(0, limit);
      const next = items.length === 0 ? after : items[items.length - 1]!.seq;
      const body: JsonObject = { ok: true, items: items.map((entry) => entry.item), cursor: String(next), timedOut: wait > 0 && items.length === 0 && !read.ended };
      if (read.ended) body.ended = CLIENT_OFF;
      return { ok: true, body };
    } finally {
      release();
    }
  }
}

/** One reply as the inbox answers it. */
export function itemOf(reply: ClientReply): JsonObject {
  return { kind: "reply", id: reply.id, replyTo: reply.replyTo, session: reply.session, from: reply.from, subject: reply.subject, text: reply.body, at: new Date(reply.at).toISOString(), cursor: String(reply.seq) };
}

/**
 * The person's answer to one of the token's asks, as the inbox answers it (build 2): which choice, the
 * option's number and label, and the person's own words. Never the device or the person's name.
 */
export function answerItemOf(answer: ClientAskAnswer): JsonObject {
  return { kind: "answer", askId: answer.askId, ...askChoiceOf(answer.state, answer.intent, answer.label, answer.text), at: new Date(answer.at).toISOString(), cursor: String(answer.seq) };
}

/** An answer's choice as a program reads it: `option` with its number, `own`, `more-context`, or `dismissed`. */
export function askChoiceOf(state: "answered" | "dismissed", intent: string, label: string | null, text: string | null): JsonObject {
  if (state === "dismissed" || intent === "dismiss") return { choice: "dismissed", label: null, text: null };
  const option = /^option-([1-5])$/u.exec(intent);
  if (option !== null) return { choice: "option", option: Number(option[1]), label, text };
  return { choice: intent === "own" ? "own" : "more-context", label, text };
}

/** A whole number from `low` to `high`, or null. */
function wholeOf(raw: string, low: number, high: number): number | null {
  if (!/^\d{1,16}$/u.test(raw)) return null;
  const value = asJsonNumber(Number(raw));
  return value === undefined || value < low || value > high ? null : value;
}

/** The pane id inside a session id, or null for one that does not decode. */
function paneIdOf(session: string): string | null {
  // The session id holds the pane id (bridge/events/session-id.ts); the member resolves the id itself.
  const parts = decodeSessionId(session);
  return parts?.paneId ?? null;
}
