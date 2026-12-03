import { describe, expect, test } from "bun:test";

import { httpRouteOf } from "../bridge/api/http-routes.ts";
import { DECLARED } from "../bridge/api/operations.ts";
import type { JsonObject } from "../bridge/json.ts";
import { apiHelp, baseUrlOf, CLIENT_OPS, cmdApi, flagOf, linesOf, NO_TOKEN_LINE, rowOf, TOKEN_FLAG_REFUSAL, type ApiDeps } from "./api.ts";
import { capture, context } from "./fakes.ts";
import { EXIT } from "./io.ts";
import { run } from "./program.ts";
import { isolateTestProcess } from "./test-isolation.ts";

// A scratch HOME and no Herdr for every test here (round 9 point 2, cli/test-isolation.ts).
isolateTestProcess();

// `collie api` (M109 spec 02): a client of the HTTP port with a client token. The help is generated from the
// rights table's client rows; the token comes from the environment or a file and never from a flag; nothing
// here dials a real bridge: the fetch is a seam.

// A made-up token of the right look: the test never prints it and the bridge here is a fake.
const TOKEN = `ct_aaaaaaaa_${"B".repeat(43)}`;
const OTHER = `ct_cccccccc_${"D".repeat(43)}`;

interface Call {
  readonly url: string;
  readonly authorization: string | null;
}

function rig(answer: (url: string) => Response | Error, over: Partial<ApiDeps> = {}) {
  const io = capture();
  const calls: Call[] = [];
  const deps: ApiDeps = {
    io,
    load: () => context({}, { port: 8787 }),
    known: () => [],
    ambient: { COLLIE_API_TOKEN: TOKEN },
    fetch: async (url, init) => {
      calls.push({ url, authorization: new Headers(init.headers).get("authorization") });
      const made = answer(url);
      if (made instanceof Error) throw made;
      return made;
    },
    ...over,
  };
  return { io, calls, deps };
}

