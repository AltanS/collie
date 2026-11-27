// The walky talky service: what the local socket (socket.ts) and the phone's routes (server.ts) both
// call. It builds a message from a request (cleans the body, names the sender, signs on a crew), hands
// it to delivery, and answers the reads: who is reachable, a pane's inbox, a message's receipts.
//
// Two kinds, by what the bridge proved (decision 3, hardened 2026-10-17). `agent`: the CLI ran inside a
// pane the bridge placed from the multiplexer's own markers in its environment. `operator`: a paired
// device, through `POST /api/walky`, and nothing else: the local socket refuses a send that names no
// pane, so the kind fails closed. The local uid can lie about its pane (decision 4); the docs say so.

import { hasViewHead } from "../../web/src/lib/agent-view/wire.ts";
import { clientAddress, isScopeAddress, isSelf, paneAddress, parseAddress, LOCAL_MEMBER, type WalkyAddress } from "./address.ts";
import { signMessage } from "./canonical.ts";
import { BODY_TOO_LONG, cleanBody } from "./clean.ts";
import { CANCELLED_BY_SENDER, DROPPED_BY_OWNER, isFanOut, isResting, sendIdOf, withoutAnsweredLegs, WalkyDeliverer, type DelivererDeps, type DeliverNow, type DeliverOptions, type SenderPane, type TakeBack, type WalkyPane } from "./deliver.ts";
import { sameInstance, type LogRecord, type WalkyLog } from "./log.ts";
import { withNames } from "./names.ts";
import { WalkyOff, type WalkyOffBy } from "./off.ts";
import { MEMBER_UNREACHABLE, NO_ADDRESS, type RefusalCounts } from "./refusals.ts";
import { CLIENT_INLINE_MAX, headerField, readSubject, UNANSWERED_WINDOW_MS, WALKY_LABEL_MAX, type WalkyEntry, type WalkyMessage, type WalkyReceipt, type WalkyReceiptState, type WalkyRecipient, type WalkySkipped, type WalkyTarget, type WalkyUnanswered, type WalkyVerified } from "./types.ts";

/** The receipt's reason for a client's message past {@link CLIENT_INLINE_MAX} in the inline form (M109 spec 04). */
export const CLIENT_INLINE_TOO_LONG = "over 1,000 characters: this machine types a program's message whole, so shorten it";

/** The receipt's reason for a walky body with a line that starts with an agent view's head (`bad_head`). */
export const WALKY_BAD_HEAD = "bad_head: a line starts with an agent view's head, which only that view sends; rewrite the line";

/**
 * A client as a message names it (M109 spec 04): the machine that holds its token, the token's public id and
 * its stored name. Built only from the token record the bridge admitted (or, on a crew member, from the lead's
 * label and the crew dial's own member id), never from a request body.
 */
export interface WalkyClientRef {
  /** The member id of the machine that holds the token: this bridge, or on a member its lead. Null: solo. */
  readonly home: string | null;
  readonly tokenId: string;
  readonly name: string;
}

/** Who is sending: an agent's pane, an operator by label, or a client by its token (M109 spec 04). */
export type WalkySenderRef =
  | { readonly kind: "agent"; readonly pane: WalkyPane }
  | { readonly kind: "operator"; readonly label: string }
  | { readonly kind: "client"; readonly client: WalkyClientRef };

export interface SendInput {
  readonly id: string;
  /** The address. A reply's address is the bridge's to fill: the replied-to message's sender. */
  readonly to: string | null;
  readonly body: string;
  readonly replyTo: string | null;
  /** M85: a scope or `all` also types into panes that rest. Absent: they get the inbox only. */
  readonly wake?: boolean;
  /** M98: the message may leave the sender's space. Signed on the message as `outside: true`. */
  readonly outside?: boolean;
  /**
   * M98 spec 07: the sender's subject as sent. {@link WalkyService.send} cleans it and refuses it past a
   * limit (`readSubject`, types.ts); `compose` takes it clean. Absent, null or empty after cleaning: none.
   */
  readonly subject?: string | null;
  /** M109 spec 04: a client's message in the inline form ({@link WalkyMessage.inline}). Read for a client only. */
  readonly inline?: boolean;
}

