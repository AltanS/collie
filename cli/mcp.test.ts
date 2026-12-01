import { describe, expect, test } from "bun:test";

import type { JsonObject } from "../bridge/json.ts";
import { asJsonNumber, asJsonObject, asJsonString, parseJsonObject } from "../web/src/lib/json.ts";
import { TOKEN_FLAG_REFUSAL } from "./api.ts";
import { capture, context } from "./fakes.ts";
import { EXIT } from "./io.ts";
import { CONFIG_CLIENTS, cmdMcp, NOT_RUNNING, printedConfig, TOKEN_REFUSED, TOKEN_VARIABLE, type McpDeps } from "./mcp.ts";

// `collie mcp` (M109 spec 03): the stdio proxy and `--print-config`. The bridge is a fake fetch; the
// endpoint itself is bridge/api/mcp-server.test.ts.

// A made-up token of the right look: it is never printed, and the bridge here is a fake.
const TOKEN = `ct_aaaaaaaa_${"B".repeat(43)}`;

interface Sent {
  readonly url: string;
  readonly headers: Headers;
  readonly body: string;
}

async function* linesOf(lines: readonly string[]): AsyncIterable<string> {
  for (const line of lines) yield line;
}

function rig(lines: readonly string[], answer: (body: JsonObject, n: number) => Response | Error, over: Partial<McpDeps> = {}) {
  const io = capture();
  const sent: Sent[] = [];
  const deps: McpDeps = {
    io,
    load: () => context({}, { port: 8787 }),
    known: () => [],
    ambient: { COLLIE_API_TOKEN: TOKEN },
    lines: () => linesOf(lines),
    fetch: async (url, init) => {
      const body = String(init.body ?? "");
      sent.push({ url, headers: new Headers(init.headers), body });
      const made = answer(parseJsonObject(body) ?? {}, sent.length);
      if (made instanceof Error) throw made;
      return made;
    },
    ...over,
  };
  return { io, sent, deps };
}

/** The bridge's answer to a request: a JSON-RPC result echoing the id. */
function ok(body: JsonObject, result: JsonObject = {}): Response {
  return new Response(JSON.stringify({ jsonrpc: "2.0", id: body.id ?? null, result }), { status: 200, headers: { "content-type": "application/json" } });
}

const notified = (): Response => new Response(null, { status: 202 });

const INIT = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "claude-code", version: "2.1.0" } } });
const INITIALIZED = JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" });
const LIST = JSON.stringify({ jsonrpc: "2.0", id: "two", method: "tools/list" });

