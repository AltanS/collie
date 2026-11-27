// The ONE file under bridge/hill/ that reads an unvalidated value (the hill, M96): a post's fields off
// the walky socket, a phone's answer body, and the decisions file on disk. Every reader is total over
// garbage: no input makes one throw, and a field that fails its rule fails the record. What a field
// MEANS (caps, cleaning, live addresses) is the service's to judge (service.ts); here only the shape.

import type { JsonObject, JsonValue } from "../json.ts";
import { asJsonBoolean, asJsonNumber, asJsonObject, asJsonString } from "../../web/src/lib/json.ts";
import {
  HILL_DEVICE_ID_RE,
  HILL_ID_RE,
  HILL_IMAGE_PATH_MAX,
  HILL_MEDIA_ID_RE,
  HILL_MEDIA_MAX,
  HILL_MEDIA_MIMES,
  HILL_PRIORITIES,
  HILL_STATES,
  HILL_TEXT_MODES,
  HILL_TRICK_DELIVERIES,
  hillCollieRef,
  hillIdOfNode,
  type HillAnswerRequest,
  type HillDecision,
  type HillImageInput,
  type HillMedia,
  type HillOption,
  type HillPostInput,
  type HillPriority,
  type HillRefusalCode,
  type HillState,
  type HillTextMode,
  HILL_GROUP_HASH_RE,
  HILL_GROUP_PARTS,
  type HillGroupAnswer,
  cardName,
  HILL_ANSWERS_MAX,
  HILL_ASK_FILE_PATH_MAX,
  HILL_ASK_FILES_MAX,
  HILL_ASK_HEADING_MAX,
  HILL_ASK_MARKS,
  askMarkOrDefault,
  type HillAnswersEntry,
  type HillAnswersRequest,
  type HillAsk,
  type HillAskFile,
  type HillAskFileInput,
  type HillAskInput,
} from "../../web/src/lib/hill/wire.ts";
import { parseRelPath } from "../files-view.ts";
import { isRequestId } from "../worktree-receipts.ts";
import { readGroup } from "./group.ts";
import { parseDecisionView, type View } from "../../web/src/lib/tricks/schema.ts";

/** What the socket answers a status or withdraw whose id is not a decision id. */
export const HILL_BAD_ID = "bad request: an ask id is ak_ and 12 characters";

/** The longest raw string a post or an answer may carry before cleaning. Longer is refused, not cut. */
export const HILL_RAW_MAX = 32 * 1024;

/** The most entries a raw list (options, links) is read for. More is refused, never cut. */
const RAW_LIST_MAX = 50;

/** A post that is not a post: the plain words, and the contract's code when one names the field. */
export interface HillPostRefusal {
  readonly ok: false;
  readonly code: HillRefusalCode | null;
  readonly error: string;
}

/** What `readPostFields` answers. */
export type HillPostRead = { readonly ok: true; readonly input: HillPostInput } | HillPostRefusal;

function refused(code: HillRefusalCode | null, error: string): HillPostRefusal {
  return { ok: false, code, error };
}

/** A string field that is absent, null, or a string within the raw cap. Undefined: none of those. */
function optionalText(row: JsonObject, key: string): string | null | undefined {
  const value = row[key];
  if (value === undefined || value === null) return null;
  const text = asJsonString(value);
  return text === undefined || text.length > HILL_RAW_MAX ? undefined : text;
}

function isPriority(value: string | undefined): value is HillPriority {
  return HILL_PRIORITIES.some((priority) => priority === value);
}

function isTextMode(value: string | undefined): value is HillTextMode {
  return HILL_TEXT_MODES.some((mode) => mode === value);
}

function isState(value: string | undefined): value is HillState {
  return HILL_STATES.some((state) => state === value);
}

/** One option as posted: `{ intent, label, detail?, cost?, confirm? }`, every part a string. */
function readOption(value: JsonValue | undefined): HillOption | null {
  const row = asJsonObject(value);
  if (row === undefined) return null;
  const intent = asJsonString(row.intent);
  const label = asJsonString(row.label);
  const detail = optionalText(row, "detail");
  const cost = optionalText(row, "cost");
  const confirm = optionalText(row, "confirm");
  if (intent === undefined || label === undefined || label.length > HILL_RAW_MAX || detail === undefined || cost === undefined || confirm === undefined) return null;
  const base: HillOption = { intent, label };
  const withDetail = detail === null ? base : { ...base, detail };
  const withCost = cost === null ? withDetail : { ...withDetail, cost };
  return confirm === null ? withCost : { ...withCost, confirm };
}