export type SendAnswer =
  | {
      readonly ok: true;
      readonly receipts: readonly WalkyReceipt[];
      /** The one pane the message went to, as `who` lists it, when this bridge knows it. */
      readonly target?: WalkyTarget;
      /** True when this bridge signed the message without its subject (M98 spec 07, types.ts `SUBJECT_LEFT_OUT`). */
      readonly subjectLeftOut?: true;
      /**
       * Who the message went to, as this bridge lists the pane: only for an agent's send to one pane address
       * that is no reply and was not refused, and only when this bridge can name the pane. The CLI prints it as `to:`.
       */
      readonly recipient?: WalkyRecipient;
      /**
       * A message from another agent session that waits for this pane's `reply`, in the same cases: the
       * newest, from the last 10 minutes, not from the recipient. The CLI prints it as `note:`. A notice, never a refusal.
       */
      readonly unanswered?: WalkyUnanswered;
    }
  | { readonly ok: false; readonly error: string };

/** A pane address, read. */
type PaneAddress = Extract<WalkyAddress, { kind: "pane" }>;

/** How long a member waits for its lead's list of the crew's panes to name the recipient of a send, so a slow lead never holds a send. */
export const RECIPIENT_LOOKUP_MS = 2000;

export interface WalkyServiceDeps extends DelivererDeps {
  /** This machine's name, as `who` prints it. */
  readonly machine: string;
  /** The PKCS#8 key behind this collie's crew certificate, or null (solo: nothing is signed). */
  readonly keyPem: () => string | null;
  // `remoteTargets` and `outcomesOnLead` sit on DelivererDeps (deliver.ts): a scope send reads them too (M75).
  /** On a member: its lead's member id, named in the `who` note. */
  readonly leadName?: () => string | null;
  /**
   * On a member (M98 spec 04): the crew's agent panes as its lead lists them, or null when the lead did
   * not answer (an older lead, no link, too slow). Absent: this bridge asks nobody.
   */
  readonly leadTargets?: () => Promise<readonly WalkyTarget[] | null>;
  /** On a lead: the shell panes the crew's members report, which a broadcast skips. */
  readonly remoteSkipped?: () => readonly WalkySkipped[];
  /** The off flags, `<stateDir>/walky/off.json` (M89). The host's `panes()` reads the same store. Absent: in memory. */
  readonly off?: WalkyOff;
  /**
   * On a member (M98 spec 07): whether its lead is KNOWN to run a release below 1.29.0, which cannot verify
   * a signed subject line. Then a message that may leave this machine is signed without its subject, and
   * the answer says so. Unknown is not older. Absent: never.
   */
  readonly leadOlderThanSubject?: () => boolean;
}

/** What `who` on a crew member adds below its own panes: the roster is the lead's, and the command to run there. */
export function whoElsewhereNote(lead: string | null): string {
  return `other machines: run \`collie walky who\` on the lead${lead === null ? "" : ` (${lead})`}, or use the phone`;
}

/**
 * One delivery of a scope send (M75), as `status` lists it under the parent: the message id. Each is a
 * receipt of its own, keyed `(id, target)` as every receipt is, so a reader of one receipt reads it
 * as before.
 */
export interface WalkyDelivery {
  /** The pane, `<member>/<pane>`; `<member>/all` for a member the lead could not reach. */
  readonly address: string;
  readonly member: string;
  /** The receipt's state, or `unreachable` for a member the lead could not reach. */
  readonly outcome: WalkyReceiptState | "unreachable";
  readonly reason?: string;
  /** The delivery's own id: the Send Protocol request id its pane's bridge types it under (`sendIdOf`). */
  readonly id: string;
}

/** A scope's totals: how many deliveries ended in each outcome. */
export type WalkyTotals = Record<string, number>;

/** What `status` adds for a scope send (M75): the deliveries under the parent, and its totals. */
export interface ScopeStatus {
  readonly deliveries: WalkyDelivery[];
  readonly totals: WalkyTotals;
}

