import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { once } from "node:events";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { parseJsonObject } from "../../web/src/lib/json.ts";
import type { AuditEntry } from "../audit.ts";
import { procBeaconLiveness } from "../beacon-io.ts";
import { herdrCoreBeaconMatcher } from "../mux/herdr-core/markers.ts";
import { herdrBeaconMatcher } from "../mux/herdr/markers.ts";
import type { TricksSurface } from "../tricks/service.ts";
import { codeOf, keys, onDoor, plainPart, rig, type Rig } from "./door.rig.ts";
import { DoorKeyReceipts, KEY_RECEIPT_MS } from "./key-receipts.ts";
import { DOOR_CONNECTIONS_PER_PID, DoorSocket, doorSocketPath, type DoorSocketDeps } from "./listener.ts";
import { doorCallerOf } from "./mark.ts";
import { LIBC_NAMES, loadPeerReader, openPeerFfi } from "./peer.ts";
import { placeDoorCaller, type DoorTarget } from "./place.ts";
import { DOOR_ROUTES } from "./routes.ts";

// Round 2 of the review of the local door (ADR 0181), 2026-11-24: the pane guard's matchers, the stat
// parse, request ids and the keys cache, the connection's life, the path forms and the config's keys.

const linuxDescribe = describe.skipIf(process.platform !== "linux");

const dirs: string[] = [];
const doors: DoorSocket[] = [];
afterEach(async () => {
  for (const made of doors.splice(0)) await made.stop();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), "collie-door-r2-"));
  dirs.push(dir);
  return dir;
}

/** A listener on a scratch folder whose handler answers health for the self-check and `body` for the rest. */
function door(over: Partial<DoorSocketDeps> & { body?: () => Response } = {}) {
  const log: string[] = [];
  const audit: AuditEntry[] = [];
  const state = scratch();
  const { body, ...rest } = over;
  const made = new DoorSocket({
    socketPath: doorSocketPath(state),
    platform: "linux",
    loadReader: () => loadPeerReader(),
    handler: () => (req) => {
      if (new URL(req.url).pathname === "/api/health") return Promise.resolve(Response.json({ caller: { pid: doorCallerOf(req)?.pid ?? null } }));
      return Promise.resolve(body?.() ?? new Response("ok"));
    },
    place: () => Promise.resolve({ kind: "outside" }),
    startTimeOf: () => Promise.resolve(1),
    audit: (entry) => void audit.push(entry),
    log: (line) => void log.push(line),
    ...rest,
  });
  doors.push(made);
  return { door: made, log, audit, sock: doorSocketPath(state) };
}

/** Raw bytes on the socket; everything that comes back until the door closes the connection or `waitMs` passes. */
async function raw(sock: string, bytes: string, waitMs = 1500): Promise<{ text: string; closed: boolean }> {
  const conn = createConnection({ path: sock });
  let text = "";
  conn.on("data", (chunk) => (text += chunk.toString("latin1")));
  conn.on("error", () => undefined);
  conn.write(bytes);
  const closed = await Promise.race([once(conn, "close").then(() => true), Bun.sleep(waitMs).then(() => false)]);
  if (!closed) conn.destroy();
  return { text, closed };
}

const statuses = (text: string): number[] => [...text.matchAll(/HTTP\/1\.1 (\d{3})/gu)].map((m) => Number(m[1]));

describe("the pane guard: a stale marker of another server of the same multiplexer places nobody here", () => {
  const cases = [
    { mux: "herdr", matcher: herdrBeaconMatcher("herdr", "/run/user/1000/herdr/this.sock"), env: (sock: string) => ({ HERDR_PANE_ID: "w1:p1", HERDR_SOCKET_PATH: sock }) },
    { mux: "herdr-core", matcher: herdrCoreBeaconMatcher("herdr-core", "/run/user/1000/hc/this.sock"), env: (sock: string) => ({ HC_TERMINAL_ID: "w1:p1", HC_TERMINAL_SOCKET: sock }) },
  ];
  for (const { mux, matcher, env } of cases) {
    test(`${mux}: the pane id alone does not match; the server's socket must be this one`, async () => {
      const target: DoorTarget = { session: "this", matcher, paneIds: () => ["w1:p1"], isAgent: () => true };
      const place = (vars: Record<string, string>) =>
        placeDoorCaller(10, 7, { environOf: () => vars, parentOf: () => 1, uidOf: () => 1000, uid: 1000, startTimeOf: () => Promise.resolve(7), targets: () => [target] });
      const own = mux === "herdr" ? "/run/user/1000/herdr/this.sock" : "/run/user/1000/hc/this.sock";
      expect(await place(env(own))).toEqual({ kind: "agent", session: "this", paneId: "w1:p1", by: "markers" });
      expect(await place(env(own.replace("this", "other")))).toEqual({ kind: "outside" });
    });
  }
});