/** One image as posted: `{ path, caption? }`. What the path names is the service's to check. */
function readImage(value: JsonValue | undefined): HillImageInput | null {
  const row = asJsonObject(value);
  if (row === undefined) return null;
  const path = asJsonString(row.path);
  const caption = optionalText(row, "caption");
  if (path === undefined || path.length > HILL_IMAGE_PATH_MAX || caption === undefined) return null;
  return caption === null ? { path } : { path, caption };
}

function readLink(value: JsonValue | undefined): { label: string; href: string } | null {
  const row = asJsonObject(value);
  const label = asJsonString(row?.label);
  const href = asJsonString(row?.href);
  if (label === undefined || href === undefined || label.length > HILL_RAW_MAX || href.length > HILL_RAW_MAX) return null;
  return { label, href };
}

/**
 * The post fields of a `hill.post` socket request, typed. The bridge fills `from` itself, so a `from`
 * in the request is ignored. A field of the wrong type is refused with the code of its field where the
 * contract has one; a request id, a priority or an expiry of the wrong shape has none (the CLI checks
 * all three before it asks), and the words say so.
 */
export function readPostFields(row: JsonObject): HillPostRead {
  // A group of cards is Collie's own (crew slice 8): no post from a session, a crew member or a trick carries one.
  if (row.group !== undefined || row.parts !== undefined) return refused("bad_body", HILL_GROUP_NOT_YOURS);
  const requestId = asJsonString(row.requestId);
  if (!isRequestId(requestId)) return refused(null, "bad request: an ask's request id is a UUID");
  const title = asJsonString(row.title);
  if (title === undefined || title.length > HILL_RAW_MAX) return refused("bad_title", "an ask needs a title");
  const summary = asJsonString(row.summary);
  if (summary === undefined || summary.length > HILL_RAW_MAX) return refused("bad_summary", "an ask needs a summary");
  const body = optionalText(row, "body");
  if (body === undefined) return refused("bad_body", "the body is text");
  const rawOptions = row.options ?? [];
  if (!Array.isArray(rawOptions) || rawOptions.length > RAW_LIST_MAX) return refused("bad_option", "options are a list");
  const options: HillOption[] = [];
  for (const entry of rawOptions) {
    const option = readOption(entry);
    if (option === null) return refused("bad_option", "an option is an intent and a label");
    options.push(option);
  }
  const textRaw = row.text ?? "optional";
  const text = asJsonString(textRaw);
  if (!isTextMode(text)) return refused("bad_text_mode", "text is none, optional or required");
  let recommends: HillPostInput["recommends"] = null;
  if (row.recommends !== undefined && row.recommends !== null) {
    const rec = asJsonObject(row.recommends);
    const intent = asJsonString(rec?.intent);
    const why = asJsonString(rec?.why);
    if (intent === undefined || why === undefined || why.length > HILL_RAW_MAX) return refused("bad_recommends", "a recommendation is an option's intent and a why");
    recommends = { intent, why };
  }
  const rawLinks = row.links ?? [];
  if (!Array.isArray(rawLinks) || rawLinks.length > RAW_LIST_MAX) return refused("bad_link", "links are a list");
  const links: Array<{ label: string; href: string }> = [];
  for (const entry of rawLinks) {
    const link = readLink(entry);
    if (link === null) return refused("bad_link", "a link is a label and an address");
    links.push(link);
  }
  // Taken and ignored: a forwarded post of an older member may carry any of the three, and the decision stores the one constant
  // (service.ts, wire.ts ASK_PRIORITY_FIXED). A value outside the three is still a post of the wrong shape.
  const priorityRaw = row.priority ?? "today";
  const priority = asJsonString(priorityRaw);
  if (!isPriority(priority)) return refused(null, "bad request: a priority is now, today or later");
  const about = optionalText(row, "about");
  const replyTo = optionalText(row, "replyTo");
  if (about === undefined || replyTo === undefined) return refused("bad_target", "an address is text");
  const supersedes = optionalText(row, "supersedes");
  if (supersedes === undefined || (supersedes !== null && !HILL_ID_RE.test(supersedes))) return refused("bad_supersedes", "supersedes names an ask id, ak_ and 12 characters");
  let expiresAt: number | null = null;
  if (row.expiresAt !== undefined && row.expiresAt !== null) {
    const at = asJsonNumber(row.expiresAt);
    if (at === undefined || !Number.isSafeInteger(at)) return refused(null, "bad request: an expiry is epoch milliseconds");
    expiresAt = at;
  }
  const rawImages = row.images ?? [];
  if (!Array.isArray(rawImages)) return refused("bad_image", "images are a list");
  if (rawImages.length > HILL_MEDIA_MAX) return refused("too_many_images", `an ask has at most ${String(HILL_MEDIA_MAX)} images`);
  const images: HillImageInput[] = [];
  for (const entry of rawImages) {
    const image = readImage(entry);
    if (image === null) return refused("bad_image", "an image is a path and an optional caption");
    images.push(image);
  }
  const input: HillPostInput = { requestId, title, summary, body: body ?? "", options, text, recommends, links, priority, about, replyTo, supersedes, expiresAt, images };
  // An ask (`collie walky ask`): a post from a bridge before asks never carries the field.
  if (row.ask !== undefined && row.ask !== null) {
    const ask = readAskInput(row.ask);
    if ("error" in ask) return refused(ask.code, ask.error);
    input.ask = ask;
  }
  // The view is the one field read with the schema's own view parser: its refusal names the node.
  if (row.view !== undefined && row.view !== null) {
    // An image node's `ref` names one of this post's images, so the count goes with the view.
    const read = parseDecisionView(row.view, "/view", { images: images.length });
    const first = read.refusals[0];
    if (read.view === undefined) return refused("bad_body", first === undefined ? "the view is refused" : `the view is refused at ${first.path}: ${first.reason}`);
    input.view = read.view;
  }
  return { ok: true, input };
}