/** A scope's deliveries and their totals per outcome, from the receipts `status` shows. */
export function deliveriesOf(receipts: readonly WalkyReceipt[]): ScopeStatus {
  const deliveries: WalkyDelivery[] = [];
  for (const receipt of receipts) {
    const address = parseAddress(receipt.target);
    if (address?.kind !== "pane" && address?.kind !== "member-all") continue;
    const unreachable = address.kind === "member-all" && receipt.state === "refused" && receipt.reason === MEMBER_UNREACHABLE;
    const base = { address: receipt.target, member: address.memberId, outcome: unreachable ? ("unreachable" as const) : receipt.state, id: sendIdOf(receipt.id, receipt.target) };
    deliveries.push(receipt.reason === undefined || unreachable ? base : { ...base, reason: receipt.reason });
  }
  const totals: WalkyTotals = {};
  for (const delivery of deliveries) totals[delivery.outcome] = (totals[delivery.outcome] ?? 0) + 1;
  return { deliveries, totals };
}

/** A message's receipts on this bridge, and the message itself when the log holds it. */
export interface WalkyStatus {
  readonly receipts: WalkyReceipt[];
  readonly message: WalkyMessage | null;
  /**
   * A scope send (M75): one line per delivery, and the parent's totals per outcome. Absent for any
   * other address, so an older reader of `receipts` reads the answer as before.
   */
  readonly deliveries?: WalkyDelivery[];
  readonly totals?: WalkyTotals;
  /**
   * The targets among `receipts` that are still `accepted` on another machine, on a member whose lead
   * holds their outcome until it pushes it back ({@link WalkyServiceDeps.outcomesOnLead}). Empty
   * everywhere else.
   */
  readonly elsewhere: string[];
}

/** What `cancel` answers a sender that is not the message's: the id is kept out, the caller prints it. */
export const NOT_THE_SENDER = "only the sender can cancel it";

/** A take-back's answer (M62 spec 03): one result per logged target, or why none was touched. */
/** What Deliver now answers: one target's end, or why nothing was asked. */
export type DeliverNowAnswer = { readonly ok: true; readonly result: DeliverNow } | { readonly ok: false; readonly error: string };

export type TakeBackAnswer = { readonly ok: true; readonly results: readonly TakeBack[] } | { readonly ok: false; readonly error: string };

/** Who asks to take a message back: the agent in a pane of this bridge, or the operator on a paired device. */
export type TakeBackRef = { readonly kind: "agent"; readonly pane: WalkyPane } | { readonly kind: "operator" };

/**
 * The sender block of a message, from the sender the bridge proved. A client's (M109 spec 04): its home
 * machine, its address `<home>/client~<id>`, no harness, no space, and the token's name as its label.
 */
function senderOf(sender: WalkySenderRef, memberId: string | null): WalkyMessage["from"] {
  switch (sender.kind) {
    case "agent":
      return { memberId, address: paneAddress(memberId, sender.pane.paneId, sender.pane.instance), harness: sender.pane.harness, label: sender.pane.label, space: sender.pane.space };
    case "operator":
      return { memberId, address: null, harness: null, label: headerField(sender.label, WALKY_LABEL_MAX), space: null };
    case "client":
      return { memberId: sender.client.home, address: clientAddress(sender.client.home, sender.client.tokenId), harness: null, label: headerField(sender.client.name, WALKY_LABEL_MAX), space: null };
    default: {
      const never: never = sender;
      throw new TypeError(`walky: an unknown sender ${String(never)}`);
    }
  }
}

/** A message with its newest receipt. */
function entryOf(message: WalkyMessage, receipt: WalkyReceipt): WalkyEntry {
  return { ...message, receipt };
}

/** How many audited sibling rows the service remembers before it starts over (one more audit line each). */
const MERGED_SEEN_MAX = 4096;

export class WalkyService {
  readonly deliverer: WalkyDeliverer;
  private readonly now: () => number;
  private readonly off: WalkyOff;
  /** The sibling rows already audited, as session, pane id and message id ({@link newSiblingRows}). */
  private readonly mergedSeen = new Set<string>();

  constructor(private readonly deps: WalkyServiceDeps) {
    this.deliverer = new WalkyDeliverer(deps);
    this.now = deps.now ?? Date.now;
    this.off = deps.off ?? new WalkyOff(null, this.now);
  }

  get log(): WalkyLog {
    return this.deps.log;
  }

  /** The pane at one place, or null. */
  paneAt(session: string, paneId: string): WalkyPane | null {
    return this.deps.host.panes().find((pane) => pane.session === session && pane.paneId === paneId) ?? null;
  }

  /** The instance token a pane of this bridge holds now, or null when no such pane is there. */
  instanceOf(session: string, paneId: string): string | null {
    return this.paneAt(session, paneId)?.instance ?? null;
  }

