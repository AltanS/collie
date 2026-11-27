// The ONE file under bridge/walky/ that reads an unvalidated value: a request line on the local
// socket, a phone's POST body, and the log and inbox files on disk. Every reader is total over
// garbage: there is no input for which one throws, and a field that fails its rule fails the record.

import type { JsonObject, JsonValue } from "../json.ts";
import { AGENT_SESSION_ID, readMarkers } from "../beacon/parse.ts";
import type { BeaconMarker } from "../beacon/types.ts";
import { asJsonBoolean, asJsonNumber, asJsonObject, asJsonString } from "../../web/src/lib/json.ts";
import { MEMBER_ID_RE } from "../crew/identity.ts";
import { HILL_ASK_CANCEL_MAX, HILL_ID_RE, isHillCrewState, type HillCrewState } from "../../web/src/lib/hill/wire.ts";
import type { AskRemindEvent } from "../hill/remind.ts";
import { HILL_BAD_ID } from "../hill/parse.ts";
import { isTrickId } from "../../web/src/lib/tricks/schema.ts";
import { isClientAddress, LOCAL_MEMBER, parseAddress } from "./address.ts";
import { bounded, withNames, type WalkyNames } from "./names.ts";
import type { WalkySpace } from "./space.ts";
import { BAD_ACK_IDS, BAD_MESSAGE_ID, BAD_REQUEST_LINE, bodyOverRaw, NO_ADDRESS, unknownOp, unreadAddress } from "./refusals.ts";
import {
  BORDER_VERDICTS,
  isCleanSubject,
  isPrintableAscii,
  RECEIPT_REASON_MAX,
  RECEIPT_STATES,
  SEND_ID,
  WALKY_ID,
  type WalkyKind,
  type WalkyMessage,
  type WalkyReceipt,
  type WalkyReceiptState,
  type WalkySender,
  type WalkyTarget,
  type WalkyVerified,
} from "./types.ts";

/** The longest request line the socket reads. A body of 4,000 characters fits many times over. */
export const WALKY_LINE_MAX = 64 * 1024;

/**
 * The longest `trick.propose` line (crew slice 8): a trick's files, at most 5 MB, written as base64 (about
 * 6.7 MB), with up to 300 paths and the frame. The socket reads this much only for a line that opens with
 * {@link PROPOSE_LINE_PREFIX}, at most two at a time.
 */
export const PROPOSE_LINE_MAX = 8 * 1024 * 1024;
/** How a `trick.propose` line opens, as `collie trick propose` writes it: the socket raises its cap for it. */
export const PROPOSE_LINE_PREFIX = '{"op":"trick.propose",';

/** The longest raw body a request may carry before cleaning. Longer is refused, not cut. */
export const RAW_BODY_MAX = 32 * 1024;

function text(row: JsonObject, key: string): string | null {
  return asJsonString(row[key]) ?? null;
}

function textOrNull(row: JsonObject, key: string): string | null | undefined {
  if (row[key] === null) return null;
  return asJsonString(row[key]);
}

export function isWalkyId(value: string | null | undefined): value is string {
  return value !== null && value !== undefined && WALKY_ID.test(value);
}

/** The longest space key or label a message may carry (M98). A space name is far shorter. */
export const WALKY_SPACE_MAX = 1024;

/** The separator of an unnamed space key (space.ts). */
const UNNAMED_SEPARATOR = "\u0000";

/**
 * A sender's space (M98) as the wire or the log carries it: the space, null (an operator's), undefined
 * when the field is absent (a bridge before 1.29.0), or false when it is there and not one. A space is
 * `{ key, named, label }`, both strings within {@link WALKY_SPACE_MAX}. `named` must be the key's form:
 * a named key holds no NUL, an unnamed key is `<member id>\u0000<space id>` with one NUL and a member
 * id before it (space.ts `spaceOf`). Whose member id it is, is the crew check's (crew.ts).
 */
export function readSpace(value: JsonValue | undefined): WalkySpace | null | undefined | false {
  if (value === undefined) return undefined;
  if (value === null) return null;
  const row = asJsonObject(value);
  if (row === undefined) return false;
  const key = asJsonString(row.key);
  const named = asJsonBoolean(row.named);
  const label = asJsonString(row.label);
  if (key === undefined || named === undefined || label === undefined) return false;
  if (key === "" || key.length > WALKY_SPACE_MAX || label.length > WALKY_SPACE_MAX) return false;
  const parts = key.split(UNNAMED_SEPARATOR);
  if (named && parts.length !== 1) return false;
  if (!named && (parts.length !== 2 || !(parts[0] === LOCAL_MEMBER || MEMBER_ID_RE.test(parts[0]!)))) return false;
  return { key, named, label };
}

