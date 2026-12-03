import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";

import { httpRouteOf, type HttpRoute } from "../bridge/api/http-routes.ts";
import { DECLARED, type ArgDecl } from "../bridge/api/operations.ts";
import { resolveBridgeHost } from "../bridge/config.ts";
import { TRICK_PARTS_SCHEMA } from "../bridge/tricks/read.ts";
import { bindIsWildcard } from "../bridge/crew/config.ts";
import type { JsonObject, JsonValue } from "../bridge/json.ts";
import { isHiddenChar } from "../web/src/lib/hidden-chars.ts";
import { asJsonNumber, asJsonObject, asJsonString, parseJsonObject } from "../web/src/lib/json.ts";
import type { CliContext, Environment, InstanceNames } from "./context.ts";
import { chooseDoctorInstance } from "./doctor-instance.ts";
import { EXIT, type Io } from "./io.ts";

// `collie api <operation>` (M109 spec 02): the command face of the HTTP API, as a client of it. EXPERIMENTAL:
// the shapes may change in a minor release (the wire says so in its `Collie-Api: experimental; v=1` header).
//
// It is a client like any other program: it sends a CLIENT TOKEN (`collie token mint`, docs/tokens.md) to the
// HTTP port of one instance, on the address that instance's bridge binds (loopback for a default install).
// It reads a few operations of the rights table (bridge/api/http-routes.ts) and no more. One write: with a token
// at level `send` (M109 spec 04), `message send` puts a program's message into one agent session, and
// `message inbox` reads the replies to it. The agent sees that a program wrote it, never the operator. And
// (build 2) `ask post` puts a question with options on the person's phone through Asks, `ask status` reads
// where it stands and the person's answer as data, and `ask withdraw` takes it back. Nothing is ever typed.
//
// THE TOKEN comes from `COLLIE_API_TOKEN`, or from the first line of the file `--token-file <path>` names
// (the file wins when both are given). NEVER from a flag value: `--token` is refused with the reason, because a
// flag shows in the process list of the machine. The token is sent in the `Authorization` header and is never
// printed, in no error and no help line.
//
// WHICH INSTANCE (`--instance <name>`) is resolved as `collie door` resolves one (cli/door.ts): the name is
// checked against this machine's instances; with several instances and no name (no flag, no COLLIE_INSTANCE)
// the verb refuses and lists them, since a token belongs to one instance's state folder.
//
// GENERATED HELP. `collie api --help` lists the operations from the rights table's CLIENT rows: each operation
// names the route it calls, and the help reads that row's level and reason, so the help cannot name a route the
// table does not give a client. The flags of `events` are the operation table's own declaration (`DECLARED.events`).
//
// EXIT CODES (cli/io.ts):
//   0  EXIT.OK          the answer was printed
//   1  EXIT.FAIL        the bridge answered an error we do not name below
//   2  EXIT.USAGE       a bad operation, flag or value, or the bridge refused one (400)
//   3  EXIT.STATE       no token: how to get one
//   4  EXIT.REFUSED     the bridge refused the token or the route (403), or slowed it (429); several instances, none named
//   5  EXIT.UNREACHABLE nothing answers at the instance's address

/** What `collie api` says with no token at all: one line, with the way to get one. */
export const NO_TOKEN_LINE = "error: no token. Set COLLIE_API_TOKEN, or give --token-file <path>. Make a token with: collie token mint <name> --level read";

/** What `collie api --token <value>` says, and why. */
export const TOKEN_FLAG_REFUSAL = "error: --token is refused: a flag value shows in the process list of this machine. Put the token in COLLIE_API_TOKEN, or in a file and give --token-file <path>.";

