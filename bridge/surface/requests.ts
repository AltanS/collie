// Persisted send requests and their receipts (M56 spec 05). One JSON file per request id under
// `<stateDir>/sends/`, written before any key leaves for that request, so a restart can tell what
// happened: the same id returns the same receipt, and a request that had sent its submit key but had
// not settled when the bridge died is `unknown`, never resent.
//
// What a file holds: the id, the session and pane, the pane generation, the Surface revision seen at
// accept, a salted hash and the length of the text, the phase, and the receipt once settled. Never
// the rows: they can hold secrets. The salt is random per state directory, so a short text cannot be
// looked up from its hash in a table made elsewhere.
//
// The text, as `line`, only when Sent would keep it (`sentLineOf`, bridge/secret-line.ts, ADR 0107):
// one line, not too long, nothing that looks like a secret, nothing the outbound mask would change.
// That is what the pane's Recent sends list prints under each row, so a person can tell ten rows apart
// (Altan, 2026-10-21). A text the rule refuses is sent as usual and leaves only its hash and length.
// Unlike Sent, this is per request and per pane, kept as long as the receipt is (REQUEST_KEEP_MS),
// listed on this machine only, and it is not searched: ADR 0107's "shell lines only" stands for Sent.
//
// Ask answers (M56 spec 08) live in the same directory under `ask.<id>.json`: the ask id, the pane
// and its generation, the ask hash, the option id, the phase and the receipt. A request id cannot
// hold a dot, so a send and an ask never share a file. Never a label: labels are screen text.