  /** Turn a pane's walky talky off or on (M89). Idempotent, and the last write wins. Answers the new value. */
  setOff(pane: WalkyPane, off: boolean, by: WalkyOffBy): boolean {
    return this.off.set(pane, off, by);
  }

  /** The address of a pane of this bridge, with its instance token when given (as `who` prints it). */
  addressOf(paneId: string, instance?: string | null): string {
    return paneAddress(this.deps.memberId, paneId, instance);
  }

  /**
   * The message a reply answers, as this bridge's log holds it (M62 hardening D): for an agent, one
   * that went to the agent's own pane; for the operator, one that reached a pane here, else any this
   * bridge logged. A lead logs the messages it routed or sent to a member's pane, and the phone shows
   * those on that pane (§21, added 2026-10-18). It must have come from a pane, which is where the reply
   * goes. Null: `unknown reply`, unless {@link elsewhereReply} lets the address carry it.
   */
  replyParent(replyTo: string, sender: WalkySenderRef): LogRecord | null {
    const records = this.deps.log.all(replyTo);
    const parent =
      sender.kind === "agent"
        ? records.find((record) => record.session === sender.pane.session && record.paneId === sender.pane.paneId && sameInstance(record.instance, sender.pane.instance))
        : (records.find((record) => record.session !== null) ?? records[0]);
    return parent === undefined || parent.message.from.address === null ? null : parent;
  }

  /**
   * Whether an operator's reply this log cannot place may go by its address (added 2026-10-18). The
   * phone shows a crew member's pane from that member's own log, so a message between two panes of that
   * member never reached this bridge. The reply then goes to the one pane its address names, on another
   * machine, with `replyTo` kept; that machine's log holds the message, and its bridge pins the reply to
   * the sender's pane as it does for its own (`replyPin` in deliver.ts). An agent's reply, a fan-out and
   * a pane on this machine still need this log's record.
   */
  private elsewhereReply(to: string | null, sender: WalkySenderRef): to is string {
    if (sender.kind !== "operator" || to === null) return false;
    const address = parseAddress(to);
    return address !== null && address.kind === "pane" && !isSelf(address.memberId, this.deps.memberId);
  }

  /** Build the message a request stands for: the body cleaned, the sender named, signed on a crew. */
  compose(input: SendInput & { readonly to: string }, sender: WalkySenderRef): WalkyMessage | null {
    const clean = cleanBody(input.body);
    if (clean.body === "") return null;
    const memberId = this.deps.memberId;
    const from = senderOf(sender, memberId);
    const base: WalkyMessage = { v: 1, id: input.id, kind: sender.kind, from, to: input.to, replyTo: input.replyTo, at: this.now(), body: clean.body, signer: null, signature: null };
    const woken: WalkyMessage = input.wake === true ? { ...base, wake: true } : base;
    const outside: WalkyMessage = input.outside === true ? { ...woken, outside: true } : woken;
    const inline: WalkyMessage = sender.kind === "client" && input.inline === true ? { ...outside, inline: true } : outside;
    const subject = readSubject(input.subject);
    const message: WalkyMessage = "subject" in subject && subject.subject !== null ? { ...inline, subject: subject.subject } : inline;
    const key = this.deps.keyPem();
    return key === null || memberId === null ? message : signMessage(message, key, memberId);
  }

