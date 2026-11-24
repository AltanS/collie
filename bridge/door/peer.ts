// WHO IS ON THE OTHER END OF A DOOR CONNECTION (the local door, ADR 0181).
//
// The kernel records the pid, uid and gid of the process that called `connect()` on a Unix socket, and
// `getsockopt(fd, SOL_SOCKET, SO_PEERCRED)` reads them. Bun has no API of its own for this:
// `Bun.serve({ unix })` gives `requestIP() === null` and no fd. `Bun.listen({ unix })` hands every accepted
// socket an `fd` its types do not declare, and this module reads the peer off that fd through `bun:ffi`.
// Proven on Bun 1.4.4 (the version CI pins, `.github/workflows/ci.yml`), on Linux, from source and from
// the compiled binary (experiments note, 2026-11-24). The durable SDK reads its caller the same way
// (`packages/durable-sdk/src/peer.ts`).
//
// FAIL CLOSED. Linux only. On any other platform, when libc cannot be opened, when the call fails, or when
// the answer has the wrong size, there is NO reading, and the door does not open (listener.ts): a door
// never answers without the uid and pid check. A test stubs the loader to fail and sees no door.

import { HOST } from "../host.ts";

/** The credentials of a connected peer, as the kernel recorded them at `connect()`. */
export interface PeerCred {
  readonly pid: number;
  readonly uid: number;
  readonly gid: number;
}

/** Reads the peer of one accepted socket's fd, or null when it cannot. */
export interface PeerReader {
  read(fd: number): PeerCred | null;
}

/** A reader, or why there is none: the door logs the reason once and stays closed. */
export type PeerReaderResult = { readonly ok: true; readonly reader: PeerReader } | { readonly ok: false; readonly reason: string };

/** `SOL_SOCKET` and `SO_PEERCRED` on Linux (asm-generic/socket.h), the same on every Linux architecture Bun ships for. */
const SOL_SOCKET = 1;
const SO_PEERCRED = 17;
/** `struct ucred { pid_t pid; uid_t uid; gid_t gid; }`: three 32-bit fields. */
const UCRED_BYTES = 12;

type GetSockOpt = (fd: number, level: number, name: number, value: Pointer, length: Pointer) => number;
type Pointer = import("bun:ffi").Pointer;

/** The FFI half, injected so a test can make it fail. */
export interface PeerFfi {
  readonly getsockopt: GetSockOpt;
  readonly ptr: (view: Int32Array | Uint32Array) => Pointer;
}

/**
 * The C libraries tried, in order: glibc's, then the names a musl system gives its one library (the
 * dynamic loader on Alpine, per architecture), then the unversioned name.
 */
export const LIBC_NAMES: readonly string[] = ["libc.so.6", "libc.musl-x86_64.so.1", "libc.musl-aarch64.so.1", "libc.so"];

/**
 * Open libc's `getsockopt` through `bun:ffi`, from the first of {@link LIBC_NAMES} that loads. Throws
 * with every name's failure when none does; the caller turns that into the door's close reason.
 */
export async function openPeerFfi(names: readonly string[] = LIBC_NAMES): Promise<PeerFfi> {
  const ffi = await import("bun:ffi");
  const failures: string[] = [];
  for (const name of names) {
    try {
      const lib = ffi.dlopen(name, { getsockopt: { args: ["i32", "i32", "i32", "ptr", "ptr"], returns: "i32" } });
      return { getsockopt: lib.symbols.getsockopt, ptr: (view) => ffi.ptr(view) };
    } catch (err) {
      failures.push(`${name}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  throw new Error(`no C library to read the peer from (${failures.join("; ")})`);
}

/** A reader over an FFI half: null on a failed call or a short answer. */
export function peerReaderOf(ffi: PeerFfi): PeerReader {
  return {
    read(fd: number): PeerCred | null {
      if (!Number.isInteger(fd) || fd < 0) return null;
      const cred = new Int32Array(3);
      const size = new Uint32Array([UCRED_BYTES]);
      const rc = ffi.getsockopt(fd, SOL_SOCKET, SO_PEERCRED, ffi.ptr(cred), ffi.ptr(size));
      if (rc !== 0 || size[0] !== UCRED_BYTES) return null;
      return { pid: cred[0]!, uid: cred[1]!, gid: cred[2]! };
    },
  };
}

/**
 * The peer reader of this host, or the reason there is none. Only Linux has one in this build: macOS has
 * other options (`LOCAL_PEERCRED`, `LOCAL_PEERPID`) that nothing here can test, and Windows has no Unix
 * peer credentials (ADR 0181).
 */
export async function loadPeerReader(platform: NodeJS.Platform = HOST.platform, open: () => Promise<PeerFfi> = openPeerFfi): Promise<PeerReaderResult> {
  if (platform !== "linux") return { ok: false, reason: `no peer credentials on ${platform} in this build` };
  try {
    return { ok: true, reader: peerReaderOf(await open()) };
  } catch (err) {
    return { ok: false, reason: `the peer credentials cannot be read: ${err instanceof Error ? err.message : String(err)}` };
  }
}