/** UTF-8 bytes of a string. */
function utf8Bytes(text: string): number {
  return new TextEncoder().encode(text).byteLength;
}

/** A positive whole line number, or undefined when the value is none of that. */
function lineOf(value: JsonValue | undefined): number | undefined {
  const n = asJsonNumber(value);
  return n !== undefined && Number.isSafeInteger(n) && n > 0 ? n : undefined;
}

/**
 * The `ask` of a post (`collie walky ask`): `{ words, files: [{ path, heading?, line? }] }`. Each path is
 * the absolute real path the CLI resolved; what it names is the service's to check, under the Files rules.
 */
function readAskInput(value: JsonValue): HillAskInput | { readonly code: HillRefusalCode; readonly error: string } {
  const row = asJsonObject(value);
  const words = asJsonBoolean(row?.words);
  if (row === undefined || words === undefined) return { code: "bad_body", error: "bad request: an ask is { words, files }" };
  const raw = row.files ?? [];
  if (!Array.isArray(raw)) return { code: "bad_file", error: "bad request: an ask's files are a list" };
  if (raw.length > HILL_ASK_FILES_MAX) return { code: "bad_file", error: `--file may be given at most ${String(HILL_ASK_FILES_MAX)} times. You gave ${String(raw.length)}.` };
  const files: HillAskFileInput[] = [];
  for (const entry of raw) {
    const file = asJsonObject(entry);
    const path = asJsonString(file?.path);
    if (file === undefined || path === undefined || path === "") return { code: "bad_file", error: "bad request: a linked file is { path, heading?, line? }" };
    if (utf8Bytes(path) > HILL_ASK_FILE_PATH_MAX) return { code: "bad_file", error: `--file path has more than ${String(HILL_ASK_FILE_PATH_MAX)} bytes` };
    const heading = file.heading === undefined || file.heading === null ? undefined : asJsonString(file.heading);
    if (file.heading !== undefined && file.heading !== null && (heading === undefined || [...heading].length > HILL_ASK_HEADING_MAX)) return { code: "bad_file", error: `--file #heading is at most ${String(HILL_ASK_HEADING_MAX)} characters` };
    const line = file.line === undefined || file.line === null ? undefined : lineOf(file.line);
    if (file.line !== undefined && file.line !== null && line === undefined) return { code: "bad_file", error: "--file :line is a positive whole number" };
    if (heading !== undefined && line !== undefined) return { code: "bad_file", error: "--file takes #heading or :line, not both" };
    const base: HillAskFileInput = { path };
    files.push(heading !== undefined ? { ...base, heading } : line !== undefined ? { ...base, line } : base);
  }
  return { words, files };
}