/** One operation of the command face: its name, the route it calls, and what it takes. */
interface ClientOp {
  readonly name: string;
  /** What the pane or other word after the name is, when the operation takes one. */
  readonly positional: "pane" | "session" | "ask" | null;
  /** The method of the route. Default `GET`. */
  readonly method?: "POST" | "DELETE";
  /** The flags that may be given more than once (`--option`): their values, in order, joined by {@link REPEAT}. */
  readonly repeat?: readonly string[];
  /** The JSON body a `POST` sends, from the flags. */
  readonly body?: (flags: ReadonlyMap<string, string>) => JsonObject;
  /** A path of the route, as a sample the rights table matches; the help reads the row's level and reason. */
  readonly sample: string;
  /** The flags of the operation: `--lines`, `--after`, `--wait`. */
  readonly flags: readonly ArgDecl[];
  /** The path and the query this call makes. */
  readonly url: (pane: string | null, flags: ReadonlyMap<string, string>) => string;
}

const LINES_FLAG: ArgDecl = { name: "lines", type: "integer", required: false, help: "How many lines of the screen. Default: the bridge's own." };

/** How the values of a flag given more than once are joined in the flags map: a character no value holds. */
const REPEAT = "\u0000";

/** The operations of the command face, in the order the help lists them. */
export const CLIENT_OPS: readonly ClientOp[] = [
  { name: "sessions", positional: null, sample: "/api/snapshot", flags: [], url: () => "/api/snapshot" },
  { name: "read", positional: "pane", sample: "/api/pane/x", flags: [LINES_FLAG], url: (pane, flags) => `/api/pane/${encodeURIComponent(pane ?? "")}${queryOf(flags, ["lines"])}` },
  { name: "chat", positional: "pane", sample: "/api/pane/x/chat", flags: [], url: (pane) => `/api/pane/${encodeURIComponent(pane ?? "")}/chat` },
  { name: "receipts", positional: "pane", sample: "/api/send/receipts", flags: [], url: (pane) => `/api/send/receipts?pane=${encodeURIComponent(pane ?? "")}` },
  { name: "config", positional: null, sample: "/api/config", flags: [], url: () => "/api/config" },
  { name: "machines", positional: null, sample: "/api/crew", flags: [], url: () => "/api/crew" },
  { name: "events", positional: null, sample: "/api/events", flags: DECLARED.events.args, url: (_pane, flags) => `/api/events${queryOf(flags, ["after", "wait"])}` },
  {
    name: "tricks",
    positional: null,
    sample: "/api/tricks/parts",
    flags: [
      { name: "tier", type: "string", required: false, help: "What to get each part as: text, base or rich. Default: text, the lines this command prints." },
      { name: "places", type: "string", required: false, help: "A comma list of places: belt, session, dashboard, status, tabbar, menu, float. Default: every place." },
      { name: "hash", type: "string", required: false, help: "The hash of the last answer: when nothing changed, the answer says unchanged." },
      { name: "looks", type: "integer", required: false, help: "1 only while a person looks at what this prints: the tricks' timers run while someone looks. Default: 0." },
    ],
    // This command draws the text form, so it states the schema number of today's parts.
    url: (_pane, flags) => `/api/tricks/parts?tier=${encodeURIComponent(flags.get("tier") ?? "text")}&schema=${String(TRICK_PARTS_SCHEMA)}${queryOf(flags, ["places", "hash", "looks"]).replace(/^\?/u, "&")}`,
  },
  {
    name: "message send",
    positional: "session",
    method: "POST",
    sample: "/api/pane/x/message",
    flags: [
      { name: "text", type: "string", required: true, help: "The message, 1 to 4,000 characters. The agent sees that a program wrote it." },
      { name: "subject", type: "string", required: false, help: "A short subject the agent sees in the header." },
      { name: "requestId", type: "string", required: false, help: "8 to 64 of A-Z, a-z, 0-9, _ and -. The same id again sends nothing new. Default: a new one." },
    ],
    url: (session) => `/api/pane/${encodeURIComponent(session ?? "")}/message`,
    body: (flags) => {
      const subject = flags.get("subject");
      const body: JsonObject = { text: flags.get("text") ?? "", requestId: flags.get("requestId") ?? randomBytes(12).toString("base64url") };
      if (subject !== undefined) body.subject = subject;
      return body;
    },
  },
  {
    name: "message inbox",
    positional: null,
    sample: "/api/client/inbox",
    flags: [
      { name: "after", type: "string", required: false, help: "The cursor of the last answer: only newer replies." },
      { name: "wait", type: "integer", required: false, help: "Wait up to this many seconds (0 to 25) for a reply." },
      { name: "limit", type: "integer", required: false, help: "At most this many replies (1 to 50). Default 20." },
    ],
    url: (_pane, flags) => `/api/client/inbox${queryOf(flags, ["after", "wait", "limit"])}`,
  },
  {
    name: "ask post",
    positional: null,
    method: "POST",
    sample: "/api/client/ask",
    repeat: ["option"],
    flags: [
      { name: "question", type: "string", required: true, help: 'The question, at most 90 characters, ending with "?". Your person sees that a program asks.' },
      { name: "option", type: "string", required: true, help: "One answer your person can tap, at most 60 characters. Give it 2 to 5 times." },
      { name: "details", type: "string", required: false, help: "Plain text under the question, at most 240 characters." },
      { name: "expiresHours", type: "integer", required: false, help: "Close the ask after this many hours (1 to 168). Default 24." },
      { name: "requestId", type: "string", required: false, help: "8 to 64 of A-Z, a-z, 0-9, _ and -. The same id again asks nothing new. Default: a new one." },
    ],
    url: () => "/api/client/ask",
    body: (flags) => {
      const body: JsonObject = {
        question: flags.get("question") ?? "",
        options: (flags.get("option") ?? "").split(REPEAT).map((label) => ({ label })),
        requestId: flags.get("requestId") ?? randomBytes(12).toString("base64url"),
      };
      const details = flags.get("details");
      if (details !== undefined) body.details = details;
      const hours = flags.get("expiresHours");
      if (hours !== undefined) body.expiresHours = /^\d{1,4}$/u.test(hours) ? Number(hours) : hours;
      return body;
    },
  },
  {
    name: "ask status",
    positional: "ask",
    sample: "/api/client/ask/ak_x",
    flags: [{ name: "wait", type: "integer", required: false, help: "Wait up to this many seconds (0 to 25) while the ask is open." }],
    url: (ask, flags) => `/api/client/ask/${encodeURIComponent(ask ?? "")}${queryOf(flags, ["wait"])}`,
  },
  {
    name: "ask withdraw",
    positional: "ask",
    method: "DELETE",
    sample: "/api/client/ask/ak_x",
    flags: [],
    url: (ask) => `/api/client/ask/${encodeURIComponent(ask ?? "")}`,
  },
];