describe("the stdio proxy", () => {
  test("the proxy writes only JSON lines to stdout", async () => {
    const { io, sent, deps } = rig([INIT, INITIALIZED, "", "this is no json", LIST], (body) => (body.id === undefined ? notified() : ok(body, body.method === "initialize" ? { protocolVersion: "2025-11-25" } : { tools: [] })));
    expect(await cmdMcp(deps, [])).toBe(EXIT.OK);
    // Three answers: the initialize, the parse error, the list. The notification is answered with nothing.
    expect(io.stdout).toHaveLength(3);
    for (const line of io.stdout) {
      expect(line).not.toContain("\n");
      expect(parseJsonObject(line)?.jsonrpc).toBe("2.0");
    }
    const ids = io.stdout.map((line) => parseJsonObject(line)?.id ?? null);
    expect(ids.toSorted()).toEqual([1, "two", null].toSorted());
    expect(asJsonNumber(asJsonObject(parseJsonObject(io.stdout.find((l) => l.includes("Parse error")) ?? "")?.error)?.code)).toBe(-32700);
    // Every POST went to the endpoint on loopback with the token in the header, and never anywhere else.
    expect(sent.map((s) => s.url)).toEqual(Array.from({ length: 3 }, () => "http://127.0.0.1:8787/api/mcp"));
    for (const s of sent) expect(s.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
    // After the initialize: the client's name as Collie-Caller, and the agreed version.
    expect(sent[0]!.headers.get("collie-caller")).toBe("claude-code");
    const last = sent.at(-1)!;
    expect(last.headers.get("mcp-protocol-version")).toBe("2025-11-25");
    expect(last.headers.get("collie-caller")).toBe("claude-code");
    expect([...io.stdout, ...io.stderr].join("\n")).not.toContain(TOKEN);
  });

  test("a modern request gets the headers the endpoint checks", async () => {
    const call = JSON.stringify({ jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "sessions", arguments: {}, _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientCapabilities": {}, "io.modelcontextprotocol/clientInfo": { name: "codex", version: "1" } } } });
    const { sent, deps } = rig([call], (body) => ok(body));
    await cmdMcp(deps, []);
    expect(sent[0]!.headers.get("mcp-protocol-version")).toBe("2026-07-28");
    expect(sent[0]!.headers.get("mcp-method")).toBe("tools/call");
    expect(sent[0]!.headers.get("mcp-name")).toBe("sessions");
    expect(sent[0]!.headers.get("collie-caller")).toBe("codex");
  });

  test("the proxy answers a request while the bridge is down and recovers", async () => {
    const { io, deps } = rig([LIST, INITIALIZED, LIST, LIST], (body, n) => {
      if (n <= 2) return new TypeError("fetch failed: connection refused");
      if (n === 3) return new Response("token not valid", { status: 401 });
      return ok(body, { tools: [] });
    });
    expect(await cmdMcp(deps, [])).toBe(EXIT.OK);
    const answers = io.stdout.map((line) => parseJsonObject(line)!);
    // The notification while the bridge was down: nothing. Each request: one answer, in its own id.
    expect(answers).toHaveLength(3);
    expect(answers.map((a) => asJsonString(asJsonObject(a.error)?.message) ?? "result")).toEqual([NOT_RUNNING, TOKEN_REFUSED, "result"]);
    for (const a of answers.slice(0, 2)) expect(asJsonNumber(asJsonObject(a.error)?.code)).toBe(-32000);
    expect(answers.every((a) => a.id === "two")).toBe(true);
    expect(io.stderr.join("\n")).toContain("nothing answers at http://127.0.0.1:8787");
  });

  test("with no token every request gets one sentence, and the token file is read for each message", async () => {
    let fileText = "";
    // The file is empty for the first message and holds the token from the second on.
    async function* twoLists(): AsyncIterable<string> {
      yield LIST;
      fileText = `${TOKEN}\n`;
      yield LIST;
    }
    const { io, sent, deps } = rig([], (body) => ok(body), { ambient: {}, readFile: () => fileText, lines: twoLists });
    expect(await cmdMcp(deps, ["--token-file", "/scratch/token"])).toBe(EXIT.OK);
    expect(asJsonNumber(asJsonObject(parseJsonObject(io.stdout[0] ?? "")?.error)?.code)).toBe(-32000);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
  });

  test("--token is refused, as in collie api", async () => {
    const { io, deps } = rig([], (body) => ok(body));
    expect(await cmdMcp(deps, ["--token", TOKEN])).toBe(EXIT.USAGE);
    expect(io.stderr[0]).toBe(TOKEN_FLAG_REFUSAL);
    expect([...io.stdout, ...io.stderr].join("\n")).not.toContain(TOKEN);
  });
});

describe("--print-config", () => {
  test("--print-config holds no token", async () => {
    for (const client of CONFIG_CLIENTS) {
      for (const http of [false, true]) {
        const { io, deps } = rig([], (body) => ok(body));
        expect(await cmdMcp(deps, ["--print-config", client, ...(http ? ["--http"] : [])])).toBe(EXIT.OK);
        const text = io.stdout.join("\n");
        expect(text).not.toContain(TOKEN);
        expect(text).not.toMatch(/ct_[a-z2-7]{8}_/u);
        expect(text).toContain(TOKEN_VARIABLE);
        expect(io.stdout.at(-1)).toContain(`Set ${TOKEN_VARIABLE} in the environment`);
        if (http) expect(text).toContain("http://127.0.0.1:8787/api/mcp");
      }
    }
  });

  test("the shapes of each client, stdio and HTTP", () => {
    const claude = JSON.parse(printedConfig("claude", null, undefined).slice(0, -1).join("\n"));
    expect(claude).toEqual({ mcpServers: { collie: { command: "collie", args: ["mcp"], env: { COLLIE_API_TOKEN: "${COLLIE_API_TOKEN}" } } } });
    const claudeHttp = JSON.parse(printedConfig("claude", "http://127.0.0.1:8787/api/mcp", undefined).slice(0, -1).join("\n"));
    expect(claudeHttp).toEqual({ mcpServers: { collie: { type: "http", url: "http://127.0.0.1:8787/api/mcp", headers: { Authorization: "Bearer ${COLLIE_API_TOKEN}" } } } });
    expect(printedConfig("codex", null, "collie-next").slice(0, -1)).toEqual(["[mcp_servers.collie]", 'command = "collie"', 'args = ["mcp","--instance","collie-next"]', 'env_vars = ["COLLIE_API_TOKEN"]']);
    expect(printedConfig("codex", "http://h/api/mcp", undefined).slice(0, -1)).toEqual(["[mcp_servers.collie]", 'url = "http://h/api/mcp"', 'bearer_token_env_var = "COLLIE_API_TOKEN"']);
    const opencode = JSON.parse(printedConfig("opencode", "http://h/api/mcp", undefined).slice(0, -1).join("\n"));
    expect(opencode).toEqual({ mcp: { servers: { collie: { type: "remote", url: "http://h/api/mcp", headers: { Authorization: "Bearer {env:COLLIE_API_TOKEN}" }, oauth: false } } } });
    const gemini = JSON.parse(printedConfig("gemini", "http://h/api/mcp", undefined).slice(0, -1).join("\n"));
    expect(gemini).toEqual({ mcpServers: { collie: { httpUrl: "http://h/api/mcp", headers: { Authorization: "Bearer ${COLLIE_API_TOKEN}" } } } });
  });
});

describe("the instance in a client config (ADR 0194)", () => {
  const known = (): string[] => ["collie", "collie-next"];
  test("a printed config names the instance in the form this build reads back", async () => {
    const printed = JSON.parse(printedConfig("claude", null, "collie-next").slice(0, -1).join("\n"));
    const args: string[] = printed.mcpServers.collie.args;
    const loaded: (string | undefined)[] = [];
    const { io, deps } = rig([], (body) => ok(body), { known, load: (name) => (loaded.push(name), context({}, { port: 8788 })) });
    expect(await cmdMcp(deps, [...args.slice(1), "--print-config", "claude", "--http"])).toBe(EXIT.OK);
    expect(loaded).toEqual(["collie-next"]);
    expect(io.stderr).toEqual([]);
  });

  test("a 1.31.0 config with the short word is refused, with the command that prints the new one", async () => {
    const { io, deps } = rig([], (body) => ok(body), { known });
    expect(await cmdMcp(deps, ["--instance", "next"])).toBe(EXIT.USAGE);
    expect(io.stderr.join("\n")).toContain("collie mcp --print-config claude|codex|opencode|gemini --instance collie-next");
  });
});
