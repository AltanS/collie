// A PROGRAM'S MAILBOX AND THE LEAD'S RECORD OF WHAT IT SENT (M109 spec 04, decisions 2 and 5).
//
// A client token at level `send` puts a message into one agent session (bridge/walky/client-send.ts). The
// agent answers it with `collie walky reply`, and the reply is addressed to the client
// (`<member>/client~<token id>`, address.ts). A reply never goes into a pane: it goes into the client's
// mailbox, here, and the client reads it with `message.inbox`. Nothing else is ever written to it.
//
// ONE FILE PER TOKEN: `<walky folder>/clients/<sha256(token id), 32 hex>.json`. The token id is hashed
// for the name only so no file name spells it; the id is not a secret (`collie token list` prints it).
//
//   { "v": 1, "seq": <last reply number>,
//     "sent":    [ { "id": "wt_...", "target": "<member>/<pane>", "session": "ses_...", "at": <ms> } ],
//     "replies": [ { "seq": 1, "id": "wt_...", "replyTo": "wt_...", "session": "ses_...", "from": "<label>",
//                    "subject": <string|null>, "body": "<text>", "at": <ms> } ],
//     "answers": [ { "seq": 2, "askId": "ak_...", "state": "answered", "intent": "option-1", "label": "<label>",
//                    "text": <string|null>, "at": <ms> } ] }
//
// ANSWERS (build 2). The person's answer to one of the token's own asks (bridge/hill/client-ask.ts) enters
// the box as an `answer` item, once per ask, under the same counter as the replies. It is data for the
// program: the text is the person's, untrusted on the way back, and private like a reply's body.
//
// THE MATCH (decision 2). A reply enters the box only when the box's `sent` list holds the message it
// answers (`replyTo`), sent to the very pane the reply comes from (`target`, the bare address in this
// bridge's spelling). The box is the token's own, so a reply can never reach another client's box: the
// address names the token, and the token's own record must hold the message. An agent cannot write to a
// client first, and cannot answer one client's message into another's box.
//
// CAPS AND EXPIRY. At most {@link SENT_MAX} sent records and {@link REPLIES_MAX} replies, each kept
// {@link BOX_KEEP_MS}; past a cap the oldest go first. At most {@link REPLIES_PER_MESSAGE} replies to one
// sent message. A token turned off or revoked (`live` false) gets nothing new, and a revoke drops the file.
//
// PRIVATE. The folder is 0700, born with the private access list on Windows (owner-only.ts `createPrivateDir`),
// and each file 0600, written through a `.tmp` sibling and a rename, as the walky log's (private-roots-guard.test.ts names this file and why). The body of a reply lives here and
// nowhere else: no console line, no event, no audit line. A file that does not parse reads as empty.

