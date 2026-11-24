// THE LOCAL DOOR'S LISTENER (ADR 0181). `<stateDir>/door/sock`, mode 0600 in a folder of mode 0700.
//
// A program of the bridge's own Unix user connects and calls the allow-listed HTTP routes of a paired
// device (bridge/door/routes.ts) with no token and no pairing. The socket's mode is the first check: no
// other user can connect. The second is the kernel's: every accepted connection's peer is read with
// SO_PEERCRED (peer.ts), and a peer whose uid is not the bridge's own, or whose pid the bridge cannot
// see (0), is closed with a log line and no answer. Then every request asks the pane guard (place.ts):
// a caller in a pane where an agent works is refused, reads included, with an audit line.
//
// WHY `Bun.listen` AND `node:http`. Only a socket accepted by `Bun.listen` carries an fd, and the fd is
// the way to the peer. So connections are accepted with `Bun.listen`, wrapped in a Duplex (`DoorConn`,
// the shape of the durable SDK's `Conn`), and parsed by `node:http` through `emit("connection")`. Each
// request becomes a web `Request` that this file, and only this file, marks as from the door (mark.ts),
// and the bridge's door handler (`doorFetch` in bridge/server.ts) answers it.
//
// FAIL CLOSED. No peer reader (another platform, no libc, a runtime change) means no door, with one log
// line per reason. At start a CHILD process (probe.ts, this build's CLI in a hidden mode) connects and
// sends one real health request: the door opens only when the reading of that connection names the
// child's pid and this uid and the request came back 200 through the real path. A self-connection could
// not fail on a wrong fd; a child can (round 2 of the review, 2026-11-24).
//
// THE SOCKET'S LIFE. The listener binds `sock.<pid>` in the door folder and renames it to `sock`, so Bun's
// `stop()`, which unlinks the path it bound by name (Bun 1.4.4; listener.test.ts pins it), unlinks a
// name that no longer exists; at stop, `sock` is unlinked only when its inode is still the one this
// listener made. A `sock.<pid>` a dead bridge left is removed at start. A same-user process that holds a
// live `sock` makes the start wait up to {@link DOOR_IN_THE_WAY_MS} (a restart's overlap) and then refuse
// with its reason; a client cannot tell that process from the bridge, which is why the door's health read
// carries the bridge's own pid. A file that is not a socket, a folder that is a symlink or another
// user's, refuse too. A socket path longer than the system allows keeps the door closed, with the reason.

import { chmodSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, renameSync, unlinkSync, type Stats } from "node:fs";
import { once } from "node:events";
import { createServer, type IncomingMessage, type Server as HttpServer, type ServerResponse } from "node:http";
import { createConnection } from "node:net";
import { basename, dirname, join } from "node:path";
import { Duplex } from "node:stream";

import type { AuditEntry } from "../audit.ts";
import { doorCallerRecord, markDoor, runAsDoor, type DoorCaller } from "./mark.ts";
import type { PeerCred, PeerReader, PeerReaderResult } from "./peer.ts";
import type { DoorAsk, DoorPlacement } from "./place.ts";
import { spawnDoorProbe, type DoorProbeChild } from "./probe.ts";
import { doorRefusal, type DoorRefusal, type DoorRefusalDetail } from "./refusals.ts";
import { DOOR_CALLER_HEADER, DOOR_HOST, DOOR_MARKERS_HEADER, doorCallerMarkers, doorKeepsHeader, doorLabel, doorRouteOf } from "./routes.ts";

/** The local door's socket of one state dir. */
export function doorSocketPath(stateDir: string): string {
  return join(stateDir, "door", "sock");
}

/** At most this many connections are open; one more is closed at once. */
export const DOOR_CONNECTIONS_MAX = 32;
/** At most this many of them belong to one caller pid. */
export const DOOR_CONNECTIONS_PER_PID = 8;
/** How long a start waits for a live socket in the way to go (a restart's overlap). */
export const DOOR_IN_THE_WAY_MS = 10_000;
/** The longest socket path Linux takes: `sun_path` holds 108 bytes, the last one a NUL. */
export const DOOR_PATH_MAX = 107;
/** One "refused" log line per kind in this window; the ones in between are counted. */
export const DOOR_REFUSED_LOG_MS = 10_000;
/** A request body is at most this large; no route on the door takes an upload. */
export const DOOR_BODY_MAX = 1024 * 1024;
/** A connection with no request for this long is closed. */
export const DOOR_IDLE_MS = 5 * 60 * 1000;