describe("/proc/<pid>/stat is read after its LAST `)`", () => {
  test("a command name with `)`, `(` and spaces does not move the start time", async () => {
    const tail = Array.from({ length: 50 }, (_, i) => String(i + 3));
    tail[19] = "123456";
    const stat = `4242 (evil) S 1 2 3 (x) y) ${tail.join(" ")}`;
    const liveness = procBeaconLiveness({ platform: "linux", readText: (path) => (path === "/proc/4242/stat" ? stat : null) });
    expect(await liveness.startTimeOf(4242)).toBe(123_456);
  });
});

describe("the C library: glibc's name first, then musl's", () => {
  test("the list starts with libc.so.6 and holds the musl names", () => {
    expect(LIBC_NAMES[0]).toBe("libc.so.6");
    expect(LIBC_NAMES.filter((name) => name.startsWith("libc.musl-"))).toHaveLength(2);
  });

  test.skipIf(process.platform !== "linux")("a name that does not load is passed over; none at all names every failure", async () => {
    expect((await openPeerFfi(["libno-such-c.so.9", ...LIBC_NAMES])).getsockopt).toBeInstanceOf(Function);
    await expect(openPeerFfi(["libno-such-c.so.9", "libno-such-c.so.8"])).rejects.toThrow(/libno-such-c\.so\.9.*libno-such-c\.so\.8/su);
  });

  linuxDescribe("each close reason is logged once", () => {
    test("two starts that fail for the same reason log one line", async () => {
      const { door: d, log } = door({ loadReader: () => Promise.resolve({ ok: false, reason: "no C library to read the peer from (stub)" }) });
      expect(await d.start()).toBe(false);
      expect(await d.start()).toBe(false);
      expect(log.filter((line) => line.includes("no C library"))).toHaveLength(1);
      expect(d.closedReason()).toBe("no C library to read the peer from (stub)");
    });
  });
});

describe("every write on the door is idempotent by a named key, and a test proves it", () => {
  test("each write row names its key and a test that exists by that title in that file", () => {
    const root = join(import.meta.dir, "..", "..");
    for (const row of DOOR_ROUTES.filter((r) => r.write)) {
      const name = `${row.method} ${String(row.path)}`;
      expect({ name, key: row.repeat?.key !== undefined }).toEqual({ name, key: true });
      const [file, title] = (row.repeat?.proof ?? "").split(" › ");
      const found = file !== undefined && title !== undefined && existsSync(join(root, file)) && readFileSync(join(root, file), "utf8").includes(`test("${title}"`);
      expect({ name, proof: row.repeat?.proof, found }).toEqual({ name, proof: row.repeat?.proof, found: true });
    }
  });
});

