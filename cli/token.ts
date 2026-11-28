// `collie token mint|list|revoke|off|on`: the person's half of the named client tokens (M109 spec 01,
// bridge/client-tokens.ts).
//
// A client token is how another program reaches this bridge's HTTP port: an orchestrator agent, the
// terminal client, a script, an assistant outside the machine. These verbs write
// `<stateDir>/client-tokens.json` directly, and the running bridge reads it again on the next request, so
// nothing restarts. They exist only here: no HTTP route, socket operation or door row mints, lists or
// revokes a token (bridge/api/http-routes.ts holds that).
//
// Every verb is a person's act, so every verb refuses inside a multiplexer pane the running bridge does
// not prove a shell (`paneNotProvenShell`, the rule `collie trick on` has), with an audit line. A SPEED
// BUMP, NOT A WALL: a program that strips the pane markers, or writes the file itself, gets past it. The
// user account is the real boundary (docs/security.md, "What a program running as you can still do").

import { appendFileSync, closeSync, openSync, rmSync, unlinkSync, writeSync } from "node:fs";
import { join, resolve } from "node:path";

import type { Right } from "../bridge/api/operations.ts";
import { type AuditEntry, formatAuditLine } from "../bridge/audit.ts";
import {
  type ClientToken,
  type ClientTokenFile,
  ClientTokensUnreadableError,
  CLIENT_NAME_MAX,
  DEFAULT_CLIENT_LIFETIME_MS,
  isClientExpired,
  mintClientToken,
  type MintRequest,
  MINTABLE_LEVELS,
  readClientSeenFile,
  readClientTokensFile,
  revokeClientToken,
  switchClientTokens,
  writeClientTokensFile,
} from "../bridge/client-tokens.ts";
import { HOST } from "../bridge/host.ts";
import { clientBoxesDir, clientBoxPath } from "../bridge/walky/client-box.ts";
import { makePrivateFile } from "../bridge/owner-only.ts";
import { parseLifetime } from "../bridge/pairing.ts";
import type { CliContext } from "./context.ts";
import { EXIT, type Io } from "./io.ts";
import type { PanePlace } from "./walky.ts";

/** The sub-verbs, in the order the usage prints them. */
export const TOKEN_SUBCOMMANDS = ["mint", "list", "revoke", "off", "on"] as const;
export type TokenVerb = (typeof TOKEN_SUBCOMMANDS)[number];

export const TOKEN_USAGE = [
  "usage: collie token mint <name> [--level see|read|send|control | --owner] [--out <file>] [--expires <duration>|never] [--json]",
  "       collie token list [--json]",
  "       collie token revoke <name|id>",
  "       collie token off | on",
  "durations: 12h, 30d, 2w. Default level read, default expiry 90 days.",
];

/** The mint output's honest limit. Binding word for word (the lead's decisions on spec 01). */
export const TOKEN_HONEST_LIMIT =
  "Any program that runs as you can read a file that holds this token. A level limits mistakes and outside clients, not a program on this machine.";

/**
 * What the mint of an owner token adds (M109 spec 04a). Binding word for word: it says what the token can
 * do, that a program of the same user can read it, and whom it is for.
 */
export const OWNER_SENTENCE =
  "This token acts as you, here and on every machine of the crew this machine leads: it can type into every session, answer permission questions, start and close sessions. Any program that runs as you can read the file that holds it. Give it only to your own client.";

/**
 * What the mint of a `send` token prints before it mints (M109 spec 04, decided). One place in the code: the
 * wording waits for the owner's look.
 */
export const SEND_WARNING =
  "This token can put messages into every agent session, here and on every machine of the crew this machine leads. The agent sees that a program wrote them. Any program that runs as you can read the file that holds it.";

/**
 * What the mint of a `control` token prints before it mints (M109 spec 05). One place in the code: the wording
 * waits for the owner's look before an Edge build.
 */
export const CONTROL_WARNING =
  "A control token can start the launchers.toml rows you mark with token = true, and stop the sessions it started. A row with a fixed folder starts only there; a row without one starts in any folder. A level is not a wall between programs of the same user: give this token only to a program you trust. Turn every token off with: collie token off";