/** A stored linked file, or null: a path the Files routes take (relative, no `..`, no `.git`), and its place. */
function readAskFile(value: JsonValue | undefined): HillAskFile | null {
  const row = asJsonObject(value);
  const path = asJsonString(row?.path);
  if (row === undefined || path === undefined || path === "" || utf8Bytes(path) > HILL_ASK_FILE_PATH_MAX || parseRelPath(path) === null) return null;
  const heading = row.heading === undefined ? undefined : asJsonString(row.heading);
  if (row.heading !== undefined && (heading === undefined || [...heading].length > HILL_ASK_HEADING_MAX)) return null;
  const line = row.line === undefined ? undefined : lineOf(row.line);
  if (row.line !== undefined && line === undefined) return null;
  const base: HillAskFile = { path };
  if (heading !== undefined) return { ...base, heading };
  return line === undefined ? base : { ...base, line };
}

/** A stored decision's `ask`, or null when any part fails (the decision then fails too). */
function readStoredAsk(value: JsonValue | undefined): HillAsk | null {
  const row = asJsonObject(value);
  const words = asJsonBoolean(row?.words);
  if (row === undefined || words === undefined || !Array.isArray(row.files) || row.files.length > HILL_ASK_FILES_MAX) return null;
  const files: HillAskFile[] = [];
  for (const entry of row.files) {
    const file = readAskFile(entry);
    if (file === null) return null;
    files.push(file);
  }
  const root = row.root === null ? null : asJsonString(row.root);
  if (root === undefined || (root !== null && (root === "" || root.length > 256))) return null;
  const confirmedAt = row.confirmedAt === undefined ? undefined : asJsonNumber(row.confirmedAt);
  if (row.confirmedAt !== undefined && (confirmedAt === undefined || !Number.isSafeInteger(confirmedAt) || confirmedAt <= 0)) return null;
  // A record from before the mark reads by its confirmedAt; a mark word this bridge does not know reads as
  // `unchecked`, never as a `carried` nobody set.
  const known = HILL_ASK_MARKS.find((mark) => mark === row.mark);
  const mark = row.mark === undefined ? askMarkOrDefault(undefined, confirmedAt) : (known ?? "unchecked");
  const endedAt = row.endedAt === undefined ? undefined : asJsonNumber(row.endedAt);
  if (row.endedAt !== undefined && (endedAt === undefined || !Number.isSafeInteger(endedAt) || endedAt <= 0)) return null;
  const marked: HillAsk = { words, files, root, mark };
  const ask = confirmedAt === undefined ? marked : { ...marked, confirmedAt };
  return endedAt === undefined ? ask : { ...ask, endedAt };
}

/** What `readAnswersRequest` answers: the request, or the words of the 400. */
export type HillAnswersRead = { readonly ok: true; readonly request: HillAnswersRequest } | { readonly ok: false; readonly error: string };

/**
 * A phone's `POST /api/hill/answers` body (one Send per session, Asks), or why it is not one: `rid` a
 * canonical UUID, `answers` 1 to {@link HILL_ANSWERS_MAX} entries, each `{ id, intent, text? }` with a
 * Decision id named once, an intent of at most 32 characters and a text that is a string or null. What the
 * ids and intents mean is the service's to judge. Another shape is a 400 and writes no receipt.
 */
export function readAnswersRequest(value: JsonValue | undefined): HillAnswersRead {
  const row = asJsonObject(value);
  if (row === undefined) return { ok: false, error: "bad body" };
  const rid = asJsonString(row.rid);
  if (!isRequestId(rid)) return { ok: false, error: "bad rid" };
  const raw = row.answers;
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > HILL_ANSWERS_MAX) return { ok: false, error: `bad answers: 1 to ${String(HILL_ANSWERS_MAX)}` };
  const answers: HillAnswersEntry[] = [];
  for (const entry of raw) {
    const one = asJsonObject(entry);
    const id = asJsonString(one?.id);
    const intent = asJsonString(one?.intent);
    if (one === undefined || id === undefined || !HILL_ID_RE.test(id)) return { ok: false, error: "bad id" };
    if (answers.some((held) => held.id === id)) return { ok: false, error: "bad answers: an id is named twice" };
    if (intent === undefined || intent === "" || intent.length > 32) return { ok: false, error: "bad intent" };
    const text = one.text === null || one.text === undefined ? null : asJsonString(one.text);
    if (text === undefined || (text !== null && text.length > HILL_RAW_MAX)) return { ok: false, error: "bad text" };
    answers.push({ id, intent, text });
  }
  return { ok: true, request: { rid, answers } };
}