function queryOf(flags: ReadonlyMap<string, string>, names: readonly string[]): string {
  const parts = names.flatMap((name) => {
    const value = flags.get(name);
    return value === undefined ? [] : [`${name}=${encodeURIComponent(value)}`];
  });
  return parts.length === 0 ? "" : `?${parts.join("&")}`;
}

/** `lines` is spelled `--lines`; a camelCase name is spelled `--the-name`. */
export function flagOf(name: string): string {
  return `--${name.replace(/[A-Z]/gu, (letter) => `-${letter.toLowerCase()}`)}`;
}

/** The rights table's client row an operation calls. Every operation has one (api.test.ts holds it). */
export function rowOf(op: ClientOp): HttpRoute | undefined {
  const row = httpRouteOf(op.sample, op.method ?? "GET");
  return row === undefined || row.level === "device" ? undefined : row;
}

export interface ApiDeps {
  readonly io: Io;
  /** The context of one lane: `undefined` is the lane the process environment names, a name is `--instance <name>`. */
  readonly load: (instance: string | undefined) => CliContext;
  /** The instances this machine has (`listInstancesOnDisk`). */
  readonly known: (asked?: string) => InstanceNames;
  /** The process environment: `COLLIE_API_TOKEN` and `COLLIE_INSTANCE` are read from it. */
  readonly ambient: Environment;
  /** `fetch`, as a seam for the tests. */
  readonly fetch?: (url: string, init: RequestInit) => Promise<Response>;
  /** A file's text, as a seam for the tests. */
  readonly readFile?: (path: string) => string;
}

