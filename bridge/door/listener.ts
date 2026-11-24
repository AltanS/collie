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
// line. At start the listener also connects to itself and checks that the accepted socket has a numeric
// fd and that the reading names this very process: if Bun stops putting an `fd` on an accepted socket
// (proven on Bun 1.4.4), the door does not open.
//
// THE SQUATTER. A same-user process that holds `door/sock` before the bridge starts makes the start
// refuse with a log line; a client cannot tell that process from the bridge, which is why the door's
// health read carries the bridge's own pid. A file that is not a socket, a folder that is a symlink or
// another user's, refuse too. A dead socket left behind is unlinked. On `stop`, Bun's listener removes
// the socket path itself, by name (Bun 1.4.4; listener.test.ts pins it): a socket another process put at the
// same path while the door ran is removed with it. Only a process of the same user can do that, and it
// already holds every right the door gives.

import { chmodSync, lstatSync, mkdirSync, unlinkSync, type Stats } from "node:fs";
import { once } from "node:events";
import { createServer, type IncomingMessage, type Server as HttpServer, type ServerResponse } from "node:http";
import { createConnection } from "node:net";
import { dirname, join } from "node:path";
import { Duplex } from "node:stream";

import type { AuditEntry } from "../audit.ts";
import { markDoor, runAsDoor, type DoorCaller } from "./mark.ts";
import type { PeerCred, PeerReader, PeerReaderResult } from "./peer.ts";
import type { DoorPlacement } from "./place.ts";
import { doorRefusal } from "./refusals.ts";
import { DOOR_CALLER_HEADER, DOOR_HOST, doorDropsHeader, doorLabel } from "./routes.ts";

/** The local door's socket of one state dir. */
export function doorSocketPath(stateDir: string): string {
  return join(stateDir, "door", "sock");
}

/** At most this many connections are open; one more is closed at once. */
export const DOOR_CONNECTIONS_MAX = 32;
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
  readonly place: (pid: number, startTime: number) => Promise<DoorPlacement>;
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
  /** Header names to drop beside the fixed list: the configured device header (`cfg.deviceHeader`), when set. */
  readonly dropHeaders?: readonly string[];
  /** The accepted socket's fd. Default: the `fd` Bun puts on it; a test passes one that finds none. */
  readonly fdOf?: (sock: BunSocket) => number | null;
}

/** The peer of one connection, read once at accept. */
interface Peer {
  readonly cred: PeerCred;
  readonly startTime: Promise<number | null>;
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

/** The accepted socket's fd, or null when Bun gave none. */
function fdOf(sock: BunSocket): number | null {
  // SAFETY: widens the socket by one optional, undeclared property; its value is checked below before use.
  const { fd } = sock as BunSocket & WithFd;
  return fd !== undefined && Number.isInteger(fd) && fd >= 0 ? fd : null;
}

interface Live {
  readonly listener: import("bun").UnixSocketListener<DoorConn>;
  readonly http: HttpServer;
  readonly ino: number;
}

export class DoorSocket {
  private live: Live | null = null;
  private readonly conns = new Set<DoorConn>();
  private chain: Promise<unknown> = Promise.resolve();
  private readonly log: (line: string) => void;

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