/** The bridge's answer to one door request. */
export type DoorHandler = (req: Request) => Promise<Response>;

type BunSocket = import("bun").Socket<DoorConn>;

export interface DoorSocketDeps {
  readonly socketPath: string;
  readonly platform: NodeJS.Platform;
  /** The peer reader, or why there is none (peer.ts `loadPeerReader`). */
  readonly loadReader: () => Promise<PeerReaderResult>;
  /** The bridge's door handler; null until the front door is built, and the door answers 503 then. */
  readonly handler: () => DoorHandler | null;
  /** The pane guard (place.ts `placeDoorCaller`, bound to this bridge's panes). */
  readonly place: (pid: number, startTime: number, ask: DoorAsk) => Promise<DoorPlacement>;
  /** The start time of the process holding `pid` now, or null. */
  readonly startTimeOf: (pid: number) => Promise<number | null>;
  /** Where a refusal's audit line goes. */
  readonly audit: (entry: AuditEntry) => void;
  readonly log?: (line: string) => void;
  /** The uid a peer must have and the folder must be owned by. Default `process.getuid()`. */
  readonly uid?: number;
  /** This process's pid, which the self-check must read back. Default `process.pid`. */
  readonly pid?: number;
  /** How long a connection may sit with no bytes in. Default {@link DOOR_IDLE_MS}. */
  readonly idleMs?: number;
  /** The accepted socket's fd. Default: the `fd` Bun puts on it; a test passes one that finds none. */
  readonly fdOf?: (sock: BunSocket) => number | null;
  /** Spawn the self-check child (probe.ts). Default {@link spawnDoorProbe}. */
  readonly probe?: (socketPath: string) => DoorProbeChild;
  /** The base name of a process's binary, or null. Default: `/proc/<pid>/exe`. */
  readonly exeOf?: (pid: number) => string | null;
  /** The base name of a process's `argv[0]`, or null; read only when `exeOf` answers null. Default: `/proc/<pid>/cmdline`. */
  readonly argv0Of?: (pid: number) => string | null;
  /** Whether a pid runs now, for the leftover sweep. Default: signal 0. */
  readonly pidAlive?: (pid: number) => boolean;
  /** How long a start waits for a live socket in the way. Default {@link DOOR_IN_THE_WAY_MS}. */
  readonly inTheWayMs?: number;
  /** The wall clock for the log's rate limit. */
  readonly now?: () => number;
}

/** The peer of one connection, read once at accept. */
interface Peer {
  readonly cred: PeerCred;
  readonly startTime: Promise<number | null>;
  readonly exe: string | null;
  /** The base name of its `argv[0]`, when `exe` could not be read: the caller's own word. */
  readonly argv0: string | null;
  /** The self-check child's connection: served before the door stands, with no pane guard. */
  readonly probe: boolean;
}

/**
 * A `Bun.listen` socket as a Duplex, so `node:http` can serve it. The same shape as the durable SDK's
 * `Conn` (packages/durable-sdk/src/conn.ts); the bridge keeps its own copy, as it imports nothing from
 * the packages.
 */
class DoorConn extends Duplex {
  peer: Peer | null = null;
  private out?: Buffer;
  private at = 0;
  private done?: (e?: Error | null) => void;
  private idle: ReturnType<typeof setTimeout> | undefined;

  constructor(
    private readonly sock: BunSocket,
    private readonly idleMs: number,
  ) {
    super({ allowHalfOpen: true });
    this.awake();
    this.once("close", () => clearTimeout(this.idle));
  }

  /** Bytes came in: the idle limit starts again. A connection that sends nothing for that long is closed. */
  private awake(): void {
    clearTimeout(this.idle);
    this.idle = setTimeout(() => this.destroy(), this.idleMs);
    this.idle.unref?.();
  }