import { createHash, randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { asJsonNumber, asJsonObject, asJsonString, type JsonValue } from "../../web/src/lib/json.ts";
import { ASK_ID, ASK_OUTCOMES, ASK_REASONS, type AskReceipt } from "../../web/src/lib/surface/ask.ts";
import { MENU_SIGN_KINDS, type MenuSign } from "../../web/src/lib/surface/menu-sign.ts";
import { ASK_CHANNELS } from "../../web/src/lib/surface/surface.ts";
import { readSendCap, readSurfaceWords, RECEIPT_DETAIL_MAX, REQUEST_ID, SEND_LATES, SEND_MODES, SEND_OUTCOMES, SEND_REASONS, SEND_WORDS, type ReadMark, type SendMode, type SendReceipt, type SendStep } from "../../web/src/lib/surface/send.ts";
import { SENT_MAX_LINE, sentLineOf } from "../secret-line.ts";
import { clientNow } from "../client-mark.ts";
import { doorCallerNow } from "../door/mark.ts";

/** How long a settled request is kept, so a retry after a long network gap still finds its receipt. */
export const REQUEST_KEEP_MS = 7 * 24 * 60 * 60 * 1000;
/** The most request files kept; the oldest go first. */
export const REQUEST_KEEP_FILES = 500;

/**
 * `held` (M56 spec 15): the harness could not take the request while its turn ran, and the hold queue
 * (holds.ts) keeps it. Its receipt says `held`. A restart leaves it held; the release runs it again
 * under the same id, as a fresh run.
 */
export type RequestPhase = "accepted" | "submit-sent" | "settled" | "held";

export interface SendRecord {
  readonly id: string;
  readonly session: string;
  readonly paneId: string;
  readonly paneGeneration: string;
  readonly surfaceRevision: number;
  readonly mode: SendMode;
  readonly textHash: string;
  readonly textLength: number;
  /** The text as the line Sent would keep (see the header), or absent when that rule refused it. */
  readonly line?: string;
  readonly acceptedAt: number;
  /**
   * The version of the Collie that accepted the request (the bridge's own bare version string), so
   * `collie doctor` can tell receipts written before an update from those after it. Absent on records
   * an older Collie wrote, and on a store built without one.
   */
  readonly collie?: string;
  readonly phase: RequestPhase;
  readonly submitSentAt?: number;
  /**
   * When the first key of the request left (M102 spec 16): written before that key, so a restart can tell a
   * request that may have typed (`interrupted`) from one that typed nothing (`crash`). Absent on records an
   * older Collie wrote, and on a request that never reached a key.
   */
  readonly startedAt?: number;
  /** When a held request's release started (M56 spec 15): its run is bounded from here, not from accept. */
  readonly runAt?: number;
  /**
   * Which road ran the send (M99 spec 03): `data` when the pane's part took it over the inside wire,
   * `screen` when a data try fell back to the Send Protocol's keys (nothing reached the part). Absent:
   * the screen road, as on every record before 1.29 and every send with no data try.
   */
  readonly path?: "data" | "screen";
  /**
   * The program that sent it through the local door (ADR 0181): its label (its own word, cleaned) and the
   * pid and uid the kernel named. Absent on a send from the phone, and on every record an older Collie wrote.
   */
  readonly caller?: RecordCaller;
  /**
   * How a send of the owner's own client came (M109 spec 04a): `token`, beside {@link SendRecord.client}.
   * Absent on a send from the phone and through the door, and on every record an older Collie wrote.
   */
  readonly via?: "token";
  readonly client?: RecordClient;
  readonly receipt?: SendReceipt;
}

/**
 * The owner's client that sent or answered (M109 spec 04a): the token's name and public id, and the program
 * name it claims to be (its own word). Never the token or its hash. Where the door writes its caller.
 */
export interface RecordClient {
  readonly kind: "owner";
  readonly name: string;
  readonly id: string;
  readonly claims?: string;
  /** `lead` on a crew member: the lead checked the token and named the client (M109 spec 04b). */
  readonly namedBy?: "lead";
}

/** A stored client read back, every field checked; undefined when it is not one. */
function parseClient(value: JsonValue | undefined): RecordClient | undefined {
  const node = asJsonObject(value);
  if (node === undefined || node.kind !== "owner") return undefined;
  const name = asJsonString(node.name);
  const id = asJsonString(node.id);
  if (name === undefined || name === "" || name.length > 40 || id === undefined || id === "" || id.length > 16) return undefined;
  const claims = asJsonString(node.claims);
  const named: RecordClient = claims === undefined || claims === "" || claims.length > 40 ? { kind: "owner", name, id } : { kind: "owner", name, id, claims };
  return node.namedBy === "lead" ? { ...named, namedBy: "lead" } : named;
}

/** The owner's client of the running request, as a record keeps it; null for every other caller. */
function ownerClientNow(): RecordClient | null {
  const client = clientNow();
  if (client === null || client.kind !== "owner") return null;
  const named: RecordClient = client.claims === undefined ? { kind: "owner", name: client.name, id: client.id } : { kind: "owner", name: client.name, id: client.id, claims: client.claims };
  return client.namedBy === "lead" ? { ...named, namedBy: "lead" } : named;
}

/** A door caller as a record keeps it (bridge/door/mark.ts `DoorCallerRecord`). */
export interface RecordCaller {
  readonly label: string;
  readonly pid: number;
  readonly uid: number;
  readonly exe?: string;
  /** The caller's `argv[0]` base name, its own word, kept only when `exe` could not be read. */
  readonly argv0?: string;
}

/** A stored caller read back, every field checked; undefined when it is not one. */
function parseCaller(value: JsonValue | undefined): RecordCaller | undefined {
  const node = asJsonObject(value);
  if (node === undefined) return undefined;
  const label = asJsonString(node.label);
  const pid = asJsonNumber(node.pid);
  const uid = asJsonNumber(node.uid);
  if (label === undefined || label === "" || label.length > 40 || pid === undefined || uid === undefined) return undefined;
  const exe = asJsonString(node.exe);
  if (exe !== undefined && exe !== "" && exe.length <= 255) return { label, pid, uid, exe };
  const argv0 = asJsonString(node.argv0);
  return argv0 === undefined || argv0 === "" || argv0.length > 255 ? { label, pid, uid } : { label, pid, uid, argv0 };
}

export interface AcceptInput {
  readonly id: string;
  readonly session: string;
  readonly paneId: string;
  readonly paneGeneration: string;
  readonly surfaceRevision: number;
  readonly mode: SendMode;
  readonly text: string;
  /** The text is for a sign-in field (`SendRequest.secret`): the record keeps no `line` of it, only the hash and length. */
  readonly secret?: boolean;
}

export type AcceptResult =
  | { readonly kind: "new"; readonly record: SendRecord }
  /** The same id and the same text: the stored record, settled or still in flight. */
  | { readonly kind: "replay"; readonly record: SendRecord }
  /** The same id with another text. Refused `id_reused`; the stored record is untouched. */
  | { readonly kind: "id_reused"; readonly record: SendRecord };

/** One ask answer on disk: accepted before any key, settled with its receipt. */
export interface AskRecord {
  readonly id: string;
  readonly session: string;
  readonly paneId: string;
  readonly paneGeneration: string;
  readonly hash: string;
  readonly optionId: string;
  readonly acceptedAt: number;
  readonly phase: "accepted" | "settled";
  /** The door caller that answered (see {@link SendRecord.caller}); absent on the phone's answer. */
  readonly caller?: RecordCaller;
  /** The owner's client that answered (see {@link SendRecord.via}); absent on the phone's answer. */
  readonly via?: "token";
  readonly client?: RecordClient;
  readonly receipt?: AskReceipt;
}

export interface AskAcceptInput {
  readonly id: string;
  readonly session: string;
  readonly paneId: string;
  readonly paneGeneration: string;
  readonly hash: string;
  readonly optionId: string;
}

export type AskAcceptResult =
  | { readonly kind: "new"; readonly record: AskRecord }
  /** The same id with the same hash and option: the stored record, settled or still in flight. */
  | { readonly kind: "replay"; readonly record: AskRecord }
  /** The same id with another option or hash: refused `ask_answered`; the stored record is untouched. */
  | { readonly kind: "answered"; readonly record: AskRecord };

const ASK_KINDS = ["permission", "question", "menu"] as const;
const ASK_FILE = /^ask\.(ask-[0-9a-f]{14})\.json$/;

const PHASES = ["accepted", "submit-sent", "settled", "held"] as const;
const PROFILE_STATUSES = ["verified", "provisional", "revoked"] as const;
/** The longest `binary` path a stored receipt keeps; a longer one is dropped. */
const RECEIPT_BINARY_MAX = 4_096;
const STEPS = ["profile", "settle", "s0", "proof", "clear", "probe", "probeWrite", "write", "s1", "commandSettle", "commit", "s2"] as const;

function pick<const T extends string>(value: JsonValue | undefined, allowed: readonly T[]): T | undefined {
  return allowed.find((word) => word === value);
}

function mark(value: JsonValue | undefined): ReadMark | null | undefined {
  if (value === null) return null;
  const node = asJsonObject(value);
  const revision = asJsonNumber(node?.revision);
  const hash = asJsonString(node?.hash);
  return revision === undefined || hash === undefined ? undefined : { revision, hash };
}

/** A receipt being finished, field by field. */
type ReceiptDraft = { -readonly [K in keyof SendReceipt]: SendReceipt[K] };

/** A receipt read back from its file, every field checked; undefined when one is not what it should be. */
function parseReceipt(value: JsonValue | undefined): SendReceipt | undefined {
  const node = asJsonObject(value);
  if (node === undefined) return undefined;
  const text = (key: string): string | undefined => asJsonString(node[key]);
  const nullableText = (key: string): string | null | undefined => (node[key] === null ? null : text(key));
  const outcome = pick(node.outcome, SEND_OUTCOMES);
  const reason = node.reason === undefined ? undefined : pick(node.reason, SEND_REASONS);
  const profileStatus = node.profileStatus === null ? null : pick(node.profileStatus, PROFILE_STATUSES);
  const [s0, s1, s2] = [mark(node.s0), mark(node.s1), mark(node.s2)];
  const gapsNode = asJsonObject(node.gapsMs);
  const keys = Array.isArray(node.keys) ? node.keys.map(asJsonString) : undefined;
  const fields = {
    requestId: text("requestId"),
    session: text("session"),
    paneId: text("paneId"),
    paneGeneration: text("paneGeneration"),
    harness: text("harness"),
    version: nullableText("version"),
    profileId: nullableText("profileId"),
    textHash: text("textHash"),
    textLength: asJsonNumber(node.textLength),
  };
  if (Object.values(fields).some((field) => field === undefined)) return undefined;
  if (outcome === undefined || profileStatus === undefined) return undefined;
  if (s0 === undefined || s1 === undefined || s2 === undefined || gapsNode === undefined || keys === undefined) return undefined;
  if (node.reason !== undefined && reason === undefined) return undefined;
  const cap = node.cap === undefined ? undefined : readSendCap(node.cap);
  if (cap === null) return undefined;
  // `queued` is true or absent; anything else is not a receipt this module wrote.
  if (node.queued !== undefined && node.queued !== true) return undefined;
  // `acknowledged` is a request id or absent (a program session's send, M56 spec 14).
  const acknowledged = node.acknowledged === undefined ? undefined : asJsonString(node.acknowledged);
  if (node.acknowledged !== undefined && (acknowledged === undefined || !REQUEST_ID.test(acknowledged))) return undefined;
  // `detail` is a short line and `saw` four words, on a refusal or a typed_not_submitted only (or absent on older receipts).
  // Both are lenient like the phone's reader: a field that is not what it should be is dropped (a
  // `detail` too long is cut), and the rest of the receipt stays. Rejecting the receipt would drop the
  // record, and the same request id would count as new.
  const storedDetail = node.detail === undefined ? undefined : asJsonString(node.detail);
  const detail = storedDetail?.slice(0, RECEIPT_DETAIL_MAX);
  const saw = node.saw === undefined ? undefined : (readSurfaceWords(node.saw) ?? undefined);
  const gapsMs: Partial<Record<SendStep, number>> = {};
  for (const step of STEPS) {
    const gap = asJsonNumber(gapsNode[step]);
    if (gap !== undefined) gapsMs[step] = gap;
  }
  const keyNames = keys.filter((key): key is string => key !== undefined);
  const receipt: SendReceipt = {
    requestId: fields.requestId!,
    session: fields.session!,
    paneId: fields.paneId!,
    paneGeneration: fields.paneGeneration!,
    harness: fields.harness!,
    version: fields.version!,
    profileId: fields.profileId!,
    profileStatus,
    textHash: fields.textHash!,
    textLength: fields.textLength!,
    s0,
    s1,
    s2,
    gapsMs,
    keys: keyNames,
    outcome,
  };
  const whole: ReceiptDraft = { ...receipt };
  // `binary` is lenient like `detail`: a value that is not a path is dropped, and the receipt stays.
  const binary = node.binary === undefined ? undefined : asJsonString(node.binary);
  if (binary !== undefined && binary.length > 0 && binary.length <= RECEIPT_BINARY_MAX) whole.binary = binary;
  if (reason !== undefined) whole.reason = reason;
  if (cap !== undefined) whole.cap = cap;
  if (node.queued === true) whole.queued = true;
  // `late` is lenient like `detail`: a word this module did not write is dropped, and the receipt stays.
  const late = node.late === undefined ? undefined : pick(node.late, SEND_LATES);
  if (late !== undefined) whole.late = late;
  // `word` is lenient like `late`: a word this module did not write is dropped, and the receipt stays.
  const word = node.word === undefined ? undefined : pick(node.word, SEND_WORDS);
  if (word !== undefined) whole.word = word;
  // `awaitingEventUntil` is lenient like `late`: a value that is not a time is dropped (M102 spec 13).
  const awaiting = asJsonNumber(node.awaitingEventUntil);
  if (awaiting !== undefined && Number.isSafeInteger(awaiting) && awaiting > 0) whole.awaitingEventUntil = awaiting;
  if (node.draftSeen === true) whole.draftSeen = true;
  // `menuSign` is lenient like `late`: a kind this module did not write, or a row that is no index, drops it.
  const menu = menuSignOf(node.menuSign);
  if (menu !== undefined) whole.menuSign = menu;
  if (node.terminalOnly === true) whole.terminalOnly = true;
  if (node.textAlreadyTyped === true) whole.textAlreadyTyped = true;
  // `foreground` is lenient like `late`: any other value is dropped, and the receipt stays.
  if (node.foreground === "shell") whole.foreground = "shell";
  if (acknowledged !== undefined) whole.acknowledged = acknowledged;
  if (detail !== undefined) whole.detail = detail;
  if (saw !== undefined) whole.saw = saw;
  return whole;
}

/** A stored `menuSign` ({@link SendReceipt.menuSign}): a known kind and a row index, else undefined. */
function menuSignOf(value: JsonValue | undefined): MenuSign | undefined {
  const node = value === undefined ? undefined : asJsonObject(value);
  if (node === undefined) return undefined;
  const kind = node.kind === undefined ? undefined : pick(node.kind, MENU_SIGN_KINDS);
  const row = asJsonNumber(node.row);
  return kind === undefined || row === undefined || !Number.isSafeInteger(row) || row < 0 ? undefined : { kind, row };
}

/**
 * A record read back from its file, every field checked; null when it is not one this module wrote.
 * Pure, so a reader that must not write (`cli/send-findings.ts`, `collie doctor`) parses the same
 * files without a store: the store's constructor creates the folder and its salt.
 */
export function parseSendRecord(raw: JsonValue | undefined): SendRecord | null {
  const node = asJsonObject(raw);
  if (node === undefined) return null;
  const id = asJsonString(node.id);
  const session = asJsonString(node.session);
  const paneId = asJsonString(node.paneId);
  const paneGeneration = asJsonString(node.paneGeneration);
  const surfaceRevision = asJsonNumber(node.surfaceRevision);
  const mode = pick(node.mode, SEND_MODES);
  const textHash = asJsonString(node.textHash);
  const textLength = asJsonNumber(node.textLength);
  const acceptedAt = asJsonNumber(node.acceptedAt);
  const phase = pick(node.phase, PHASES);
  if (id === undefined || session === undefined || paneId === undefined || paneGeneration === undefined) return null;
  if (surfaceRevision === undefined || mode === undefined || textHash === undefined || textLength === undefined) return null;
  if (acceptedAt === undefined || phase === undefined) return null;
  let record: SendRecord = { id, session, paneId, paneGeneration, surfaceRevision, mode, textHash, textLength, acceptedAt, phase };
  // Lenient like `detail`: a line that is not what it should be is dropped, and the record stays.
  const line = asJsonString(node.line);
  if (line !== undefined && line !== "" && line.length <= SENT_MAX_LINE) record = { ...record, line };
  const collie = asJsonString(node.collie);
  if (collie !== undefined && collie !== "") record = { ...record, collie };
  const submitSentAt = asJsonNumber(node.submitSentAt);
  if (submitSentAt !== undefined) record = { ...record, submitSentAt };
  const startedAt = asJsonNumber(node.startedAt);
  if (startedAt !== undefined) record = { ...record, startedAt };
  const runAt = asJsonNumber(node.runAt);
  if (runAt !== undefined) record = { ...record, runAt };
  const path = asJsonString(node.path);
  if (path === "data" || path === "screen") record = { ...record, path };
  const caller = parseCaller(node.caller);
  if (caller !== undefined) record = { ...record, caller };
  const client = node.via === "token" ? parseClient(node.client) : undefined;
  if (client !== undefined) record = { ...record, via: "token", client };
  if (node.receipt !== undefined) {
    const receipt = parseReceipt(node.receipt);
    if (receipt === undefined) return null;
    record = { ...record, receipt };
  }
  return record;
}

/** An ask receipt read back from its file, every field checked; undefined when one is not what it should be. */
function parseAskReceipt(value: JsonValue | undefined): AskReceipt | undefined {
  const node = asJsonObject(value);
  if (node === undefined) return undefined;
  const text = (key: string): string | undefined => asJsonString(node[key]);
  const kind = pick(node.kind, ASK_KINDS);
  const outcome = pick(node.outcome, ASK_OUTCOMES);
  const reason = node.reason === undefined ? undefined : pick(node.reason, ASK_REASONS);
  const [check, readBack, after] = [mark(node.check), mark(node.readBack), mark(node.after)];
  const keys = Array.isArray(node.keys) ? node.keys.map(asJsonString) : undefined;
  const fields = {
    askId: text("askId"),
    session: text("session"),
    paneId: text("paneId"),
    paneGeneration: text("paneGeneration"),
    harness: text("harness"),
    hash: text("hash"),
    optionId: text("optionId"),
  };
  if (Object.values(fields).some((field) => field === undefined)) return undefined;
  if (kind === undefined || outcome === undefined || node.origin !== "person_tap") return undefined;
  if (check === undefined || readBack === undefined || after === undefined || keys === undefined || keys.some((key) => key === undefined)) return undefined;
  if (node.reason !== undefined && reason === undefined) return undefined;
  const channel = node.channel === undefined ? undefined : pick(node.channel, ASK_CHANNELS);
  if (node.channel !== undefined && channel === undefined) return undefined;
  const receipt: AskReceipt = {
    askId: fields.askId!,
    session: fields.session!,
    paneId: fields.paneId!,
    paneGeneration: fields.paneGeneration!,
    harness: fields.harness!,
    kind,
    hash: fields.hash!,
    optionId: fields.optionId!,
    origin: "person_tap",
    check,
    readBack,
    after,
    keys: keys.filter((key): key is string => key !== undefined),
    outcome,
  };
  const withReason = reason === undefined ? receipt : { ...receipt, reason };
  const withChannel = channel === undefined ? withReason : { ...withReason, channel };
  // A hook-held ask (M56 spec 12) also names the decision it sent.
  const decision = node.decision === "allow" || node.decision === "deny" ? node.decision : undefined;
  return channel === "hook" && decision !== undefined ? { ...withChannel, decision } : withChannel;
}

/** An ask record read back from its file, every field checked; null when it is not one this module wrote. */
function parseAskRecord(raw: JsonValue | undefined): AskRecord | null {
  const node = asJsonObject(raw);
  if (node === undefined) return null;
  const id = asJsonString(node.id);
  const session = asJsonString(node.session);
  const paneId = asJsonString(node.paneId);
  const paneGeneration = asJsonString(node.paneGeneration);
  const hash = asJsonString(node.hash);
  const optionId = asJsonString(node.optionId);
  const acceptedAt = asJsonNumber(node.acceptedAt);
  const phase = pick(node.phase, ["accepted", "settled"] as const);
  if (id === undefined || session === undefined || paneId === undefined || paneGeneration === undefined) return null;
  if (hash === undefined || optionId === undefined || acceptedAt === undefined || phase === undefined) return null;
  const caller = parseCaller(node.caller);
  const base: AskRecord = caller === undefined ? { id, session, paneId, paneGeneration, hash, optionId, acceptedAt, phase } : { id, session, paneId, paneGeneration, hash, optionId, acceptedAt, phase, caller };
  const client = node.via === "token" ? parseClient(node.client) : undefined;
  const record: AskRecord = client === undefined ? base : { ...base, via: "token", client };
  if (node.receipt === undefined) return record;
  const receipt = parseAskReceipt(node.receipt);
  return receipt === undefined ? null : { ...record, receipt };
}

export class RequestStore {
  private readonly salt: string;

  constructor(
    private readonly dir: string,
    private readonly now: () => number = () => Date.now(),
    /** The bridge's own version string, written into every record this store accepts. */
    private readonly collie?: string,
  ) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const saltPath = join(dir, ".salt");
    if (existsSync(saltPath)) {
      this.salt = readFileSync(saltPath, "utf8").trim();
    } else {
      this.salt = randomBytes(16).toString("hex");
      writeFileSync(saltPath, `${this.salt}\n`, { mode: 0o600 });
    }
  }

  /** The salted hash of a text, as every record and receipt names it. */
  hashText(text: string): string {
    return createHash("sha256").update(this.salt).update("\u0000").update(text).digest("hex");
  }

  private path(id: string): string {
    if (!REQUEST_ID.test(id)) throw new Error(`not a request id: ${id}`);
    return join(this.dir, `${id}.json`);
  }

  private write(record: SendRecord): void {
    const target = this.path(record.id);
    const temp = `${target}.tmp`;
    writeFileSync(temp, `${JSON.stringify(record)}\n`, { mode: 0o600 });
    chmodSync(temp, 0o600);
    renameSync(temp, target);
  }

  /** The stored record, or null. */
  get(id: string): SendRecord | null {
    const target = this.path(id);
    if (!existsSync(target)) return null;
    try {
      // SAFETY: `JSON.parse` output IS a JsonValue; `parseSendRecord` checks every field.
      return parseSendRecord(JSON.parse(readFileSync(target, "utf8")) as JsonValue);
    } catch {
      return null;
    }
  }

  /**
   * Accept a request: write its file before anything is sent. The same id with the same text is a
   * replay of the stored record; with another text it is `id_reused`.
   */
  accept(input: AcceptInput): AcceptResult {
    const textHash = this.hashText(input.text);
    const known = this.get(input.id);
    if (known !== null) return known.textHash === textHash ? { kind: "replay", record: known } : { kind: "id_reused", record: known };
    let record: SendRecord = {
      id: input.id,
      session: input.session,
      paneId: input.paneId,
      paneGeneration: input.paneGeneration,
      surfaceRevision: input.surfaceRevision,
      mode: input.mode,
      textHash,
      textLength: [...input.text].length,
      acceptedAt: this.now(),
      phase: "accepted",
    };
    const line = input.secret === true ? null : sentLineOf(input.text);
    if (line !== null) record = { ...record, line };
    if (this.collie !== undefined) record = { ...record, collie: this.collie };
    // A send through the local door names its caller (ADR 0181), read from the request's context.
    const caller = doorCallerNow();
    if (caller !== null) record = { ...record, caller };
    // A send of the owner's own client (M109 spec 04a) names it, where the door names its caller.
    const client = ownerClientNow();
    if (client !== null) record = { ...record, via: "token", client };
    this.write(record);
    return { kind: "new", record };
  }

  /**
   * Drop the record's `line`: the send met a sign-in field (`idle.frame.secret`) its caller did not
   * name, so the text is a secret after all. The hash and the length stay.
   */
  forgetLine(id: string): void {
    const known = this.get(id);
    if (known === null || known.line === undefined) return;
    const { line: _secret, ...rest } = known;
    this.write(rest);
  }

  /** The road the send took (see {@link SendRecord.path}). A settled record keeps the road it settled on. */
  markPath(id: string, path: "data" | "screen"): void {
    const known = this.get(id);
    if (known === null || known.phase === "settled") return;
    this.write({ ...known, path });
  }

  /**
   * The write-ahead mark (M102 spec 16): written before the first key of a request (a probe, the text, a
   * clear key or the submit), once per run. It adds a time only: the record keeps its hash and length and
   * no more text than it had. A held request's release clears it with {@link rearm}.
   */
  markStarted(id: string): void {
    const known = this.get(id);
    if (known === null || known.phase === "settled" || known.startedAt !== undefined) return;
    this.write({ ...known, startedAt: this.now() });
  }

  /** Written before the submit key goes out, so a crash after it reads as `unknown`, never as "not sent". */
  markSubmitSent(id: string): void {
    const known = this.get(id);
    if (known === null || known.phase === "settled") return;
    this.write({ ...known, phase: "submit-sent", submitSentAt: this.now() });
  }

  /**
   * A settled `sent` or `unknown` that a matching prompt edge confirmed (M56 spec 11) becomes
   * `effective`, its reason dropped. That, {@link markReturned} and {@link markArrived} are the changes a
   * settled record can take, each once. Returns the outcome it had, or null when the record is not one a prompt edge may close.
   */
  markEffective(id: string): "sent" | "unknown" | null {
    const known = this.get(id);
    const receipt = known?.receipt;
    if (known === null || known.phase !== "settled" || receipt === undefined) return null;
    if (receipt.outcome !== "sent" && receipt.outcome !== "unknown") return null;
    // The event settled it (M102 spec 13): the window it waited in is closed.
    const { reason: _dropped, awaitingEventUntil: _closed, ...rest } = receipt;
    this.write({ ...known, receipt: { ...rest, outcome: "effective" } });
    return receipt.outcome;
  }

  /**
   * A settled `sent` receipt that said `queued`, or a `steered` one, gets `late: "returned"` (ADR 0122):
   * the harness put its text back into the input box, and it never became a prompt. The outcome and
   * `queued` stay, since both were true when it settled; the mark says what happened after. Taken once.
   * Returns whether the record took it.
   */
  markReturned(id: string): boolean {
    const known = this.get(id);
    const receipt = known?.receipt;
    if (known === null || known.phase !== "settled" || receipt === undefined) return false;
    const waited = (receipt.outcome === "sent" && receipt.queued === true) || receipt.outcome === "steered";
    if (!waited || receipt.late !== undefined) return false;
    this.write({ ...known, receipt: { ...receipt, late: "returned" } });
    return true;
  }

  /**
   * The person's "It arrived" on a settled `unknown` receipt of pane `paneId` (M102 spec 01): the receipt
   * gets `word: "arrived"` beside its outcome, which stays `unknown`. `not_found` when no such record sits
   * on that pane (an id of another pane is not told apart from an id nobody sent), `not_unknown` when it
   * is not settled or did not end `unknown`, `already` on a second mark. A receipt whose word is `override`
   * may be marked: `arrived` replaces it, since the override was counted when it was made and the newer
   * word is what the person said last. The mark is never a proof, so nothing else reads it as one.
   */
  markArrived(id: string, paneId: string): "marked" | "not_found" | "not_unknown" | "already" {
    const known = this.get(id);
    if (known === null || known.paneId !== paneId) return "not_found";
    const receipt = known.receipt;
    if (known.phase !== "settled" || receipt === undefined || receipt.outcome !== "unknown") return "not_unknown";
    if (receipt.word === "arrived") return "already";
    this.write({ ...known, receipt: { ...receipt, word: "arrived" } });
    return "marked";
  }

  /**
   * The request is held (M56 spec 15): its receipt says `held`, and the hold queue keeps the text. A
   * held record is not settled: a restart does not end it, and the release runs it again.
   */
  hold(id: string, receipt: SendReceipt): SendRecord | null {
    const known = this.get(id);
    if (known === null || known.phase === "settled") return null;
    const { submitSentAt: _never, ...rest } = known;
    const held: SendRecord = { ...rest, phase: "held", receipt };
    this.write(held);
    return held;
  }

  /** A held request's pane moved to an agent its own profile names: the record takes the pane's new generation. */
  moveHeld(id: string, paneGeneration: string): void {
    const known = this.get(id);
    if (known === null || known.phase !== "held" || known.paneGeneration === paneGeneration) return;
    this.write({ ...known, paneGeneration });
  }

  /** A held request's release starts: it runs again as accepted, bounded from now. Null when it is not held. */
  rearm(id: string, paneGeneration?: string): SendRecord | null {
    const known = this.get(id);
    if (known === null || known.phase !== "held") return null;
    const { receipt: _held, startedAt: _ran, ...rest } = known;
    // The pane's generation now, when the caller read one: the release runs against the pane as it is.
    const armed: SendRecord = { ...rest, phase: "accepted", runAt: this.now(), paneGeneration: paneGeneration ?? known.paneGeneration };
    this.write(armed);
    return armed;
  }

  /** The request's end: its receipt. A settled record changes once at most after this (`markEffective`, `markReturned`, or `markArrived`). */
  settle(id: string, receipt: SendReceipt): SendRecord | null {
    const known = this.get(id);
    if (known === null) return null;
    if (known.phase === "settled") return known;
    const settled: SendRecord = { ...known, phase: "settled", receipt };
    this.write(settled);
    return settled;
  }

  /** Every record on disk, oldest first. */
  list(): SendRecord[] {
    if (!existsSync(this.dir)) return [];
    const out: SendRecord[] = [];
    for (const name of readdirSync(this.dir)) {
      if (!name.endsWith(".json") || ASK_FILE.test(name)) continue;
      const stem = name.slice(0, -".json".length);
      if (!REQUEST_ID.test(stem)) continue;
      const record = this.get(stem);
      if (record !== null) out.push(record);
    }
    return out.toSorted((a, b) => a.acceptedAt - b.acceptedAt);
  }

  /**
   * After a start: every request that had not settled ends `unknown` (`crash`), with the receipt it
   * would have had and no read. Whether it had sent its submit key or not, the text may be in the box;
   * the person reads the pane and resends under a new id. Returns the records it settled.
   */
  recover(unsettled: (record: SendRecord) => SendReceipt): SendRecord[] {
    const settled: SendRecord[] = [];
    for (const record of this.list()) {
      // A held request waits for its release; the hold queue replays it.
      if (record.phase === "settled" || record.phase === "held") continue;
      const done = this.settle(record.id, unsettled(record));
      if (done !== null) settled.push(done);
    }
    return settled;
  }

  /** Drop settled records older than the keep window, then the oldest past the file cap. */
  prune(keepMs = REQUEST_KEEP_MS, keepFiles = REQUEST_KEEP_FILES): number {
    const all = this.list();
    const now = this.now();
    let dropped = 0;
    const drop = (record: SendRecord): void => {
      rmSync(this.path(record.id), { force: true });
      dropped++;
    };
    const kept: SendRecord[] = [];
    for (const record of all) {
      if (record.phase === "settled" && now - record.acceptedAt > keepMs) drop(record);
      else kept.push(record);
    }
    const settledKept = kept.filter((record) => record.phase === "settled");
    for (let i = 0; i < kept.length - keepFiles && i < settledKept.length; i++) drop(settledKept[i]!);
    // Ask answers keep by the same rules, counted on their own.
    const asks = this.listAsks();
    const askKept: AskRecord[] = [];
    for (const record of asks) {
      if (record.phase === "settled" && now - record.acceptedAt > keepMs) {
        rmSync(this.askPath(record.id), { force: true });
        dropped++;
      } else askKept.push(record);
    }
    const askSettled = askKept.filter((record) => record.phase === "settled");
    for (let i = 0; i < askKept.length - keepFiles && i < askSettled.length; i++) {
      rmSync(this.askPath(askSettled[i]!.id), { force: true });
      dropped++;
    }
    return dropped;
  }

  // ── Ask answers (M56 spec 08) ──

  private askPath(id: string): string {
    if (!ASK_ID.test(id)) throw new Error(`not an ask id: ${id}`);
    return join(this.dir, `ask.${id}.json`);
  }

  private writeAsk(record: AskRecord): void {
    const target = this.askPath(record.id);
    const temp = `${target}.tmp`;
    writeFileSync(temp, `${JSON.stringify(record)}\n`, { mode: 0o600 });
    chmodSync(temp, 0o600);
    renameSync(temp, target);
  }

  /** The stored answer of an ask id, or null. */
  getAsk(id: string): AskRecord | null {
    const target = this.askPath(id);
    if (!existsSync(target)) return null;
    try {
      // SAFETY: `JSON.parse` output IS a JsonValue; `parseAskRecord` checks every field.
      return parseAskRecord(JSON.parse(readFileSync(target, "utf8")) as JsonValue);
    } catch {
      return null;
    }
  }

  /**
   * Accept an answer: write its file before any key. The id is spent from here on: the same hash and
   * option replay the stored record, another one is `answered`.
   */
  acceptAsk(input: AskAcceptInput): AskAcceptResult {
    const known = this.getAsk(input.id);
    if (known !== null) {
      const same = known.hash === input.hash && known.optionId === input.optionId;
      return same ? { kind: "replay", record: known } : { kind: "answered", record: known };
    }
    const caller = doorCallerNow();
    const base: AskRecord = caller === null ? { ...input, acceptedAt: this.now(), phase: "accepted" } : { ...input, acceptedAt: this.now(), phase: "accepted", caller };
    const client = ownerClientNow();
    const record: AskRecord = client === null ? base : { ...base, via: "token", client };
    this.writeAsk(record);
    return { kind: "new", record };
  }

  /** The answer's end: its receipt. A settled record never changes again. */
  settleAsk(id: string, receipt: AskReceipt): AskRecord | null {
    const known = this.getAsk(id);
    if (known === null) return null;
    if (known.phase === "settled") return known;
    const settled: AskRecord = { ...known, phase: "settled", receipt };
    this.writeAsk(settled);
    return settled;
  }

  /** Every ask answer on disk, oldest first. */
  listAsks(): AskRecord[] {
    if (!existsSync(this.dir)) return [];
    const out: AskRecord[] = [];
    for (const name of readdirSync(this.dir)) {
      const id = ASK_FILE.exec(name)?.[1];
      if (id === undefined) continue;
      const record = this.getAsk(id);
      if (record !== null) out.push(record);
    }
    return out.toSorted((a, b) => a.acceptedAt - b.acceptedAt);
  }

  /** After a start: every answer that had not settled ends `unknown` (`crash`). Returns the records it settled. */
  recoverAsks(unsettled: (record: AskRecord) => AskReceipt): AskRecord[] {
    const settled: AskRecord[] = [];
    for (const record of this.listAsks()) {
      if (record.phase === "settled") continue;
      const done = this.settleAsk(record.id, unsettled(record));
      if (done !== null) settled.push(done);
    }
    return settled;
  }
}
