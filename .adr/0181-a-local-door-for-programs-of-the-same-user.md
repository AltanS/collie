# 0181: A local door for programs of the same user

- **Status:** Accepted (2026-11-24), the lead's decisions on the design note of 2026-11-24; built on
  `feat/local-door`. The default (on or off) is the owner's call before the merge.
- **Date:** 2026-11-24
- **Trail:** The local client (`collie-tui`) mints a full pairing token at its first start and keeps it on
  disk, where it works over TCP too; the other road argued for was to ride the local API's socket (0152,
  0155) and its table. Files: `bridge/door/listener.ts` (the socket, the peer, fail closed),
  `bridge/door/peer.ts` (SO_PEERCRED by `bun:ffi`), `bridge/door/place.ts` (the pane guard),
  `bridge/door/routes.ts` (the allow-list and each row's `op`), `bridge/door/mark.ts` (the one mark),
  `bridge/door/key-receipts.ts`, `bridge/server.ts` (`doorFetch`, and the door's answer in `guard`,
  `requestDevice`, `pairedLabel`, `pairedDeviceId`, `isLocalRequest`), `bridge/index.ts` (start, stop, the pane
  map), `bridge/audit.ts` and `bridge/surface/requests.ts` (the caller on a line and a record),
  `docs/local-door.md`, `docs/security.md` → "The local door".

## Context

A program that runs as the operator, on the machine of the bridge, could reach Collie in two ways: the
local key (read only, the CLI's reads), or a pairing token like a phone's. A terminal client needs a
phone's reach: the screen, the Chat view, a send, keys, an answer to a dialog. A token on disk gives that
reach to any process that reads the file, over TCP too, and lives until it is revoked.

The local API's socket (`api/sock`, 0152) has a table of operations, but its ceiling is `read` by decision
(0155), every connection needs a trick run's token, and it stands only while tricks are on. Send, keys,
answers and the Chat reads are all new rows there, and weeks of work.

Measured on Bun 1.4.4: `Bun.serve({ unix })` gives no peer at all; a socket accepted by `Bun.listen` carries
an undeclared `fd`, and `getsockopt(fd, SOL_SOCKET, SO_PEERCRED)` through `bun:ffi` gives the peer's pid,
uid and gid. The durable SDK already serves HTTP that way (`Bun.listen`, a Duplex, `node:http`).

## Decision

1. **A socket of its own, `<stateDir>/door/sock`, serving a paired device's allow-listed HTTP routes with
   no token.** Mode `0600` in a `0700` folder, bound under umask `0177`. The owner chose the full reach on
   2026-11-24: the list, a pane's screen and Chat reads, the config and crew reads, a send through the Send
   Protocol, keys, an answer to a dialog by its id. Everything else answers 404 on the door, before any route
   runs, and `guard` refuses a door request off the list again.
2. **The kernel names the caller.** Every accepted connection's peer is read with SO_PEERCRED; a uid that is
   not the bridge's, or pid 0 (a pid namespace the bridge cannot see), is closed with no answer.
3. **Fail closed.** No reader (another platform, no `libc.so.6`, a runtime change), no numeric `fd` on the
   accepted socket, or a self-check at start that does not read back the bridge's own pid: no door, one log
   line. Never a door without the uid and pid check. No door on macOS or Windows in this build.
4. **The pane guard.** Each request walks the caller's ancestor chain in `/proc` and reads the multiplexer's
   pane markers from each environment (the adapters' beacon matchers place them). A caller under a pane where
   an agent works is refused, reads too, with a `door-refused` audit line. A shell pane or no pane: allowed.
5. **A door request is a program, never a person's device.** One mark (a `WeakMap` that only the listener
   writes) says a request came through the door; no header, Host or path can set it, and a TCP request is never
   in it. `requestDevice` answers no device and the right to write; `pairedLabel`, `pairedDeviceId` and
   `isLocalRequest` answer none. The audit line says `via: "door"` and the caller (label, pid, uid); the send and
   ask records keep the optional `caller`, and `/api/send/receipts` shows it.
6. **A door send is the person's own send** (steer, override with the screen's hash, the person-turn mark).
   `reply` and `keys` need an `id` on the door; keys keep an in-memory receipt for ten minutes; keys to a pane
   that shows a dialog need the binding (`409 door.keys_unbound`). The phone's path does not change.
7. **A deputy's door follows the live crew mode** on each request, as its routes do.
8. **The path back to one API.** Every allow-list row names `op`, the operation of the local API's table it
   moves to. When the table gains an operation of equal power, the door serves it as JSON lines on the same
   socket, the row is marked moved, and one release later it leaves the door. The door becomes the table's
   no-token entry for the same user; `api/sock` stays the run token's entry, and 0155's `read` ceiling for it
   stands.
9. **No foreground rule.** The design note also placed a caller by a pane's foreground processes. It is not
   built: only Herdr and the Herdr core answer `foregroundProcesses`, and both already put pane markers in
   the environment, so the rule would add one multiplexer call per pane per request and place nobody new.
   tuios has neither, so the guard places nobody on tuios.
10. **The switch** is `COLLIE_DOOR=on|off` in the instance's `.env`, read at start; one constant holds the
   default (`bridge/door/default.ts`).

## The threat table

| Misuse | What stops it | What does not |
|---|---|---|
| An agent's process in its own pane | Markers in its or a parent's environment; refused with an audit line | A multiplexer that puts no markers in the environment |
| A process the agent detached (a double fork with a clean environment, `systemd-run --user`, a cron job, keys typed into a shell pane) | Nothing; the audit line names its pid and label | A speed bump against an accident, not a wall; the user account is the boundary |
| Another Unix user | Folder 0700, socket 0600, the peer's uid must be the bridge's | root |
| A container or sandbox that mounts the state folder | Pid 0 is refused | A same-uid container whose pids the host sees: no markers, so allowed |
| A symlink or a stale socket in the folder | `lstat` checks refuse a symlinked or foreign folder and a non-socket; a dead socket is unlinked; a live one refuses the start | A same-user process that holds the socket before the bridge starts; the health read gives the bridge's pid |
| A request smuggled from TCP | A separate listener; the mark is object identity, never a header; TCP keeps every gate | A same-user relay from a port to the socket |
| A Request a route derives from a door request (a crew forward, a rewrite) | It is not in the mark, so `guard` refuses it a write; the listener drops credentials, browser and proxy identity headers (`DOOR_DROPPED_HEADERS`, the configured device header) and sets Host to `door`, so a copy carries no token and no proxy identity to the TCP gates | |
| An agent in a pane of another instance on this machine (a crew member reached through the lead's door with `?host=`, an instance on another multiplexer) | Nothing: the guard knows the panes of the instance that owns the door only, so that caller reads as outside | Pinned by a test; a cross-instance check is not built |
| A multiplexer that puts no pane markers in its processes' environment (tuios), or a durable agent's process (no pane) | Nothing: the guard places nobody there | The pane's foreground processes are not read (decision below) |
| A label that lies | The label decides nothing; pid and uid are the kernel's | A reader of the audit who trusts the label |
| A replay | The same request id answers the same receipt; keys keep one in memory | Keys after a restart inside ten minutes |
| An empty binding on keys to a dialog | On the door, `expected_prompt` that is empty after a trim (a string, or a list's joined text) is no binding: `409 door.keys_unbound` | |
| A program that answers a permission by itself | The ask's hash and the binding; the audit says `via: "door"` | Nothing tells a person from a program at the socket; the client is trusted to show it to a person |
| Pid reuse after the peer exits | The start time at connect is compared on each request | |
| Many connections or large bodies | 32 connections, 1 MiB bodies, an idle close after five minutes | A same-user flood |

## Consequences

- A local client needs no token on Linux. On macOS and Windows it pairs as before; a macOS door
  (`LOCAL_PEERCRED`, `LOCAL_PEERPID`, the guard by `sysctl`) waits until a Mac can run the tests.
- Two local ways in stand side by side for a while: `api/sock` with its run token and table, and the door with
  the HTTP routes. Each door row's `op` is the plan that ends the second.
- On `stop`, Bun's listener removes the socket path by name (Bun 1.4.4), so a socket another same-user process
  put at that path while the door ran goes with it. A test pins it.
- A v2 rule (a permission always needs a person's tap) holds on the door only as far as the client is trusted.
  `docs/security.md` says so.
- Revisit when the local API's table carries `send`, or when a client needs the door on macOS.
