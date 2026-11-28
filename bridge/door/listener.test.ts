import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, lstatSync, mkdirSync, mkdtempSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

import type { AuditEntry } from "../audit.ts";
import { acceptedFd, DoorSocket, doorSocketPath, type DoorSocketDeps } from "./listener.ts";
import { doorCallerNow, doorCallerOf } from "./mark.ts";
import { loadPeerReader, type PeerReaderResult } from "./peer.ts";

// The listener on a scratch state folder with the real peer reader: its modes, its refusals at start,
// fail closed, and the caller it hands the handler. The routes behind it are door-server.test.ts.

/** The door stands on SO_PEERCRED, so its socket tests run on Linux only (the door opens nowhere else). */
const linuxDescribe = describe.skipIf(process.platform !== "linux");

const dirs: string[] = [];
const doors: DoorSocket[] = [];
afterEach(async () => {
  for (const made of doors.splice(0)) await made.stop();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), "collie-door-listener-"));
  dirs.push(dir);
  return dir;
}

function door(stateDir: string, over: Partial<DoorSocketDeps> = {}) {
  const log: string[] = [];
  const audit: AuditEntry[] = [];
  const made = new DoorSocket({
    socketPath: doorSocketPath(stateDir),
    platform: "linux",
    loadReader: () => loadPeerReader(),
    handler: () => (req) => {
      const caller = doorCallerOf(req);
      // The self-check child reads `caller.pid` of the health answer and checks it is its own.
      if (new URL(req.url).pathname === "/api/health") return Promise.resolve(Response.json({ caller: { label: caller?.label ?? null, pid: caller?.pid ?? null } }));
      return Promise.resolve(Response.json({ path: new URL(req.url).pathname, caller: caller?.label ?? null, now: doorCallerNow()?.pid ?? null }));
    },
    place: () => Promise.resolve({ kind: "outside" }),
    startTimeOf: () => Promise.resolve(1),
    audit: (entry) => void audit.push(entry),
    log: (line) => void log.push(line),
    ...over,
  });
  doors.push(made);
  return { door: made, log, audit };
}

const onDoor = (stateDir: string, path: string, init: RequestInit = {}): Promise<Response> =>
  // SAFETY: `unix` is Bun's own fetch option, missing from the DOM type of RequestInit; Bun reads it.
  fetch(`http://door${path}`, { ...init, unix: doorSocketPath(stateDir) } as RequestInit);