  /** One send, from the socket or the phone. A reply goes to the stored sender of what it answers. */
  async send(input: SendInput, sender: WalkySenderRef, options: Pick<DeliverOptions, "budget"> = {}): Promise<SendAnswer> {
    let to = input.to;
    if (input.replyTo !== null) {
      const parent = this.replyParent(input.replyTo, sender);
      if (parent !== null) to = parent.message.from.address;
      else if (!this.elsewhereReply(input.to, sender)) return { ok: true, receipts: [this.deliverer.refusal(input.id, input.to ?? "-", "unknown reply")] };
    }
    if (to === null) return { ok: false, error: NO_ADDRESS };
    // Past the cap the send is refused, never cut: the receipt says why, and the count keeps it.
    if (cleanBody(input.body).cut) return { ok: true, receipts: [this.deliverer.refusal(input.id, to, BODY_TOO_LONG)] };
    // A client's message typed whole (M109 spec 04, decision 1) carries at most 1,000 characters, never cut.
    if (sender.kind === "client" && input.inline === true && [...cleanBody(input.body).body].length > CLIENT_INLINE_MAX) {
      return { ok: true, receipts: [this.deliverer.refusal(input.id, to, CLIENT_INLINE_TOO_LONG)] };
    }
    // The subject too (M98 spec 07): past a limit it is refused, never cut.
    const subject = readSubject(input.subject);
    if ("error" in subject) return { ok: true, receipts: [this.deliverer.refusal(input.id, to, subject.error)] };
    // One head, one door (agent views SECURITY rule 2): a walky message never carries a view's head.
    if (hasViewHead(input.body)) return { ok: true, receipts: [this.deliverer.refusal(input.id, to, WALKY_BAD_HEAD)] };
    // A subject never costs a message (M98 spec 07): a member whose lead cannot verify the subject line
    // signs the message without it when it may leave this machine, and the answer says so.
    const leftOut = subject.subject !== null && this.deps.leadOlderThanSubject?.() === true && !this.staysHere(to);
    const message = this.compose(leftOut ? { ...input, to, subject: null } : { ...input, to }, sender);
    if (message === null) return { ok: false, error: "empty body" };
    const from: SenderPane | null = sender.kind === "agent" ? { session: sender.pane.session, paneId: sender.pane.paneId, instance: sender.pane.instance } : null;
    const receipts = await this.deliverer.deliver(message, from, options.budget === undefined ? {} : { budget: options.budget });
    const target = this.targetOf(message.to);
    const answer: SendAnswer = target === null ? { ok: true, receipts } : { ok: true, receipts, target };
    const noted: SendAnswer = leftOut ? { ...answer, subjectLeftOut: true } : answer;
    // Neither line for an operator's send, a reply, a scope or `all`, or a send nobody got.
    if (sender.kind !== "agent" || input.replyTo !== null || parseAddress(message.to)?.kind !== "pane" || receipts.every((receipt) => receipt.state === "refused")) return noted;
    const recipient = await this.recipientOf(message.to, target);
    const unanswered = this.unansweredFor(sender.pane, message.to);
    const withRecipient: SendAnswer = recipient === null ? noted : { ...noted, recipient };
    return unanswered === null ? withRecipient : { ...withRecipient, unanswered };
  }

  /**
   * Who a send to one pane address reached, as `who` lists the pane (the row's NAME, SPACE and MACHINE), or null
   * for any other address or a pane this bridge cannot name. The pane is `target` when this machine lists it;
   * on a member, a pane of another machine is looked up in the lead's list of the crew, within
   * {@link RECIPIENT_LOOKUP_MS}: what the lead knows of it.
   */
  private async recipientOf(to: string, target: WalkyTarget | null): Promise<WalkyRecipient | null> {
    const address = parseAddress(to);
    if (address === null || address.kind !== "pane") return null;
    const row = target ?? (await this.leadRowOf(address));
    if (row === null) return null;
    const named = row.name === undefined ? {} : { name: row.name };
    return { ...named, space: row.space, machine: row.machine };
  }

  /** The row the lead lists for a pane address, or null: no lead to ask, no answer in time, or no such row. */
  private async leadRowOf(address: PaneAddress): Promise<WalkyTarget | null> {
    const ask = this.deps.leadTargets;
    if (ask === undefined || isSelf(address.memberId, this.deps.memberId)) return null;
    const sleep = this.deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
    const rows = await Promise.race([ask().catch(() => null), sleep(RECIPIENT_LOOKUP_MS).then(() => null)]);
    return rows?.find((row) => this.rowIsPane(row, address)) ?? null;
  }

  private rowIsPane(row: WalkyTarget, address: PaneAddress): boolean {
    const listed = parseAddress(row.address);
    return listed?.kind === "pane" && listed.memberId === address.memberId && listed.paneId === address.paneId && (address.instance === null || listed.instance === address.instance);
  }

  /**
   * The newest message from another agent session that this pane has not answered with `reply`, from the last
   * 10 minutes ({@link UNANSWERED_WINDOW_MS}), or null. The recipient of the send being made never counts as
   * "another session": the sender is writing to it already.
   */
  private unansweredFor(pane: WalkyPane, to: string): WalkyUnanswered | null {
    const record = this.deps.log.newestUnanswered(pane, this.now() - UNANSWERED_WINDOW_MS, (from) => this.samePane(from, to));
    const address = record?.message.from.address;
    if (record === null || address === undefined || address === null) return null;
    const name = this.targetOf(address)?.name;
    return { id: record.message.id, from: name ?? address };
  }