/** What each mintable level allows, in one line. */
export const LEVEL_LINES = {
  see: "Level see: this token lists the sessions and their states. It reads no screen or message text, and it types nothing.",
  read: "Level read: this token lists the sessions and reads their screens and messages. It types nothing and changes nothing.",
  send: "Level send: this token does all that read does, and it puts a program's message into one agent session at a time. It reads the replies from its own mailbox. It answers no permission question and presses no key.",
  control: "Level control (experimental): this token does all that send does, and it starts a row of launchers.toml marked token = true on this machine and stops the sessions it started. It answers no permission question and presses no key.",
} as const satisfies { readonly [L in Right]: string };

/** What a token verb says inside a pane the bridge does not prove a shell, on stderr. */
export function tokenAgentPaneRefusal(verb: TokenVerb): string[] {
  return [
    `error: collie token ${verb} is a person's act, and this runs in a pane the running bridge does not prove a shell.`,
    "An agent does not make, list or change its own tokens. Tell your operator which token you need, and why.",
    "A person runs collie token in a shell pane or a terminal of their own.",
  ];
}

export interface TokenDeps {
  readonly ctx: CliContext;
  readonly io: Io;
  readonly now?: () => number;
  readonly random?: (n: number) => Buffer;
  /** Create the state folder privately (cli/sys.ts `mkdirp`, which gives it its ACL on Windows). */
  readonly mkdirPrivate?: (path: string) => void;
  readonly appendAudit?: (line: string) => void;
  /**
   * Whether this verb must refuse here, and the pane the bridge placed (for the audit line). The program
   * gives `paneNotProvenShell` over `askPanePlace` (cli/walky.ts). Absent: never refuse (a unit's deps).
   */
  readonly paneCheck?: () => Promise<{ readonly refuse: boolean; readonly place: PanePlace }>;
  /**
   * Give a new `--out` file its private access list before the token goes in, or say why not (null: done).
   * Absent: `makePrivateFile` (bridge/owner-only.ts), which is the ACL on Windows and nothing elsewhere.
   */
  readonly makePrivate?: (path: string) => string | null;
}

const nowOf = (deps: TokenDeps): number => (deps.now ?? Date.now)();