linuxDescribe("the door's listener", () => {
  test("stands at <stateDir>/door/sock, 0600 in a 0700 folder, and hands the handler a marked request", async () => {
    const state = scratch();
    const { door: d } = door(state);
    expect(await d.start()).toBe(true);
    expect(lstatSync(doorSocketPath(state)).mode & 0o777).toBe(0o600);
    expect(lstatSync(join(state, "door")).mode & 0o777).toBe(0o700);
    const res = await onDoor(state, "/api/snapshot", { headers: { "collie-caller": "a-client" } });
    expect(await res.json()).toEqual({ path: "/api/snapshot", caller: "a-client", now: process.pid });
  });

  test("a folder of a wider mode is narrowed to 0700", async () => {
    const state = scratch();
    mkdirSync(join(state, "door"), { mode: 0o755 });
    chmodSync(join(state, "door"), 0o755);
    expect(await door(state).door.start()).toBe(true);
    expect(lstatSync(join(state, "door")).mode & 0o777).toBe(0o700);
  });

  test("a dead socket left behind is replaced", async () => {
    const state = scratch();
    mkdirSync(join(state, "door"), { mode: 0o700 });
    // A socket file whose process is gone, as a crash leaves it: bound by a process that then exits.
    const bound = Bun.spawnSync(["python3", "-c", "import socket,sys; socket.socket(socket.AF_UNIX).bind(sys.argv[1])", doorSocketPath(state)]);
    expect(bound.exitCode).toBe(0);
    // Dead: nobody listens, so a client is refused. (Not an inode compare: a file system may hand the number back.)
    await expect(onDoor(state, "/api/health")).rejects.toThrow();
    expect(await door(state).door.start()).toBe(true);
    // Replaced: the same path now answers.
    expect((await onDoor(state, "/api/health")).status).toBe(200);
  });

  test("a socket another process answers on is left alone, and the start refuses with its reason after the wait", async () => {
    const state = scratch();
    expect(await door(state).door.start()).toBe(true);
    const ino = lstatSync(doorSocketPath(state)).ino;
    const { door: second, log } = door(state, { inTheWayMs: 600 });
    const started = Date.now();
    expect(await second.start()).toBe(false);
    expect(Date.now() - started).toBeGreaterThanOrEqual(500);
    expect(log.join("\n")).toContain("a live socket in the way");
    expect(second.closedReason()).toContain("a live socket in the way");
    expect(lstatSync(doorSocketPath(state)).ino).toBe(ino);
  });

  test("a live socket in the way that goes within the wait (a restart's overlap) lets the door open", async () => {
    const state = scratch();
    const { door: first } = door(state);
    expect(await first.start()).toBe(true);
    const { door: second } = door(state, { inTheWayMs: 5000 });
    const opening = second.start();
    await Bun.sleep(400);
    await first.stop();
    expect(await opening).toBe(true);
  });

  test("the door binds sock.<pid> and renames it; a leftover sock.<pid> of a dead bridge is removed at start", async () => {
    const state = scratch();
    mkdirSync(join(state, "door"), { mode: 0o700 });
    const leftover = `${doorSocketPath(state)}.999999`;
    const bound = Bun.spawnSync(["python3", "-c", "import socket,sys; socket.socket(socket.AF_UNIX).bind(sys.argv[1])", leftover]);
    expect(bound.exitCode).toBe(0);
    const { door: d } = door(state, { pidAlive: (pid) => pid !== 999_999 });
    expect(await d.start()).toBe(true);
    expect(() => lstatSync(leftover)).toThrow();
    expect(() => lstatSync(`${doorSocketPath(state)}.${String(process.pid)}`)).toThrow();
    expect(lstatSync(doorSocketPath(state)).isSocket()).toBe(true);
  });

  test("a socket path longer than the system allows keeps the door closed with a clear reason", async () => {
    const state = join(scratch(), "x".repeat(90));
    const { door: d, log } = door(state);
    expect(await d.start()).toBe(false);
    expect(d.closedReason()).toContain("a path too long");
    expect(log.join("\n")).toContain("at most 107");
  });

  test("a file that is not a socket refuses the start and stays", async () => {
    const state = scratch();
    mkdirSync(join(state, "door"), { mode: 0o700 });
    writeFileSync(doorSocketPath(state), "x");
    const { door: d, log } = door(state);
    expect(await d.start()).toBe(false);
    expect(log.join("\n")).toContain("is not a socket");
    expect(lstatSync(doorSocketPath(state)).isFile()).toBe(true);
  });

  test("a door folder that is a symbolic link refuses the start", async () => {
    const state = scratch();
    const elsewhere = scratch();
    symlinkSync(elsewhere, join(state, "door"));
    const { door: d, log } = door(state);
    expect(await d.start()).toBe(false);
    expect(log.join("\n")).toContain("symbolic link");
  });

  test("a door folder of another uid refuses the start", async () => {
    const state = scratch();
    const { door: d, log } = door(state, { uid: (process.getuid?.() ?? 0) + 1 });
    expect(await d.start()).toBe(false);
    expect(log.join("\n")).toContain("not owned by this user");
  });

  test("stop unlinks its own socket only", async () => {
    const state = scratch();
    const { door: d } = door(state);
    expect(await d.start()).toBe(true);
    await d.stop();
    expect(() => lstatSync(doorSocketPath(state))).toThrow();
  });

  test("Bun's listener removes the path it bound, by name, on stop (Bun 1.4.4)", () => {
    // Pinned so a change in Bun is seen: this is why the door binds `sock.<pid>` and renames it.
    const path = join(scratch(), "pinned.sock");
    const first = Bun.listen({ unix: path, socket: { data: () => undefined } });
    rmSync(path);
    const other = Bun.listen({ unix: path, socket: { data: () => undefined } });
    try {
      first.stop(true);
      expect(() => lstatSync(path)).toThrow();
    } finally {
      other.stop(true);
    }
  });

  test("a socket another process put at the door's path while it ran survives the door's stop", async () => {
    const state = scratch();
    const { door: d } = door(state);
    expect(await d.start()).toBe(true);
    rmSync(doorSocketPath(state));
    const other = Bun.listen({ unix: doorSocketPath(state), socket: { data: () => undefined } });
    try {
      await d.stop();
      expect(lstatSync(doorSocketPath(state)).isSocket()).toBe(true);
    } finally {
      other.stop(true);
    }
  });
});