/** The refusal of a post that carries a group of cards: only Collie's own Decision has one. */
export const HILL_GROUP_NOT_YOURS = "a group of cards is Collie's own; post one card with a view";

/**
 * An answer's group fields: the digest, and from an older phone bundle the cards it opened, 1 to
 * {@link HILL_GROUP_PARTS}.max, each once. `opened` is read so an older bundle's answer stays well formed, and
 * then ignored (ADR 0156): the bridge no longer asks which cards a phone opened.
 */
function readGroupAnswer(value: JsonValue | undefined): HillGroupAnswer | null | undefined {
  if (value === undefined || value === null) return null;
  const row = asJsonObject(value);
  const digest = asJsonString(row?.digest);
  if (digest === undefined || !HILL_GROUP_HASH_RE.test(digest)) return undefined;
  const opened = row?.opened;
  if (opened === undefined) return { digest };
  if (!Array.isArray(opened) || opened.length > HILL_GROUP_PARTS.max) return undefined;
  const cards: number[] = [];
  for (const entry of opened) {
    const n = asJsonNumber(entry);
    if (n === undefined || !Number.isSafeInteger(n) || n < 1 || n > HILL_GROUP_PARTS.max || cards.includes(n)) return undefined;
    cards.push(n);
  }
  return { digest, opened: cards };
}

/** What `readAnswerRequest` answers: the request, or the words of the 400. */
export type HillAnswerRead = { readonly ok: true; readonly request: HillAnswerRequest; readonly id: string } | { readonly ok: false; readonly error: string };

/**
 * The level `POST /api/hill/answer` needs: a paired device with the write right. The answer to a trick's
 * proposal card switches the trick on, so a read-only device can never give it (security read of package I,
 * 2026-11-17, point 7). bridge/server.ts asks the guard for exactly this level; api-front-gate.test.ts holds it.
 */
export const HILL_ANSWER_RIGHT = "write" as const;

/**
 * A phone's `POST /api/hill/answer` body, or why it is not one: `rid` a canonical UUID, `node`
 * `hill/<decision id>`, `intent` a string of at most 32 characters, `value.text` a string or null. A body
 * of another shape is a 400 and writes no receipt.
 */
export function readAnswerRequest(value: JsonValue | undefined): HillAnswerRead {
  const row = asJsonObject(value);
  if (row === undefined) return { ok: false, error: "bad body" };
  const rid = asJsonString(row.rid);
  if (!isRequestId(rid)) return { ok: false, error: "bad rid" };
  const node = asJsonString(row.node);
  const id = node === undefined ? null : hillIdOfNode(node);
  if (node === undefined || id === null) return { ok: false, error: "bad node" };
  const intent = asJsonString(row.intent);
  if (intent === undefined || intent === "" || intent.length > 32) return { ok: false, error: "bad intent" };
  const box = asJsonObject(row.value);
  if (box === undefined) return { ok: false, error: "bad value" };
  const text = box.text === null || box.text === undefined ? null : asJsonString(box.text);
  if (text === undefined || (text !== null && text.length > HILL_RAW_MAX)) return { ok: false, error: "bad value" };
  const group = readGroupAnswer(row.group);
  if (group === undefined) return { ok: false, error: "bad group" };
  return { ok: true, id, request: group === null ? { rid, node, intent, value: { text } } : { rid, node, intent, value: { text }, group } };
}

// ── The decisions file ──────────────────────────────────────────────────────────────────────────

function stringOrNull(row: JsonObject, key: string): string | null | undefined {
  if (row[key] === null) return null;
  return asJsonString(row[key]);
}

function numberOrNull(row: JsonObject, key: string): number | null | undefined {
  if (row[key] === null) return null;
  const n = asJsonNumber(row[key]);
  return n !== undefined && Number.isSafeInteger(n) ? n : undefined;
}

/** How a stored decision is read. */
export interface ReadDecisionOptions {
  /**
   * Whether a Decision of Collie's own (`from.kind` `collie`) reads. This bridge's own store says yes
   * (store.ts): a decision that arrives from anywhere else never stands for Collie, and is never stored
   * or answered as one. The one other yes is a `status` or `withdraw` reply, which is only shown: the CLI
   * prints it, and a crew member hands its lead's reply on to the CLI. The bridge that holds the card
   * decides who may read it (hill/service.ts `status`: the poster, or the session `replyTo` names, which
   * for a proposal card is the proposing session as the lead placed it). Default: no.
   */
  readonly collie?: boolean;
  /**
   * Whether a program's ask (`from.kind` `client`, M109 spec 04) reads. Only this bridge's own store says
   * yes (store.ts): a program's ask is posted here, by a token of this machine, and never arrives from a
   * crew wire or a deputy's copy. Default: no.
   */
  readonly client?: boolean;
}

