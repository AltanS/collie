import { readFileSync } from "node:fs";

import { doorLabel } from "../bridge/door/routes.ts";
import type { JsonObject, JsonValue } from "../bridge/json.ts";
import { MCP_PATH, META_CLIENT_INFO, META_VERSION, RPC } from "../bridge/api/mcp.ts";
import { asJsonNumber, asJsonObject, asJsonString } from "../web/src/lib/json.ts";
import { baseUrlOf, TOKEN_FLAG_REFUSAL } from "./api.ts";
import type { CliContext, Environment, InstanceNames } from "./context.ts";
import { chooseDoctorInstance } from "./doctor-instance.ts";
import { EXIT, type Io } from "./io.ts";

// `collie mcp` (M109 spec 03): the stdio face of the MCP endpoint. An MCP client (Claude Code, Codex,
// opencode, Gemini CLI) starts it as a stdio server; it reads newline-delimited JSON-RPC on stdin and POSTs
// each message to the instance's `POST /api/mcp` on loopback, with a client token, and writes each answer as
// one line on stdout. EXPERIMENTAL, as the endpoint is.
//
// STDOUT CARRIES MCP MESSAGES AND NOTHING ELSE. Every diagnostic goes to stderr. A notification is answered
// with nothing. A request the bridge cannot answer (Collie is not running, the token is refused) gets one
// JSON-RPC error with code -32000 and one plain sentence, and the proxy stays up: the next message tries
// again. It exits on the end of stdin, after the requests in flight end or {@link EOF_GRACE_MS} passes.
//
// IT RUNS INSIDE AN AGENT'S PANE BY DESIGN: it mints nothing, pairs nothing, and reads no file but the token
// file it is given. The token comes from `COLLIE_API_TOKEN`, or from the first line of `--token-file <path>`
// (read again for each message, so a token swapped in the file works without a restart). `--token` is refused,
// as in `collie api`: a flag shows in the process list.
//
// HEADERS. A stdio client sends no HTTP headers, so the proxy sets the ones the endpoint checks on a modern
// request (2026-07-28): `MCP-Protocol-Version` from the body's `_meta`, `Mcp-Method`, and `Mcp-Name` for
// `tools/call`. On a legacy request it sets `MCP-Protocol-Version` once `initialize` has agreed one. It sets
// `Collie-Caller` from the client's `clientInfo` name once it has seen one: the audit log's "claims to be".
//
// `collie mcp --print-config claude|codex|opencode|gemini [--http]` prints the client's config block for the
// stdio form (the default) or the HTTP form, with the token as a reference to the variable `COLLIE_API_TOKEN`,
// never a token, and one line that says where the variable must be set.

/** How long the proxy waits for the requests in flight after stdin ends. */
export const EOF_GRACE_MS = 2000;
/** How long one forwarded request may take: the longest `wait_for` is 25 seconds. */
export const REQUEST_TIMEOUT_MS = 60_000;

/** The variable the token lives in, in every printed config. */
export const TOKEN_VARIABLE = "COLLIE_API_TOKEN";

/** The proxy's sentences of a request it could not forward. */
export const NOT_RUNNING = "Collie is not running";
export const TOKEN_REFUSED = "this token is not valid; ask your operator";
export const NO_TOKEN = "no token: set COLLIE_API_TOKEN, or start collie mcp with --token-file <path>; ask your operator for one";

/** The clients `--print-config` knows. */
export const CONFIG_CLIENTS = ["claude", "codex", "opencode", "gemini"] as const;
export type ConfigClient = (typeof CONFIG_CLIENTS)[number];

export const MCP_USAGE = [
  "usage: collie mcp [--instance <name>] [--token-file <path>]",
  "       collie mcp --print-config claude|codex|opencode|gemini [--http] [--instance <name>]",
  "Experimental. The stdio MCP server: an MCP client starts it, and it asks this machine's Collie with a client token",
  "from COLLIE_API_TOKEN or the first line of --token-file. A see or read token only reads; a send token also gets send_message and inbox; a control token also list_launchers, start_session and stop_session.",
  "Make a token with: collie token mint <name> --level read --out <file>",
];