function readSender(value: JsonValue | undefined): WalkySender | null {
  const row = asJsonObject(value);
  if (row === undefined) return null;
  const memberId = textOrNull(row, "memberId");
  const address = textOrNull(row, "address");
  const harness = textOrNull(row, "harness");
  const label = text(row, "label");
  const space = readSpace(row.space);
  if (memberId === undefined || address === undefined || harness === undefined || label === null || space === false) return null;
  // A pane's address, or a client's (M109 spec 04); which one fits the kind is `readMessage`'s check.
  const at = address === null ? null : parseAddress(address);
  if (address !== null && at?.kind !== "pane" && at?.kind !== "client") return null;
  if (harness !== null && !/^[a-z0-9][a-z0-9._-]{0,31}$/u.test(harness)) return null;
  const sender: WalkySender = { memberId, address, harness, label: label.slice(0, 200) };
  // Absent stays absent: a message from an older bridge has no space, and its canonical string no line.
  return space === undefined ? sender : { ...sender, space };
}

/** A message as the log stored it, or as a crew hop carries it (spec 03). Null when any field fails. */
export function readMessage(value: JsonValue | undefined): WalkyMessage | null {
  const row = asJsonObject(value);
  if (row === undefined || row.v !== 1) return null;
  const id = text(row, "id");
  const kindText = text(row, "kind");
  const kind: WalkyKind | null = kindText === "agent" || kindText === "operator" || kindText === "client" ? kindText : null;
  const from = readSender(row.from);
  const to = text(row, "to");
  const replyTo = textOrNull(row, "replyTo");
  const at = asJsonNumber(row.at);
  const body = text(row, "body");
  const signer = textOrNull(row, "signer");
  const signature = textOrNull(row, "signature");
  if (!isWalkyId(id) || kind === null || from === null || to === null || parseAddress(to) === null) return null;
  // A client's address only on a client's message, and every client's message names one, with no harness
  // and no space (M109 spec 04). Anything else fails the record: a kind is what decides how it is typed.
  if ((kind === "client") !== isClientAddress(from.address)) return null;
  if (kind === "client" && (from.harness !== null || (from.space !== undefined && from.space !== null))) return null;
  // A client's message never names a client as its target: a program writes to a session.
  if (kind === "client" && parseAddress(to)?.kind !== "pane") return null;
  if (replyTo === undefined || (replyTo !== null && !isWalkyId(replyTo))) return null;
  if (at === undefined || !Number.isSafeInteger(at) || body === null || signer === undefined || signature === undefined) return null;
  const message: WalkyMessage = { v: 1, id, kind, from, to, replyTo, at, body, signer, signature };
  // The subject (M98 spec 07): absent, or exactly a clean subject. Anything else fails the record: a
  // subject is typed into a box, and a signed one cannot be cleaned here without breaking the signature.
  const subject = row.subject === undefined ? undefined : (asJsonString(row.subject) ?? null);
  if (subject === null || (subject !== undefined && !isCleanSubject(subject))) return null;
  const woken: WalkyMessage = asJsonBoolean(row.wake) === true ? { ...message, wake: true } : message;
  const outside: WalkyMessage = asJsonBoolean(row.outside) === true ? { ...woken, outside: true } : woken;
  // The inline form (M109 spec 04): only a literal true, and only on a client's message.
  const inline: WalkyMessage = kind === "client" && row.inline === true ? { ...outside, inline: true } : outside;
  return subject === undefined ? inline : { ...inline, subject };
}

const VERIFIED: readonly WalkyVerified[] = ["origin", "lead", "local", "none"];