/** The generated help: what this is, how the token is given, then every operation with its level and flags. */
export function apiHelp(): string[] {
  const rows = CLIENT_OPS.map((op) => ({ op, row: rowOf(op) }));
  const names = rows.map(({ op }) => `${op.name}${op.positional === null ? "" : ` <${op.positional}>`}`);
  const width = Math.max(...names.map((name) => name.length)) + 2;
  const lines = [
    "usage: collie api <operation> [flags] [--instance <name>] [--token-file <path>] [--json]",
    "",
    "Experimental: the shapes of the API may change in a minor release. It reads, and with a token at level send, `message send` writes to one agent session as a program.",
    "It is a client of the HTTP port: it needs a client token, from COLLIE_API_TOKEN or the first line of --token-file <path>.",
    "A token never goes in a flag, because a flag shows in the process list. Make one with: collie token mint <name> --level read",
    "",
  ];
  rows.forEach(({ op, row }, i) => {
    lines.push(`  ${(names[i] ?? op.name).padEnd(width)}${row === undefined ? "" : `(${row.level}) ${row.reason}`}`);
    for (const arg of op.flags) lines.push(`  ${"".padEnd(width)}  ${flagOf(arg.name)} <${arg.type === "integer" ? "number" : "text"}>  ${arg.help}`);
  });
  lines.push("", `  ${"--json".padEnd(width)}print the answer as the bridge sent it`, `  ${"--instance".padEnd(width)}which Collie on this machine to ask (needed when it has several)`);
  return lines;
}

/** `collie api`, bare or `--help`: the operations. */
export function cmdApiHelp(deps: Pick<ApiDeps, "io">): number {
  for (const line of apiHelp()) deps.io.out(line);
  return EXIT.OK;
}

interface Parsed {
  readonly op: ClientOp;
  readonly pane: string | null;
  readonly flags: ReadonlyMap<string, string>;
  readonly json: boolean;
  readonly tokenFile: string | undefined;
}

/** Whether the flag `name` may be given again and already was: its next value joins the first. */
function repeated(op: ClientOp, name: string | undefined, flags: ReadonlyMap<string, string>): name is string {
  return name !== undefined && op.repeat?.includes(name) === true && flags.has(name);
}

/** Take the flags every operation shares out of the arguments: `--json`, `--token-file`, and the refusal of `--token`. */
function parseArgs(args: readonly string[], op: ClientOp): Parsed | { readonly error: string } {
  const own = new Map(op.flags.map((arg) => [flagOf(arg.name), arg]));
  const flags = new Map<string, string>();
  const words: string[] = [];
  let json = false;
  let tokenFile: string | undefined;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] ?? "";
    if (arg === "--json") {
      json = true;
      continue;
    }
    if (arg === "--token" || arg.startsWith("--token=")) return { error: TOKEN_FLAG_REFUSAL };
    if (!arg.startsWith("--")) {
      words.push(arg);
      continue;
    }
    const eq = arg.indexOf("=");
    const flag = eq < 0 ? arg : arg.slice(0, eq);
    const value = eq < 0 ? args[i + 1] : arg.slice(eq + 1);
    if (flag !== "--token-file" && !own.has(flag)) return { error: `error: unknown flag \`${flag}\` for ${op.name}` };
    if (value === undefined || (eq < 0 && value.startsWith("--"))) return { error: `error: ${flag} needs a value` };
    if (eq < 0) i++;
    if (flag === "--token-file") tokenFile = value;
    else if (repeated(op, own.get(flag)?.name, flags)) flags.set(own.get(flag)?.name ?? "", `${flags.get(own.get(flag)?.name ?? "") ?? ""}${REPEAT}${value}`);
    else flags.set(flag.slice(2).replace(/-([a-z])/gu, (_all, c: string) => c.toUpperCase()), value);
  }
  const wanted = op.positional === null ? 0 : 1;
  if (words.length < wanted) return { error: `error: ${op.name} needs a ${op.positional ?? "value"}: collie api ${op.name} <${op.positional ?? "value"}>` };
  if (words.length > wanted) return { error: `error: ${op.name} takes ${wanted === 0 ? "no argument" : "one argument"}, not \`${words[wanted] ?? ""}\`` };
  return { op, pane: words[0] ?? null, flags, json, tokenFile };
}