export interface McpDeps {
  readonly io: Io;
  /** The context of one lane: `undefined` is the lane the environment names, a name is `--instance <name>`. */
  readonly load: (instance: string | undefined) => CliContext;
  /** The instances this machine has. */
  readonly known: (asked?: string) => InstanceNames;
  /** The process environment: `COLLIE_API_TOKEN` and `COLLIE_INSTANCE` are read from it. */
  readonly ambient: Environment;
  /** The lines of stdin, each without its newline. */
  readonly lines: () => AsyncIterable<string>;
  readonly fetch?: (url: string, init: RequestInit) => Promise<Response>;
  readonly readFile?: (path: string) => string;
}

interface ProxyArgs {
  readonly instance: string | undefined;
  readonly tokenFile: string | undefined;
  readonly printConfig: ConfigClient | undefined;
  readonly http: boolean;
}

function parseArgs(argv: readonly string[], known: (asked?: string) => InstanceNames): ProxyArgs | { readonly error: string } {
  const chosen = chooseDoctorInstance(argv, known);
  if (!chosen.ok) return { error: chosen.fullName === undefined ? chosen.message : `${chosen.message}\n${staleConfigHint(argv, chosen.fullName)}` };
  let tokenFile: string | undefined;
  let printConfig: ConfigClient | undefined;
  let http = false;
  const rest = chosen.rest;
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i] ?? "";
    if (arg === "--token" || arg.startsWith("--token=")) return { error: TOKEN_FLAG_REFUSAL };
    if (arg === "--http") {
      http = true;
      continue;
    }
    if (arg === "--token-file" || arg === "--print-config") {
      const value = rest[i + 1];
      if (value === undefined || value.startsWith("--")) return { error: `error: ${arg} needs a value` };
      i++;
      if (arg === "--token-file") {
        tokenFile = value;
        continue;
      }
      const client = CONFIG_CLIENTS.find((one) => one === value);
      if (client === undefined) return { error: `error: --print-config knows ${CONFIG_CLIENTS.join(", ")}, not \`${value}\`` };
      printConfig = client;
      continue;
    }
    return { error: `error: unknown argument \`${arg}\`` };
  }
  if (http && printConfig === undefined) return { error: "error: --http goes with --print-config" };
  if (printConfig !== undefined && tokenFile !== undefined) return { error: "error: --print-config prints a reference to COLLIE_API_TOKEN; it takes no --token-file" };
  return { instance: chosen.instance, tokenFile, printConfig, http };
}

/**
 * The fix for a client config pasted from an older build, which names the instance by its short word:
 * the command that prints the config with the full name. The client is the one this run named, else
 * the list to choose from.
 */
function staleConfigHint(argv: readonly string[], fullName: string): string {
  const at = argv.indexOf("--print-config");
  const named = at === -1 ? undefined : CONFIG_CLIENTS.find((one) => one === argv[at + 1]);
  const client = named ?? CONFIG_CLIENTS.join("|");
  return (
    `The instance is named ${fullName} now. If this came from a client config, print the new one with ` +
    `\`collie mcp --print-config ${client} --instance ${fullName}\` and put it in place of the old one.`
  );
}

/** `collie mcp ...`. */
export async function cmdMcp(deps: McpDeps, argv: readonly string[]): Promise<number> {
  if (argv.includes("--help") || argv.includes("-h")) {
    for (const line of MCP_USAGE) deps.io.err(line);
    return EXIT.OK;
  }
  const parsed = parseArgs(argv, deps.known);
  if ("error" in parsed) {
    deps.io.err(parsed.error);
    for (const line of MCP_USAGE) deps.io.err(line);
    return EXIT.USAGE;
  }
  const names = deps.known();
  const named = parsed.instance !== undefined || (deps.ambient.COLLIE_INSTANCE ?? "").trim() !== "";
  if (!named && names.length > 1) {
    deps.io.err(`error: this machine has more than one instance (${names.join(", ")}), and none was named.`);
    deps.io.err("Say which one: collie mcp --instance <name>");
    return EXIT.REFUSED;
  }
  if (parsed.printConfig !== undefined) {
    const url = parsed.http ? `${baseUrlOf(deps.load(parsed.instance))}${MCP_PATH}` : null;
    for (const line of printedConfig(parsed.printConfig, url, parsed.instance)) deps.io.out(line);
    return EXIT.OK;
  }
  return runProxy(deps, parsed);
}

// ── The proxy ────────────────────────────────────────────────────────────────────────────────────