  private async open(): Promise<boolean> {
    if (this.live !== null) return true;
    const path = this.deps.socketPath;
    if (this.deps.platform !== "linux") {
      this.log(`[door] no local door: it needs Unix peer credentials, and this build reads them on Linux only (${this.deps.platform})`);
      return false;
    }
    const loaded = await this.deps.loadReader();
    if (!loaded.ok) {
      this.log(`[door] no local door: ${loaded.reason}`);
      return false;
    }
    try {
      const refused = this.ownFolder(dirname(path));
      if (refused !== null) {
        this.log(`[door] no local door: ${refused}`);
        return false;
      }
      const held = lstatOrNull(path);
      if (held !== null) {
        if (!held.isSocket()) {
          this.log(`[door] no local door: ${path} exists and is not a socket`);
          return false;
        }
        if (await answers(path)) {
          this.log(`[door] no local door: another process listens on ${path}`);
          return false;
        }
        unlinkSync(path);
      }
      const probe = Promise.withResolvers<string | null>();
      const http = createServer((req, res) => void this.serve(req, res));
      const listener = withNarrowUmask(() =>
        Bun.listen<DoorConn>({
          unix: path,
          socket: {
            open: (sock) => this.accept(sock, loaded.reader, http, probe.resolve),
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
      chmodSync(path, 0o600);
      const ino = lstatSync(path).ino;
      // The self-check: connect to the door and read back this very process. No numeric fd, no reading,
      // or another pid: the runtime does not give what the door stands on, so it does not open.
      const self = createConnection({ path });
      self.on("error", () => undefined);
      const late = setTimeout(() => probe.resolve("the self-check did not connect within 2 s"), 2000);
      const failed = await probe.promise;
      clearTimeout(late);
      self.destroy();
      if (failed !== null) {
        listener.stop(true);
        unlinkIfOwn(path, ino);
        this.log(`[door] no local door: ${failed}`);
        return false;
      }
      this.live = { listener, http, ino };
      this.log(`[door] local door at ${path}`);
      return true;
    } catch (err) {
      this.log(`[door] no local door: ${err instanceof Error ? err.message : String(err)}`);
      return false;
    }
  }

  /** One accepted connection: read the peer, check the uid, hand the connection to `node:http`. */
  private accept(sock: BunSocket, reader: PeerReader, http: HttpServer, probe: (failed: string | null) => void): void {
    const fd = (this.deps.fdOf ?? fdOf)(sock);
    const cred = fd === null ? null : reader.read(fd);
    if (this.live === null) {
      // Before the door stands, only the self-check is expected: a connection from this very process that
      // proves the reading. A runtime that gives no fd or no reading fails it at once; another process
      // that connected in this moment is closed, and the check goes on until its own connection comes.
      const self = this.deps.pid ?? process.pid;
      if (fd === null) probe("the accepted socket has no fd, so its peer cannot be read (proven on Bun 1.4.4)");
      else if (cred === null) probe("the peer of the accepted socket could not be read");
      else if (cred.pid === self && cred.uid === this.uid) probe(null);
      sock.end();
      return;
    }
    if (cred === null) {
      this.log("[door] refused a connection: its peer could not be read");
      sock.end();
      return;
    }
    if (cred.uid !== this.uid || cred.pid <= 0) {
      this.log(`[door] refused a connection: uid ${cred.uid}, pid ${cred.pid}`);
      sock.end();
      return;
    }
    if (this.conns.size >= DOOR_CONNECTIONS_MAX) {
      sock.end();
      return;
    }
    const conn = new DoorConn(sock, this.deps.idleMs ?? DOOR_IDLE_MS);
    conn.peer = { cred, startTime: this.deps.startTimeOf(cred.pid).catch(() => null) };
    sock.data = conn;
    this.conns.add(conn);
    conn.once("close", () => this.conns.delete(conn));
    conn.on("error", () => undefined);
    http.emit("connection", conn);
  }

  /** One HTTP request on a door connection. */
  private async serve(req: IncomingMessage, res: ServerResponse): Promise<void> {
    try {
      const answer = await this.answer(req);
      await writeAnswer(res, answer);
    } catch (err) {
      this.log(`[door] a request failed: ${err instanceof Error ? err.message : String(err)}`);
      if (!res.headersSent) {
        res.statusCode = 500;
        res.end("door error");
      } else {
        res.destroy();
      }
    }
  }

  private async answer(req: IncomingMessage): Promise<Response> {
    const conn = req.socket instanceof DoorConn ? req.socket : null;
    const peer = conn?.peer ?? null;
    if (peer === null) return doorRefusal("door.caller_gone");
    const startTime = await peer.startTime;
    if (startTime === null) return doorRefusal("door.caller_gone");
    const label = doorLabel(headerOf(req, DOOR_CALLER_HEADER));
    const caller: DoorCaller = { label, pid: peer.cred.pid, uid: peer.cred.uid, startTime };
    const placement = await this.deps.place(caller.pid, caller.startTime);
    if (placement.kind === "gone") return doorRefusal("door.caller_gone");
    if (placement.kind === "agent") {
      const entry: AuditEntry = { action: "door-refused", paneId: placement.paneId, session: placement.session, via: "door", caller: { label, pid: caller.pid, uid: caller.uid }, detail: { reason: "agent-pane" } };
      this.deps.audit(entry);
      return doorRefusal("door.agent_pane");
    }
    const rawUrl = req.url ?? "";
    if (!rawUrl.startsWith("/") || rawUrl.startsWith("//")) return doorRefusal("door.bad_request");
    const method = (req.method ?? "GET").toUpperCase();
    const body = method === "GET" || method === "HEAD" ? null : await readBody(req);
    if (body === "too-large") return new Response("request body too large", { status: 413 });
    // Only what a door request may carry (routes.ts `doorDropsHeader`), and the one fixed Host.
    const headers = new Headers();
    const extra = this.deps.dropHeaders ?? [];
    for (let i = 0; i + 1 < req.rawHeaders.length; i += 2) {
      const name = req.rawHeaders[i]!;
      if (name.toLowerCase() === "host" || doorDropsHeader(name, extra)) continue;
      headers.append(name, req.rawHeaders[i + 1]!);
    }
    headers.set("host", DOOR_HOST);
    const request = new Request(`http://door${rawUrl}`, { method, headers, body });
    markDoor(request, caller);
    const handler = this.deps.handler();
    if (handler === null) return new Response("the bridge is starting", { status: 503, headers: { "retry-after": "1" } });
    return await runAsDoor(caller, () => handler(request));
  }

  private async close(): Promise<void> {
    const live = this.live;
    this.live = null;
    if (live === null) return;
    live.listener.stop(true);
    for (const conn of this.conns) conn.destroy();
    this.conns.clear();
    live.http.close();
    unlinkIfOwn(this.deps.socketPath, live.ino);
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

/** A request's body, at most {@link DOOR_BODY_MAX} bytes. */
async function readBody(req: IncomingMessage): Promise<Uint8Array<ArrayBuffer> | "too-large"> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
    size += buf.length;
    if (size > DOOR_BODY_MAX) return "too-large";
    chunks.push(buf);
  }
  const body = new Uint8Array(new ArrayBuffer(size));
  let at = 0;
  for (const chunk of chunks) {
    body.set(chunk, at);
    at += chunk.length;
  }
  return body;
}

/** Write a web Response onto a node response. */
async function writeAnswer(res: ServerResponse, answer: Response): Promise<void> {
  const body = Buffer.from(await answer.arrayBuffer());
  res.statusCode = answer.status;
  answer.headers.forEach((value, key) => res.setHeader(key, value));
  res.setHeader("content-length", String(body.length));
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
