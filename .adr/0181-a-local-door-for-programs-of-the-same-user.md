# 0181: A local door for programs of the same user

- **Status:** Accepted (2026-11-24), the lead's decisions on the design note of 2026-11-24 and on the review
  by four advisors the same day (round 2: off by default, a child self-check, local writes); built on
  `feat/local-door`.
- **Date:** 2026-11-24
- **Trail:** The local client (`collie-tui`) mints a full pairing token at its first start and keeps it on disk, where it works over TCP too; the
  other road argued for was to ride the local API's socket (0152, 0155) and its table. Files: `bridge/door/listener.ts` (the socket, the peer, fail
  closed), `bridge/door/peer.ts` (SO_PEERCRED by `bun:ffi`), `bridge/door/place.ts` (the pane guard), `bridge/door/routes.ts` (the allow-list and each
  row's `op`), `bridge/door/mark.ts` (the one mark), `bridge/door/key-receipts.ts`, `bridge/door/switch.ts` (the switch and its state),
  `bridge/door/probe.ts` (the self-check child), `cli/door.ts` (`collie door on|off|status`), `bridge/server.ts` (`doorFetch`, and the door's answer
  in `guard`, `requestDevice`, `pairedLabel`, `pairedDeviceId`, `isLocalRequest`), `bridge/index.ts` (start, stop, the pane map), `bridge/audit.ts`
  and `bridge/surface/requests.ts` (the caller on a line and a record), `docs/local-door.md`, `docs/security.md` → "The local door".

## Context

A terminal client needs a phone's reach (screen, Chat view, send, keys, an answer to a dialog). The local key reads only; a pairing token on disk
gives that reach to any process that reads the file, over TCP too. The local API's socket (`api/sock`, 0152) needs a trick run's token and stops at
`read` (0155). Measured on Bun 1.4.4: `Bun.serve({ unix })` gives no peer; a socket accepted by `Bun.listen` carries an undeclared `fd`, and
`getsockopt(fd, SOL_SOCKET, SO_PEERCRED)` through `bun:ffi` gives the peer's pid, uid and gid.

## Decision

1. **A socket of its own, `<stateDir>/door/sock`, serving a paired device's allow-listed HTTP routes with no token.** Mode `0600` in a `0700` folder,
   bound under umask `0177`. The owner chose the full reach on 2026-11-24: the list, a pane's screen and Chat reads, the config and crew reads, a send
   through the Send Protocol, keys, an answer to a dialog by its id. Everything else answers 404 on the door, before any route runs, and `guard`
   refuses a door request off the list again.
2. **The kernel names the caller.** Every accepted connection's peer is read with SO_PEERCRED; a uid that is not the bridge's, or pid 0 (a pid
   namespace the bridge cannot see), is closed with no answer.
3. **Fail closed.** No C library (`libc.so.6`, then the musl names) or a failed self-check: no door, one log line per reason, the reason in `collie
   door status`. The self-check is a CHILD (`collie _door-probe`) that sends one real health request: the door opens only when the reading names the
   child's pid and this uid and the answer came back 200 through the whole path. A check from the bridge itself could not fail on a wrong fd.
4. **The pane guard.** Each request walks the caller's parent chain by `PPid` in `/proc/<pid>/status`. Any one signal that puts the caller in a pane
   where an agent works refuses it, reads too, with a `door-refused` audit line that names the pane and the signal (`by`): the pane markers of a
   readable environment in the chain (the adapters' beacon matchers compare the pane id AND the server); a process of the chain that a pane's hook
   edges name (pid and start time, so a reused pid is not it); a process of the chain in an agent pane's foreground (Herdr and the core, read only
   when an environment in the chain was hidden); the caller's own `Collie-Caller-Markers`, which only refuse. Under the standard unit
   (`PrivateTmp=yes`) the bridge runs in its own user namespace, and the environment and binary of the user's other processes cannot be read;
   `status`, `stat` and `cmdline` can (proved 2026-11-24). A process of another uid (a root `sshd`) or one the bridge shares (`systemd --user`) ends
   the walk. A caller or own-uid ancestor whose `status` cannot be read makes the caller `unreadable`: reads pass, writes are
   `door.caller_unreadable`.
5. **A door request is a program, never a person's device.** One mark (a `WeakMap` that only the listener writes) says a request came through the
   door; no header, Host or path can set it, and a TCP request is never in it. Only an allow-list of headers reaches a route (`content-type`,
   `accept`, `accept-encoding`, `if-none-match`, the caller label and markers), Host is `door`, and the length is the door's own, so a Request a route derives
   from a door request carries no token and no proxy identity. `requestDevice` answers no device and the right to write; `pairedLabel`,
   `pairedDeviceId` and `isLocalRequest` answer none. The audit line says `via: "door"` and the caller (label, pid, uid); the send and ask records
   keep the optional `caller` with `exe`, the base name of `/proc/<pid>/exe`, or where that cannot be read `argv0`, the base name of `argv[0]` (the
   caller's own word), and `/api/send/receipts` shows it. A connection belongs to the process that opened it; a process that inherits it is seen as
   that one.
6. **A door send is the person's own send** (steer, override with the screen's hash, the person-turn mark). Every write is idempotent by a named key
   (each allow-list row's `repeat`, with the test that proves it). `reply` and `keys` need an `id` on the door; keys, raw text and a bare Enter keep
   an in-memory receipt for ten minutes, keyed on uid, pane and id with a digest of the body (`409 door.id_reused`), 2xx only. Keys to a pane that
   shows a dialog need a binding that is not empty (`409 door.keys_unbound`). The binding guards against a stale screen; it is not a security control,
   because a program can read the screen first. The phone's path does not change.
   **Writes are local in this build:** a write with a host selector is `409 door.local_only`. A member sees only the lead's crew call, so its audit
   could not name the door caller, and an agent in a member's pane on the lead's machine would pass the lead's guard. Reads may forward. The later
   way: the door caller carried in the crew call, and the member's own guard asked.
7. **A deputy's door follows the live crew mode** on each request, as its routes do.
8. **The path back to one API.** Every allow-list row names `op`, the operation of the local API's table it moves to. When the table gains an
   operation of equal power, the door serves it as JSON lines on the same socket, the row is marked moved, and one release later it leaves the door.
   The door becomes the table's no-token entry for the same user; `api/sock` stays the run token's entry, and 0155's `read` ceiling for it stands.
9. **The foreground** of Herdr and core panes is read through the asks' book only when an environment in the chain was hidden and no hook process
   placed the caller: a read through the door takes a reading up to 30 s old (one new read per pane in that time), a write one at most 3 s old
   (ADR 0180's ages for a mark and an answer). A failed read gives no fact. tmux gives `pane_pid` and `pane_tty`, but the pane model carries
   neither, so no pane's terminal is compared.
10. **Off by default; `collie door on` turns it on.** A switch file written whole, as `collie asks on|off` writes its own; the bridge reads it every
    two seconds, so no restart, and writes its state for `collie door status` and `collie doctor`, never into TCP `/api/health`. `door on` is refused
    in an agent's pane (the placement of `collie pair`, an audit line). `COLLIE_DOOR=off` is a lock; `COLLIE_DOOR=on` turns nothing on. The verbs take `--instance <name>` (as `collie doctor` does), name their instance in every answer, and refuse `on` and `off` with several instances and no name.
11. **The socket's life** is the listener's header (`bridge/door/listener.ts`): bound as `sock.<pid>` and renamed, a live socket in the way asked for
    10 s, a path over 107 bytes refused, 8 connections per pid.

## The threat table

| Misuse | What stops it | What does not |
|---|---|---|
| An agent's process in its own pane | The guard's signals (decision 4, the table below); refused with an audit line | See the table below |
| A process the agent detached (a double fork with a clean environment, `systemd-run --user`, a cron job, keys typed into a shell pane) | Nothing; the audit line names its pid and label | A speed bump against an accident, not a wall; the user account is the boundary |
| Another Unix user | Folder 0700, socket 0600, the peer's uid must be the bridge's | root |
| A container or sandbox that mounts the state folder | Pid 0 is refused | A same-uid container whose pids the host sees: no markers, so allowed |
| A symlink or a stale socket in the folder | `lstat` checks refuse a symlinked or foreign folder and a non-socket; a dead socket is unlinked; a live one is asked for 10 s, then refuses the start | A same-user process that holds the socket before the bridge starts; the health read gives the bridge's pid |
| A runtime that hands the listener a wrong fd (its own, a dup) | The self-check runs in a child: the reading must name the child's pid; a test passes another socket's fd and the door stays closed | |
| A request smuggled from TCP | A separate listener; the mark is object identity, never a header; TCP keeps every gate | A same-user relay from a port to the socket |
| A Request a route derives from a door request (a crew forward, a rewrite) | It is not in the mark, so `guard` refuses it a write; only allow-listed headers reach a route and Host is `door`, so a copy carries no token and no proxy identity to the TCP gates | |
| A write through a lead's door to a member's pane (`?host=`) | `409 door.local_only` on every write route | |
| An agent in a pane of another instance on this machine (an instance on another multiplexer, or a member's pane read through the lead's door) | Writes: the local-only rule. Reads: nothing, the guard knows the panes of the instance that owns the door only, so that caller reads as outside | Pinned by a test; a registry of every instance's panes is not built |
| An ancestor of our uid whose `status` cannot be read | The caller is `unreadable`: writes are refused | |
| A label that lies | The label decides nothing; pid and uid are the kernel's | A reader of the audit who trusts the label |
| A replay | Every write names its key; the same request id answers the same receipt; keys, raw text and a bare Enter keep one in memory, the same id with another body is refused | Keys after a restart inside ten minutes |
| An empty binding on keys to a dialog | On the door, `expected_prompt` that is empty after a trim (a string, or a list's joined text) is no binding: `409 door.keys_unbound` | |
| A program that answers a permission by itself | The door is off until a person runs `collie door on`; the ask's hash; the audit says `via: "door"` and the caller's binary | Nothing tells a person from a program at the socket, and an agent that goes around the pane check can answer its own permission; `collie door on` says so |
| Pid reuse after the peer exits | The start time at connect is compared on each request | |
| Many connections or large bodies | 32 connections, 8 per pid, 1 MiB bodies, an idle close after five minutes, no stream | A same-user flood from many pids |

What the guard catches, for a client the agent started in its pane (hooks: `collie hooks install claude|codex`). Under the unit, a READ from the
pane of a hookless agent on Herdr or the core can pass for up to 30 s after the agent started (an older foreground reading); a write cannot.

| Multiplexer and agent | Bridge started by hand | Bridge under the standard unit |
|---|---|---|
| Herdr or the core, with Collie's hooks | Markers, the hooks' process | The hooks' process, the foreground |
| Herdr or the core, no hooks | Markers | The foreground; nobody when its read fails |
| tmux, zellij, tern, rex, with Collie's hooks | Markers, the hooks' process | The hooks' process |
| tmux, zellij, tern, rex, no hooks | Markers | **Nobody**, unless the client sends its markers |
| tuios, a durable agent | Nobody | Nobody |

## Consequences

- A local client needs no token on Linux. On macOS and Windows it pairs as before.
- Two local ways in stand side by side for a while: `api/sock` with its run token and table, and the door with
  the HTTP routes. Each door row's `op` is the plan that ends the second.
- On `stop`, Bun's listener removes the path it bound by name (Bun 1.4.4; a test pins it). The door binds
  `sock.<pid>` and renames it, so a socket another same-user process put at `sock` while the door ran stays.
- A v2 rule (a permission always needs a person's tap) holds on the door only as far as every program of the
  user is trusted. `docs/security.md` says so.
- Revisit when the local API's table carries `send`, or when a client needs the door on macOS.

## Not in this build (later)

A mark on the phone for an answer that came through the door; levels of reach; the door caller carried in
the crew call; a registry of the panes of every instance on the machine; a cache of the placement; the socket
under the runtime folder; a list of allowed client binaries; the door on macOS.