/** A receipt as the log stored it. */
export function readReceipt(value: JsonValue | undefined): WalkyReceipt | null {
  const row = asJsonObject(value);
  if (row === undefined) return null;
  const id = text(row, "id");
  const target = text(row, "target");
  const stateText = text(row, "state");
  const state: WalkyReceiptState | undefined = RECEIPT_STATES.find((candidate) => candidate === stateText);
  const verifiedText = text(row, "verified");
  const verified = VERIFIED.find((candidate) => candidate === verifiedText);
  const at = asJsonNumber(row.at);
  const by = text(row, "by");
  // `by` names a member (or `solo`), or is the log's own `-` for a line it rebuilt (log.ts).
  if (!isWalkyId(id) || target === null || state === undefined || verified === undefined || at === undefined || by === null) return null;
  if (by !== "-" && !MEMBER_ID_RE.test(by)) return null;
  const receipt: WalkyReceipt = { id, target, state, verified, at, by };
  // A receipt crosses machines and is printed into an agent's terminal: a reason that is not short
  // printable ASCII, or a send id not in `sendIdOf`'s form, is dropped, and the receipt still reads.
  const rawReason = text(row, "reason");
  const reason = rawReason !== null && rawReason !== "" && rawReason.length <= RECEIPT_REASON_MAX && isPrintableAscii(rawReason) ? rawReason : null;
  const rawSendId = text(row, "sendId");
  const sendId = rawSendId !== null && SEND_ID.test(rawSendId) ? rawSendId : null;
  const withReason = reason === null ? receipt : { ...receipt, reason };
  const withSend = sendId === null ? withReason : { ...withReason, sendId };
  // How the message passed the space border (M98): one of the five words, or dropped.
  const via = BORDER_VERDICTS.find((candidate) => candidate === row.via);
  const withVia = via === undefined ? withSend : { ...withSend, via };
  // Deliver now (spec 05): only a literal true on an end that may follow it.
  return row.overDraft === true && (state === "delivered" || state === "unknown") ? { ...withVia, overDraft: true } : withVia;
}

// ── The local socket's requests ──────────────────────────────────────────────────────────────────

export type WalkyOp = "send" | "inbox" | "who" | "status" | "ack" | "cancel" | "off" | "on" | "pane" | HillOp | "trick.propose" | ViewOp;

/** What a `hill.state` request with a word that is no crew state is refused with. */
export const HILL_BAD_CREW_STATE = "bad request: the crew state is here, quiet or away";

/** The hill's operations (M96), beside walky's own. Added, never a change to one of them. */
export type HillOp = "hill.post" | "hill.status" | "hill.withdraw" | "hill.list" | "hill.clear" | "hill.state" | "hill.spoken.clear" | AskOp;

/** The ops of `collie walky ask` (Asks, 2026-11-22), beside the hill's. Added, never a change to one of them. */
export type AskOp = "ask.post" | "ask.list" | "ask.status" | "ask.cancel" | "ask.remind";

/** What an `ask.cancel` whose `ids` is not a list of 1 to 5 ids is refused with. */
export const ASK_BAD_CANCEL_IDS = `bad request: cancel names 1 to ${String(HILL_ASK_CANCEL_MAX)} ask ids`;
/** What an `ask.remind` that names no event this bridge knows is refused with. */
export const ASK_BAD_REMIND = "bad request: remind names a prompt or a start";
/** The longest prompt hash and start source an `ask.remind` may carry. */
const ASK_REMIND_FIELD_MAX = 128;

/** What an `ask.cancel` with a reason that is no text is refused with. */
export const ASK_BAD_BECAUSE = "bad request: --because is text";