/** A client token's public id, as the token file names it (bridge/client-tokens.ts). */
const CLIENT_ID_RE = /^[a-z2-7]{8}$/u;

function readFrom(value: JsonValue | undefined, opts: ReadDecisionOptions): HillDecision["from"] | null {
  const row = asJsonObject(value);
  if (row === undefined) return null;
  const kind = asJsonString(row.kind);
  const address = stringOrNull(row, "address");
  const trickId = stringOrNull(row, "trickId");
  const memberId = stringOrNull(row, "memberId");
  const harness = stringOrNull(row, "harness");
  const label = asJsonString(row.label);
  const host = stringOrNull(row, "host");
  const trickKey = stringOrNull(row, "trickKey");
  const trickHost = stringOrNull(row, "trickHost");
  const collie = kind === "collie" && opts.collie === true;
  if (kind === "client") return opts.client === true ? readClientFrom(row, { address, trickId, trickKey, trickHost, memberId, harness, label, host }) : null;
  if ((kind !== "agent" && kind !== "trick" && !collie) || address === undefined || trickId === undefined || memberId === undefined) return null;
  if (harness === undefined || label === undefined || host === undefined || trickKey === undefined || trickHost === undefined) return null;
  // A trick's decision names its trick, its key and the bridge its tap goes to. One without them (the dev
  // lane stored some before `trickHost` existed) does not read: the store keeps it raw (store.ts).
  if (kind === "trick" && (trickId === null || trickKey === null || trickHost === null)) return null;
  // Only Collie's own decision carries a `ref`; on any other kind it is a forgery, and the decision fails.
  if (!collie) return row.ref === undefined ? { kind: kind === "trick" ? "trick" : "agent", address, trickId, trickKey, memberId, harness, label, host, trickHost } : null;
  // Collie's own names what it is about, and nothing of an agent's or a trick's.
  const refRow = asJsonObject(row.ref);
  const ref = hillCollieRef(asJsonString(refRow?.type), asJsonString(refRow?.id), asJsonString(refRow?.hash));
  if (ref === null || address !== null || trickId !== null || trickKey !== null || trickHost !== null) return null;
  // The display name is optional: a card stored before it existed, or one whose name is not text, has none.
  const name = cardName(asJsonString(row.name));
  const base = { kind: "collie" as const, address, trickId, trickKey, memberId, harness, label, host, trickHost, ref };
  return name === undefined ? base : { ...base, name };
}

/**
 * A program's `from`: its token's id and stored name, and nothing of an agent's, a trick's or Collie's own.
 * Any field that says otherwise fails the decision.
 */
function readClientFrom(
  row: JsonObject,
  read: { readonly address: string | null | undefined; readonly trickId: string | null | undefined; readonly trickKey: string | null | undefined; readonly trickHost: string | null | undefined; readonly memberId: string | null | undefined; readonly harness: string | null | undefined; readonly label: string | undefined; readonly host: string | null | undefined },
): HillDecision["from"] | null {
  const clientId = asJsonString(row.clientId);
  if (clientId === undefined || !CLIENT_ID_RE.test(clientId) || row.ref !== undefined || row.name !== undefined) return null;
  if (read.address !== null || read.trickId !== null || read.trickKey !== null || read.trickHost !== null || read.harness !== null) return null;
  if (read.memberId === undefined || read.label === undefined || read.host === undefined) return null;
  return { kind: "client", address: null, trickId: null, trickKey: null, memberId: read.memberId, harness: null, label: read.label, host: read.host, trickHost: null, clientId };
}

function readTarget(value: JsonValue | undefined): HillDecision["target"] | undefined {
  if (value === null) return null;
  const row = asJsonObject(value);
  const label = asJsonString(row?.label);
  const host = row === undefined ? undefined : stringOrNull(row, "host");
  const unattended = asJsonBoolean(row?.unattended);
  if (label === undefined || host === undefined || unattended === undefined) return undefined;
  return { label, host, unattended };
}