linuxDescribe("fail closed: no peer reading, no door", () => {
  test("a reader that cannot load leaves no socket and one log line", async () => {
    const state = scratch();
    const failed: PeerReaderResult = { ok: false, reason: "the peer reader could not load: stub" };
    const { door: d, log } = door(state, { loadReader: () => Promise.resolve(failed) });
    expect(await d.start()).toBe(false);
    expect(log).toEqual(["[door] no local door: the peer reader could not load: stub"]);
    expect(() => lstatSync(doorSocketPath(state))).toThrow();
  });

  test("a reader that reads nothing fails the self-check and leaves no socket", async () => {
    const state = scratch();
    const { door: d, log } = door(state, { loadReader: () => Promise.resolve({ ok: true, reader: { read: () => null } }) });
    expect(await d.start()).toBe(false);
    expect(log.join("\n")).toContain("did not name the probe child");
    expect(() => lstatSync(doorSocketPath(state))).toThrow();
  });

  test("an accepted socket with no numeric fd (the Bun 1.4.4 assumption broken) leaves no door", async () => {
    const state = scratch();
    const { door: d, log } = door(state, { fdOf: () => null });
    expect(await d.start()).toBe(false);
    expect(log.join("\n")).toContain("did not name the probe child");
    expect(() => lstatSync(doorSocketPath(state))).toThrow();
  });

  test("an fdOf that returns another socket's fd reads the wrong peer, and the door stays closed", async () => {
    // A second, unrelated listener and a connection to it from this process: its accepted socket's fd
    // reads THIS process, never the probe child. A self-connection check would have passed on it.
    const state = scratch();
    const otherPath = join(scratch(), "other.sock");
    const accepted = Promise.withResolvers<number>();
    const other = Bun.listen({ unix: otherPath, socket: { open: (sock) => accepted.resolve(acceptedFd(sock) ?? -1), data: () => undefined } });
    const client = await Bun.connect({ unix: otherPath, socket: { data: () => undefined } });
    try {
      const wrongFd = await accepted.promise;
      const { door: d, log } = door(state, { fdOf: () => wrongFd });
      expect(await d.start()).toBe(false);
      expect(log.join("\n")).toContain("did not name the probe child");
      expect(() => lstatSync(doorSocketPath(state))).toThrow();
    } finally {
      client.end();
      other.stop(true);
    }
  });

  test("the self-check runs in a child: its log line names the child's pid, not this one", async () => {
    const state = scratch();
    const { door: d, log } = door(state);
    expect(await d.start()).toBe(true);
    const line = log.find((l) => l.startsWith("[door] self-check:")) ?? "";
    expect(line).toContain("read as the child yes, health 200");
    expect(line).not.toContain(`child pid ${String(process.pid)},`);
  });

  test("the real reader loads on Linux and reads this process back through a socket pair", async () => {
    if (process.platform !== "linux") return;
    const loaded = await loadPeerReader();
    expect(loaded.ok).toBe(true);
  });
});