export type WalkyRequest =
  | {
      readonly op: "send";
      readonly markers: readonly BeaconMarker[];
      readonly id: string;
      readonly to: string | null;
      readonly body: string;
      readonly replyTo: string | null;
      readonly wake: boolean;
      /** M98: the message may leave the sender's space. Absent or anything but `true` reads as false. */
      readonly outside: boolean;
      /** M98 spec 07: the sender's subject as sent, not yet cleaned or checked (the service does both). Null when absent. */
      readonly subject: string | null;
    }
  | { readonly op: "inbox"; readonly markers: readonly BeaconMarker[]; readonly all: boolean; readonly ack: boolean; readonly id: string | null }
  | { readonly op: "who" | "off" | "on" | "pane"; readonly markers: readonly BeaconMarker[] }
  | { readonly op: "status"; readonly markers: readonly BeaconMarker[]; readonly id: string }
  | { readonly op: "ack"; readonly markers: readonly BeaconMarker[]; readonly ids: readonly string[] | null }
  | { readonly op: "cancel"; readonly markers: readonly BeaconMarker[]; readonly id: string }
  // The hill (M96): a post's fields are read by bridge/hill/parse.ts, which owns their shape.
  | { readonly op: "hill.post"; readonly markers: readonly BeaconMarker[]; readonly fields: JsonObject }
  | { readonly op: "hill.status" | "hill.withdraw"; readonly markers: readonly BeaconMarker[]; readonly id: string }
  | { readonly op: "hill.list"; readonly markers: readonly BeaconMarker[] }
  // Clear every closed decision, from the person's terminal: it names no pane and no id.
  | { readonly op: "hill.clear"; readonly markers: readonly BeaconMarker[] }
  // The second Clear (1.29.0): withdraw and clear the open cards answered in the session. A new op, not a
  // flag on `hill.clear`, so a bridge before it refuses it as unknown instead of clearing the closed ones.
  | { readonly op: "hill.spoken.clear"; readonly markers: readonly BeaconMarker[] }
  // The crew state (1.29.0): a read with no `state`, a person's write with one. A new op, so a bridge
  // before it answers it as unknown and never takes a write it cannot read.
  | { readonly op: "hill.state"; readonly markers: readonly BeaconMarker[]; readonly state: HillCrewState | null }
  // Asks (2026-11-22): a post's fields are read by bridge/hill/parse.ts, with its `ask` field required.
  | { readonly op: "ask.post"; readonly markers: readonly BeaconMarker[]; readonly fields: JsonObject }
  | { readonly op: "ask.list"; readonly markers: readonly BeaconMarker[] }
  | { readonly op: "ask.status"; readonly markers: readonly BeaconMarker[]; readonly id: string }
  // `ids` (1 to 5) from a CLI of Asks build 2; a single `id` from an older one, answered as before (`single`).
  | { readonly op: "ask.cancel"; readonly markers: readonly BeaconMarker[]; readonly ids: readonly string[]; readonly single: boolean; readonly answered: boolean; readonly because: string | null }
  // The reminder that rides on the prompt (.adr/0178), asked by `collie beacon asks`.
  | { readonly op: "ask.remind"; readonly markers: readonly BeaconMarker[]; readonly event: AskRemindEvent }
  // A trick handed to the lead (crew slice 8): its fields are read by bridge/tricks/propose-wire.ts.
  | { readonly op: "trick.propose"; readonly markers: readonly BeaconMarker[]; readonly fields: JsonObject }
  // Agent views: every op names the trick (`trick`, a trick id) whose view it writes or reads. The
  // fields of a show, a start and a block op are read by bridge/agent-view/, which owns their shape.
  // `session` is the address the caller names with `--session`, or null: the bridge checks it against
  // the pane the markers placed and never takes it in their place. There is no `on` and no `off`: only
  // the person turns a view on or off, on the phone (agent views SECURITY N9).
  | { readonly op: "trick.view.show" | "trick.view.start" | "trick.view.clear" | ViewBlockOp; readonly markers: readonly BeaconMarker[]; readonly trick: string; readonly session: string | null; readonly fields: JsonObject }
  | { readonly op: "trick.view.status" | "trick.view.help"; readonly markers: readonly BeaconMarker[]; readonly trick: string; readonly session: string | null };

/** The agent view operations, beside walky's own and the hill's. Added, never a change to one of them. */
export type ViewOp = "trick.view.start" | "trick.view.show" | "trick.view.clear" | "trick.view.status" | "trick.view.help" | ViewBlockOp;

/** The agent view block operations (a screen is a list of blocks). */
export type ViewBlockOp = "trick.view.set" | "trick.view.pending" | "trick.view.remove" | "trick.view.keep" | "trick.view.choice";

/** The sentence a view op without a readable trick id is refused with. */
export const VIEW_BAD_TRICK = "an agent view op names its trick: `trick` is a trick id";

/** Whether a request is one of the agent view block operations, which carry fields. */
export function isViewBlockOp(op: string | null): op is ViewBlockOp {
  return op === "trick.view.set" || op === "trick.view.pending" || op === "trick.view.remove" || op === "trick.view.keep" || op === "trick.view.choice";
}

/** Whether a request is one of the agent view operations. */
export function isViewOp(op: string | null): op is ViewOp {
  return op === "trick.view.start" || op === "trick.view.show" || op === "trick.view.clear" || op === "trick.view.status" || op === "trick.view.help" || isViewBlockOp(op);
}

/** Whether a request is one of the hill's operations (M96). */
export function isHillOp(op: string | null): op is HillOp {
  return op === "hill.post" || op === "hill.status" || op === "hill.withdraw" || op === "hill.list" || op === "hill.clear" || op === "hill.state" || op === "hill.spoken.clear" || isAskOp(op);
}