/** The address of one instance's own listener: where it binds, or loopback for a wildcard bind. */
export function baseUrlOf(ctx: CliContext): string {
  const host = resolveBridgeHost(ctx.env);
  const dialled = bindIsWildcard(host) ? "127.0.0.1" : host;
  const bracketed = dialled.includes(":") && !dialled.startsWith("[") ? `[${dialled}]` : dialled;
  return `http://${bracketed}:${String(ctx.port)}`;
}

/** The first line of a file, trimmed, or null when it cannot be read or holds nothing. */
function tokenFrom(path: string, read: (path: string) => string): string | null {
  try {
    const first = read(path).split(/\r?\n/u)[0]?.trim() ?? "";
    return first === "" ? null : first;
  } catch {
    return null;
  }
}

/** `api <operation> ...`. */
export async function cmdApi(deps: ApiDeps, argv: readonly string[]): Promise<number> {
  // `message send`, `message inbox` and `ask post|status|withdraw` are two words.
  const twoWords = (argv[0] === "message" || argv[0] === "ask") && argv[1] !== undefined && !argv[1].startsWith("-");
  const first = twoWords ? `${argv[0] ?? ""} ${argv[1] ?? ""}` : argv[0];
  if (first === undefined || first === "--help" || first === "-h") return cmdApiHelp(deps);
  const chosen = chooseDoctorInstance(argv.slice(twoWords ? 2 : 1), deps.known);
  if (!chosen.ok) {
    deps.io.err(chosen.message);
    return EXIT.USAGE;
  }
  const op = CLIENT_OPS.find((one) => one.name === first);
  if (op === undefined) {
    deps.io.err(`error: unknown operation \`${first}\``);
    deps.io.err(`usage: collie api {${CLIENT_OPS.map((one) => one.name).join("|")}} [flags] [--json]`);
    return EXIT.USAGE;
  }
  if (chosen.rest.includes("--help") || chosen.rest.includes("-h")) return cmdApiHelp(deps);
  const parsed = parseArgs(chosen.rest, op);
  if ("error" in parsed) {
    deps.io.err(parsed.error);
    return EXIT.USAGE;
  }
  const names = deps.known();
  const named = chosen.instance !== undefined || (deps.ambient.COLLIE_INSTANCE ?? "").trim() !== "";
  if (!named && names.length > 1) {
    deps.io.err(`error: this machine has more than one instance (${names.join(", ")}), and none was named, so nothing was asked.`);
    deps.io.err(`Say which one: collie api ${op.name} --instance <name>`);
    return EXIT.REFUSED;
  }
  const token = parsed.tokenFile !== undefined ? tokenFrom(parsed.tokenFile, deps.readFile ?? ((path) => readFileSync(path, "utf8"))) : (deps.ambient.COLLIE_API_TOKEN ?? "").trim() || null;
  if (token === null) {
    deps.io.err(parsed.tokenFile === undefined ? NO_TOKEN_LINE : `error: ${parsed.tokenFile} holds no token. Make one with: collie token mint <name> --level read`);
    return EXIT.STATE;
  }
  const ctx = deps.load(chosen.instance);
  const url = `${baseUrlOf(ctx)}${op.url(parsed.pane, parsed.flags)}`;
  // An `events` wait holds the request open: give the bridge its wait and some slack.
  const waitSeconds = Number(parsed.flags.get("wait") ?? "0");
  // A program's message waits up to 15 seconds for its first outcome on the bridge: give it slack too.
  const timeoutMs = (op.method === "POST" ? 25_000 : 15_000) + (Number.isFinite(waitSeconds) ? waitSeconds : 0) * 1000;
  let res: Response;
  try {
    const body = op.body === undefined ? undefined : JSON.stringify(op.body(parsed.flags));
    const headers = new Headers({ authorization: `Bearer ${token}`, accept: "application/json" });
    if (body !== undefined) headers.set("content-type", "application/json");
    res = await (deps.fetch ?? fetch)(url, { method: op.method ?? "GET", headers, body, signal: AbortSignal.timeout(timeoutMs) });
  } catch {
    deps.io.err(`error: nothing answers at ${baseUrlOf(ctx)}. Is Collie running for this instance?`);
    return EXIT.UNREACHABLE;
  }
  const body = await res.text();
  if (!res.ok) return refused(deps.io, res, body);
  if (parsed.json) {
    deps.io.out(body.trimEnd());
    return EXIT.OK;
  }
  for (const line of linesOf(op.name, body)) deps.io.out(line);
  return EXIT.OK;
}