/** A request's `id`, or undefined for a notification or a message with no usable id. */
function requestIdOf(message: JsonObject): string | number | undefined {
  if (!("id" in message) || asJsonString(message.method) === undefined) return undefined;
  const text = asJsonString(message.id);
  if (text !== undefined) return text;
  const number = asJsonNumber(message.id);
  return number !== undefined && Number.isInteger(number) ? number : undefined;
}

function errorLine(id: string | number | null, code: number, message: string): string {
  return JSON.stringify({ jsonrpc: "2.0", id, error: { code, message } });
}

/** The sentence of an HTTP answer that is no JSON-RPC answer. */
function refusalSentence(status: number): string {
  if (status === 401 || status === 403) return TOKEN_REFUSED;
  if (status === 429) return "too many bad tokens; wait a minute and try again";
  if (status === 503) return "Collie cannot answer now; try again";
  return `Collie answered ${String(status)}`;
}

/** The token for this message: the file's first line, or the variable; null when there is none. */
function tokenNow(deps: McpDeps, tokenFile: string | undefined): string | null {
  if (tokenFile === undefined) return (deps.ambient.COLLIE_API_TOKEN ?? "").trim() || null;
  try {
    const first = (deps.readFile ?? ((path: string) => readFileSync(path, "utf8")))(tokenFile).split(/\r?\n/u)[0]?.trim() ?? "";
    return first === "" ? null : first;
  } catch {
    return null;
  }
}

async function runProxy(deps: McpDeps, args: ProxyArgs): Promise<number> {
  const ctx = deps.load(args.instance);
  const endpoint = `${baseUrlOf(ctx)}${MCP_PATH}`;
  const send = deps.fetch ?? fetch;
  let caller: string | null = null;
  let legacyVersion: string | null = null;
  let saidNoToken = false;
  const inFlight = new Set<Promise<void>>();
  const stop = new AbortController();

  const forward = async (line: string): Promise<void> => {
    let parsed: JsonValue;
    try {
      // SAFETY: `JSON.parse` output IS a JsonValue by construction; only `id`, `method` and `params` are read.
      parsed = JSON.parse(line) as JsonValue;
    } catch {
      deps.io.out(errorLine(null, RPC.parse, "Parse error"));
      return;
    }
    const message = asJsonObject(parsed);
    const id = message === undefined ? undefined : requestIdOf(message);
    const method = message === undefined ? undefined : asJsonString(message.method);
    const params = message === undefined ? undefined : asJsonObject(message.params);
    const meta = asJsonObject(params?._meta);
    const name = asJsonString(asJsonObject(method === "initialize" ? params?.clientInfo : meta?.[META_CLIENT_INFO])?.name);
    if (caller === null && name !== undefined && doorLabel(name) !== "unnamed") caller = doorLabel(name);

    const token = tokenNow(deps, args.tokenFile);
    if (token === null) {
      if (!saidNoToken) deps.io.err(`collie mcp: ${NO_TOKEN}`);
      saidNoToken = true;
      if (id !== undefined) deps.io.out(errorLine(id, RPC.server, NO_TOKEN));
      return;
    }
    const headers = new Headers({ authorization: `Bearer ${token}`, "content-type": "application/json", accept: "application/json, text/event-stream" });
    const modern = asJsonString(meta?.[META_VERSION]);
    if (modern !== undefined && method !== undefined) {
      headers.set("mcp-protocol-version", modern);
      headers.set("mcp-method", method);
      const tool = asJsonString(params?.name);
      if (tool !== undefined && (method === "tools/call" || method === "resources/read" || method === "prompts/get")) headers.set("mcp-name", tool);
    } else if (legacyVersion !== null) {
      headers.set("mcp-protocol-version", legacyVersion);
    }
    if (caller !== null) headers.set("collie-caller", caller);

    let res: Response;
    try {
      res = await send(endpoint, { method: "POST", headers, body: line, signal: AbortSignal.any([stop.signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]) });
    } catch {
      if (stop.signal.aborted) return;
      deps.io.err(`collie mcp: nothing answers at ${baseUrlOf(ctx)}`);
      if (id !== undefined) deps.io.out(errorLine(id, RPC.server, NOT_RUNNING));
      return;
    }
    const text = await res.text().catch(() => "");
    if (id === undefined) return;
    const answer = asJsonObject(parseLoose(text));
    if (answer !== undefined && answer.jsonrpc === "2.0" && ("result" in answer || "error" in answer)) {
      const agreed = asJsonString(asJsonObject(answer.result)?.protocolVersion);
      if (method === "initialize" && agreed !== undefined) legacyVersion = agreed;
      deps.io.out(JSON.stringify(answer));
      return;
    }
    deps.io.err(`collie mcp: the bridge answered ${String(res.status)}`);
    deps.io.out(errorLine(id, RPC.server, refusalSentence(res.status)));
  };

  for await (const raw of deps.lines()) {
    const line = raw.trim();
    if (line === "") continue;
    const job = forward(line).catch((err: Error) => {
      deps.io.err(`collie mcp: ${err.message}`);
    });
    inFlight.add(job);
    void job.finally(() => inFlight.delete(job));
  }
  // The end of stdin: the client is done. Let the answers in flight land, briefly, then stop.
  if (inFlight.size > 0) {
    const grace = new Promise<void>((resolve) => setTimeout(resolve, EOF_GRACE_MS).unref?.());
    await Promise.race([Promise.all(inFlight), grace]);
  }
  stop.abort();
  return EXIT.OK;
}