/**
 * The event of an `ask.remind`: `{ event: "prompt", promptHash: <hex> | null, at: <ms> }` or
 * `{ event: "start", source: <text> }`, each with an optional `sessionId`. Null when it is neither.
 */
function readRemindEvent(row: JsonObject): AskRemindEvent | null {
  // The agent session the hook's payload named: optional, and one that is not the shape reads as none.
  const raw = asJsonString(row.sessionId);
  const sessionId = raw !== undefined && AGENT_SESSION_ID.test(raw) ? raw : null;
  if (row.event === "prompt") {
    const at = asJsonNumber(row.at);
    if (at === undefined || !Number.isFinite(at)) return null;
    const hash = row.promptHash === undefined || row.promptHash === null ? null : asJsonString(row.promptHash);
    if (hash === undefined || (hash !== null && (hash === "" || hash.length > ASK_REMIND_FIELD_MAX))) return null;
    return { kind: "prompt", hash, at, sessionId };
  }
  if (row.event === "start") {
    const source = asJsonString(row.source);
    if (source === undefined || source.length > ASK_REMIND_FIELD_MAX) return null;
    return { kind: "start", source, sessionId };
  }
  return null;
}

/** Whether a request is one of the ask ops (Asks, 2026-11-22). */
export function isAskOp(op: string | null): op is AskOp {
  return op === "ask.post" || op === "ask.list" || op === "ask.status" || op === "ask.cancel" || op === "ask.remind";
}

/**
 * One request line read, or why it is not one (added 2026-10-30). An unread request keeps the markers
 * it carried when they parse: a bridge whose panes they do not name answers `not here`, so the CLI asks
 * the next bridge instead of stopping at one that cannot read a newer request. The reason opens with
 * `bad request:` and names what failed (refusals.ts).
 */
export type WalkyRequestRead =
  | { readonly ok: true; readonly request: WalkyRequest }
  | { readonly ok: false; readonly markers: readonly BeaconMarker[]; readonly reason: string };

function unread(reason: string, markers: readonly BeaconMarker[] = []): WalkyRequestRead {
  return { ok: false, markers, reason };
}

function done(request: WalkyRequest): WalkyRequestRead {
  return { ok: true, request };
}