function audit(deps: TokenDeps, entry: AuditEntry): void {
  const content = deps.ctx.env.COLLIE_AUDIT_CONTENT === "none" ? "none" : "preview";
  try {
    const line = formatAuditLine(entry, nowOf(deps), content);
    (deps.appendAudit ?? ((l: string) => appendFileSync(join(deps.ctx.stateDir, "audit.log"), `${l}\n`, { mode: 0o600 })))(line);
  } catch (err) {
    deps.io.err(`note: could not write the audit line: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/** Refuse the verb here when the pane is not proven a shell; true when refused (and said and audited). */
async function refusedHere(deps: TokenDeps, verb: TokenVerb): Promise<boolean> {
  if (deps.paneCheck === undefined) return false;
  const { refuse, place } = await deps.paneCheck();
  if (!refuse) return false;
  for (const line of tokenAgentPaneRefusal(verb)) deps.io.err(line);
  const entry: AuditEntry = { action: "token-refused", detail: { verb, reason: "agent-pane" } };
  if (place.paneId !== undefined) entry.paneId = place.paneId;
  if (place.session !== undefined) entry.session = place.session;
  audit(deps, entry);
  return true;
}

/** The file, or null after saying why it cannot be read (nothing is written over a torn file). */
function readOrReport(deps: TokenDeps): ClientTokenFile | null {
  try {
    return readClientTokensFile(deps.ctx.stateDir);
  } catch (err) {
    if (!(err instanceof ClientTokensUnreadableError)) throw err;
    deps.io.err(`error: ${join(deps.ctx.stateDir, "client-tokens.json")} is there and cannot be read: ${err.message}.`);
    deps.io.err("Every client token is refused until it can. Restore it from a backup, or move it aside and mint the tokens again.");
    return null;
  }
}

function writeOrReport(deps: TokenDeps, file: ClientTokenFile): boolean {
  try {
    deps.mkdirPrivate?.(deps.ctx.stateDir);
    writeClientTokensFile(deps.ctx.stateDir, file);
    return true;
  } catch (err) {
    deps.io.err(`error: could not write ${join(deps.ctx.stateDir, "client-tokens.json")}: ${err instanceof Error ? err.message : String(err)}`);
    return false;
  }
}

const day = (ms: number): string => new Date(ms).toISOString().slice(0, 10);
const two = (n: number): string => String(n).padStart(2, "0");

/** A moment in the operator's own clock, to the minute, with its numeric zone: `2026-11-26 15:22 +01:00`. */
export function localStampWithOffset(ms: number): string {
  const d = new Date(ms);
  const ahead = -d.getTimezoneOffset();
  const zone = `${ahead < 0 ? "-" : "+"}${two(Math.floor(Math.abs(ahead) / 60))}:${two(Math.abs(ahead) % 60)}`;
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())} ${zone}`;
}

const stamp = (ms: number | undefined): string => (ms === undefined || ms <= 0 ? "never" : localStampWithOffset(ms));

function expiryText(token: ClientToken, now: number): string {
  if (token.expiresAt === null) return "never";
  return isClientExpired(token, now) ? `EXPIRED ${day(token.expiresAt)}` : day(token.expiresAt);
}

type MintArgs = { name: string; level: Right; owner: boolean; out: string | null; lifetimeMs: number | null; json: boolean };

function parseMintArgs(args: readonly string[]): { ok: true; args: MintArgs } | { ok: false; reason: string } {
  let name: string | undefined;
  let level: Right = "read";
  let levelNamed = false;
  let owner = false;
  let out: string | null = null;
  let lifetimeMs: number | null = DEFAULT_CLIENT_LIFETIME_MS;
  let json = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === "--json") {
      json = true;
      continue;
    }
    if (arg === "--owner") {
      owner = true;
      continue;
    }
    if (arg === "--out") {
      const value = args[i + 1];
      if (value === undefined || value === "" || value.startsWith("--")) return { ok: false, reason: "--out needs a file path" };
      out = value;
      i++;
      continue;
    }
    if (arg === "--level" || arg === "--expires") {
      const value = args[i + 1];
      if (value === undefined) return { ok: false, reason: `${arg} needs a value` };
      i++;
      if (arg === "--level") {
        levelNamed = true;
        if (value !== "see" && value !== "read" && value !== "send" && value !== "control") {
          return { ok: false, reason: `\`${value}\` is not a level: see, read, send or control` };
        }
        level = value;
        continue;
      }
      if (value === "never") {
        lifetimeMs = null;
        continue;
      }
      const parsed = parseLifetime(value);
      if (!parsed.ok) return { ok: false, reason: parsed.reason };
      lifetimeMs = parsed.ms;
      continue;
    }
    if (arg.startsWith("-")) return { ok: false, reason: `unknown flag \`${arg}\`` };
    if (name !== undefined) return { ok: false, reason: `one name only, got \`${name}\` and \`${arg}\`` };
    name = arg;
  }
  if (name === undefined) return { ok: false, reason: "name the client: collie token mint <name>" };
  // An owner token has no level to choose: it is the owner's own client (M109 spec 04a).
  if (owner && levelNamed) return { ok: false, reason: "--owner takes no --level: an owner token is your own client, and its reach is fixed" };
  return { ok: true, args: { name, level, owner, out, lifetimeMs, json } };
}

/** What creating the `--out` file did. */
type TokenFileWrite = { readonly ok: true } | { readonly ok: false; readonly exists: boolean; readonly reason: string };

/**
 * Create `path` for the token: a NEW file only (`wx`, mode 0600), given its private list before the token
 * goes in (the ACL on Windows), then the token and a newline. On any failure after the create the file is
 * removed again; the reason names the path and never the token.
 */
function writeTokenFile(deps: TokenDeps, path: string, token: string): TokenFileWrite {
  let fd: number;
  try {
    fd = openSync(path, "wx", 0o600);
  } catch (err) {
    const exists = err instanceof Error && "code" in err && err.code === "EEXIST";
    return { ok: false, exists, reason: `could not create ${path}: ${err instanceof Error ? err.message : String(err)}` };
  }
  try {
    const refused = (deps.makePrivate ?? ((p: string) => makePrivateFile(p, HOST)))(path);
    if (refused !== null) throw new Error(`could not make ${path} private: ${refused}`);
    writeSync(fd, `${token}\n`);
  } catch (err) {
    closeSync(fd);
    unlinkSync(path);
    return { ok: false, exists: false, reason: err instanceof Error ? err.message : String(err) };
  }
  closeSync(fd);
  return { ok: true };
}