describe("the keys cache: uid, pane and id, a body digest, 2xx only, a cap and a life", () => {
  const req = (over: Partial<{ uid: number; paneId: string; id: string; body: string }> = {}) => ({ uid: 1000, paneId: "w1:p1", id: "keys-0001", body: '{"keys":["Enter"]}', ...over });
  const counting = (status = 200) => {
    let n = 0;
    return { press: () => Promise.resolve(new Response(String(++n), { status })), count: () => n };
  };

  test("the same id with another body is refused door.id_reused, and nothing is pressed", async () => {
    const receipts = new DoorKeyReceipts();
    const p = counting();
    await receipts.once(req(), p.press);
    const again = await receipts.once(req({ body: '{"keys":["1","Enter"]}' }), p.press);
    expect(again.status).toBe(409);
    expect(await codeOf(again)).toBe("door.id_reused");
    expect(p.count()).toBe(1);
  });

  test("the same id on another pane, or of another uid, is its own request", async () => {
    const receipts = new DoorKeyReceipts();
    const p = counting();
    await receipts.once(req(), p.press);
    await receipts.once(req({ paneId: "w1:p2" }), p.press);
    await receipts.once(req({ uid: 1001 }), p.press);
    expect(p.count()).toBe(3);
  });

  test("a refused try does not stick to the id: the next try runs", async () => {
    const receipts = new DoorKeyReceipts();
    const refused = counting(409);
    expect((await receipts.once(req(), refused.press)).status).toBe(409);
    expect(receipts.size()).toBe(0);
    const ok = counting();
    expect(await (await receipts.once(req(), ok.press)).text()).toBe("1");
    expect(ok.count()).toBe(1);
  });

  test("the size cap drops the oldest receipt", async () => {
    const receipts = new DoorKeyReceipts(Date.now, 3);
    const p = counting();
    for (const id of ["keys-a", "keys-b", "keys-c", "keys-d"]) await receipts.once(req({ id }), p.press);
    expect(receipts.size()).toBe(3);
    await receipts.once(req({ id: "keys-a" }), p.press);
    expect(p.count()).toBe(5);
    await receipts.once(req({ id: "keys-d" }), p.press);
    expect(p.count()).toBe(5);
  });

  test("ten minutes after, the id runs again", async () => {
    let now = 0;
    const receipts = new DoorKeyReceipts(() => now);
    const p = counting();
    await receipts.once(req(), p.press);
    now = KEY_RECEIPT_MS - 1;
    await receipts.once(req(), p.press);
    expect(p.count()).toBe(1);
    now = KEY_RECEIPT_MS;
    await receipts.once(req(), p.press);
    expect(p.count()).toBe(2);
  });
});

