import { describe, expect, test } from "bun:test";

import type { JsonObject } from "../bridge/json.ts";
import { asJsonObject, parseJson } from "../web/src/lib/json.ts";
import { apiHelp, cmdApi, type ApiDeps } from "./api.ts";
import { capture, context } from "./fakes.ts";
import { EXIT } from "./io.ts";

// `collie api message send|inbox` (M109 spec 04): a program's message to one session, and its mailbox. The fetch
// is a seam; nothing here dials a bridge. The token is a made-up one of the right look and is never printed.

const TOKEN = `ct_aaaaaaaa_${"B".repeat(43)}`;

interface Call {
  readonly url: string;
  readonly method: string;
  readonly body: string | null;
}

function rig(answer: Response) {
  const io = capture();
  const calls: Call[] = [];
  const deps: ApiDeps = {
    io,
    load: () => context({}, { port: 8787 }),
    known: () => [],
    ambient: { COLLIE_API_TOKEN: TOKEN },
    fetch: async (url, init) => {
      calls.push({ url, method: init.method ?? "GET", body: init.body === undefined || init.body === null ? null : String(init.body) });
      return answer.clone();
    },
  };
  return { io, calls, deps };
}

const json = (body: JsonObject, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("collie api message", () => {
  test("message send posts the text, the subject and a request id to the session's route", async () => {
    const r = rig(json({ ok: true, id: "wt_aaaaaaaaaaa1", session: "ses_x", state: "delivered", form: "nudge" }));
    const code = await cmdApi(r.deps, ["message", "send", "ses_x", "--text", "Run the tests.", "--subject", "tests", "--request-id", "req-00000001"]);
    expect(code).toBe(EXIT.OK);
    expect(r.calls).toHaveLength(1);
    expect(r.calls[0]).toMatchObject({ url: "http://127.0.0.1:8787/api/pane/ses_x/message", method: "POST" });
    expect(asJsonObject(parseJson(r.calls[0]!.body ?? ""))).toEqual({ text: "Run the tests.", subject: "tests", requestId: "req-00000001" });
    expect(r.io.stdout.join("\n")).toContain("state: delivered");
    expect(r.io.stdout.join("\n")).not.toContain(TOKEN.slice(12));
  });

  test("message send with no request id makes a fresh one per call", async () => {
    const r = rig(json({ ok: true }));
    await cmdApi(r.deps, ["message", "send", "ses_x", "--text", "a"]);
    await cmdApi(r.deps, ["message", "send", "ses_x", "--text", "a"]);
    const ids = r.calls.map((call) => asJsonObject(parseJson(call.body ?? ""))?.requestId);
    expect(ids[0]).toMatch(/^[A-Za-z0-9_-]{16}$/u);
    expect(ids[0]).not.toBe(ids[1]);
  });

  test("message inbox reads the mailbox with its cursor, wait and limit", async () => {
    const r = rig(json({ ok: true, items: [], cursor: "3", timedOut: true }));
    expect(await cmdApi(r.deps, ["message", "inbox", "--after", "3", "--wait", "5", "--limit", "10"])).toBe(EXIT.OK);
    expect(r.calls[0]).toMatchObject({ url: "http://127.0.0.1:8787/api/client/inbox?after=3&wait=5&limit=10", method: "GET", body: null });
  });

  test("a refusal prints the bridge's sentence and the exit says which kind", async () => {
    const limited = rig(new Response(JSON.stringify({ ok: false, code: "send.rate_limit", error: "too many messages from this token" }), { status: 429, headers: { "retry-after": "60" } }));
    expect(await cmdApi(limited.deps, ["message", "send", "ses_x", "--text", "a"])).toBe(EXIT.REFUSED);
    expect(limited.io.stderr.join("\n")).toContain("too many messages from this token");
    const level = rig(new Response("this token's level does not reach this route", { status: 403 }));
    expect(await cmdApi(level.deps, ["message", "send", "ses_x", "--text", "a"])).toBe(EXIT.REFUSED);
    // A word that is no message operation is a usage error.
    const r = rig(json({}));
    expect(await cmdApi(r.deps, ["message", "delete"])).toBe(EXIT.USAGE);
    expect(r.calls).toEqual([]);
  });

  test("the help names both operations with their level", () => {
    const text = apiHelp().join("\n");
    expect(text).toContain("message send <session>");
    expect(text).toContain("message inbox");
    expect(text).toContain("(send) a program's message to one agent session");
    expect(text).toContain("--request-id <text>");
  });
});
