import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { holds, type Right } from "./api/operations.ts";
import type { JsonObject, JsonValue } from "./json.ts";
import { renameBusy, renameBusySync, type RenameSeams, type RenameSyncSeams } from "./busy-rename.ts";
import { hashesEqual, sha256Hex } from "./pairing.ts";
import { asJsonNumber, asJsonObject, asJsonString } from "../web/src/lib/json.ts";
import { holdStat, statFactsOf, stillHolds, type StatFacts, type StatHeld } from "./stat-held.ts";

// ── NAMED CLIENT TOKENS: A PROGRAM'S CREDENTIAL, WITH A LEVEL (M109 spec 01) ───────────────────────
//
// A client token is how another program (an orchestrator agent, the terminal client, a script, an
// assistant outside the machine) reaches this bridge's HTTP port. It has a NAME (the client's identity in
// the audit log), a LEVEL (`see < read < send < control`, bridge/api/operations.ts) and an expiry. Which
// routes a level reaches is ONE table, bridge/api/http-routes.ts; the check is `apiFrontGate`.
//
// ── ITS OWN FILE, NEVER THE PHONE'S REGISTRY ──────────────────────────────────────────────────────
// The tokens live in `<stateDir>/client-tokens.json`, not in `paired-devices.json`. A paired device is
// kind `device` by being in that registry, and that file does not change at all. The reasons (the
// lead's decision 1 on the phase-1 note, 2026-11-26):
//   - the registry's reader rebuilds each entry from the fields it knows (`coerceRegistry`), so an older
//     build, after a rollback or as another lane's binary, would read a client entry as a FULL DEVICE and
//     drop its level on the next write. An older build never reads this file: a client token
//     authenticates there as nobody, the closed reading;
//   - the lead syncs the registry to its deputy (`syncedDevicesOf`), which adopts it at takeover as
//     devices. This file is never synced;
//   - the bridge stamps `lastSeenAt` into the registry by a read-modify-write that can race a revoke in
//     another process. This file has ONE writer, the CLI (`collie token`); the bridge writes "last used"
//     to its own file, {@link CLIENT_SEEN_FILENAME}, and never writes the token file.
//
// ── THE TOKEN ──────────────────────────────────────────────────────────────────────────────────────
// `ct_<id>_<secret>`: `id` is 8 base32 characters, public, also the handle in `token list` and in the
// audit log; `secret` is 32 random bytes in base64url (43 characters). Only the SHA-256 of the secret is
// stored. A bearer with the `ct_` prefix is a client token and is read here only, never by the device
// registry; a device token (43 characters) and a trick's run token (43 characters) never have it.
//
// THE HONEST LIMIT. Any program that runs as the owner can read and WRITE this file, and so give itself a
// token of any level. A level limits mistakes, one leaked token and clients outside the machine; it is
// not a wall between programs of the same user (docs/security.md, "What a program running as you can
// still do"). `collie token mint` says so.

/** File under the state dir holding the client tokens. Written by the CLI only. */
export const CLIENT_TOKENS_FILENAME = "client-tokens.json";
/** File under the state dir holding when each client token was last used. Written by the bridge only. */
export const CLIENT_SEEN_FILENAME = "client-tokens-seen.json";

/** The prefix every client token carries. */
export const CLIENT_TOKEN_PREFIX = "ct_";
/** The id alphabet: lower-case base32 (RFC 4648 letters and 2-7). */
export const CLIENT_ID_ALPHABET = "abcdefghijklmnopqrstuvwxyz234567";
/** Characters in an id. */
export const CLIENT_ID_LENGTH = 8;
/** The whole token's shape. */
export const CLIENT_TOKEN_TEXT = /^ct_([a-z2-7]{8})_([A-Za-z0-9_-]{43})$/u;

/** The longest client name. */
export const CLIENT_NAME_MAX = 40;
/** A client name: a letter or digit first, then letters, digits and `._-`. Never `:` (the forward's `token:` prefix). */
export const CLIENT_NAME_TEXT = /^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/u;