linuxDescribe("the routes as the door answers them", () => {
  let solo: Rig;
  let lead: Rig;
  beforeAll(async () => {
    solo = await rig(false);
    lead = await rig(true);
  });
  afterAll(async () => {
    await solo.stop();
    await lead.stop();
  });

  test("a raw reply with the same id types once, and another body under the id is refused", async () => {
    // A shell pane would do; the dialog pane takes raw text too, with no binding, as the phone's path does.
    const body = { id: "door-raw-reply-1", text: "ls", submit: false };
    const first = await keys(solo.sock, "/api/pane/w1%3Ap1/reply", body);
    expect(first.status).toBe(200);
    const second = await keys(solo.sock, "/api/pane/w1%3Ap1/reply", body);
    expect(second.status).toBe(200);
    expect(solo.typed).toEqual(["ls"]);
    const other = await keys(solo.sock, "/api/pane/w1%3Ap1/reply", { ...body, text: "rm" });
    expect(await codeOf(other)).toBe("door.id_reused");
    expect(solo.typed).toEqual(["ls"]);
  });

  test("every write with a host selector is refused door.local_only; a read may still name one", async () => {
    const writes = [
      { method: "POST", path: "/api/send?host=member-1" },
      { method: "DELETE", path: "/api/send/door-send-1?pane=w1%3Ap1&host=member-1" },
      { method: "DELETE", path: "/api/pane/w1%3Ap1/held?request=door-send-1&host=member-1" },
      { method: "POST", path: "/api/pane/w1%3Ap1/reply?host=member-1" },
      { method: "POST", path: "/api/pane/w1%3Ap1/keys?host=member-1" },
      { method: "POST", path: "/api/pane/w1%3Ap1/send?host=member-1" },
      { method: "POST", path: "/api/ask/ask-0123456789abcd?host=member-1" },
      { method: "POST", path: "/api/pane/w1%3Ap1/answer?host=member-1" },
    ];
    expect(writes).toHaveLength(DOOR_ROUTES.filter((r) => r.write).length);
    for (const { method, path } of writes) {
      const res = await onDoor(lead.sock, path, { method, body: method === "POST" ? JSON.stringify({ id: "door-local-1", keys: ["Enter"] }) : undefined, headers: { "content-type": "application/json" } });
      expect({ path, status: res.status, code: await codeOf(res) }).toEqual({ path, status: 409, code: "door.local_only" });
    }
    expect(lead.pressed).toEqual([]);
    expect((await onDoor(lead.sock, "/api/pane/w1%3Ap1?host=member-1")).status).not.toBe(409);
  });

  test("path forms: each is on the list only as the real route takes it", async () => {
    const forms: [string, number][] = [
      ["/api/health", 200],
      ["/api/health/", 404],
      ["/api//health", 404],
      ["/api/./health", 200],
      ["/api/x/../health", 200],
      ["/api/%2e/health", 200],
      ["/api/%2E%2E/api/health", 200],
      ["/API/HEALTH", 404],
      ["/api/Health", 404],
      ["//api/health", 400],
      ["/api/pane/w1%2Fp1/claude-commands/../../../config", 200],
    ];
    for (const [path, want] of forms) {
      const { text } = await raw(solo.sock, `GET ${path} HTTP/1.1\r\nHost: door\r\nConnection: close\r\n\r\n`);
      expect({ path, status: statuses(text)[0] }).toEqual({ path, status: want });
    }
    // `%2F` inside a pane id stays one segment on the list and in the route, which decodes it to the id
    // `w1/p1`: the screen route of that id answers (this rig's stub cannot read a screen), never another route.
    const { text } = await raw(solo.sock, "GET /api/pane/w1%2Fp1 HTTP/1.1\r\nHost: door\r\nConnection: close\r\n\r\n");
    expect(statuses(text)[0]).not.toBe(200);
    expect(text).not.toContain('"code":"door.');
  });

  test("/api/config as the door answers it: a new key fails this test until someone looks at it", async () => {
    const res = await onDoor(solo.sock, "/api/config");
    expect(res.status).toBe(200);
    expect(Object.keys(parseJsonObject(await res.text()) ?? {}).toSorted()).toEqual(CONFIG_KEYS);
  });

  test("a machine that serves the tricks read names it on the web port, and never through the door", async () => {
    const read = { rev: 1000, tricks: [], parts: [], order: [] };
    const tricks = plainPart<TricksSurface>({
      rev: () => 1000,
      noteWatched: () => undefined,
      reply: () => Promise.resolve({ rev: 1000, tricks: [], parts: [], present: [] }),
      gateLine: () => null,
      switchedOn: () => true,
      sessionPanes: () => undefined,
      servesClientRead: () => true,
      clientRead: () => Promise.resolve(read),
    });
    const served = await rig(false, tricks);
    try {
      const front = await fetch(`${served.base}/api/config`, { headers: { authorization: `Bearer ${served.phone}` } });
      expect(parseJsonObject(await front.text())?.tricks).toBe(1);
      const res = await onDoor(served.sock, "/api/config");
      expect(res.status).toBe(200);
      const body = parseJsonObject(await res.text()) ?? {};
      expect("tricks" in body).toBe(false);
      expect(Object.keys(body).toSorted()).toEqual(CONFIG_KEYS);
      // Off the door's list: 404, as every route the door does not carry.
      expect((await onDoor(served.sock, "/api/tricks/parts?tier=text&schema=1")).status).toBe(404);
    } finally {
      await served.stop();
    }
  });
});

/**
 * The keys `/api/config` answers through the door, looked at on 2026-11-24: settings a paired phone reads,
 * no token, no secret key and no trust record. `vapidPublicKey` is the public half of the push key pair,
 * which every subscribing browser gets anyway. `launchPlace` (M110, 2026-12-01) is the number of the `place`
 * grammar the launch route reads: a version, no secret. `suggestions` (ADR 0200, 2026-12-02) is the number of the
 * suggested-prompts list a pane may carry: a version, no secret, and the way a terminal client learns that this
 * bridge has the feature. `mention` (ADR 0203, 2026-12-02) is the number of the file-mention contract, the same kind.
 * `paneSeen` (ADR 0201, 2026-12-02) is the number of the seen route: a version, no secret.
 * `paneRelation` (ADR 0204, 2026-12-02) is the number of the relation contract: a version, no secret.
 */
const CONFIG_KEYS: string[] = ["apiVersion", "build", "launchPlace", "mention", "mux", "paneRelation", "paneSeen", "push", "redact", "suggestions", "upload", "vapidPublicKey", "whistle"];

