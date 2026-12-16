import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { DOOR_ROUTES } from "../door/routes.ts";
import { LOCAL_KEY_ROUTES } from "../local-key.ts";
import { MUX_LOGO_PATH, OPERATOR_FONTS_PATH } from "../types.ts";
import { clientMay, HTTP_ROUTES, httpRouteOf, ownerMay } from "./http-routes.ts";
import { OPERATION_NAMES } from "./operations.ts";

// ── THE RIGHTS TABLE AGAINST THE DISPATCHER'S SOURCE (M109 spec 01) ──────────────────────────────
// The scan is the one bridge/api-front-gate.test.ts uses: every `"/api/…"` literal and every route regex
// in server.ts's code lines, expanded to concrete sample paths.

const SERVER_CODE = readFileSync(join(import.meta.dir, "..", "server.ts"), "utf8")
  .split("\n")
  .filter((line) => {
    const t = line.trim();
    return !(t.startsWith("//") || t.startsWith("*") || t.startsWith("/*"));
  })
  .join("\n");

function samplesOf(source: string): string[] {
  let variants = [source.replace(/^\^/, "").replace(/\$$/, "").replaceAll("([^/]+)", "id1")];
  const expand = (re: RegExp, alts: (inner: string) => string[]): void => {
    let changed = true;
    while (changed) {
      changed = false;
      const next: string[] = [];
      for (const v of variants) {
        const m = re.exec(v);
        if (m === null) {
          next.push(v);
          continue;
        }
        changed = true;
        for (const alt of alts(m[1]!)) next.push(v.slice(0, m.index) + alt + v.slice(m.index + m[0].length));
      }
      variants = next;
    }
  };
  expand(/\(\?:\\\/\(([^()]*)\)\)\?/, (inner) => ["", ...inner.split("|").map((a) => `\\/${a}`)]);
  expand(/\(([^()?]*)\)/, (inner) => inner.split("|"));
  return variants.map((v) => v.replaceAll("\\/", "/").replaceAll("\\.", ".").replaceAll(".+", "x"));
}