/** One request line: `v` must be 1; an unknown op, a bad id or a bad address fails with its reason. */
export function readWalkyRequest(line: string, max: number = WALKY_LINE_MAX): WalkyRequestRead {
  if (line.length > max) return unread(BAD_REQUEST_LINE);
  let parsed: JsonValue;
  try {
    // SAFETY: `JSON.parse` output IS a JsonValue by construction.
    parsed = JSON.parse(line) as JsonValue;
  } catch {
    return unread(BAD_REQUEST_LINE);
  }
  const row = asJsonObject(parsed);
  if (row === undefined) return unread(BAD_REQUEST_LINE);
  const markers = readMarkers(row.markers);
  if (row.v !== 1) return unread(BAD_REQUEST_LINE, markers);
  const op = text(row, "op");
  if (op === "who" || op === "off" || op === "on" || op === "pane") return done({ op, markers });
  if (op === "status" || op === "cancel") {
    const id = text(row, "id");
    return isWalkyId(id) ? done({ op, markers, id }) : unread(BAD_MESSAGE_ID, markers);
  }
  if (op === "inbox") {
    const id = textOrNull(row, "id") ?? null;
    if (id !== null && !isWalkyId(id)) return unread(BAD_MESSAGE_ID, markers);
    return done({ op, markers, all: asJsonBoolean(row.all) === true, ack: asJsonBoolean(row.ack) === true, id });
  }
  if (op === "ack") {
    if (row.ids === null || row.ids === undefined) return done({ op, markers, ids: null });
    if (!Array.isArray(row.ids) || row.ids.length > 200) return unread(BAD_ACK_IDS, markers);
    const ids = row.ids.map((entry) => asJsonString(entry) ?? null);
    return ids.every((id) => isWalkyId(id)) ? done({ op, markers, ids: ids.filter((id): id is string => id !== null) }) : unread(BAD_MESSAGE_ID, markers);
  }
  // The hill (M96). A bridge built without it answers these as it answers any op it does not know.
  if (op === "hill.post") return done({ op, markers, fields: row });
  if (op === "hill.status" || op === "hill.withdraw") {
    const id = text(row, "id");
    return id !== null && HILL_ID_RE.test(id) ? done({ op, markers, id }) : unread(HILL_BAD_ID, markers);
  }
  if (op === "hill.list" || op === "hill.clear" || op === "hill.spoken.clear") return done({ op, markers });
  if (op === "hill.state") {
    const state = row.state ?? null;
    if (state !== null && !isHillCrewState(state)) return unread(HILL_BAD_CREW_STATE, markers);
    return done({ op, markers, state });
  }
  // Asks. A bridge built without them answers these as it answers any op it does not know.
  if (op === "ask.post") return done({ op, markers, fields: row });
  if (op === "ask.list") return done({ op, markers });
  if (op === "ask.remind") {
    const event = readRemindEvent(row);
    return event === null ? unread(ASK_BAD_REMIND, markers) : done({ op, markers, event });
  }
  if (op === "ask.status") {
    const id = text(row, "id");
    return id === null || !HILL_ID_RE.test(id) ? unread(HILL_BAD_ID, markers) : done({ op, markers, id });
  }
  if (op === "ask.cancel") {
    const single = row.ids === undefined;
    let ids: string[];
    if (single) {
      const id = text(row, "id");
      if (id === null || !HILL_ID_RE.test(id)) return unread(HILL_BAD_ID, markers);
      ids = [id];
    } else {
      // `id` and `ids` together is no request a CLI writes: refused, so neither one is guessed.
      if (row.id !== undefined || !Array.isArray(row.ids) || row.ids.length === 0 || row.ids.length > HILL_ASK_CANCEL_MAX) return unread(ASK_BAD_CANCEL_IDS, markers);
      ids = row.ids.map((entry) => asJsonString(entry) ?? "");
      if (!ids.every((id) => HILL_ID_RE.test(id))) return unread(HILL_BAD_ID, markers);
    }
    const because = row.because === undefined || row.because === null ? null : asJsonString(row.because);
    if (because === undefined) return unread(ASK_BAD_BECAUSE, markers);
    return done({ op, markers, ids, single, answered: asJsonBoolean(row.answered) === true, because });
  }
  if (op === "trick.propose") return done({ op, markers, fields: row });
  // Agent views. A bridge built without them answers these as it answers any op it does not know.
  if (isViewOp(op)) {
    // `session` is absent, null, or text; anything else is a request this bridge cannot read.
    const session = row.session === undefined || row.session === null ? null : asJsonString(row.session);
    if (session === undefined) return unread(BAD_REQUEST_LINE, markers);
    const trick = asJsonString(row.trick);
    if (trick === undefined || !isTrickId(trick)) return unread(VIEW_BAD_TRICK, markers);
    // A write carries its fields, so the bridge refuses one it does not know (fault C, N6 of review 11).
    if (op === "trick.view.show" || op === "trick.view.start" || op === "trick.view.clear" || isViewBlockOp(op)) return done({ op, markers, trick, session, fields: row });
    return done({ op, markers, trick, session });
  }
  if (op !== "send") return unread(op === null ? BAD_REQUEST_LINE : unknownOp(op), markers);
  const id = text(row, "id");
  // The address as the bridge spells it: `parseAddress` reads past blanks, and the signed `to` must not
  // carry them, or a crew leg is logged under one spelling and answered under another.
  const to = text(row, "to")?.trim() ?? null;
  const body = text(row, "body");
  const replyTo = textOrNull(row, "replyTo") ?? null;
  if (!isWalkyId(id) || (replyTo !== null && !isWalkyId(replyTo))) return unread(BAD_MESSAGE_ID, markers);
  // A reply may leave the address out: the bridge sends it to the sender of what it answers.
  if (to === null && replyTo === null) return unread(NO_ADDRESS, markers);
  if (to !== null && parseAddress(to) === null) return unread(unreadAddress(to), markers);
  if (body === null) return unread(BAD_REQUEST_LINE, markers);
  if (body.length > RAW_BODY_MAX) return unread(bodyOverRaw(RAW_BODY_MAX), markers);
  // Absent or null: no subject. Text: the service cleans and checks it. Anything else cannot be read.
  const subject = row.subject === undefined ? null : textOrNull(row, "subject");
  if (subject === undefined) return unread(BAD_REQUEST_LINE, markers);
  return done({ op, markers, id, to, body, replyTo, wake: asJsonBoolean(row.wake) === true, outside: asJsonBoolean(row.outside) === true, subject });
}

/** One request line, or null. `v` must be 1; an unknown op, a bad id or a bad address fails. */
export function parseWalkyRequest(line: string): WalkyRequest | null {
  const read = readWalkyRequest(line);
  return read.ok ? read.request : null;
}

