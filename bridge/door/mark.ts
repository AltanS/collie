// THE ONE MARK OF A DOOR REQUEST (the local door, ADR 0181).
//
// A request came through the door when, and only when, the door's listener (listener.ts) built it and
// put it here. The mark is the Request OBJECT's identity in a WeakMap, never a header, a path or a Host:
// a request on the TCP front door is made by `Bun.serve` and can never be in this map, whatever it sends.
// `markDoor` has one caller, the listener (a source test holds that). Everything else asks
// {@link doorCallerOf}.
//
// The caller also rides the request's async context ({@link runAsDoor}), so the audit log and the
// send and ask records name the caller of every line a door request writes, with no new parameter in
// the shared route code. The context only attributes; it never admits anything. Admission reads the
// WeakMap.

import { AsyncLocalStorage } from "node:async_hooks";

/**
 * Who called through the door. `pid` and `uid` are the kernel's (SO_PEERCRED); `startTime` pins the pid
 * against reuse; `label` is the caller's own word from the `Collie-Caller` header, cleaned and capped,
 * used in logs and records only, never in a decision.
 */
export interface DoorCaller {
  readonly label: string;
  readonly pid: number;
  readonly uid: number;
  readonly startTime: number;
  /** The base name of the caller's `/proc/<pid>/exe` at connect, or null when it could not be read. The label is the caller's word; this is not. */
  readonly exe: string | null;
  /**
   * The base name of the caller's `argv[0]` (`/proc/<pid>/cmdline`), kept only when `exe` could not be read
   * (a bridge in its own user namespace, under the standard unit). The caller's own word: a process sets
   * its `argv[0]` itself.
   */
  readonly argv0: string | null;
}

/** What an audit line and a record keep of a door caller: never the start time. */
export interface DoorCallerRecord {
  readonly label: string;
  readonly pid: number;
  readonly uid: number;
  /** The base name of the caller's binary; absent when it could not be read. */
  readonly exe?: string;
  /** The base name of the caller's `argv[0]`, its own word; present only when `exe` is absent. */
  readonly argv0?: string;
}

/** What a record keeps of a door caller. */
export function doorCallerRecord(caller: DoorCaller): DoorCallerRecord {
  const base = { label: caller.label, pid: caller.pid, uid: caller.uid };
  if (caller.exe !== null) return { ...base, exe: caller.exe };
  return caller.argv0 === null ? base : { ...base, argv0: caller.argv0 };
}

const MARKED = new WeakMap<Request, DoorCaller>();
const CONTEXT = new AsyncLocalStorage<DoorCaller>();

/** Mark a request as come through the door. Called by listener.ts and nowhere else. */
export function markDoor(req: Request, caller: DoorCaller): void {
  MARKED.set(req, caller);
}

/** The door caller of this request, or null for every request the door's listener did not build. */
export function doorCallerOf(req: Request): DoorCaller | null {
  return MARKED.get(req) ?? null;
}

/** Run `work` with `caller` as the door caller of its async context. */
export function runAsDoor<T>(caller: DoorCaller, work: () => T): T {
  return CONTEXT.run(caller, work);
}

/** The door caller of the running async context, for attribution only; null outside a door request. */
export function doorCallerNow(): DoorCallerRecord | null {
  const caller = CONTEXT.getStore();
  return caller === undefined ? null : doorCallerRecord(caller);
}