  /** Whether two pane addresses name one pane: the same member (`local` is this one), pane id, and instance when both carry one. */
  private samePane(a: string, b: string): boolean {
    const left = parseAddress(a);
    const right = parseAddress(b);
    if (left?.kind !== "pane" || right?.kind !== "pane") return false;
    const member = (id: string): string => (isSelf(id, this.deps.memberId) ? LOCAL_MEMBER : id);
    if (member(left.memberId) !== member(right.memberId) || left.paneId !== right.paneId) return false;
    return left.instance === null || right.instance === null || left.instance === right.instance;
  }

  /** Whether an address names only this machine: one of its panes, or its own `<member>/all`. */
  private staysHere(to: string): boolean {
    const address = parseAddress(to);
    if (address?.kind === "pane" || address?.kind === "member-all") return isSelf(address.memberId, this.deps.memberId);
    return false;
  }

  /**
   * The one pane an address names, as `who` lists it, or null (a fan-out, or a pane this bridge cannot
   * see). A bare address matches the listed pane with that id; one with a token, that instance only.
   */
  private targetOf(to: string): WalkyTarget | null {
    const address = parseAddress(to);
    if (address === null || address.kind !== "pane") return null;
    const member = isSelf(address.memberId, this.deps.memberId) ? (this.deps.memberId ?? LOCAL_MEMBER) : address.memberId;
    return (
      this.who().find((target) => {
        const listed = parseAddress(target.address);
        return listed?.kind === "pane" && listed.memberId === member && listed.paneId === address.paneId && (address.instance === null || listed.instance === address.instance);
      }) ?? null
    );
  }

  /**
   * One message a crew hop brought: from a member to this lead, or from the lead to this member
   * (bridge/walky/crew.ts checked its signature first). It reaches this machine's panes, and on a
   * lead it is routed on to the members it names; `verified` says how its sender was known.
   */
  async receive(message: WalkyMessage, verified: WalkyVerified, localOnly: boolean, via?: string, pane?: string): Promise<WalkyReceipt[]> {
    // A crew hop's message is held to the head rule too: a member built before it may still send one.
    if (hasViewHead(message.body)) return [this.deliverer.refusal(message.id, message.to, WALKY_BAD_HEAD, verified)];
    const options = via === undefined ? { verified, localOnly } : { verified, localOnly, via };
    return this.deliverer.deliver(message, null, pane === undefined ? options : { ...options, pane });
  }

  /** The line `who` prints below this machine's targets, or null when it lists the whole crew. */
  whoNote(): string | null {
    return this.deps.outcomesOnLead === true ? whoElsewhereNote(this.deps.leadName?.() ?? null) : null;
  }

  /**
   * What `collie walky who` lists (M98 spec 04). On a lead or a solo install: {@link WalkyService.who} and
   * the note. On a member: this machine's panes as they are now, then every other machine's panes as the
   * lead lists them, so the list agrees with what `send here` reaches, and no note. When the lead does not
   * answer, this machine's panes and the note it always printed.
   */
  async whoCrew(): Promise<{ readonly targets: WalkyTarget[]; readonly note: string | null }> {
    const local = this.who();
    const lead = this.deps.leadTargets === undefined ? null : await this.deps.leadTargets().catch(() => null);
    if (lead === null) return { targets: local, note: this.whoNote() };
    const own = this.deps.memberId ?? LOCAL_MEMBER;
    return { targets: [...local, ...lead.filter((target) => target.memberId !== own)], note: null };
  }

  /**
   * The panes a broadcast does not type into by default: this machine's shell panes and, since M85, its
   * agent panes that rest ({@link isResting}); then what a lead knows of its members. `reason` says which.
   */
  skipped(): WalkySkipped[] {
    const memberId = this.deps.memberId ?? LOCAL_MEMBER;
    const now = this.now();
    const local = this.deps.host.panes().flatMap((pane): WalkySkipped[] => {
      const reason = !pane.agent ? "shell" : isResting(pane, now) ? "resting" : null;
      if (reason === null) return [];
      return [{ address: this.addressOf(pane.paneId), memberId, machine: this.deps.machine, label: pane.label, reason }];
    });
    return [...local, ...(this.deps.remoteSkipped?.() ?? [])];
  }