  feed(chunk: Uint8Array): void {
    this.awake();
    if (!this.push(Buffer.from(chunk))) this.sock.pause();
  }
  override _read(): void {
    this.sock.resume();
  }
  finish(): void {
    this.push(null);
  }
  override _write(chunk: Buffer, _enc: BufferEncoding, cb: (e?: Error | null) => void): void {
    this.out = chunk;
    this.at = 0;
    this.done = cb;
    this.drain();
  }
  drain(): void {
    while (this.out) {
      this.at += this.sock.write(this.out.subarray(this.at));
      if (this.at < this.out.length) return;
      const cb = this.done;
      this.out = undefined;
      this.done = undefined;
      cb?.();
    }
  }
  override _final(cb: (e?: Error | null) => void): void {
    this.sock.end();
    cb();
  }
  override _destroy(err: Error | null, cb: (e?: Error | null) => void): void {
    this.sock.end();
    cb(err);
  }
  // What `node:http` calls on a socket. A Unix connection has no use for any of them.
  setTimeout(): this {
    return this;
  }
  setNoDelay(): this {
    return this;
  }
  setKeepAlive(): this {
    return this;
  }
  ref(): this {
    return this;
  }
  unref(): this {
    return this;
  }
}

/** What Bun puts on an accepted socket without declaring it in its types (proven present on Bun 1.4.4). */
interface WithFd {
  readonly fd?: number;
}

/** The accepted socket's fd, or null when Bun gave none. Exported for a test that needs another socket's fd. */
export function acceptedFd<T>(sock: import("bun").Socket<T>): number | null {
  // SAFETY: widens the socket by one optional, undeclared property; its value is checked below before use.
  const { fd } = sock as import("bun").Socket<T> & WithFd;
  return fd !== undefined && Number.isInteger(fd) && fd >= 0 ? fd : null;
}

interface Live {
  readonly listener: import("bun").UnixSocketListener<DoorConn>;
  readonly http: HttpServer;
  readonly ino: number;
}

/** The self-check in flight: the child's pid, and whether its connection was read as the child. */
interface Probing {
  pid: number | null;
  seen: boolean;
}

/** The base name of `argv[0]` in `/proc/<pid>/cmdline`, or null. A process sets it itself. */
function procArgv0Of(pid: number): string | null {
  try {
    const first = readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\u0000")[0] ?? "";
    const name = basename(first).slice(0, 255);
    return name.length === 0 ? null : name;
  } catch {
    return null;
  }
}

/** The base name of `/proc/<pid>/exe`, or null. */
function procExeOf(pid: number): string | null {
  try {
    return basename(readlinkSync(`/proc/${pid}/exe`)).replace(/ \(deleted\)$/u, "");
  } catch {
    return null;
  }
}

function signalAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err instanceof Error && "code" in err && err.code === "EPERM";
  }
}

export class DoorSocket {
  private live: Live | null = null;
  private probing: Probing | null = null;
  private readonly conns = new Set<DoorConn>();
  private readonly perPid = new Map<number, number>();
  private chain: Promise<unknown> = Promise.resolve();
  private readonly log: (line: string) => void;
  private reason: string | null = null;
  private readonly logged = new Set<string>();
  private readonly refusedAt = new Map<string, { at: number; quiet: number }>();

  constructor(private readonly deps: DoorSocketDeps) {
    this.log = deps.log ?? ((line) => console.log(line));
  }

  /** Listen, after every start and stop before. True when the door stands. */
  start(): Promise<boolean> {
    return this.serial(() => this.open());
  }

  /** Close, after every start and stop before. */
  stop(): Promise<void> {
    return this.serial(() => this.close());
  }

  running(): boolean {
    return this.live !== null;
  }

  /** Why the last start left the door closed, or null when it stands or never tried. */
  closedReason(): string | null {
    return this.reason;
  }

  /** How many connections are open: for a test. */
  connections(): number {
    return this.conns.size;
  }

  private serial<T>(step: () => Promise<T>): Promise<T> {
    const next = this.chain.then(step, step);
    this.chain = next.catch(() => undefined);
    return next;
  }

  private get uid(): number | undefined {
    return this.deps.uid ?? process.getuid?.();
  }

  private get pid(): number {
    return this.deps.pid ?? process.pid;
  }

  /** The door stays closed for `reason`: kept for `closedReason`, logged once per distinct reason. */
  private closed(reason: string): false {
    this.reason = reason;
    if (!this.logged.has(reason)) {
      this.logged.add(reason);
      this.log(`[door] no local door: ${reason}`);
    }
    return false;
  }