/** What a phone's `POST /api/walky` carries. */
export interface PhoneSend {
  readonly id: string;
  readonly to: string;
  readonly body: string;
  readonly replyTo: string | null;
  /** M85: a fan-out also types into resting panes. */
  readonly wake: boolean;
  /** M98 spec 07: the sender's subject as sent, not yet cleaned or checked (the service does both). Null when absent. */
  readonly subject: string | null;
}

/** The phone's body, or a word for the 400. */
export function parsePhoneSend(value: JsonValue | undefined): PhoneSend | { readonly error: string } {
  const row = asJsonObject(value);
  if (row === undefined) return { error: "bad body" };
  const id = text(row, "id");
  const to = text(row, "to")?.trim() ?? null;
  const body = text(row, "body");
  const replyTo = textOrNull(row, "replyTo") ?? null;
  if (!isWalkyId(id)) return { error: "bad id" };
  if (to === null || parseAddress(to) === null) return { error: "bad to" };
  if (body === null || body.length > RAW_BODY_MAX) return { error: "bad body" };
  if (replyTo !== null && !isWalkyId(replyTo)) return { error: "bad replyTo" };
  // A subject that is not text is a body this bridge cannot read; its limits are the service's refusal.
  const subject = row.subject === undefined ? null : textOrNull(row, "subject");
  if (subject === undefined) return { error: "bad subject" };
  return { id, to, body, replyTo, wake: asJsonBoolean(row.wake) === true, subject };
}

// ── The crew hops (CREW_PROTOCOL §21) ────────────────────────────────────────────────────────────

/** The most receipts one answer or one snapshot report is read for. More are dropped, not refused. */
export const CREW_RECEIPTS_MAX = 100;

/** A list of receipts, as a crew answer or a snapshot report carries it. Bad entries are dropped. */
export function readReceiptList(value: JsonValue | undefined): WalkyReceipt[] {
  if (!Array.isArray(value)) return [];
  return value.slice(0, CREW_RECEIPTS_MAX).flatMap((entry) => {
    const receipt = readReceipt(entry);
    return receipt === null ? [] : [receipt];
  });
}

/** `{ receipts }`, the answer of both crew routes, or an empty list. */
export function readReceiptsAnswer(value: JsonValue | undefined): WalkyReceipt[] {
  return readReceiptList(asJsonObject(value)?.receipts);
}

/**
 * The lead's outcomes push, `{ receipts }` (§21, added 2026-10-18): the receipts, bad entries
 * dropped, or null when the body is not an object with a `receipts` list.
 */
export function readOutcomesPush(value: JsonValue | undefined): WalkyReceipt[] | null {
  const row = asJsonObject(value);
  if (row === undefined || !Array.isArray(row.receipts)) return null;
  return readReceiptList(row.receipts);
}

/** The most panes a lead's `who` answer holds. Far above any crew's agent panes. */
export const WHO_ROWS_MAX = 2000;

/**
 * The lead's answer to a member's `who` (M98 spec 04, `POST /crew/v1/walky/who`): `{ targets }`, each row
 * as `collie walky who` lists it. A row that is not a pane address, or has no well formed space, is
 * dropped: it is display data, and the receiving bridge decides every send itself. Null when the body is
 * not an object with a `targets` list.
 */
export function readWhoAnswer(value: JsonValue | undefined): WalkyTarget[] | null {
  const row = asJsonObject(value);
  if (row === undefined || !Array.isArray(row.targets)) return null;
  const out: WalkyTarget[] = [];
  for (const entry of row.targets.slice(0, WHO_ROWS_MAX)) {
    const target = asJsonObject(entry);
    if (target === undefined) continue;
    const address = text(target, "address");
    const memberId = text(target, "memberId");
    const machine = text(target, "machine");
    const label = text(target, "label");
    const state = text(target, "state");
    const harness = textOrNull(target, "harness");
    const space = readSpace(target.space);
    if (address === null || memberId === null || machine === null || label === null || state === null || harness === undefined) continue;
    if (space === undefined || space === null || space === false || parseAddress(address)?.kind !== "pane") continue;
    const plain: WalkyTarget = { address, memberId, machine, harness, label, state, space };
    const base = withNames(plain, readNames(target));
    out.push(target.walky === "off" ? { ...base, walky: "off" } : base);
  }
  return out;
}