/** The default lifetime of a minted token: 90 days. */
export const DEFAULT_CLIENT_LIFETIME_MS = 90 * 24 * 60 * 60 * 1000;

/** At most one "last used" write per token per this interval. */
export const CLIENT_SEEN_THROTTLE_MS = 60_000;

/** The levels a token of THIS build may be minted at: every level; `control` is experimental (M109 spec 05). */
export const MINTABLE_LEVELS: readonly Right[] = ["see", "read", "send", "control"];

/** The version of the file's shape. */
export const CLIENT_TOKENS_VERSION = 1;

/** One client token. The secret is not here: it was shown once, at mint. */
export interface ClientToken {
  readonly id: string;
  readonly name: string;
  readonly level: Right;
  /** SHA-256 (hex) of the secret part. */
  readonly tokenHash: string;
  readonly createdAt: number;
  /** Epoch ms from which the token is refused, or null for a token minted with `--expires never`. */
  readonly expiresAt: number | null;
  /**
   * The owner's own client (M109 spec 04a, `collie token mint --owner`): it reaches the client rows at
   * `read` and the rows of bridge/api/http-routes.ts marked `owner`. Absent: an agent's or an assistant's
   * client. Stored only as `true`, and only with level `read` ({@link coerceClientTokens}).
   */
  readonly owner?: true;
}

/** The file. `off` is the one switch for every client token; paired devices never read it. */
export interface ClientTokenFile {
  readonly version: number;
  readonly off: boolean;
  readonly tokens: readonly ClientToken[];
}

export const EMPTY_CLIENT_TOKENS: ClientTokenFile = { version: CLIENT_TOKENS_VERSION, off: false, tokens: [] };

/** Who a resolved client token is: what the gate decides on and what the audit log names. */
export interface ClientPrincipal {
  readonly kind: "client";
  readonly id: string;
  readonly name: string;
  readonly level: Right;
  /** The owner's own client ({@link ClientToken.owner}). */
  readonly owner?: true;
}

/** The token file is there and cannot be read as one. Client bearers get 503; paired devices are untouched. */
export class ClientTokensUnreadableError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "ClientTokensUnreadableError";
  }
}

// ── Pure helpers ─────────────────────────────────────────────────────────────────────────────────

/** Whether a bearer is meant as a client token: it carries the prefix. Its shape is checked later. */
export function isClientTokenText(token: string | null): token is string {
  return token !== null && token.startsWith(CLIENT_TOKEN_PREFIX);
}

/** The id and the secret of a well-formed client token, or null. */
export function splitClientToken(token: string): { id: string; secret: string } | null {
  const m = CLIENT_TOKEN_TEXT.exec(token);
  return m === null ? null : { id: m[1]!, secret: m[2]! };
}

/** The id part of a bearer that looks like a client token, for an audit line; never the secret. */
export function clientIdOf(token: string): string | null {
  const m = /^ct_([a-z2-7]{8})(?:_|$)/u.exec(token);
  return m === null ? null : m[1]!;
}

/** A fresh id, unbiased: 32 divides 256. */
export function generateClientId(random: (n: number) => Buffer = randomBytes): string {
  const bytes = random(CLIENT_ID_LENGTH);
  let out = "";
  for (let i = 0; i < CLIENT_ID_LENGTH; i++) out += CLIENT_ID_ALPHABET[bytes[i]! % CLIENT_ID_ALPHABET.length];
  return out;
}

/** Whether `name` is a client name {@link CLIENT_NAME_TEXT} allows. */
export function isClientName(name: string): boolean {
  return CLIENT_NAME_TEXT.test(name);
}

/** The level a stored value names, or undefined. */
function rightOf(value: JsonValue | undefined): Right | undefined {
  const text = asJsonString(value);
  return text === "see" || text === "read" || text === "send" || text === "control" ? text : undefined;
}