const DELIVERIES = ["typed", "held", "unknown", "none"] as const;

function readAnswer(value: JsonValue | undefined): HillDecision["answer"] | undefined {
  if (value === null) return null;
  const row = asJsonObject(value);
  if (row === undefined) return undefined;
  const rid = asJsonString(row.rid);
  const intent = asJsonString(row.intent);
  const label = stringOrNull(row, "label");
  const text = stringOrNull(row, "text");
  const by = asJsonString(row.by);
  const at = asJsonNumber(row.at);
  const deliveryText = asJsonString(row.delivery);
  const delivery = DELIVERIES.find((candidate) => candidate === deliveryText);
  const trickText = asJsonString(row.trick);
  const trick = HILL_TRICK_DELIVERIES.find((candidate) => candidate === trickText);
  if (rid === undefined || intent === undefined || label === undefined || text === undefined || by === undefined) return undefined;
  if (at === undefined || !Number.isSafeInteger(at) || delivery === undefined || trick === undefined) return undefined;
  // Absent on an answer stored before answers carried the device's record id.
  const deviceId = row.deviceId === undefined ? undefined : asJsonString(row.deviceId);
  if (row.deviceId !== undefined && (deviceId === undefined || !HILL_DEVICE_ID_RE.test(deviceId))) return undefined;
  if (row.unconfirmed !== undefined && row.unconfirmed !== true) return undefined;
  const base = { rid, intent, label, text, by, at, delivery, trick };
  const answer = row.unconfirmed === true ? { ...base, unconfirmed: true as const } : base;
  return deviceId === undefined ? answer : { ...answer, deviceId };
}

function readStoredOptions(value: JsonValue | undefined): HillOption[] | null {
  if (!Array.isArray(value)) return null;
  const out: HillOption[] = [];
  for (const entry of value) {
    const option = readOption(entry);
    if (option === null) return null;
    out.push(option);
  }
  return out;
}

function readStoredLinks(value: JsonValue | undefined): Array<{ label: string; href: string }> | null {
  if (!Array.isArray(value)) return null;
  const out: Array<{ label: string; href: string }> = [];
  for (const entry of value) {
    const link = readLink(entry);
    if (link === null) return null;
    out.push(link);
  }
  return out;
}

const MEDIA_FIELD_MAX = 4096;

function readOneMedia(value: JsonValue | undefined): HillMedia | null {
  const row = asJsonObject(value);
  if (row === undefined) return null;
  const id = asJsonString(row.id);
  const mimeText = asJsonString(row.mime);
  const mime = HILL_MEDIA_MIMES.find((candidate) => candidate === mimeText);
  const bytes = asJsonNumber(row.bytes);
  const width = numberOrNull(row, "width");
  const height = numberOrNull(row, "height");
  const caption = row.caption === undefined ? undefined : asJsonString(row.caption);
  if (id === undefined || !HILL_MEDIA_ID_RE.test(id) || row.kind !== "image" || mime === undefined) return null;
  if (bytes === undefined || !Number.isSafeInteger(bytes) || bytes < 0 || width === undefined || height === undefined) return null;
  if (row.caption !== undefined && (caption === undefined || caption.length > MEDIA_FIELD_MAX)) return null;
  const media: HillMedia = { id, kind: "image", mime, bytes, width, height };
  return caption === undefined ? media : { ...media, caption };
}

/** A stored decision's images. Absent reads as none (a file written before images); any bad entry fails the decision. */
function readStoredMedia(value: JsonValue | undefined): HillMedia[] | null {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > HILL_MEDIA_MAX) return null;
  const out: HillMedia[] = [];
  for (const entry of value) {
    const media = readOneMedia(entry);
    if (media === null || out.some((held) => held.id === media.id)) return null;
    out.push(media);
  }
  return out;
}

/**
 * A stored decision's view: absent reads as none (a file written before views). One the schema's
 * parser refuses now (a rule a later build tightened) is left out and the decision stays, as the phone
 * does with a view it cannot draw: the person still sees the question and its options.
 *
 * Its image `ref`s are NOT counted against the stored media here. The post checked them against its own
 * images (strict at write); a media entry pruned or lost since must not drop the whole view on read.
 * The phone leaves out an image node whose `ref` has no picture and draws the rest.
 */
function storedView(value: JsonValue | undefined): View | undefined {
  if (value === undefined) return undefined;
  return parseDecisionView(value, "/view").view;
}