linuxDescribe("the connection's life", () => {
  test("a refusal sent before the body is read closes the connection; bytes after it are never a request", async () => {
    let ran = 0;
    const { door: d, sock } = door({
      place: () => Promise.resolve({ kind: "agent", session: "default", paneId: "w1:p1", by: "markers" }),
      body: () => {
        ran++;
        return new Response("ran");
      },
    });
    expect(await d.start()).toBe(true);
    const second = "GET /api/snapshot HTTP/1.1\r\nHost: door\r\n\r\n";
    const { text, closed } = await raw(sock, `POST /api/send HTTP/1.1\r\nHost: door\r\nContent-Length: ${String(second.length)}\r\n\r\n${second}`);
    expect(statuses(text)).toEqual([403]);
    expect(text.toLowerCase()).toContain("connection: close");
    expect(closed).toBe(true);
    expect(ran).toBe(0);
  });

  test("a body declared over the cap answers 413 at once and closes", async () => {
    const { door: d, sock } = door();
    expect(await d.start()).toBe(true);
    const { text, closed } = await raw(sock, `POST /api/send HTTP/1.1\r\nHost: door\r\nContent-Length: ${String(2 * 1024 * 1024)}\r\n\r\nxx`);
    expect(statuses(text)).toEqual([413]);
    expect(closed).toBe(true);
  });

  test("a header the parser refuses answers 400, not 500", async () => {
    const { door: d, sock } = door();
    expect(await d.start()).toBe(true);
    const { text } = await raw(sock, "GET /api/snapshot HTTP/1.1\r\nHost: door\r\nBad Name: x\r\n\r\n");
    expect(statuses(text)).toEqual([400]);
  });

  test("an answer of several megabytes reaches a slow reader whole", async () => {
    const big = "x".repeat(6 * 1024 * 1024);
    const { door: d, sock } = door({ body: () => new Response(big) });
    expect(await d.start()).toBe(true);
    const got = await new Promise<number>((done, fail) => {
      const conn = createConnection({ path: sock });
      let bytes = 0;
      conn.on("error", fail);
      conn.on("data", (chunk) => {
        bytes += chunk.length;
        // Read slowly: stop after each chunk and go on later, so the door's writes come back partial.
        conn.pause();
        setTimeout(() => conn.resume(), 2);
      });
      conn.on("close", () => done(bytes));
      conn.write("GET /api/snapshot HTTP/1.1\r\nHost: door\r\nConnection: close\r\n\r\n");
    });
    expect(got).toBeGreaterThan(big.length);
  }, 30_000);

  test("a client that closes mid-answer leaves no connection behind, and the door goes on", async () => {
    const big = "y".repeat(6 * 1024 * 1024);
    const { door: d, sock } = door({ body: () => new Response(big) });
    expect(await d.start()).toBe(true);
    await new Promise<void>((done) => {
      const conn = createConnection({ path: sock });
      conn.on("error", () => undefined);
      conn.once("data", () => {
        conn.destroy();
        done();
      });
      conn.write("GET /api/snapshot HTTP/1.1\r\nHost: door\r\n\r\n");
    });
    for (let i = 0; i < 50 && d.connections() > 0; i++) await Bun.sleep(20);
    expect(d.connections()).toBe(0);
    expect((await onDoor(sock, "/api/health")).status).toBe(200);
  }, 30_000);

  test("at most 8 connections per caller pid; the refused lines are rate-limited", async () => {
    let now = 0;
    const { door: d, sock, log } = door({ now: () => now });
    expect(await d.start()).toBe(true);
    const open: ReturnType<typeof createConnection>[] = [];
    const connectOne = () =>
      new Promise<boolean>((done) => {
        const conn = createConnection({ path: sock });
        open.push(conn);
        conn.on("error", () => undefined);
        conn.on("close", () => done(false));
        setTimeout(() => done(true), 150);
      });
    try {
      for (let i = 0; i < DOOR_CONNECTIONS_PER_PID; i++) expect(await connectOne()).toBe(true);
      expect(d.connections()).toBe(DOOR_CONNECTIONS_PER_PID);
      expect(await connectOne()).toBe(false);
      expect(await connectOne()).toBe(false);
      expect(log.filter((line) => line.includes("holds 8 connections"))).toHaveLength(1);
      now = 60_000;
      expect(await connectOne()).toBe(false);
      const lines = log.filter((line) => line.includes("holds 8 connections"));
      expect(lines).toHaveLength(2);
      expect(lines[1]).toContain("and 1 more like it");
    } finally {
      for (const conn of open) conn.destroy();
    }
  });
});