function parseLoose(text: string): JsonValue | undefined {
  try {
    // SAFETY: `JSON.parse` output IS a JsonValue by construction; the caller checks the shape.
    return JSON.parse(text) as JsonValue;
  } catch {
    return undefined;
  }
}

// ── --print-config ───────────────────────────────────────────────────────────────────────────────

const REF_DOLLAR = `\${${TOKEN_VARIABLE}}`;

/** The block one client reads, and the line that says where the variable goes. `url` null is the stdio form. */
/** A config object as the lines of its JSON, two spaces deep. */
function jsonLines(value: JsonObject): string[] {
  return JSON.stringify(value, null, 2).split("\n");
}

export function printedConfig(client: ConfigClient, url: string | null, instance: string | undefined): string[] {
  const args = instance === undefined ? ["mcp"] : ["mcp", "--instance", instance];
  switch (client) {
    case "claude":
      return [
        ...jsonLines({
          mcpServers: {
            collie: url === null ? { command: "collie", args, env: { [TOKEN_VARIABLE]: REF_DOLLAR } } : { type: "http", url, headers: { Authorization: `Bearer ${REF_DOLLAR}` } },
          },
        }),
        `Put this in .mcp.json. Set ${TOKEN_VARIABLE} in the environment Claude Code starts in; Claude Code fills in ${REF_DOLLAR}.`,
      ];
    case "codex":
      return [
        "[mcp_servers.collie]",
        ...(url === null
          ? [`command = "collie"`, `args = ${JSON.stringify(args)}`, `env_vars = ["${TOKEN_VARIABLE}"]`]
          : [`url = ${JSON.stringify(url)}`, `bearer_token_env_var = "${TOKEN_VARIABLE}"`]),
        `Put this in ~/.codex/config.toml. Set ${TOKEN_VARIABLE} in the environment Codex starts in; Codex reads it from there.`,
      ];
    case "opencode":
      return [
        ...jsonLines({
          mcp: {
            servers: {
              collie:
                url === null
                  ? { type: "local", command: ["collie", ...args], environment: { [TOKEN_VARIABLE]: `{env:${TOKEN_VARIABLE}}` } }
                  : { type: "remote", url, headers: { Authorization: `Bearer {env:${TOKEN_VARIABLE}}` }, oauth: false },
            },
          },
        }),
        `Put this in opencode's config file. Set ${TOKEN_VARIABLE} in the environment opencode starts in; opencode fills in {env:${TOKEN_VARIABLE}}.`,
      ];
    case "gemini":
      return [
        ...jsonLines({
          mcpServers: {
            collie: url === null ? { command: "collie", args, env: { [TOKEN_VARIABLE]: REF_DOLLAR } } : { httpUrl: url, headers: { Authorization: `Bearer ${REF_DOLLAR}` } },
          },
        }),
        `Put this in Gemini CLI's settings.json. Set ${TOKEN_VARIABLE} in the environment Gemini CLI starts in; it fills in ${REF_DOLLAR}.`,
      ];
    default: {
      const never: never = client;
      throw new TypeError(`mcp: an unknown client ${String(never)}`);
    }
  }
}