async function mint(deps: TokenDeps, args: readonly string[]): Promise<number> {
  const parsed = parseMintArgs(args);
  if (!parsed.ok) {
    deps.io.err(`error: ${parsed.reason}`);
    for (const line of TOKEN_USAGE) deps.io.err(line);
    return EXIT.USAGE;
  }
  const { name, owner, lifetimeMs, json } = parsed.args;
  const level: Right = owner ? "read" : parsed.args.level;
  const out = parsed.args.out === null ? null : resolve(parsed.args.out);
  if (!owner && !MINTABLE_LEVELS.includes(level)) {
    deps.io.err(`error: level ${level} is not in this build. Mint see, read, send or control.`);
    return EXIT.USAGE;
  }
  if (await refusedHere(deps, "mint")) return EXIT.REFUSED;
  // A send token writes into sessions: the warning comes before it exists, on stderr, so the token or the JSON on
  // stdout stays one clean answer.
  if (!owner && level === "send") deps.io.err(SEND_WARNING);
  if (!owner && level === "control") deps.io.err(CONTROL_WARNING);
  const file = readOrReport(deps);
  if (file === null) return EXIT.FAIL;
  const now = nowOf(deps);
  const base: MintRequest = { name, level, now, lifetimeMs, owner };
  const request: MintRequest = deps.random === undefined ? base : { ...base, random: deps.random };
  const minted = mintClientToken(file, request);
  if (!minted.ok) {
    if (minted.reason === "bad-name") deps.io.err(`error: \`${name}\` is not a name: a letter or digit, then letters, digits, \`.\`, \`_\` or \`-\`, at most ${String(CLIENT_NAME_MAX)} characters.`);
    if (minted.reason === "name-taken") deps.io.err(`error: a token named \`${name}\` exists. Revoke it first (collie token revoke ${name}), or choose another name.`);
    if (minted.reason === "level-not-in-build") deps.io.err(`error: level ${level} is not in this build. Mint see, read, send or control.`);
    return EXIT.USAGE;
  }
  // The file first, so a refused `--out` (a file in the way, no private list) mints nothing.
  if (out !== null) {
    const wrote = writeTokenFile(deps, out, minted.token);
    if (!wrote.ok) {
      deps.io.err(wrote.exists ? `error: ${out} exists. Collie never writes over a file: name a new one.` : `error: ${wrote.reason}. No token was made.`);
      return wrote.exists ? EXIT.STATE : EXIT.FAIL;
    }
  }
  if (!writeOrReport(deps, minted.file)) {
    if (out !== null) unlinkSync(out);
    return EXIT.FAIL;
  }
  const kind = owner ? "owner" : "client";
  audit(deps, { action: "token.mint", detail: { name, id: minted.entry.id, level, kind, expiresAt: minted.entry.expiresAt ?? "never" } });
  if (json) {
    const facts = { id: minted.entry.id, name, level, kind, expiresAt: minted.entry.expiresAt, experimental: true };
    deps.io.out(JSON.stringify(out === null ? { token: minted.token, ...facts } : { tokenFile: out, ...facts }));
    return EXIT.OK;
  }
  const expiry = minted.entry.expiresAt === null ? "never" : `${day(minted.entry.expiresAt)}`;
  deps.io.out(out === null ? minted.token : `The token is in ${out}, readable by your account only. It is not shown here.`);
  deps.io.out("");
  deps.io.out(owner ? `Name ${name}, id ${minted.entry.id}, kind owner, expires ${expiry}. Experimental.` : `Name ${name}, id ${minted.entry.id}, level ${level}, expires ${expiry}. Experimental.`);
  deps.io.out(owner ? OWNER_SENTENCE : LEVEL_LINES[level]);
  deps.io.out(
    out === null
      ? "This is the only time the token is shown. A program sends it as `Authorization: Bearer <token>`."
      : "A program sends it as `Authorization: Bearer <token>`; `collie api` and `collie mcp` read it with --token-file.",
  );
  deps.io.out(`Revoke it with: collie token revoke ${name}`);
  deps.io.out(TOKEN_HONEST_LIMIT);
  return EXIT.OK;
}


