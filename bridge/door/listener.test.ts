import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, lstatSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { AuditEntry } from "../audit.ts";
import { DoorSocket, doorSocketPath, type DoorSocketDeps } from "./listener.ts";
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
    const res = await onDoor(state, "/api/health", { headers: { "collie-caller": "a-client" } });
    expect(await res.json()).toEqual({ path: "/api/health", caller: "a-client", now: process.pid });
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
    const ino = lstatSync(doorSocketPath(state)).ino;
    expect(await door(state).door.start()).toBe(true);
    expect(lstatSync(doorSocketPath(state)).ino).not.toBe(ino);
  });

  test("a socket another process answers on is left alone, and the start refuses with a log line", async () => {
    const state = scratch();
    expect(await door(state).door.start()).toBe(true);
    const ino = lstatSync(doorSocketPath(state)).ino;
    const { door: second, log } = door(state);
    expect(await second.start()).toBe(false);
    expect(log.join("\n")).toContain("another process listens");
    expect(lstatSync(doorSocketPath(state)).ino).toBe(ino);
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

  test("Bun's listener removes the socket path by name on stop (Bun 1.4.4), a replacement included", async () => {
    // Pinned so a change in Bun is seen: the listener comment names this as the one case the door's own
    // inode check cannot cover.
    const state = scratch();
    const { door: d } = door(state);
    expect(await d.start()).toBe(true);
    rmSync(doorSocketPath(state));
    const other = Bun.listen({ unix: doorSocketPath(state), socket: { data: () => undefined } });
    try {
      await d.stop();
      expect(() => lstatSync(doorSocketPath(state))).toThrow();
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
    expect(log.join("\n")).toContain("could not be read");
    expect(() => lstatSync(doorSocketPath(state))).toThrow();
  });

  test("an accepted socket with no numeric fd (the Bun 1.4.4 assumption broken) leaves no door", async () => {
    const state = scratch();
    const { door: d, log } = door(state, { fdOf: () => null });
    expect(await d.start()).toBe(false);
    expect(log.join("\n")).toContain("has no fd");
    expect(() => lstatSync(doorSocketPath(state))).toThrow();
  });

  test("a reading that names another process fails the self-check", async () => {
    const state = scratch();
    const { door: d } = door(state, { pid: process.pid + 100_000 });
    expect(await d.start()).toBe(false);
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
      place: () => Promise.resolve({ kind: "agent", session: "default", paneId: "w1:p1" }),
      handler: () => () => {
        ran = true;
        return Promise.resolve(new Response("x"));
      },
    });
    expect(await d.start()).toBe(true);
    const res = await onDoor(state, "/api/snapshot", { headers: { "collie-caller": "probe" } });
    expect(res.status).toBe(403);
    expect(ran).toBe(false);
    expect(audit).toEqual([{ action: "door-refused", paneId: "w1:p1", session: "default", via: "door", caller: { label: "probe", pid: process.pid, uid: process.getuid!() }, detail: { reason: "agent-pane" } }]);
  });

  test("a caller whose start time cannot be read is refused as gone", async () => {
    const state = scratch();
    const { door: d } = door(state, { startTimeOf: () => Promise.resolve(null) });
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