const ID_TEXT = new RegExp(`^[${CLIENT_ID_ALPHABET}]{${String(CLIENT_ID_LENGTH)}}$`, "u");
const HASH_TEXT = /^[0-9a-f]{64}$/u;

/** One stored entry, or undefined when it is not a complete one. */
function tokenOf(value: JsonValue): ClientToken | undefined {
  const t = asJsonObject(value);
  if (t === undefined) return undefined;
  const id = asJsonString(t.id);
  const name = asJsonString(t.name);
  const level = rightOf(t.level);
  const tokenHash = asJsonString(t.tokenHash);
  if (id === undefined || !ID_TEXT.test(id) || name === undefined || !isClientName(name)) return undefined;
  if (level === undefined || tokenHash === undefined || !HASH_TEXT.test(tokenHash)) return undefined;
  const createdAt = asJsonNumber(t.createdAt) ?? 0;
  // Null is "never"; any other value that is not a number is ALREADY EXPIRED (0).
  const expiresAt = t.expiresAt === null ? null : (asJsonNumber(t.expiresAt) ?? 0);
  // The owner kind (spec 04a) is `true` or nothing: any other value is an agent's client, the smaller
  // reach. An owner entry at any level but `read` is not one this build writes, and is dropped whole.
  if (t.owner !== true) return { id, name, level, tokenHash, createdAt, expiresAt };
  return level === "read" ? { id, name, level, tokenHash, createdAt, expiresAt, owner: true } : undefined;
}

/**
 * Read an untrusted parsed value as the file. An entry that is not complete is DROPPED: a bad id, name,
 * level or hash, a duplicate id or name. A malformed `expiresAt` (present, not null, not a finite number)
 * reads as already expired, never as "no expiry": a field set to limit a credential must not become an
 * unlimited one by being malformed. A missing `off` is "on"; any `off` that is not `false` is off.
 */
export function coerceClientTokens(raw: JsonValue | null | undefined): ClientTokenFile {
  const o: JsonObject = asJsonObject(raw ?? undefined) ?? {};
  const off = o.off !== undefined && o.off !== false;
  const list = Array.isArray(o.tokens) ? o.tokens : [];
  const tokens: ClientToken[] = [];
  for (const value of list) {
    const token = tokenOf(value);
    if (token === undefined || tokens.some((x) => x.id === token.id || x.name === token.name)) continue;
    tokens.push(token);
  }
  return { version: CLIENT_TOKENS_VERSION, off, tokens };
}

/** Whether a token's expiry has passed. */
export function isClientExpired(token: Pick<ClientToken, "expiresAt">, now: number): boolean {
  return token.expiresAt !== null && now >= token.expiresAt;
}

/** A fixed hash a lookup with an unknown id compares against, so the timing says nothing about ids. */
const NO_HASH = "0".repeat(64);

/**
 * The token this bearer is, or null: a malformed bearer, an unknown id, a wrong secret, an expired token.
 * The secret is hashed and compared in constant time on every path that reaches the compare.
 */
export function findClient(file: ClientTokenFile, bearer: string, now: number): ClientToken | null {
  const parts = splitClientToken(bearer);
  if (parts === null) return null;
  const hash = sha256Hex(parts.secret);
  const entry = file.tokens.find((t) => t.id === parts.id);
  const match = hashesEqual(entry?.tokenHash ?? NO_HASH, hash);
  if (entry === undefined || !match) return null;
  return isClientExpired(entry, now) ? null : entry;
}

/** Why a mint was refused. */
export type MintFailure = "bad-name" | "name-taken" | "level-not-in-build";

/** What a mint is given. `lifetimeMs` null is `--expires never`. */
export interface MintRequest {
  readonly name: string;
  readonly level: Right;
  readonly now: number;
  readonly lifetimeMs: number | null;
  readonly random?: (n: number) => Buffer;
  /** The owner's own client (spec 04a). Its level is always `read`: another level is `level-not-in-build`. */
  readonly owner?: boolean;
}