import { createHash } from "node:crypto";
import { chmodSync, existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { asJsonNumber, asJsonObject, asJsonString, parseJsonObject } from "../../web/src/lib/json.ts";
import { HOST } from "../host.ts";
import type { JsonValue } from "../json.ts";
import { createPrivateDir } from "../owner-only.ts";
import { WALKY_ID } from "./types.ts";

/** How long a sent record and a reply are kept. */
export const BOX_KEEP_MS = 7 * 24 * 60 * 60 * 1000;
/** The most sent records one token's box keeps. */
export const SENT_MAX = 500;
/** The most replies one token's box keeps. */
export const REPLIES_MAX = 200;
/** The most replies one sent message takes. */
export const REPLIES_PER_MESSAGE = 5;
/** The most replies one read answers. */
export const READ_MAX = 50;
/** How often an open wait reads whether its token still works: a revoke from the CLI ends it within this. */
export const WAIT_CHECK_MS = 1000;

/** One message a client sent, as the lead keeps it. */
export interface ClientSent {
  readonly id: string;
  /** The bare pane address it went to, in this bridge's spelling (`<member>/<pane>`). */
  readonly target: string;
  /** The session id the client named. */
  readonly session: string;
  readonly at: number;
}

/** One reply in a client's mailbox. */
export interface ClientReply {
  readonly seq: number;
  readonly id: string;
  readonly replyTo: string;
  readonly session: string;
  /** The replying session's label, as the walky header carried it. */
  readonly from: string;
  readonly subject: string | null;
  readonly body: string;
  readonly at: number;
}

/** The person's answer to one of the token's own asks, in its mailbox. */
export interface ClientAskAnswer {
  readonly seq: number;
  readonly askId: string;
  /** How it closed: `answered` (an option, the person's own words, or "I need more context") or `dismissed`. */
  readonly state: "answered" | "dismissed";
  /** The answer's intent: `option-<n>`, `own`, `more-context`, or `dismiss`. */
  readonly intent: string;
  readonly label: string | null;
  readonly text: string | null;
  readonly at: number;
}

interface BoxFile {
  seq: number;
  sent: ClientSent[];
  replies: ClientReply[];
  answers: ClientAskAnswer[];
}

/** Why a reply did not enter a box. */
export type AddRefusal = "not a reply" | "client off" | "too many replies";

/** What a read answers: the replies after the cursor, and the cursor to ask with next. */
export interface BoxRead {
  readonly replies: readonly ClientReply[];
  /** The answers to the token's asks after the cursor, in the same read as the replies (build 2). */
  readonly answers: readonly ClientAskAnswer[];
  readonly next: number;
}

/** The most answers one token's box keeps. */
export const ANSWERS_MAX = 200;
const ASK_ID = /^ak_[a-z0-9]{12}$/u;

const TOKEN_ID = /^[a-z2-7]{8}$/u;

function readSent(value: JsonValue): ClientSent[] {
  const row = asJsonObject(value);
  const id = asJsonString(row?.id);
  const target = asJsonString(row?.target);
  const session = asJsonString(row?.session);
  const at = asJsonNumber(row?.at);
  if (id === undefined || !WALKY_ID.test(id) || target === undefined || session === undefined || at === undefined) return [];
  return [{ id, target, session, at }];
}

function readReply(value: JsonValue): ClientReply[] {
  const row = asJsonObject(value);
  const seq = asJsonNumber(row?.seq);
  const id = asJsonString(row?.id);
  const replyTo = asJsonString(row?.replyTo);
  const session = asJsonString(row?.session);
  const from = asJsonString(row?.from);
  const subject = row?.subject === null ? null : asJsonString(row?.subject);
  const body = asJsonString(row?.body);
  const at = asJsonNumber(row?.at);
  if (seq === undefined || id === undefined || replyTo === undefined || session === undefined || from === undefined || subject === undefined || body === undefined || at === undefined) return [];
  return [{ seq, id, replyTo, session, from, subject, body, at }];
}

function readAnswer(value: JsonValue): ClientAskAnswer[] {
  const row = asJsonObject(value);
  const seq = asJsonNumber(row?.seq);
  const askId = asJsonString(row?.askId);
  const state = row?.state === "answered" || row?.state === "dismissed" ? row.state : undefined;
  const intent = asJsonString(row?.intent);
  const label = row?.label === null ? null : asJsonString(row?.label);
  const text = row?.text === null ? null : asJsonString(row?.text);
  const at = asJsonNumber(row?.at);
  if (seq === undefined || askId === undefined || !ASK_ID.test(askId) || state === undefined || intent === undefined || label === undefined || text === undefined || at === undefined) return [];
  return [{ seq, askId, state, intent, label, text, at }];
}

/** The mailboxes of every client token of this bridge, and the record of what each sent. */
/** How long a member keeps its lead's word that a client stopped: two hours, past the 60 minutes a message is held. */
export const LEAD_OFF_KEEP_MS = 2 * 60 * 60 * 1000;
/** The most such notes a member keeps. */
const LEAD_OFF_MAX = 1000;

/**
 * The file of one token's box under `<walky>/clients/`, named by a hash of the token's public id, never the id
 * itself. `collie token revoke` deletes it (cli/token.ts).
 */
export function clientBoxPath(clientsDir: string, tokenId: string): string {
  return join(clientsDir, `${createHash("sha256").update(tokenId, "utf8").digest("hex").slice(0, 32)}.json`);
}

/** The folder of the boxes inside a bridge's state folder. */
export function clientBoxesDir(stateDir: string): string {
  return join(stateDir, "walky", "clients");
}

export class ClientBoxes {
  private readonly dir: string | null;
  private readonly memory = new Map<string, BoxFile>();
  private readonly waiters = new Map<string, Set<() => void>>();
  /** On a member: the lead's word that a client of it stopped working, `<lead>\n<token id>` to the time it came. */
  private readonly leadOff = new Map<string, number>();

  /** `walkyDir` null keeps the boxes in memory only (a test). */
  constructor(
    walkyDir: string | null,
    /** Whether a token may still send and receive: false once it is off, revoked or expired. */
    private readonly live: (tokenId: string) => boolean,
    private readonly now: () => number = Date.now,
  ) {
    this.dir = walkyDir === null ? null : join(walkyDir, "clients");
  }

  private pathOf(tokenId: string): string | null {
    if (this.dir === null) return null;
    return clientBoxPath(this.dir, tokenId);
  }

  private load(tokenId: string): BoxFile {
    const held = this.memory.get(tokenId);
    if (held !== undefined) return this.prune(held);
    const path = this.pathOf(tokenId);
    const empty: BoxFile = { seq: 0, sent: [], replies: [], answers: [] };
    if (path === null || !existsSync(path)) return empty;
    const row = parseJsonObject(readFileSync(path, "utf8"));
    if (row?.v !== 1) return empty;
    const sent = Array.isArray(row.sent) ? row.sent.flatMap(readSent) : [];
    const replies = Array.isArray(row.replies) ? row.replies.flatMap(readReply) : [];
    // Absent in a box written before asks (build 1): none.
    const answers = Array.isArray(row.answers) ? row.answers.flatMap(readAnswer) : [];
    const seq = Math.max(asJsonNumber(row.seq) ?? 0, ...replies.map((reply) => reply.seq), ...answers.map((answer) => answer.seq));
    const box = this.prune({ seq, sent, replies, answers });
    this.memory.set(tokenId, box);
    return box;
  }

  private prune(box: BoxFile): BoxFile {
    const floor = this.now() - BOX_KEEP_MS;
    box.sent = box.sent.filter((entry) => entry.at >= floor).slice(-SENT_MAX);
    box.replies = box.replies.filter((entry) => entry.at >= floor).slice(-REPLIES_MAX);
    box.answers = box.answers.filter((entry) => entry.at >= floor).slice(-ANSWERS_MAX);
    return box;
  }

  private save(tokenId: string, box: BoxFile): void {
    this.memory.set(tokenId, box);
    const path = this.pathOf(tokenId);
    if (path === null || this.dir === null) return;
    // Born private: 0700, and on Windows the private access list (owner-only.ts), which each box file inherits.
    if (!existsSync(this.dir)) createPrivateDir(this.dir, HOST);
    chmodSync(this.dir, 0o700);
    const temp = `${path}.tmp`;
    writeFileSync(temp, `${JSON.stringify({ v: 1, seq: box.seq, sent: box.sent, replies: box.replies, answers: box.answers })}\n`, { mode: 0o600 });
    renameSync(temp, path);
  }

  /** Record one message a client sent, on disk before the message is handed on. */
  noteSent(tokenId: string, entry: ClientSent): void {
    if (!TOKEN_ID.test(tokenId)) throw new TypeError("client box: not a token id");
    const box = this.load(tokenId);
    if (box.sent.some((held) => held.id === entry.id)) return;
    box.sent.push(entry);
    this.save(tokenId, this.prune(box));
  }

  /** The record of one message a client sent, or null. */
  sentOf(tokenId: string, id: string): ClientSent | null {
    if (!TOKEN_ID.test(tokenId)) return null;
    return this.load(tokenId).sent.find((held) => held.id === id) ?? null;
  }

  /** Whether `replyTo` is a message this token sent to the pane `replier` (bare, this bridge's spelling). */
  matches(tokenId: string, replyTo: string | null, replier: string): boolean {
    if (replyTo === null) return false;
    return this.sentOf(tokenId, replyTo)?.target === replier;
  }

  /** Whether the token may take a reply now. */
  isLive(tokenId: string): boolean {
    return TOKEN_ID.test(tokenId) && this.live(tokenId);
  }

  /**
   * Put one reply into the token's box. Refused when the box's record holds no message it answers from that
   * pane, when the token is off, or when that message has its replies. The same reply id again is kept once.
   */
  addReply(tokenId: string, reply: { readonly id: string; readonly replyTo: string | null; readonly replier: string; readonly from: string; readonly subject: string | null; readonly body: string }): { readonly ok: true; readonly seq: number } | { readonly ok: false; readonly reason: AddRefusal } {
    if (!this.isLive(tokenId)) return { ok: false, reason: "client off" };
    if (!this.matches(tokenId, reply.replyTo, reply.replier)) return { ok: false, reason: "not a reply" };
    const box = this.load(tokenId);
    const sent = box.sent.find((held) => held.id === reply.replyTo);
    if (sent === undefined || reply.replyTo === null) return { ok: false, reason: "not a reply" };
    const again = box.replies.find((held) => held.id === reply.id);
    if (again !== undefined) return { ok: true, seq: again.seq };
    if (box.replies.filter((held) => held.replyTo === reply.replyTo).length >= REPLIES_PER_MESSAGE) return { ok: false, reason: "too many replies" };
    box.seq += 1;
    box.replies.push({ seq: box.seq, id: reply.id, replyTo: reply.replyTo, session: sent.session, from: reply.from, subject: reply.subject, body: reply.body, at: this.now() });
    this.save(tokenId, this.prune(box));
    this.wake(tokenId);
    return { ok: true, seq: box.seq };
  }

  /**
   * Put the person's answer to one of the token's own asks into its box, once per ask: the same ask again is
   * kept once. Refused while the token is off. Wakes the token's waits.
   */
  addAnswer(tokenId: string, answer: Omit<ClientAskAnswer, "seq" | "at">): { readonly ok: true; readonly seq: number } | { readonly ok: false; readonly reason: "client off" | "not an ask" } {
    if (!this.isLive(tokenId)) return { ok: false, reason: "client off" };
    if (!ASK_ID.test(answer.askId)) return { ok: false, reason: "not an ask" };
    const box = this.load(tokenId);
    const again = box.answers.find((held) => held.askId === answer.askId);
    if (again !== undefined) return { ok: true, seq: again.seq };
    box.seq += 1;
    box.answers.push({ ...answer, seq: box.seq, at: this.now() });
    this.save(tokenId, this.prune(box));
    this.wake(tokenId);
    return { ok: true, seq: box.seq };
  }

  /** The answer to one of the token's asks, as its box holds it, or null. */
  answerOf(tokenId: string, askId: string): ClientAskAnswer | null {
    if (!TOKEN_ID.test(tokenId)) return null;
    return this.load(tokenId).answers.find((held) => held.askId === askId) ?? null;
  }

  /** The replies and answers after the cursor `after`, oldest first, at most `limit` of both together. */
  read(tokenId: string, after: number, limit: number = READ_MAX): BoxRead {
    if (!TOKEN_ID.test(tokenId)) return { replies: [], answers: [], next: after };
    const box = this.load(tokenId);
    const cap = Math.max(1, Math.min(READ_MAX, limit));
    const seqs = [...box.replies.map((reply) => reply.seq), ...box.answers.map((answer) => answer.seq)]
      .filter((seq) => seq > after)
      .toSorted((a, b) => a - b)
      .slice(0, cap);
    const last = seqs.at(-1);
    if (last === undefined) return { replies: [], answers: [], next: Math.max(after, 0) };
    const within = (seq: number): boolean => seq > after && seq <= last;
    return { replies: box.replies.filter((reply) => within(reply.seq)), answers: box.answers.filter((answer) => within(answer.seq)), next: last };
  }

  /**
   * Wait until a reply after `after` is in the box, the token stops being live, the time runs out or the
   * signal aborts. Answers what {@link read} answers then, and whether the token ended the wait.
   */
  async wait(tokenId: string, after: number, ms: number, signal?: AbortSignal): Promise<BoxRead & { readonly ended: boolean }> {
    const first = this.read(tokenId, after);
    if (first.replies.length > 0 || first.answers.length > 0 || ms <= 0) return { ...first, ended: !this.isLive(tokenId) };
    if (!this.isLive(tokenId)) return { ...first, ended: true };
    const { promise, resolve } = Promise.withResolvers<void>();
    const set = this.waiters.get(tokenId) ?? new Set<() => void>();
    this.waiters.set(tokenId, set);
    const done = (): void => {
      clearTimeout(timer);
      clearInterval(check);
      set.delete(done);
      if (set.size === 0) this.waiters.delete(tokenId);
      signal?.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    timer.unref?.();
    const check = setInterval(() => {
      if (!this.isLive(tokenId)) done();
    }, WAIT_CHECK_MS);
    check.unref?.();
    set.add(done);
    signal?.addEventListener("abort", done, { once: true });
    await promise;
    return { ...this.read(tokenId, after), ended: !this.isLive(tokenId) };
  }

  /** Wake every wait on one token: a reply came, or the token went off. */
  wake(tokenId: string): void {
    // A copy: each `done` takes itself out of the set.
    for (const done of Array.from(this.waiters.get(tokenId) ?? [])) done();
  }

  /** How many waits are open for one token, for a test and the wait cap. */
  waiting(tokenId: string): number {
    return this.waiters.get(tokenId)?.size ?? 0;
  }

  /**
   * On a member: the lead said that one of its clients stopped working (off, revoked, expired; the client path's
   * take-back, M109 spec 04, decision 6). Held messages from it are taken back at their next check. The note is
   * kept {@link LEAD_OFF_KEEP_MS}, longer than any message is held, and at most {@link LEAD_OFF_MAX} notes.
   */
  noteLeadOff(lead: string, tokenId: string): void {
    if (!TOKEN_ID.test(tokenId)) return;
    const now = this.now();
    for (const [key, at] of this.leadOff) if (now - at > LEAD_OFF_KEEP_MS) this.leadOff.delete(key);
    this.leadOff.delete(`${lead}\n${tokenId}`);
    this.leadOff.set(`${lead}\n${tokenId}`, now);
    while (this.leadOff.size > LEAD_OFF_MAX) {
      const oldest = this.leadOff.keys().next().value;
      if (oldest === undefined) break;
      this.leadOff.delete(oldest);
    }
  }

  /** On a member: whether the lead said that client stopped working. */
  offByLead(lead: string, tokenId: string): boolean {
    const at = this.leadOff.get(`${lead}\n${tokenId}`);
    return at !== undefined && this.now() - at <= LEAD_OFF_KEEP_MS;
  }

  /** A token was revoked: its box goes, and every wait on it ends. */
  drop(tokenId: string): void {
    this.memory.delete(tokenId);
    const path = this.pathOf(tokenId);
    if (path !== null) rmSync(path, { force: true });
    this.wake(tokenId);
  }
}