/**
 * The names a `who` row carries, as display data, optional on the wire (CREW_PROTOCOL §21, added
 * 2026-11-13): a field that is not a bounded string, or a `nameBy` that is not one of the three words,
 * is left off. A row from a bridge before 1.29.0 carries none.
 */
function readNames(target: JsonObject): WalkyNames {
  const name = bounded(asJsonString(target.name));
  const title = bounded(asJsonString(target.title));
  const by = target.nameBy;
  const nameBy = by === "collie" || by === "harness" || by === "tab" ? by : undefined;
  const out: WalkyNames = {};
  if (name !== undefined) {
    out.name = name;
    if (nameBy !== undefined) out.nameBy = nameBy;
  }
  if (title !== undefined) out.title = title;
  return out;
}

/** The longest `sender.certPem` a delivery may carry. A P-256 certificate is well under 1,000. */
export const SENDER_CERT_MAX = 4096;
/** The longest `attest` or `sender.voucher` a delivery may carry. A base64 P-256 signature is under 100. */
export const SIGNATURE_MAX = 512;

/** The sender block of a delivery (§21, added 2026-10-18): the sender's pinned certificate and the lead's voucher for it. */
export interface CrewSenderBlock {
  readonly certPem: string;
  readonly voucher: string;
}

/** A lead-to-member body as `readCrewDelivery` reads it. `sender` is absent when the body carried none. */
export interface CrewDelivery {
  readonly message: WalkyMessage;
  readonly attest: string;
  readonly sender?: CrewSenderBlock;
}

function boundedText(value: JsonValue | undefined, max: number): string | null {
  const read = asJsonString(value);
  return read === undefined || read === "" || read.length > max ? null : read;
}

/**
 * The lead-to-member body, `{ message, attest, sender? }`, or null when any part is not one. An absent
 * or null `sender` reads as none (§7.1); one that is there must be whole, within its caps, or the body
 * is malformed.
 */
export function readCrewDelivery(value: JsonValue | undefined): CrewDelivery | null {
  const row = asJsonObject(value);
  if (row === undefined) return null;
  const message = readMessage(row.message);
  const attest = boundedText(row.attest, SIGNATURE_MAX);
  if (message === null || attest === null) return null;
  if (row.sender === undefined || row.sender === null) return { message, attest };
  const block = asJsonObject(row.sender);
  const certPem = boundedText(block?.certPem, SENDER_CERT_MAX);
  const voucher = boundedText(block?.voucher, SIGNATURE_MAX);
  if (certPem === null || voucher === null) return null;
  return { message, attest, sender: { certPem, voucher } };
}

// ── The report's ack cursor (§21, added 2026-10-18) ─────────────────────────────────────────────

/** A report cursor: `<epoch>.<seq>`, the epoch 8 lowercase hex characters, the seq a whole number. */
const CURSOR = /^([0-9a-f]{8})\.(\d{1,15})$/u;

/** A cursor read apart, or null for anything that is not one. */
export function readWalkyCursor(value: string | null | undefined): { readonly epoch: string; readonly seq: number } | null {
  if (value === null || value === undefined) return null;
  const match = CURSOR.exec(value.trim());
  if (match === null) return null;
  const seq = Number(match[2]);
  return Number.isSafeInteger(seq) ? { epoch: match[1]!, seq } : null;
}

/** What a member's report carries: its receipts and the cursor of the newest one. */
export interface WalkyReportBody {
  readonly receipts: WalkyReceipt[];
  /** `<epoch>.<seq>`, or null when the report named none (a member before the ack, §7.1). */
  readonly cursor: string | null;
}

/**
 * A member's walky report off its `/crew/v1/snapshot` answer: the `walky` sibling of the body,
 * `{ receipts, cursor }`. Absent or malformed reads as no report (§7.1's absent-means-closed); a
 * cursor that is not one reads as none, and the lead then acks nothing.
 */
export function readWalkyReport(answer: JsonValue | undefined, field: string): WalkyReportBody {
  const row = asJsonObject(asJsonObject(answer)?.[field]);
  const receipts = readReceiptList(row?.receipts);
  const raw = asJsonString(row?.cursor);
  const cursor = raw !== undefined && readWalkyCursor(raw) !== null ? raw.trim() : null;
  return { receipts, cursor };
}

/** The English `error` of a refusal body, or null. */
export function readErrorText(value: JsonValue | undefined): string | null {
  return asJsonString(asJsonObject(value)?.error) ?? null;
}