/**
 * Mint a token into `file`: the new file and the token text (shown once), or why not. An id that happens
 * to be taken is drawn again. A name held by an EXPIRED token is refused too: `revoke` it first, so the
 * name always means one credential.
 */
export function mintClientToken(
  file: ClientTokenFile,
  req: MintRequest,
): { ok: true; file: ClientTokenFile; token: string; entry: ClientToken } | { ok: false; reason: MintFailure } {
  if (!isClientName(req.name)) return { ok: false, reason: "bad-name" };
  const owner = req.owner === true;
  if (owner ? req.level !== "read" : !MINTABLE_LEVELS.includes(req.level)) return { ok: false, reason: "level-not-in-build" };
  if (file.tokens.some((t) => t.name === req.name)) return { ok: false, reason: "name-taken" };
  const random = req.random ?? randomBytes;
  let id = generateClientId(random);
  for (let i = 0; file.tokens.some((t) => t.id === id); i++) {
    if (i > 64) throw new Error("client tokens: no free id");
    id = generateClientId(random);
  }
  const secret = random(32).toString("base64url");
  const plain: ClientToken = {
    id,
    name: req.name,
    level: req.level,
    tokenHash: sha256Hex(secret),
    createdAt: req.now,
    expiresAt: req.lifetimeMs === null ? null : req.now + req.lifetimeMs,
  };
  const entry: ClientToken = owner ? { ...plain, owner: true } : plain;
  return { ok: true, file: { ...file, tokens: [...file.tokens, entry] }, token: `${CLIENT_TOKEN_PREFIX}${id}_${secret}`, entry };
}

/** Drop the token with this name or id, or null when no token has it. */
export function revokeClientToken(file: ClientTokenFile, nameOrId: string): { file: ClientTokenFile; gone: ClientToken } | null {
  const gone = file.tokens.find((t) => t.name === nameOrId || t.id === nameOrId);
  if (gone === undefined) return null;
  return { file: { ...file, tokens: file.tokens.filter((t) => t !== gone) }, gone };
}

/** The file with the one switch set. */
export function switchClientTokens(file: ClientTokenFile, off: boolean): ClientTokenFile {
  return { ...file, off };
}

/** When each token was last used: its id to the epoch ms. */
export type SeenStamps = ReadonlyMap<string, number>;

/** The seen file read. Anything that is not an id and a number is dropped. */
export function coerceSeen(raw: JsonValue | null | undefined): SeenStamps {
  const o = asJsonObject(asJsonObject(raw ?? undefined)?.seen);
  const out = new Map<string, number>();
  if (o === undefined) return out;
  for (const [id, at] of Object.entries(o)) {
    const ms = asJsonNumber(at);
    if (ms !== undefined) out.set(id, ms);
  }
  return out;
}

// ── The files ────────────────────────────────────────────────────────────────────────────────────

/** Every disk touch of the bridge's side. */
export interface ClientTokensIo {
  /** The token file, parsed. Null ⇒ no file. THROWS {@link ClientTokensUnreadableError} when it is there and unreadable. */
  readSync(): JsonValue | null;
  readSeen(): Promise<JsonValue | null>;
  writeSeen(seen: SeenStamps): Promise<void>;
}

/** The path of the token file under `stateDir`. */
export function clientTokensPath(stateDir: string): string {
  return join(stateDir, CLIENT_TOKENS_FILENAME);
}

/** The path of the seen file under `stateDir`. */
export function clientSeenPath(stateDir: string): string {
  return join(stateDir, CLIENT_SEEN_FILENAME);
}

function parseObject(text: string, what: string): JsonValue {
  let value: JsonValue;
  try {
    // SAFETY: `JSON.parse` output IS a JsonValue by construction; every caller coerces it.
    value = JSON.parse(text) as JsonValue;
  } catch (err) {
    throw new ClientTokensUnreadableError(`${what} is not valid JSON`, { cause: err });
  }
  if (asJsonObject(value) === undefined) throw new ClientTokensUnreadableError(`${what} is not an object`);
  return value;
}