  /** A refused connection's log line, at most one per kind per {@link DOOR_REFUSED_LOG_MS}. */
  private refusedLine(kind: string, line: string): void {
    const now = (this.deps.now ?? Date.now)();
    const last = this.refusedAt.get(kind);
    if (last !== undefined && now - last.at < DOOR_REFUSED_LOG_MS) {
      last.quiet += 1;
      return;
    }
    const quiet = last?.quiet ?? 0;
    this.refusedAt.set(kind, { at: now, quiet: 0 });
    this.log(`[door] refused a connection: ${line}${quiet > 0 ? ` (and ${String(quiet)} more like it, not logged)` : ""}`);
  }

  private async open(): Promise<boolean> {
    if (this.live !== null) return true;
    const path = this.deps.socketPath;
    if (this.deps.platform !== "linux") return this.closed(`not Linux: it needs Unix peer credentials, and this build reads them on Linux only (${this.deps.platform})`);
    const loaded = await this.deps.loadReader();
    if (!loaded.ok) return this.closed(loaded.reason);
    const temp = `${path}.${String(this.pid)}`;
    const length = Buffer.byteLength(temp);
    if (length > DOOR_PATH_MAX) return this.closed(`a path too long: ${temp} is ${String(length)} bytes, and a socket path holds at most ${String(DOOR_PATH_MAX)}; use a shorter state folder (COLLIE_STATE_DIR)`);
    let listener: import("bun").UnixSocketListener<DoorConn> | null = null;
    let ino = -1;
    try {
      const refused = this.ownFolder(dirname(path));
      if (refused !== null) return this.closed(refused);
      this.sweepLeftovers(dirname(path), basename(path));
      const inTheWay = await this.clearPath(path);
      if (inTheWay !== null) return this.closed(inTheWay);
      if (lstatOrNull(temp) !== null) unlinkSync(temp);
      const http = createServer((req, res) => void this.serve(req, res));
      // A request `node:http` cannot parse (a header name it refuses, a broken line) answers 400 and closes.
      http.on("clientError", (_err, socket) => {
        socket.end("HTTP/1.1 400 Bad Request\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
      });
      const reader = loaded.reader;
      listener = withNarrowUmask(() =>
        Bun.listen<DoorConn>({
          unix: temp,
          socket: {
            open: (sock) => this.accept(sock, reader, http),
            data: (sock, chunk) => sock.data?.feed(chunk),
            drain: (sock) => sock.data?.drain(),
            end: (sock) => sock.data?.finish(),
            close: (sock) => {
              sock.data?.destroy();
            },
            error: (sock, err) => {
              sock.data?.destroy(err);
            },
          },
        }),
      );
      chmodSync(temp, 0o600);
      // Renamed into place: Bun's `stop()` unlinks `temp` by name, which is gone by then.
      renameSync(temp, path);
      ino = lstatSync(path).ino;
      const failed = await this.selfCheck(path);
      if (failed !== null) {
        listener.stop(true);
        for (const conn of this.conns) conn.destroy();
        unlinkIfOwn(path, ino);
        return this.closed(`the self-check failed: ${failed}`);
      }
      this.live = { listener, http, ino };
      this.reason = null;
      this.log(`[door] local door at ${path}`);
      return true;
    } catch (err) {
      listener?.stop(true);
      if (ino >= 0) unlinkIfOwn(path, ino);
      return this.closed(err instanceof Error ? err.message : String(err));
    } finally {
      this.probing = null;
    }
  }

  /**
   * The self-check: a child process connects and sends one real health request. It passes only when the
   * child's connection was read as the child (its pid, this uid) and was served, and the child saw 200
   * with its own pid as the caller. Any other connection in this window is closed unanswered.
   */
  private async selfCheck(path: string): Promise<string | null> {
    const probing: Probing = { pid: null, seen: false };
    this.probing = probing;
    let child: DoorProbeChild;
    try {
      child = (this.deps.probe ?? spawnDoorProbe)(path);
    } catch (err) {
      return `the probe child did not start (${err instanceof Error ? err.message : String(err)})`;
    }
    probing.pid = child.pid;
    const report = await child.report;
    this.log(`[door] self-check: child pid ${String(child.pid)}, read as the child ${probing.seen ? "yes" : "no"}, health ${String(report.status)}, caller pid ${String(report.callerPid)}`);
    if (!probing.seen) return "the peer reading of the probe's connection did not name the probe child (a wrong fd, or no reading)";
    if (report.error !== null) return `the probe could not ask the door (${report.error})`;
    if (report.status !== 200) return `the probe's health request answered ${String(report.status)}`;
    if (report.callerPid !== report.pid) return "the door named another caller than the probe child";
    return null;
  }

  /** Remove a `sock.<pid>` that a bridge which is no longer running left in the door folder. */
  private sweepLeftovers(dir: string, name: string): void {
    const alive = this.deps.pidAlive ?? signalAlive;
    for (const entry of readdirSync(dir)) {
      const match = new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")}\\.(\\d+)$`, "u").exec(entry);
      if (match === null) continue;
      const pid = Number(match[1]);
      if (pid !== this.pid && alive(pid)) continue;
      const held = lstatOrNull(join(dir, entry));
      if (held === null || !held.isSocket()) continue;
      try {
        unlinkSync(join(dir, entry));
      } catch {
        // Gone already.
      }
    }
  }

  /**
   * Make `path` free: nothing there, or a dead socket (unlinked). A live socket in the way is asked again
   * for up to {@link DOOR_IN_THE_WAY_MS}. Null when free, else the reason the door stays closed.
   */
  private async clearPath(path: string): Promise<string | null> {
    const until = Date.now() + (this.deps.inTheWayMs ?? DOOR_IN_THE_WAY_MS);
    for (;;) {
      const held = lstatOrNull(path);
      if (held === null) return null;
      if (!held.isSocket()) return `${path} exists and is not a socket`;
      if (!(await answers(path))) {
        unlinkSync(path);
        return null;
      }
      if (Date.now() >= until) return `a live socket in the way: another process listens on ${path}`;
      await Bun.sleep(250);
    }
  }

  /** One accepted connection: read the peer, check the uid and the caps, hand the connection to `node:http`. */
  private accept(sock: BunSocket, reader: PeerReader, http: HttpServer): void {
    const fd = (this.deps.fdOf ?? acceptedFd)(sock);
    const cred = fd === null ? null : reader.read(fd);
    const probing = this.probing;
    if (this.live === null) {
      // Before the door stands, only the self-check child is served: a connection whose reading names it.
      if (probing === null || probing.pid === null || cred === null || cred.pid !== probing.pid || cred.uid !== this.uid) {
        sock.end();
        return;
      }
      probing.seen = true;
      this.hand(sock, http, cred, true);
      return;
    }
    if (cred === null) {
      this.refusedLine("unread", "its peer could not be read");
      sock.end();
      return;
    }
    if (cred.uid !== this.uid || cred.pid <= 0) {
      this.refusedLine("uid", `uid ${cred.uid}, pid ${cred.pid}`);
      sock.end();
      return;
    }
    if (this.conns.size >= DOOR_CONNECTIONS_MAX) {
      this.refusedLine("full", `${String(DOOR_CONNECTIONS_MAX)} connections are open`);
      sock.end();
      return;
    }
    if ((this.perPid.get(cred.pid) ?? 0) >= DOOR_CONNECTIONS_PER_PID) {
      this.refusedLine("per-pid", `pid ${cred.pid} holds ${String(DOOR_CONNECTIONS_PER_PID)} connections`);
      sock.end();
      return;
    }
    this.hand(sock, http, cred, false);
  }

  private hand(sock: BunSocket, http: HttpServer, cred: PeerCred, probe: boolean): void {
    const conn = new DoorConn(sock, this.deps.idleMs ?? DOOR_IDLE_MS);
    const exe = (this.deps.exeOf ?? procExeOf)(cred.pid);
    const argv0 = exe === null ? (this.deps.argv0Of ?? procArgv0Of)(cred.pid) : null;
    conn.peer = { cred, startTime: this.deps.startTimeOf(cred.pid).catch(() => null), exe, argv0, probe };
    sock.data = conn;
    this.conns.add(conn);
    this.perPid.set(cred.pid, (this.perPid.get(cred.pid) ?? 0) + 1);
    conn.once("close", () => {
      this.conns.delete(conn);
      const left = (this.perPid.get(cred.pid) ?? 1) - 1;
      if (left <= 0) this.perPid.delete(cred.pid);
      else this.perPid.set(cred.pid, left);
    });
    conn.on("error", () => undefined);
    http.emit("connection", conn);
  }

  /** One HTTP request on a door connection. */
  private async serve(req: IncomingMessage, res: ServerResponse): Promise<void> {
    try {
      const { answer, close } = await this.answer(req);
      await writeAnswer(res, answer, close);
    } catch (err) {
      this.log(`[door] a request failed: ${err instanceof Error ? err.message : String(err)}`);
      if (!res.headersSent) {
        res.statusCode = 500;
        res.setHeader("connection", "close");
        res.end("door error");
      } else {
        res.destroy();
      }
    }
  }

  /**
   * The answer to one request, and whether the connection closes after it: every answer sent BEFORE the
   * body was read closes it, so unread body bytes are never parsed as the next request.
   */
  private async answer(req: IncomingMessage): Promise<DoorAnswer> {
    const conn = req.socket instanceof DoorConn ? req.socket : null;
    const peer = conn?.peer ?? null;
    if (peer === null) return early("door.caller_gone");
    const startTime = await peer.startTime;
    if (startTime === null) return early("door.caller_gone");
    const label = doorLabel(headerOf(req, DOOR_CALLER_HEADER));
    const caller: DoorCaller = { label, pid: peer.cred.pid, uid: peer.cred.uid, startTime, exe: peer.exe, argv0: peer.argv0 };
    const rawUrl = req.url ?? "";
    if (!rawUrl.startsWith("/") || rawUrl.startsWith("//")) return early("door.bad_request");
    const method = (req.method ?? "GET").toUpperCase();
    // The path as the routes will read it: the URL parser's, `.` and `..` segments resolved.
    const pathname = new URL(`http://door${rawUrl}`).pathname;
    const write = doorRouteOf(pathname, method)?.write === true;
    const word = doorCallerMarkers(headerOf(req, DOOR_MARKERS_HEADER));
    const ask: DoorAsk = word === undefined ? { write } : { word, write };
    const placement: DoorPlacement = peer.probe ? { kind: "outside" } : await this.deps.place(caller.pid, caller.startTime, ask);
    if (placement.kind === "gone") return early("door.caller_gone");
    if (placement.kind === "agent") {
      this.deps.audit({ action: "door-refused", paneId: placement.paneId, session: placement.session, via: "door", caller: doorCallerRecord(caller), detail: { reason: "agent-pane", by: placement.by } });
      return early("door.agent_pane", { paneId: placement.paneId, session: placement.session });
    }
    if (placement.kind === "unreadable" && write) {
      this.deps.audit({ action: "door-refused", via: "door", caller: doorCallerRecord(caller), detail: { reason: "caller-unreadable", pid: placement.pid } });
      return early("door.caller_unreadable");
    }
    const declared = Number(headerOf(req, "content-length") ?? "0");
    if (Number.isFinite(declared) && declared > DOOR_BODY_MAX) return { answer: new Response("request body too large", { status: 413 }), close: true };
    const read = method === "GET" || method === "HEAD" ? ({ kind: "body", body: null } as const) : await readBody(req);
    if (read.kind === "too-large") return { answer: new Response("request body too large", { status: 413 }), close: true };
    // Only the allow-listed headers (routes.ts `DOOR_ALLOWED_HEADERS`), the one fixed Host, and the length
    // the Request takes from the body the door read.
    const headers = new Headers();
    try {
      for (let i = 0; i + 1 < req.rawHeaders.length; i += 2) {
        const name = req.rawHeaders[i]!;
        if (doorKeepsHeader(name)) headers.append(name, req.rawHeaders[i + 1]!);
      }
    } catch {
      return { answer: doorRefusal("door.bad_request"), close: true };
    }
    headers.set("host", DOOR_HOST);
    const request = new Request(`http://door${rawUrl}`, { method, headers, body: read.body });
    markDoor(request, caller);
    const handler = this.deps.handler();
    if (handler === null) return { answer: new Response("the bridge is starting", { status: 503, headers: { "retry-after": "1" } }), close: false };
    return { answer: await runAsDoor(caller, () => handler(request)), close: false };
  }

  private async close(): Promise<void> {
    const live = this.live;
    this.live = null;
    if (live === null) return;
    live.listener.stop(true);
    for (const conn of this.conns) conn.destroy();
    this.conns.clear();
    this.perPid.clear();
    live.http.close();
    unlinkIfOwn(this.deps.socketPath, live.ino);
    this.reason = null;
    this.log("[door] local door closed");
  }

  /**
   * Make sure the door's folder is this user's own, never followed through a link: created with mode 0700
   * when absent; refused when it is a symlink, not a folder, or owned by another uid. Null when it is fine.
   * The folder is `dirname(doorSocketPath(stateDir))`, under the state folder.
   */
  private ownFolder(dir: string): string | null {
    let held = lstatOrNull(dir);
    if (held === null) {
      mkdirSync(dirname(dir), { recursive: true, mode: 0o700 });
      // Not recursive: a folder (or a link) that appeared since the lstat fails here, never followed.
      mkdirSync(dir, { mode: 0o700 });
      held = lstatOrNull(dir);
    }
    if (held === null) return `${dir} could not be made`;
    if (held.isSymbolicLink()) return `${dir} is a symbolic link`;
    if (!held.isDirectory()) return `${dir} is not a folder`;
    if (this.uid !== undefined && held.uid !== this.uid) return `${dir} is not owned by this user`;
    chmodSync(dir, 0o700);
    return null;
  }
}

/** One header's value, the first when it repeats. */
function headerOf(req: IncomingMessage, name: string): string | null {
  const value = req.headers[name];
  if (Array.isArray(value)) return value[0] ?? null;
  return value ?? null;
}

/** The door's answer to one request, and whether the connection closes after it. */
interface DoorAnswer {
  readonly answer: Response;
  readonly close: boolean;
}

/** A refusal sent before the body was read: it closes the connection. */
function early(code: DoorRefusal, detail?: DoorRefusalDetail): DoorAnswer {
  return { answer: doorRefusal(code, detail), close: true };
}

/** A body the door read, or why it stopped reading. */
type BodyRead = { readonly kind: "body"; readonly body: Uint8Array<ArrayBuffer> | null } | { readonly kind: "too-large" };

/** A request's body, at most {@link DOOR_BODY_MAX} bytes. */
async function readBody(req: IncomingMessage): Promise<BodyRead> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
    size += buf.length;
    if (size > DOOR_BODY_MAX) return { kind: "too-large" };
    chunks.push(buf);
  }
  const body = new Uint8Array(new ArrayBuffer(size));
  let at = 0;
  for (const chunk of chunks) {
    body.set(chunk, at);
    at += chunk.length;
  }
  return { kind: "body", body };
}