linuxDescribe("the peer and the guard on each request", () => {
  test("a peer of another uid is closed with a log line and no answer", async () => {
    const state = scratch();
    const real = await loadPeerReader();
    if (!real.ok) throw new Error(real.reason);
    let started = false;
    const { door: d, log } = door(state, {
      // The self-check reads the truth; every later connection reads as another uid.
      loadReader: () => Promise.resolve({ ok: true, reader: { read: (fd) => { const cred = real.reader.read(fd); return started && cred !== null ? { ...cred, uid: cred.uid + 1 } : cred; } } }),
    });
    expect(await d.start()).toBe(true);
    started = true;
    await expect(onDoor(state, "/api/health")).rejects.toThrow();
    expect(log.join("\n")).toContain("refused a connection: uid");
  });

  test("a caller placed in an agent's pane is refused with an audit line, and the handler never runs", async () => {
    const state = scratch();
    let ran = false;
    const { door: d, audit } = door(state, {
      place: () => Promise.resolve({ kind: "agent", session: "default", paneId: "w1:p1", by: "markers" }),
      handler: () => (req) => {
        // The self-check child's health request is served before the door stands; nothing else may run.
        if (new URL(req.url).pathname === "/api/health") return Promise.resolve(Response.json({ caller: { pid: doorCallerOf(req)?.pid ?? null } }));
        ran = true;
        return Promise.resolve(new Response("x"));
      },
    });
    expect(await d.start()).toBe(true);
    const res = await onDoor(state, "/api/snapshot", { headers: { "collie-caller": "probe" } });
    expect(res.status).toBe(403);
    expect(ran).toBe(false);
    expect(audit).toEqual([{ action: "door-refused", paneId: "w1:p1", session: "default", via: "door", caller: { label: "probe", pid: process.pid, uid: process.getuid!(), exe: basename(readlinkSync("/proc/self/exe")) }, detail: { reason: "agent-pane", by: "markers" } }]);
    // The body names the pane it matched and what to do.
    expect(await res.json()).toMatchObject({ code: "door.agent_pane", paneId: "w1:p1", session: "default", error: expect.stringContaining("run the client in a terminal or a shell pane") });
  });

  test("a caller whose start time cannot be read is refused as gone", async () => {
    const state = scratch();
    // The self-check child is another pid; only this test process reads as gone.
    const { door: d } = door(state, { startTimeOf: (pid) => Promise.resolve(pid === process.pid ? null : 1) });
    expect(await d.start()).toBe(true);
    const res = await onDoor(state, "/api/health");
    expect(res.status).toBe(403);
  });

  test("a body over the cap answers 413", async () => {
    const state = scratch();
    const { door: d } = door(state);
    expect(await d.start()).toBe(true);
    const res = await onDoor(state, "/api/send", { method: "POST", body: "x".repeat(1024 * 1024 + 1) });
    expect(res.status).toBe(413);
  });

  test("an idle connection is closed", async () => {
    const state = scratch();
    const { door: d } = door(state, { idleMs: 50 });
    expect(await d.start()).toBe(true);
    const sock = await Bun.connect({ unix: doorSocketPath(state), socket: { data: () => undefined } });
    await Bun.sleep(20);
    expect(d.connections()).toBe(1);
    await Bun.sleep(150);
    expect(d.connections()).toBe(0);
    sock.end();
  });
});

// Off Linux the door never opens; this part runs on every host, as the platform is injected.
describe("no door off Linux", () => {
  for (const platform of ["darwin", "win32"] as const) {
    test(`no door on ${platform} in this build`, async () => {
      const state = scratch();
      const { door: d, log } = door(state, { platform });
      expect(await d.start()).toBe(false);
      expect(log.join("\n")).toContain("Linux only");
      expect(() => lstatSync(join(state, "door"))).toThrow();
    });
  }

});