  /** Count a refusal that wrote no receipt (a socket send that named no pane). */
  noteRefusal(reason: string): void {
    this.deliverer.noteRefusal(reason);
  }

  /** How many messages this bridge refused, per reason, and since when. */
  refusals(): RefusalCounts {
    return this.deliverer.refusalCounts();
  }

  /** Every reachable target: this machine's agent panes, then what the crew seam adds. */
  who(): WalkyTarget[] {
    const memberId = this.deps.memberId ?? LOCAL_MEMBER;
    const local = this.deps.host
      .panes()
      .filter((pane) => pane.agent)
      .map((pane) => this.targetRow(pane, memberId));
    return [...local, ...(this.deps.remoteTargets?.() ?? [])];
  }

  /** One pane of this bridge as `who` lists it. `walky` is there only while the session is off (M89). */
  private targetRow(pane: WalkyPane, memberId: string): WalkyTarget {
    const base: WalkyTarget = { address: this.addressOf(pane.paneId, pane.instance), memberId, machine: this.deps.machine, harness: pane.harness, label: pane.label, state: pane.state, space: pane.space };
    const target = withNames(base, pane);
    return pane.off ? { ...target, walky: "off" } : target;
  }

  /**
   * A pane instance's unread messages, oldest first, each with its newest receipt. `all`: every
   * message that reached the instance, newest first (a record from before instances counts too).
   * Only a received message is ever unread; what the pane sent is in {@link paneList}.
   */
  inbox(session: string, paneId: string, instance: string, all: boolean, limit = 50): WalkyEntry[] {
    if (all) return this.deps.log.forPane(session, paneId, instance, limit);
    return this.deps.log.inbox(session, paneId, instance).map((message) => {
      const target = this.addressOf(paneId);
      const receipt = this.deps.log.get(message.id, target)?.receipt ?? { id: message.id, target, state: "inbox-only", verified: "local", at: message.at, by: this.deliverer.by };
      return entryOf(message, receipt);
    });
  }

  /**
   * The phone's list for one pane instance (`GET /api/pane/:id/walky`), newest first, each with its
   * newest receipt: what reached the pane and what the pane sent (added 2026-10-18), so the phone can
   * show the receipt of an agent's own message. `collie walky inbox --all` stays the received ones.
   */
  paneList(session: string, paneId: string, instance: string, limit: number): WalkyEntry[] {
    return this.deps.log.forPane(session, paneId, instance, limit, true);
  }

  /**
   * The rows of a pane's list that a sibling instance recorded (siblings.ts) and no earlier list of
   * that pane held: what the route writes its one audit line about. A pane polls its list every few
   * seconds, so a line for every answer that merged a row would fill the audit log with reads and
   * rotate the writes out of it; one per newly merged row set keeps the trail.
   */
  newSiblingRows(session: string, paneId: string, entries: readonly WalkyEntry[]): WalkyEntry[] {
    const fresh = entries.filter((entry) => entry.recordedBy !== undefined && !this.mergedSeen.has(`${session}\u0000${paneId}\u0000${entry.id}`));
    if (this.mergedSeen.size + fresh.length > MERGED_SEEN_MAX) this.mergedSeen.clear();
    for (const entry of fresh) this.mergedSeen.add(`${session}\u0000${paneId}\u0000${entry.id}`);
    return fresh;
  }

  /**
   * One message by id, as `collie walky inbox <id>` reads it. In a pane: only a message that went to
   * that pane instance. Outside one (the operator's own terminal): the first record of the id on this bridge.
   */
  one(id: string, pane: { readonly session: string; readonly paneId: string; readonly instance: string } | null): WalkyEntry | null {
    const records = this.deps.log.all(id);
    const record =
      pane === null ? records[0] : records.find((held) => held.session === pane.session && held.paneId === pane.paneId && sameInstance(held.instance, pane.instance));
    return record === undefined ? null : entryOf(record.message, record.receipt);
  }

  /** Every message on this bridge, newest first (the operator's `inbox --all` outside a pane). */
  newest(limit = 50): WalkyEntry[] {
    return this.deps.log.newest(limit).map((record) => entryOf(record.message, record.receipt));
  }