/** One decision as the file stored it, or null when any field fails. */
export function readDecision(value: JsonValue | undefined, opts: ReadDecisionOptions = {}): HillDecision | null {
  const row = asJsonObject(value);
  if (row === undefined || row.v !== 1) return null;
  const id = asJsonString(row.id);
  const requestId = asJsonString(row.requestId);
  const from = readFrom(row.from, opts);
  const about = stringOrNull(row, "about");
  const priority = asJsonString(row.priority);
  const priorityAsked = asJsonString(row.priorityAsked);
  const title = asJsonString(row.title);
  const summary = asJsonString(row.summary);
  const body = asJsonString(row.body);
  const options = readStoredOptions(row.options);
  const text = asJsonString(row.text);
  if (id === undefined || !HILL_ID_RE.test(id) || !isRequestId(requestId) || from === null || about === undefined) return null;
  if (!isPriority(priority) || !isPriority(priorityAsked) || title === undefined || summary === undefined || body === undefined) return null;
  if (options === null || !isTextMode(text)) return null;
  let recommends: HillDecision["recommends"] = null;
  if (row.recommends !== null) {
    const rec = asJsonObject(row.recommends);
    const intent = asJsonString(rec?.intent);
    const why = asJsonString(rec?.why);
    if (intent === undefined || why === undefined) return null;
    recommends = { intent, why };
  }
  const links = readStoredLinks(row.links);
  const replyTo = stringOrNull(row, "replyTo");
  const target = readTarget(row.target);
  const supersedes = stringOrNull(row, "supersedes");
  const supersededBy = stringOrNull(row, "supersededBy");
  const expiresAt = numberOrNull(row, "expiresAt");
  const at = asJsonNumber(row.at);
  const stateText = asJsonString(row.state);
  const closedAt = numberOrNull(row, "closedAt");
  const closedReason = stringOrNull(row, "closedReason");
  const answer = readAnswer(row.answer);
  const media = readStoredMedia(row.media);
  // Absent on a decision stored before posts carried a digest: kept absent.
  const postDigest = row.postDigest === undefined ? undefined : asJsonString(row.postDigest);
  if (media === null || (row.postDigest !== undefined && (postDigest === undefined || !/^[0-9a-f]{64}$/u.test(postDigest)))) return null;
  if (links === null || replyTo === undefined || target === undefined || supersedes === undefined || supersededBy === undefined) return null;
  if (expiresAt === undefined || at === undefined || !Number.isSafeInteger(at) || !isState(stateText)) return null;
  if (closedAt === undefined || closedReason === undefined || answer === undefined) return null;
  const view = storedView(row.view);
  const decision: HillDecision = {
    v: 1,
    id,
    requestId,
    from,
    about,
    priority,
    priorityAsked,
    title,
    summary,
    body,
    options,
    text,
    recommends,
    media,
    links,
    replyTo,
    target,
    supersedes,
    supersededBy,
    expiresAt,
    at,
    state: stateText,
    closedAt,
    closedReason,
    answer,
  };
  if (view !== undefined) decision.view = view;
  // A group of cards rides only on Collie's own Decision, and only whole: any card or hash that fails drops the decision.
  if (row.group !== undefined) {
    const group = from.kind === "collie" && from.ref !== undefined ? readGroup(row.group, from.ref, options) : null;
    if (group === null || view !== undefined) return null;
    decision.group = group;
  }
  // An ask (`collie walky ask`): only an agent posts one, and any part that fails drops the decision.
  if (row.ask !== undefined) {
    const read = from.kind === "agent" || from.kind === "client" ? readStoredAsk(row.ask) : null;
    // A program's ask links no file and has no Files root (M109 spec 04).
    const ask = from.kind === "client" && read !== null && (read.files.length > 0 || read.root !== null) ? null : read;
    if (ask === null) return null;
    decision.ask = ask;
  }
  // Absent until the person wrote to the posting session (1.29.0): kept absent; a bad value drops only the
  // mark. Only an agent's card has a posting session (C-A7): a trick's or Collie's own never carries it.
  const spokeAfter = asJsonNumber(row.spokeAfter);
  if (spokeAfter !== undefined && Number.isSafeInteger(spokeAfter) && spokeAfter > 0 && decision.state === "open" && from.kind === "agent" && decision.ask === undefined) decision.spokeAfter = spokeAfter;
  return postDigest === undefined ? decision : { ...decision, postDigest };
}