const json = (body: JsonObject, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("generated from the client rows", () => {
  test("every operation calls a client row of the rights table, and the help says its level and reason", () => {
    const text = apiHelp().join("\n");
    expect(text).toContain("Experimental");
    for (const op of CLIENT_OPS) {
      const row = rowOf(op);
      expect(row).toBeDefined();
      // The reads, and the operations of a `send` token (spec 04): a program's message, its mailbox, and its asks.
      expect(row?.level === "see" || row?.level === "read" || (row?.level === "send" && (op.name.startsWith("message ") || op.name.startsWith("ask ")))).toBe(true);
      expect(text).toContain(op.name);
      expect(text).toContain(`(${row?.level ?? ""}) ${row?.reason ?? ""}`);
      expect(httpRouteOf(op.sample, op.method ?? "GET")).toBe(row);
    }
    expect(CLIENT_OPS.map((op) => op.name)).toEqual(["sessions", "read", "chat", "receipts", "config", "machines", "events", "tricks", "message send", "message inbox", "ask post", "ask status", "ask withdraw"]);
  });

  test("the flags of events are the operation table's own declaration", () => {
    const events = CLIENT_OPS.find((op) => op.name === "events");
    expect(events?.flags).toBe(DECLARED.events.args);
    const text = apiHelp().join("\n");
    for (const arg of DECLARED.events.args) expect(text).toContain(`${flagOf(arg.name)} <`);
    expect(text).toContain("--lines <number>");
  });

  test("the help says where the token comes from, never a token flag, and names no trick-socket operation", () => {
    const text = apiHelp().join("\n");
    expect(text).toContain("COLLIE_API_TOKEN");
    expect(text).toContain("--token-file");
    expect(text).not.toMatch(/--token </u);
    for (const name of ["hello", "brief", "accounts", "asks.list"]) expect(text).not.toContain(`  ${name} `);
  });

  test("bare `collie api` and `collie api --help` print the same generated help and exit 0, through `run` too", async () => {
    const bare = capture();
    expect(await run(["api"], bare)).toBe(EXIT.OK);
    const asked = capture();
    expect(await run(["api", "--help"], asked)).toBe(EXIT.OK);
    expect(bare.stdout).toEqual(apiHelp());
    expect(asked.stdout).toEqual(bare.stdout);
    expect(bare.stderr).toEqual([]);
  });

  test("a flag is the argument name in kebab case", () => {
    expect(flagOf("lines")).toBe("--lines");
    expect(flagOf("maxItems")).toBe("--max-items");
  });
});

describe("the token", () => {
  test("collie api refuses --token and reads the env or the file", async () => {
    // The flag, in both spellings, is refused with the reason, and nothing is dialled.
    for (const argv of [["sessions", "--token", TOKEN], ["sessions", `--token=${TOKEN}`]]) {
      const { io, calls, deps } = rig(() => json({}));
      expect(await cmdApi(deps, argv)).toBe(EXIT.USAGE);
      expect(io.stderr).toEqual([TOKEN_FLAG_REFUSAL]);
      expect(io.stderr.join("\n")).not.toContain(TOKEN);
      expect(calls).toEqual([]);
    }
    // The environment.
    const fromEnv = rig(() => json({ agents: [] }));
    expect(await cmdApi(fromEnv.deps, ["sessions"])).toBe(EXIT.OK);
    expect(fromEnv.calls).toEqual([{ url: "http://127.0.0.1:8787/api/snapshot", authorization: `Bearer ${TOKEN}` }]);
    // The file: its first line, trimmed, and it wins over the environment.
    const fromFile = rig(() => json({ agents: [] }), { readFile: (path) => (path === "/scratch/api-token" ? `  ${OTHER}  \nignored line\n` : "") });
    expect(await cmdApi(fromFile.deps, ["sessions", "--token-file", "/scratch/api-token"])).toBe(EXIT.OK);
    expect(fromFile.calls[0]?.authorization).toBe(`Bearer ${OTHER}`);
    // No token ever reaches an output line.
    for (const out of [fromEnv.io, fromFile.io]) expect([...out.stdout, ...out.stderr].join("\n")).not.toMatch(/ct_[a-z2-7]{8}_/u);
  });

  test("collie api with no token exits 3 with the mint hint, and dials nothing", async () => {
    const none = rig(() => json({}), { ambient: {} });
    expect(await cmdApi(none.deps, ["sessions"])).toBe(EXIT.STATE);
    expect(none.io.stderr).toEqual([NO_TOKEN_LINE]);
    expect(NO_TOKEN_LINE).toContain("collie token mint");
    expect(none.calls).toEqual([]);
    // An empty variable, and a file with nothing in it or that cannot be read, are no token.
    const blank = rig(() => json({}), { ambient: { COLLIE_API_TOKEN: "  " } });
    expect(await cmdApi(blank.deps, ["sessions"])).toBe(EXIT.STATE);
    const empty = rig(() => json({}), { readFile: () => "\n" });
    expect(await cmdApi(empty.deps, ["sessions", "--token-file", "/scratch/empty"])).toBe(EXIT.STATE);
    expect(empty.io.stderr[0]).toContain("/scratch/empty holds no token");
    const missing = rig(() => json({}), {
      readFile: () => {
        throw new Error("ENOENT");
      },
    });
    expect(await cmdApi(missing.deps, ["sessions", "--token-file", "/scratch/missing"])).toBe(EXIT.STATE);
    expect(missing.calls).toEqual([]);
  });
});

describe("the calls", () => {
  test("each operation calls its route with its flags", async () => {
    const cases: readonly [readonly string[], string][] = [
      [["sessions"], "/api/snapshot"],
      [["read", "w1:p1"], "/api/pane/w1%3Ap1"],
      [["read", "w1:p1", "--lines", "50"], "/api/pane/w1%3Ap1?lines=50"],
      [["chat", "w1:p1"], "/api/pane/w1%3Ap1/chat"],
      [["receipts", "w1:p1"], "/api/send/receipts?pane=w1%3Ap1"],
      [["config"], "/api/config"],
      [["machines"], "/api/crew"],
      [["events"], "/api/events"],
      [["events", "--after", "boot.7", "--wait", "5"], "/api/events?after=boot.7&wait=5"],
      [["events", "--wait=25"], "/api/events?wait=25"],
      [["tricks"], "/api/tricks/parts?tier=text&schema=1"],
      [["tricks", "--tier", "base", "--places", "belt,session", "--looks", "1"], "/api/tricks/parts?tier=base&schema=1&places=belt%2Csession&looks=1"],
      [["tricks", "--hash", "ab"], "/api/tricks/parts?tier=text&schema=1&hash=ab"],
    ];
    for (const [argv, path] of cases) {
      const { calls, deps } = rig(() => json({}));
      expect({ argv, code: await cmdApi(deps, argv) }).toEqual({ argv, code: EXIT.OK });
      expect(calls.map((c) => c.url)).toEqual([`http://127.0.0.1:8787${path}`]);
    }
  });

  test("a missing pane, an extra word, an unknown flag and an unknown operation are usage errors", async () => {
    for (const argv of [["read"], ["sessions", "extra"], ["sessions", "--lines", "3"], ["events", "--wait"], ["send"], ["hello"]]) {
      const { io, calls, deps } = rig(() => json({}));
      expect({ argv, code: await cmdApi(deps, argv) }).toEqual({ argv, code: EXIT.USAGE });
      expect(io.stderr.length).toBeGreaterThan(0);
      expect(calls).toEqual([]);
    }
  });

  test("the address is the instance's own listener: its bind, or loopback for a wildcard", () => {
    expect(baseUrlOf(context({}, { port: 8788 }))).toBe("http://127.0.0.1:8788");
    expect(baseUrlOf(context({ COLLIE_HOST: "203.0.113.8" }, { port: 8795 }))).toBe("http://203.0.113.8:8795");
    expect(baseUrlOf(context({ COLLIE_HOST: "::1" }, { port: 8790 }))).toBe("http://[::1]:8790");
    expect(baseUrlOf(context({ COLLIE_HOST: "" }, { port: 8787 }))).toBe("http://127.0.0.1:8787");
  });
});

describe("the answer", () => {
  test("--json prints the body as the bridge sent it", async () => {
    const body = '{"events":[],"next":"boot.0"}';
    const { io, deps } = rig(() => new Response(`${body}\n`, { status: 200 }));
    expect(await cmdApi(deps, ["events", "--json"])).toBe(EXIT.OK);
    expect(io.stdout).toEqual([body]);
  });

  test("compact lines: sessions, events, chat, read and the generic fallback", () => {
    const agents = [
      { paneId: "w1:p1", agent: "claude", status: "blocked", workspaceLabel: "one", secret: 1 },
      { paneId: "w2:p3", agent: "pi", status: "idle", workspaceLabel: "two" },
    ];
    expect(linesOf("sessions", JSON.stringify({ agents }))).toEqual(["w1:p1  claude  blocked  one", "w2:p3  pi  idle  two"]);
    expect(linesOf("sessions", JSON.stringify({ agents: [] }))).toEqual(["no sessions"]);
    const event = { ts: "2026-11-26T10:00:00.000Z", type: "session.status", session: "ses_x", data: { state: "done" } };
    expect(linesOf("events", JSON.stringify({ events: [event], next: "boot.4" }))).toEqual(["2026-11-26T10:00:00.000Z  session.status  ses_x  state=done", "next: boot.4"]);
    expect(linesOf("events", JSON.stringify({ events: [], next: "boot.4" }))).toEqual(["next: boot.4"]);
    const entry = { role: "assistant", parts: [{ kind: "text", text: "done  with\nit" }, { kind: "tool", name: "x" }] };
    expect(linesOf("chat", JSON.stringify({ upserts: [entry] }))).toEqual(["assistant: done with it [tool]"]);
    expect(linesOf("read", JSON.stringify({ text: "line one\nline two\n" }))).toEqual(["line one", "line two"]);
    const tricks = [
      { id: "clock", name: "Clock", on: true, state: "ok" },
      { id: "legs", name: "Browser leg", on: false, state: "failing", error: "exit 1" },
    ];
    const parts = [
      { trick: "legs", part: "belt", place: "belt", rev: 3, stale: true, asOf: "2026-12-03T10:00:00Z", problem: "\"text\" is empty.", text: { lines: ["[1] Legs"] } },
      { trick: "legs", part: "pet", place: "float", rev: 4, fallback: "picture", text: { lines: [] } },
      { trick: "clock", part: "page", place: "session", rev: 2, value: { at: "session", id: "page" } },
    ];
    expect(linesOf("tricks", JSON.stringify({ ok: true, rev: 9, hash: "h", tricks, parts }))).toEqual([
      "Clock  ok",
      "  session page",
      "    [the part itself: add --json]",
      "Browser leg  failing (off)",
      "  error: exit 1",
      "  belt belt (stale)  as of 2026-12-03T10:00:00Z",
      '    problem: "text" is empty.',
      "    [1] Legs",
      "  float pet",
      "    [a picture, not served to a token]",
      "rev: 9  hash: h",
    ]);
    // No control or hidden character reaches the terminal, from any string of the answer.
    const hostile = { id: "x", name: "X\u001b[2J\u202e", on: true, state: "ok\u0007", error: "e\u009b31m" };
    const said = linesOf("tricks", JSON.stringify({ ok: true, rev: 9, hash: "h\u0000", tricks: [hostile], parts: [{ trick: "x", part: "p\u200b", place: "belt", rev: 1, text: { lines: ["a\u001bb", "c\u2028d"] } }] }));
    expect(said).toEqual(["X[2J  ok", "  error: e31m", "  belt p", "    ab", "    cd", "rev: 9  hash: h"]);
    expect(linesOf("tricks", JSON.stringify({ ok: true, rev: 9, hash: "h", unchanged: true }))).toEqual(["unchanged at rev 9"]);
    expect(linesOf("tricks", JSON.stringify({ ok: true, rev: 9, hash: "h", tricks: [tricks[0]], parts: [], off: true }))).toEqual(["Clock  ok", "tricks are switched off on this machine", "rev: 9  hash: h"]);
    expect(linesOf("tricks", JSON.stringify({ ok: true, rev: 9, hash: "h", tricks: [], parts: [] }))).toEqual(["no tricks", "rev: 9  hash: h"]);
    expect(linesOf("config", JSON.stringify({ readLines: 200, redact: true, rows: [{ id: "a", on: false }] }))).toEqual(["readLines: 200", "redact: true", "rows: 1", "  - id=a on=false"]);
    expect(linesOf("config", "not json")).toEqual(["not json"]);
  });

  test("a refusal says what the bridge said and exits by kind: 403 refused, 429 refused with the wait, 400 usage, other fail, nobody home unreachable", async () => {
    const cases: readonly [Response | Error, number, string[]][] = [
      [new Response("this token's level does not reach this route", { status: 403 }), EXIT.REFUSED, ["error: the bridge answered 403: this token's level does not reach this route"]],
      [new Response("too many bad tokens; wait and try again", { status: 429, headers: { "retry-after": "30" } }), EXIT.REFUSED, ["error: the bridge answered 429: too many bad tokens; wait and try again", "Try again in 30 seconds."]],
      [new Response("wait must be a whole number of seconds from 0 to 25", { status: 400 }), EXIT.USAGE, ["error: the bridge answered 400: wait must be a whole number of seconds from 0 to 25"]],
      [new Response("read failed", { status: 502 }), EXIT.FAIL, ["error: the bridge answered 502: read failed"]],
      [new Error("connect ECONNREFUSED"), EXIT.UNREACHABLE, ["error: nothing answers at http://127.0.0.1:8787. Is Collie running for this instance?"]],
    ];
    for (const [answer, code, lines] of cases) {
      const { io, deps } = rig(() => answer);
      expect(await cmdApi(deps, ["sessions"])).toBe(code);
      expect(io.stderr).toEqual(lines);
      expect(io.stdout).toEqual([]);
    }
  });
});

describe("which instance", () => {
  test("with several instances and none named it refuses and lists them; a name, or COLLIE_INSTANCE, is enough", async () => {
    const asked: (string | undefined)[] = [];
    const base: Partial<ApiDeps> = {
      known: () => ["collie-next", "collie-tmux"],
      load: (instance) => {
        asked.push(instance);
        return context({}, { port: instance === "collie-tmux" ? 8789 : 8788 });
      },
    };
    const none = rig(() => json({}), base);
    expect(await cmdApi(none.deps, ["sessions"])).toBe(EXIT.REFUSED);
    expect(none.io.stderr[0]).toContain("collie-next, collie-tmux");
    expect(none.calls).toEqual([]);
    const named = rig(() => json({}), base);
    expect(await cmdApi(named.deps, ["sessions", "--instance", "collie-tmux"])).toBe(EXIT.OK);
    expect(named.calls.map((c) => c.url)).toEqual(["http://127.0.0.1:8789/api/snapshot"]);
    const ambient = rig(() => json({}), { ...base, ambient: { COLLIE_API_TOKEN: TOKEN, COLLIE_INSTANCE: "collie-next" } });
    expect(await cmdApi(ambient.deps, ["sessions"])).toBe(EXIT.OK);
    expect(asked).toEqual(["collie-tmux", undefined]);
    // A name this machine does not have stops before anything is dialled.
    const typo = rig(() => json({}), base);
    expect(await cmdApi(typo.deps, ["sessions", "--instance", "nope"])).toBe(EXIT.USAGE);
    expect(typo.io.stderr[0]).toContain('no instance "nope"');
    expect(typo.calls).toEqual([]);
    // A short word is no name; the refusal gives the full one.
    const short = rig(() => json({}), base);
    expect(await cmdApi(short.deps, ["sessions", "--instance", "tmux"])).toBe(EXIT.USAGE);
    expect(short.io.stderr[0]).toContain('no instance "tmux" here. Its name is collie-tmux');
    expect(short.calls).toEqual([]);
  });
});