  /** A message's receipts on this bridge, and the message itself when the log holds it. */
  status(id: string): WalkyStatus {
    const records = this.deps.log.all(id);
    // A fan-out's own line (`all`, `<member>/all`) is the receipt written before the crew was asked;
    // once the panes it reached have receipts of their own, those are the answer. A fan-out line that
    // left `accepted` is an answer of its own (a member that refused the whole leg, a crew leg that
    // ended `unknown`), so it stays.
    const panes = records.filter((record) => !isFanOut(record.target) || record.receipt.state !== "accepted");
    // A `<member>/all` leg whose panes answer for it (a slow member's report) is not shown twice.
    const shown = withoutAnsweredLegs((panes.length > 0 ? panes : records).map((record) => record.receipt));
    const self = this.deps.memberId;
    const elsewhere =
      this.deps.outcomesOnLead === true
        ? shown
            .filter((receipt) => receipt.state === "accepted")
            .filter((receipt) => {
              const address = parseAddress(receipt.target);
              return address !== null && (address.kind === "pane" || address.kind === "member-all") && address.memberId !== self && address.memberId !== LOCAL_MEMBER;
            })
            .map((receipt) => receipt.target)
        : [];
    const message = records[0]?.message ?? null;
    if (message === null || !isScopeAddress(parseAddress(message.to))) return { receipts: shown, message, elsewhere };
    return { receipts: shown, message, elsewhere, ...deliveriesOf(shown) };
  }

  /**
   * The sender takes a held message back (M62 spec 03, decision 1 and 5): `collie walky cancel <id>`
   * from the pane that sent it, or the phone's `POST /api/walky/<id>/cancel` for an operator's message.
   * An agent proves it is the sender as a send does, by the pane the mux markers place: its address
   * must be the message's `from.address`, token and all, so a new session in the same pane cannot
   * cancel the old one's message. An operator message belongs to the paired devices as a whole. A
   * fan-out is taken back target by target; each answers for itself.
   */
  cancel(id: string, by: TakeBackRef): TakeBackAnswer {
    const records = this.deps.log.all(id);
    const message = records[0]?.message;
    if (message === undefined) return { ok: false, error: `no message ${id} on this machine` };
    const mine = by.kind === "agent" ? message.from.address !== null && message.from.address === this.addressOf(by.pane.paneId, by.pane.instance) : message.kind === "operator";
    if (!mine) {
      this.deliverer.noteRefusal("not the sender");
      return { ok: false, error: NOT_THE_SENDER };
    }
    return { ok: true, results: records.map((record) => this.deliverer.takeBack(record, CANCELLED_BY_SENDER)) };
  }

  /**
   * The pane's owner drops a message held for the pane (M62 spec 03, decision 3): the phone's
   * `POST /api/pane/<pane>/walky/<id>/drop`, on the machine that owns the pane. Only the records placed
   * on that pane instance are touched; a message to another pane under the same id is not.
   */
  drop(id: string, pane: { readonly session: string; readonly paneId: string; readonly instance: string }): TakeBackAnswer {
    const records = this.deps.log.all(id).filter((record) => record.session === pane.session && record.paneId === pane.paneId && sameInstance(record.instance, pane.instance));
    if (records.length === 0) return { ok: false, error: `no message ${id} for this pane` };
    return { ok: true, results: records.map((record) => this.deliverer.takeBack(record, DROPPED_BY_OWNER)) };
  }

  /**
   * Deliver now (M99 spec 05, decision of 2026-11-13): the pane's owner hands one message held for their
   * draft to the agent by data, on the machine that owns the pane, with the same right as {@link drop}.
   * Only the record placed on that pane instance is asked for.
   */
  async deliverNow(id: string, pane: { readonly session: string; readonly paneId: string; readonly instance: string }): Promise<DeliverNowAnswer> {
    const record = this.deps.log.all(id).find((candidate) => candidate.session === pane.session && candidate.paneId === pane.paneId && sameInstance(candidate.instance, pane.instance));
    if (record === undefined) return { ok: false, error: `no message ${id} for this pane` };
    return { ok: true, result: await this.deliverer.deliverNow(record) };
  }

  /** Mark messages read for a pane instance: the ids, or all of them. */
  ack(session: string, paneId: string, instance: string, ids: readonly string[] | null): number {
    return this.deps.log.ack(session, paneId, instance, ids);
  }
}