/** Write a web Response onto a node response; `close` ends the connection after it. */
async function writeAnswer(res: ServerResponse, answer: Response, close: boolean): Promise<void> {
  const body = Buffer.from(await answer.arrayBuffer());
  res.statusCode = answer.status;
  answer.headers.forEach((value, key) => {
    // The framing is the door's own: the length of the body read here, and its own connection header.
    if (key === "content-length" || key === "connection" || key === "transfer-encoding" || key === "keep-alive") return;
    res.setHeader(key, value);
  });
  res.setHeader("content-length", String(body.length));
  if (close) res.setHeader("connection", "close");
  res.end(body);
}

/** Run `bind` with umask 0177, so the socket is created 0600 and never wider, not even for a moment. */
function withNarrowUmask<T>(bind: () => T): T {
  const before = process.umask(0o177);
  try {
    return bind();
  } finally {
    process.umask(before);
  }
}

function lstatOrNull(path: string): Stats | null {
  try {
    return lstatSync(path);
  } catch {
    return null;
  }
}

/** Unlink `path` only when it is still the socket this listener made (same inode). */
function unlinkIfOwn(path: string, ino: number): void {
  const now = lstatOrNull(path);
  if (now === null || !now.isSocket() || now.ino !== ino) return;
  try {
    unlinkSync(path);
  } catch {
    // A socket file left behind is unlinked by the next start.
  }
}

/** Whether something accepts on `path` within 200 ms: a live process already holds it. */
async function answers(path: string): Promise<boolean> {
  const conn = createConnection({ path });
  conn.on("error", () => undefined);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<boolean>((done) => {
    timer = setTimeout(() => done(false), 200);
  });
  const accepted = await Promise.race([once(conn, "connect").then(() => true, () => false), late]);
  clearTimeout(timer);
  conn.destroy();
  return accepted;
}