function everyApiPath(): string[] {
  const literals = [...SERVER_CODE.matchAll(/"(\/api\/[^"]*)"/g)].map((m) => m[1]!).filter((p) => p !== "/api/");
  const regexes = [...new Set([...SERVER_CODE.matchAll(/\/(\^\\\/api\\\/[^\s;]*?\$)\//g)].map((m) => m[1]!))].flatMap(samplesOf);
  return [...new Set([...literals, ...regexes, MUX_LOGO_PATH, `${OPERATOR_FONTS_PATH}face.woff2`])].toSorted();
}

/** The client rows that are on neither the local key's list nor the door's read rows, each decided by name. */
const NAMED_CLIENT_ADDITIONS: readonly { readonly method: string; readonly path: string }[] = [
  { method: "GET", path: "/api/events" },
  // The MCP endpoint (spec 03): its tools read what the rows above read; GET and DELETE answer 405.
  { method: "POST", path: "/api/mcp" },
  { method: "GET", path: "/api/mcp" },
  { method: "DELETE", path: "/api/mcp" },
  // The parts of tricks at `read`: an allow list of the phone's own read (bridge/tricks/read.ts).
  { method: "GET", path: "/api/tricks/parts" },
];

/** The rows of level `send` (spec 04, build 1): a program's message to one session and its own mailbox. Nothing else. */
const SEND_ROWS: readonly { readonly method: string; readonly path: string }[] = [
  { method: "POST", path: "/api/pane/ses_x/message" },
  { method: "GET", path: "/api/client/inbox" },
  { method: "POST", path: "/api/client/ask" },
  { method: "GET", path: "/api/client/ask/ak_aaaaaaaaaaaa" },
  { method: "DELETE", path: "/api/client/ask/ak_aaaaaaaaaaaa" },
];

/** The rows of level `control` (spec 05, build 1): the launcher rows, a start, and a stop of the token's own. Nothing else. */
const CONTROL_ROWS: readonly { readonly method: string; readonly path: string; readonly op: string }[] = [
  { method: "GET", path: "/api/client/launchers", op: "launchers.list" },
  { method: "POST", path: "/api/client/session", op: "session.start" },
  { method: "POST", path: "/api/client/session/ses_x/stop", op: "session.stop" },
];

/** Door read rows that non-owner client tokens do not reach: the handler asks `device-read` (only owner tokens and paired devices reach them). */
const DEVICE_ONLY_DOOR_READS: ReadonlySet<string> = new Set(["/api/pane/id1/claude-commands"]);

describe("the rights table", () => {
  test("a route with no declared level fails the test", () => {
    const paths = everyApiPath();
    expect(paths.length).toBeGreaterThanOrEqual(100);
    const undeclared = paths.filter((p) => !HTTP_ROUTES.some((r) => r.path.test(p)));
    expect(undeclared).toEqual([]);
    // And the negative control: a path nobody routes has no row, so it is device only by default.
    expect(httpRouteOf("/api/a-route-added-later", "GET")).toBeUndefined();
    expect(clientMay("/api/a-route-added-later", "GET", "control")).toBe(false);
  });

  test("the client rows are exactly the local-key routes and the door's read rows", () => {
    const reach = new Set<string>();
    for (const r of LOCAL_KEY_ROUTES) reach.add(`${r.method} ${r.path}`);
    for (const r of DOOR_ROUTES) {
      if (r.write || r.op === "hello") continue;
      reach.add(`${r.method} ${r.path.source}`);
    }
    // Each door read row and each local-key route is reached by a client row of its method.
    const doorSample = (source: string): string => source.replace(/^\^/u, "").replace(/\$$/u, "").replaceAll("[^/]+", "id1").replaceAll("\\/", "/").replaceAll("\\.", ".");
    for (const r of LOCAL_KEY_ROUTES) expect({ path: r.path, row: httpRouteOf(r.path, r.method)?.level }).toEqual({ path: r.path, row: expect.stringMatching(/^(see|read)$/u) });
    for (const r of DOOR_ROUTES.filter((d) => !d.write && d.op !== "hello")) {
      const sample = doorSample(r.path.source);
      // The command list reads this machine's disk: the handler asks `device-read`, so it stays at level `device`
      // (only a paired device and an owner token reach it; `see`, `read`, `send` and `control` tokens do not).
      const level = DEVICE_ONLY_DOOR_READS.has(sample) ? "device" : expect.stringMatching(/^(see|read)$/u);
      expect({ sample, level: httpRouteOf(sample, r.method)?.level }).toEqual({ sample, level });
    }
    // And no client row reaches anything else: every client row's paths are on one of the two lists.
    const clientRows = HTTP_ROUTES.filter((r) => r.level !== "device");
    for (const row of clientRows) {
      expect(row.methods).not.toBe("*");
      const methods = row.methods === "*" ? [] : row.methods;
      for (const method of methods) {
        const onKey = LOCAL_KEY_ROUTES.some((k) => k.method === method && row.path.test(k.path));
        const onDoor = DOOR_ROUTES.some((d) => !d.write && d.method === method && row.path.test(doorSample(d.path.source)));
        // The named additions: the events (spec 02), ids and states with no text, and the MCP endpoint (spec 03).
        const named = [...NAMED_CLIENT_ADDITIONS, ...SEND_ROWS, ...CONTROL_ROWS].some((a) => a.method === method && row.path.test(a.path));
        expect({ row: row.path.source, method, listed: onKey || onDoor || named }).toEqual({ row: row.path.source, method, listed: true });
      }
    }
    // The additions: the events and the MCP endpoint at `see`, the parts of tricks at `read`, and nothing else.
    expect(NAMED_CLIENT_ADDITIONS.map((a) => httpRouteOf(a.path, a.method)?.level)).toEqual(["see", "see", "see", "see", "read"]);
    // No client row needs more than read, but the `send` rows of spec 04 (builds 1 and 2) and the `control` rows of spec 05.
    expect(SEND_ROWS.map((a) => httpRouteOf(a.path, a.method)?.level)).toEqual(["send", "send", "send", "send", "send"]);
    expect(clientRows.filter((r) => r.level === "send").map((r) => r.op)).toEqual(["message.send", "message.inbox", "ask.post", "ask.status", "ask.withdraw"]);
    expect(CONTROL_ROWS.map((a) => [httpRouteOf(a.path, a.method)?.level, httpRouteOf(a.path, a.method)?.op])).toEqual(CONTROL_ROWS.map((a) => ["control", a.op]));
    expect(clientRows.filter((r) => r.level === "control").map((r) => r.op)).toEqual(CONTROL_ROWS.map((a) => a.op));
    // Deny by default stays: another method or path under the control family is a device row, and a send token holds none of them.
    for (const [method, path] of [["DELETE", "/api/client/session"], ["GET", "/api/client/session"], ["POST", "/api/client/session/ses_x"], ["POST", "/api/client/session/ses_x/keys"], ["POST", "/api/client/launchers"]] as const) {
      expect({ method, path, level: httpRouteOf(path, method)?.level }).toEqual({ method, path, level: "device" });
    }
    for (const a of CONTROL_ROWS) expect({ ...a, send: clientMay(a.path, a.method, "send"), control: clientMay(a.path, a.method, "control") }).toEqual({ ...a, send: false, control: true });
    // `GET /api/launchers` stays a paired device's (and the owner's client's).
    expect(httpRouteOf("/api/launchers", "GET")?.level).toBe("device");
    expect(clientMay("/api/launchers", "GET", "control")).toBe(false);
    // Changes (pane and space), uploads and the composer command list stay `device` with `owner: true` (#938).
    for (const [method, path] of [
      ["GET", "/api/pane/w1/changes"],
      ["GET", "/api/workspace/w1/changes"],
      ["POST", "/api/pane/w1/upload"],
      ["GET", "/api/pane/w1/claude-commands"],
    ] as const) {
      const row = httpRouteOf(path, method);
      expect({ method, path, level: row?.level, owner: row?.owner }).toEqual({ method, path, level: "device", owner: true });
      expect({ method, path, ownerMay: ownerMay(path, method) }).toEqual({ method, path, ownerMay: true });
      for (const right of ["see", "read", "send", "control"] as const) {
        expect({ method, path, right, may: clientMay(path, method, right) }).toEqual({ method, path, right, may: false });
      }
    }
    expect(clientRows.every((r) => r.level === "see" || r.level === "read" || r.level === "send" || r.level === "control")).toBe(true);
    expect(reach.size).toBeGreaterThan(10);
  });

  test("no route or socket op matches token verbs", () => {
    for (const path of ["/api/token", "/api/tokens", "/api/token/mint", "/api/tokens/revoke", "/api/client-tokens"]) {
      for (const method of ["GET", "POST", "DELETE", "PUT"]) {
        const row = httpRouteOf(path, method);
        expect(row === undefined || row.level === "device").toBe(true);
      }
    }
    expect(OPERATION_NAMES.some((n) => n.startsWith("token"))).toBe(false);
    expect(DOOR_ROUTES.some((r) => r.path.test("/api/token") || r.path.test("/api/tokens"))).toBe(false);
    // The dispatcher names no token route either.
    expect(everyApiPath().filter((p) => /^\/api\/(?:client-)?tokens?(?:\/|$)/u.test(p))).toEqual([]);
  });
});