async function list(deps: TokenDeps, args: readonly string[]): Promise<number> {
  const json = args.includes("--json");
  const extra = args.find((a) => a !== "--json");
  if (extra !== undefined) {
    deps.io.err(`error: unknown argument \`${extra}\``);
    return EXIT.USAGE;
  }
  if (await refusedHere(deps, "list")) return EXIT.REFUSED;
  const file = readOrReport(deps);
  if (file === null) return EXIT.FAIL;
  const seen = readClientSeenFile(deps.ctx.stateDir);
  const now = nowOf(deps);
  if (json) {
    deps.io.out(
      JSON.stringify({
        off: file.off,
        tokens: file.tokens.map((t) => ({ name: t.name, id: t.id, level: t.level, kind: t.owner === true ? "owner" : "client", createdAt: t.createdAt, lastUsedAt: seen.get(t.id) ?? null, expiresAt: t.expiresAt, expired: isClientExpired(t, now) })),
      }),
    );
    return EXIT.OK;
  }
  deps.io.out(file.off ? "Client tokens are OFF: every client token is refused. Turn them on with: collie token on" : "Client tokens are on.");
  if (file.tokens.length === 0) {
    deps.io.out("No client token. Make one with: collie token mint <name> --level read");
    return EXIT.OK;
  }
  const rows = file.tokens.map((t) => [t.name, t.id, t.level, t.owner === true ? "owner" : "client", stamp(t.createdAt), stamp(seen.get(t.id)), expiryText(t, now)]);
  const head = ["NAME", "ID", "LEVEL", "KIND", "CREATED", "LAST USED", "EXPIRES"];
  const widths = head.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i]!.length)));
  for (const r of [head, ...rows]) deps.io.out(r.map((c, i) => c.padEnd(widths[i]!)).join("  ").trimEnd());
  return EXIT.OK;
}

async function revoke(deps: TokenDeps, args: readonly string[]): Promise<number> {
  if (args.length !== 1 || args[0]!.startsWith("-")) {
    deps.io.err("usage: collie token revoke <name|id>");
    return EXIT.USAGE;
  }
  if (await refusedHere(deps, "revoke")) return EXIT.REFUSED;
  const file = readOrReport(deps);
  if (file === null) return EXIT.FAIL;
  const next = revokeClientToken(file, args[0]!);
  if (next === null) {
    deps.io.err(`error: no client token is named or numbered \`${args[0]!}\`. See collie token list.`);
    return EXIT.STATE;
  }
  if (!writeOrReport(deps, next.file)) return EXIT.FAIL;
  // A send token's mailbox goes with it (M109 spec 04): its replies are nobody's now.
  rmSync(clientBoxPath(clientBoxesDir(deps.ctx.stateDir), next.gone.id), { force: true });
  audit(deps, { action: "token.revoke", detail: { name: next.gone.name, id: next.gone.id } });
  deps.io.out(`Revoked ${next.gone.name} (${next.gone.id}). The bridge refuses it from its next request.`);
  return EXIT.OK;
}

async function setSwitch(deps: TokenDeps, verb: "off" | "on", args: readonly string[]): Promise<number> {
  if (args.length !== 0) {
    deps.io.err(`usage: collie token ${verb}`);
    return EXIT.USAGE;
  }
  if (await refusedHere(deps, verb)) return EXIT.REFUSED;
  const file = readOrReport(deps);
  if (file === null) return EXIT.FAIL;
  if (!writeOrReport(deps, switchClientTokens(file, verb === "off"))) return EXIT.FAIL;
  audit(deps, { action: `token.${verb}`, detail: { tokens: file.tokens.length } });
  deps.io.out(
    verb === "off"
      ? "Client tokens are off. The bridge refuses every client token from its next request. Paired devices are not touched. Turn them on again with: collie token on"
      : "Client tokens are on. Each token works again until it expires or is revoked.",
  );
  return EXIT.OK;
}

/** `collie token <verb> ...`. */
export async function cmdToken(deps: TokenDeps, verb: TokenVerb, args: readonly string[]): Promise<number> {
  switch (verb) {
    case "mint":
      return mint(deps, args);
    case "list":
      return list(deps, args);
    case "revoke":
      return revoke(deps, args);
    case "off":
    case "on":
      return setSwitch(deps, verb, args);
    default: {
      const never: never = verb;
      throw new TypeError(`token: an unknown verb ${String(never)}`);
    }
  }
}