/** The bridge's refusal, in one line or two, and the exit code that says which kind it was. */
function refused(io: Io, res: Response, body: string): number {
  const said = (asJsonString(parseJsonObject(body)?.error) ?? body).trim().split("\n")[0] ?? "";
  io.err(`error: the bridge answered ${String(res.status)}${said === "" ? "" : `: ${said}`}`);
  if (res.status === 429) {
    const retry = res.headers.get("retry-after");
    if (retry !== null) io.err(`Try again in ${retry} seconds.`);
    return EXIT.REFUSED;
  }
  if (res.status === 403 || res.status === 401) return EXIT.REFUSED;
  if (res.status === 400) return EXIT.USAGE;
  return EXIT.FAIL;
}

// ── The compact human lines ──────────────────────────────────────────────────────────────────────

const clip = (text: string, max: number): string => {
  const one = text.replaceAll(/\s+/gu, " ").trim();
  return one.length <= max ? one : `${one.slice(0, max - 1)}…`;
};

/** A scalar as plain text, or null. */
function scalarOf(value: JsonValue | undefined): string | null {
  const text = asJsonString(value);
  if (text !== undefined) return text;
  const number = asJsonNumber(value);
  if (number !== undefined) return String(number);
  return value === true || value === false ? String(value) : null;
}

/** `key=value` for every scalar field of an object, in its own order. */
function fieldsOf(object: JsonObject): string {
  return Object.entries(object)
    .flatMap(([key, value]) => {
      const text = scalarOf(value);
      return text === null ? [] : [`${key}=${clip(text, 60)}`];
    })
    .join(" ");
}

/** Any body as `key: value` lines, and one `- k=v` line for each object of an array. */
function genericLines(body: JsonObject): string[] {
  const lines: string[] = [];
  for (const [key, value] of Object.entries(body)) {
    const text = scalarOf(value);
    if (text !== null) {
      lines.push(`${key}: ${clip(text, 160)}`);
      continue;
    }
    if (Array.isArray(value)) {
      lines.push(`${key}: ${String(value.length)}`);
      for (const item of value) {
        const one = asJsonObject(item);
        lines.push(`  - ${one === undefined ? clip(JSON.stringify(item), 160) : fieldsOf(one)}`);
      }
      continue;
    }
    if (value !== undefined && value !== null) lines.push(`${key}: ${clip(JSON.stringify(value), 160)}`);
  }
  return lines;
}

function sessionLines(body: JsonObject): string[] {
  const agents = Array.isArray(body.agents) ? body.agents : [];
  if (agents.length === 0) return ["no sessions"];
  return agents.flatMap((agent) => {
    const one = asJsonObject(agent);
    if (one === undefined) return [];
    const words = ["paneId", "agent", "status", "workspaceLabel", "tabLabel"].flatMap((key) => scalarOf(one[key]) ?? []);
    return [words.join("  ")];
  });
}

function chatLines(body: JsonObject): string[] {
  const entries = Array.isArray(body.upserts) ? body.upserts : [];
  if (entries.length === 0) return ["no messages"];
  return entries.flatMap((entry) => {
    const one = asJsonObject(entry);
    if (one === undefined) return [];
    const parts = Array.isArray(one.parts) ? one.parts : [];
    const said = parts.map((part) => {
      const p = asJsonObject(part);
      const kind = asJsonString(p?.kind) ?? "?";
      return kind === "text" ? clip(asJsonString(p?.text) ?? "", 200) : `[${kind}]`;
    });
    return [`${asJsonString(one.role) ?? "?"}: ${said.join(" ")}`];
  });
}