/** Whether a thrown value is a missing file (`ENOENT`), the one read failure that means "no file". */
function isMissing(err: Error): boolean {
  return "code" in err && err.code === "ENOENT";
}

/**
 * The real files over `stateDir`. The token file is read per request behind the same stat cache the
 * device registry uses (`filePairingIo`, the racy-timestamp rule of bridge/stat-held.ts): one `stat` per
 * request, and a `collie token revoke` or `off` lands on the next request.
 */
export function fileClientTokensIo(stateDir: string, look: { now?: () => number; renames?: RenameSeams } = {}): ClientTokensIo {
  const path = clientTokensPath(stateDir);
  const seenPath = clientSeenPath(stateDir);
  const clock = look.now ?? Date.now;
  let cache: { held: StatHeld; value: JsonValue } | null = null;
  let seq = 0;
  return {
    readSync() {
      const readAt = clock();
      let facts: StatFacts;
      try {
        facts = statFactsOf(statSync(path));
      } catch (err) {
        cache = null;
        if (err instanceof Error && isMissing(err)) return null;
        throw new ClientTokensUnreadableError(`${CLIENT_TOKENS_FILENAME} cannot be read`, { cause: err });
      }
      if (cache !== null && stillHolds(cache.held, facts)) return cache.value;
      cache = null;
      let text: string;
      try {
        text = readFileSync(path, "utf8");
      } catch (err) {
        throw new ClientTokensUnreadableError(`${CLIENT_TOKENS_FILENAME} cannot be read`, { cause: err });
      }
      const value = parseObject(text, CLIENT_TOKENS_FILENAME);
      cache = { held: holdStat(facts, readAt, { path, kind: "the client token list" }), value };
      return value;
    },
    async readSeen() {
      try {
        return parseObject(await readFile(seenPath, "utf8"), CLIENT_SEEN_FILENAME);
      } catch {
        return null;
      }
    },
    async writeSeen(seen) {
      await mkdir(stateDir, { recursive: true, mode: 0o700 });
      const tmp = `${seenPath}.${String(process.pid)}.${String(++seq)}.tmp`;
      await writeFile(tmp, `${JSON.stringify({ seen: Object.fromEntries(seen) }, null, 2)}\n`, { mode: 0o600 });
      try {
        // The CLI's `token list` reads this file; on Windows its open handle refuses the rename for a moment.
        await renameBusy(tmp, seenPath, look.renames);
      } catch (err) {
        await unlink(tmp).catch(() => undefined);
        throw err;
      }
    },
  };
}

/**
 * The CLI's read of the token file: null ⇒ no file. THROWS {@link ClientTokensUnreadableError} on a file
 * that is there and unreadable, so a `mint` never writes an empty list over the tokens a torn file held.
 */
export function readClientTokensFile(stateDir: string): ClientTokenFile {
  let text: string;
  try {
    text = readFileSync(clientTokensPath(stateDir), "utf8");
  } catch (err) {
    if (err instanceof Error && isMissing(err)) return EMPTY_CLIENT_TOKENS;
    throw new ClientTokensUnreadableError(`${CLIENT_TOKENS_FILENAME} cannot be read`, { cause: err });
  }
  return coerceClientTokens(parseObject(text, CLIENT_TOKENS_FILENAME));
}

/** The CLI's read of the seen file; a missing or bad file is "never used". */
export function readClientSeenFile(stateDir: string): SeenStamps {
  try {
    return coerceSeen(parseObject(readFileSync(clientSeenPath(stateDir), "utf8"), CLIENT_SEEN_FILENAME));
  } catch {
    return new Map();
  }
}

/**
 * The CLI's write: a temp file of its own name, owner-only, then one rename, so the bridge reads the old
 * file or the new one and never half of one. The folder is the caller's to create privately first. On
 * Windows the bridge's read holds the file open for a moment and the rename is refused (EPERM): it is
 * tried again ({@link renameBusySync}), and on the last refusal the temp file goes and the error is thrown.
 */
export function writeClientTokensFile(stateDir: string, file: ClientTokenFile, renames?: RenameSyncSeams): void {
  mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  const path = clientTokensPath(stateDir);
  const tmp = `${path}.${String(process.pid)}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(file, null, 2)}\n`, { mode: 0o600 });
  try {
    renameBusySync(tmp, path, renames);
  } catch (err) {
    try {
      unlinkSync(tmp);
    } catch {
      /* gone already */
    }
    throw err;
  }
}

// ── The bridge's store ───────────────────────────────────────────────────────────────────────────

/** What {@link ClientTokenStore.resolve} answers. */
export type ClientVerdict =
  | { readonly kind: "client"; readonly principal: ClientPrincipal }
  /** Malformed, unknown, wrong secret or expired: all one answer, as an unknown token. */
  | { readonly kind: "unknown" }
  /** The one switch is off: every client token is refused. */
  | { readonly kind: "off" };

export class ClientTokenStore {
  private writeQueue: Promise<unknown> = Promise.resolve();
  /** The last stamp this process wrote or saw per id, so a poll every second is not a read each time. */
  private readonly stamped = new Map<string, number>();

  constructor(
    private readonly io: ClientTokensIo,
    private readonly now: () => number = Date.now,
  ) {}

  /** The file as of now. A missing file is empty. THROWS {@link ClientTokensUnreadableError}. */
  file(): ClientTokenFile {
    const raw = this.io.readSync();
    return raw === null ? EMPTY_CLIENT_TOKENS : coerceClientTokens(raw);
  }

  /** Who this client bearer is. THROWS {@link ClientTokensUnreadableError} while the file is unreadable. */
  resolve(bearer: string): ClientVerdict {
    const file = this.file();
    const token = findClient(file, bearer, this.now());
    if (token === null) return { kind: "unknown" };
    if (file.off) return { kind: "off" };
    const principal: ClientPrincipal = { kind: "client", id: token.id, name: token.name, level: token.level };
    return { kind: "client", principal: token.owner === true ? { ...principal, owner: true } : principal };
  }

  /**
   * Whether the token with this id still works at `level` or above, read from the file now: the switch on,
   * the token present, not expired, its level high enough (M109 spec 04: a held client message and a
   * mailbox wait end once this turns false). An unreadable file reads as not live, the closed side.
   */
  liveById(id: string, level: Right): boolean {
    try {
      const file = this.file();
      if (file.off) return false;
      const token = file.tokens.find((t) => t.id === id);
      return token !== undefined && !isClientExpired(token, this.now()) && holds(token.level, level);
    } catch {
      return false;
    }
  }

  /**
   * Stamp "last used" for `id`: throttled, fire-and-forget, serialized, and re-read from disk inside the
   * queue, into the seen file only. A failed stamp never fails the request.
   */
  noteUsed(id: string): void {
    const now = this.now();
    const last = this.stamped.get(id);
    if (last !== undefined && now - last < CLIENT_SEEN_THROTTLE_MS) return;
    this.stamped.set(id, now);
    const next = this.writeQueue.then(async (): Promise<boolean> => {
      try {
        const seen = coerceSeen(await this.io.readSeen());
        const before = seen.get(id);
        if (before !== undefined && now - before < CLIENT_SEEN_THROTTLE_MS) return false;
        await this.io.writeSeen(new Map([...seen, [id, now]]));
        return true;
      } catch (err) {
        console.warn(`[client-tokens] could not stamp last use: ${err instanceof Error ? err.message : String(err)}`);
        return false;
      }
    });
    this.writeQueue = next.catch(() => undefined);
  }

  /** Resolves once every stamp started has landed. Tests only. */
  async idle(): Promise<void> {
    await this.writeQueue;
  }
}