function eventLines(body: JsonObject): string[] {
  const events = Array.isArray(body.events) ? body.events : [];
  const lines = events.flatMap((event) => {
    const one = asJsonObject(event);
    if (one === undefined) return [];
    const data = asJsonObject(one.data);
    const words = [asJsonString(one.ts), asJsonString(one.type), asJsonString(one.session), data === undefined ? undefined : fieldsOf(data)].filter((word) => word !== undefined && word !== "");
    return [words.join("  ")];
  });
  return [...lines, `next: ${asJsonString(body.next) ?? ""}`];
}

/**
 * A string of the answer as this command prints it: no control or hidden character reaches the terminal (a
 * line break reads as a space). The bridge cleans its strings already; a terminal does not take that on trust.
 */
function printable(value: JsonValue | undefined): string | undefined {
  const text = asJsonString(value);
  if (text === undefined) return undefined;
  let out = "";
  for (const ch of text) {
    if (ch === "\n") out += " ";
    else if (ch === "\t" || !isHiddenChar(ch)) out += ch;
  }
  return out;
}

/** Each trick in the answer's order with its state, then each of its parts: its place and id, then its text lines. */
function trickLines(body: JsonObject): string[] {
  if (body.unchanged === true) return [`unchanged at rev ${printable(String(scalarOf(body.rev) ?? "")) ?? ""}`];
  const tricks = Array.isArray(body.tricks) ? body.tricks : [];
  const parts = Array.isArray(body.parts) ? body.parts : [];
  const lines: string[] = [];
  for (const entry of tricks) {
    const trick = asJsonObject(entry);
    if (trick === undefined) continue;
    const id = printable(trick.id) ?? "";
    const error = printable(trick.error);
    lines.push(`${printable(trick.name) ?? id}  ${printable(trick.state) ?? "?"}${trick.on === true ? "" : " (off)"}`);
    if (error !== undefined) lines.push(`  error: ${clip(error, 160)}`);
    for (const raw of parts) {
      const part = asJsonObject(raw);
      if (part === undefined || asJsonString(part.trick) !== asJsonString(trick.id)) continue;
      const asOf = printable(part.asOf);
      lines.push(`  ${printable(part.place) ?? "?"} ${printable(part.part) ?? "?"}${part.stale === true ? " (stale)" : ""}${asOf === undefined ? "" : `  as of ${asOf}`}`);
      const problem = printable(part.problem);
      if (problem !== undefined) lines.push(`    problem: ${clip(problem, 160)}`);
      if (part.fallback === "picture") {
        lines.push("    [a picture, not served to a token]");
        continue;
      }
      const text = asJsonObject(part.text);
      if (!Array.isArray(text?.lines)) {
        lines.push("    [the part itself: add --json]");
        continue;
      }
      for (const said of text.lines) {
        const shown = printable(said);
        if (shown !== undefined) lines.push(`    ${shown}`);
      }
    }
  }
  if (body.off === true) lines.push("tricks are switched off on this machine");
  if (lines.length === 0) lines.push("no tricks");
  lines.push(`rev: ${printable(String(scalarOf(body.rev) ?? "")) ?? ""}  hash: ${printable(body.hash) ?? ""}`);
  return lines;
}

/** The compact lines of one operation's answer. A body that is not a JSON object is printed as it came. */
export function linesOf(op: string, text: string): string[] {
  const body = parseJsonObject(text);
  if (body === undefined) return [text.trimEnd()];
  switch (op) {
    case "sessions":
      return sessionLines(body);
    case "read":
      return (asJsonString(body.text) ?? "").trimEnd().split("\n");
    case "chat":
      return chatLines(body);
    case "events":
      return eventLines(body);
    case "tricks":
      return trickLines(body);
    default:
      return genericLines(body);
  }
}
