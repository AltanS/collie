# The local door: a socket for your own programs

The local door is a Unix socket on the machine where Collie runs. A program that runs as your own
user account can connect to it and use Collie the way a paired phone does: read the list of panes, read
a screen and the Chat view, send a message, press keys and answer a dialog. It needs no pairing and no
token. This page is for a person who writes such a program, a terminal client for example.

The door is experimental, and it is on Linux only. On macOS and Windows there is no door in this build,
and a local client pairs with `collie pair` as before.

## Turn it on or off

The door is off until you turn it on, per instance, from a shell pane or a terminal:

```bash
collie door on       # opens the door; prints where it is and what it allows
collie door off      # closes it
collie door status   # on, off, or "on, but closed: <reason>"
```

Each answer starts with the instance it acted on, for example `The local door of instance "collie-next" is on: <path>`;
the first instance reads `instance "collie"`, and `--json` carries an `instance` field with the same full name. A machine can run
several instances (`collie doctor` lists them), and the door of each is its own switch. Name the one you mean:

```bash
collie door on --instance collie-next   # the instance "collie-next"; `collie` names the first one
collie door status                   # no name: one line for each instance
```

With more than one instance and no name, `collie door on` and `collie door off` refuse and list the names, and
write nothing. `COLLIE_INSTANCE` in the environment names an instance too, as it does for other verbs. An
unknown name is refused with the list, and so is a short name such as `next`: the message gives the full name. The flag takes the instance's own `.env`, as `collie doctor --instance`
does; an instance whose `.env` sets no `COLLIE_STATE_DIR` shares the first instance's state folder, and `collie door`
refuses it rather than switch the first instance's door under another name. With one instance, no name is needed.

The running Collie reads the switch within two seconds, so neither needs a restart. `collie door on` is
refused in a pane where an agent works, with a line in the audit log, as `collie pair` is. `collie doctor`
shows the same status in its `local-door` row.

`COLLIE_DOOR=off` in the instance's `.env` (the file [Configure](configure.md) describes) is a lock: with
it the door never opens, and `collie door on` says so. Remove the line and restart Collie to lift it.
`COLLIE_DOOR=on` turns nothing on. With the door off, there is no socket.

When the door is on but cannot open, `collie door status` names the reason: the self-check failed, no C
library to read the caller from, a path too long for a socket, a live socket in the way, or not Linux.

## Where it is

```text
<state folder>/door/sock
```

The state folder is `~/.local/state/collie` for the first instance, `~/.local/state/collie-<name>`
for the instance `collie-<name>`, or the folder in `COLLIE_STATE_DIR`. The socket has mode `0600` in a
folder of mode `0700`, so no other user can connect.

The door speaks HTTP/1.1 over the socket. With curl:

```bash
curl --unix-socket ~/.local/state/collie/door/sock -H 'Collie-Caller: my-client' http://door/api/health
```

The host name in the URL is not read: the door sets it to `door`. Only these headers reach a route:
`Content-Type`, `Accept`, `Accept-Encoding`, `If-None-Match`, `Collie-Caller`, and
`Collie-Caller-Markers`. The door drops every other one, and sets the length from the body it read.

## Who may call

Collie reads the caller's process id and user id from the kernel when the program connects. A caller
of another user is closed with no answer. A connection belongs to the process that opened it: a child
that inherits the connection is seen as the process that opened it, so open your own connection in the
process that makes the requests.

Then each request asks where the caller runs. Collie walks up from the caller through its parent
processes. If one sign puts the caller in a pane where an agent works, the request is refused, reads
too, and the audit log gets a `door-refused` line. The signs: the multiplexer's pane markers in the
environment of a process of the chain, a process of the chain that the agent's Collie hooks named, a
process of the chain in the pane's foreground (Herdr and the Herdr core), or the markers your program
sends (below). An agent does not use the door for itself. A program in a shell pane, or in a terminal
outside the multiplexer, may call.

When Collie runs as the systemd service, it cannot read the environment of your other processes, so it
places a caller by its parent processes only. On tmux, zellij, tern and rex, a program that an agent
with no Collie hooks started is then not caught. [Security](security.md#the-local-door) has the table.

If Collie cannot read the process status of a process of your own user above the caller, it cannot
tell whether an agent started the caller: reads pass, writes are refused with `door.caller_unreadable`.
Your user's service manager (`systemd --user`), which runs above Collie too, does not count. A process
of another user above it, such as the system's `sshd`, ends the check there, so a program you start
over ssh works.

The check knows the panes of this instance only. On tuios, whose processes carry no pane markers, it
places nobody. This check stops an accident, not an attacker. A process that an agent starts outside its own pane is
not placed there. [Security](security.md#the-local-door) says what the door does not stop.

## Name your program

Send the header `Collie-Caller: <name>` on every request. The name is letters, digits and `._/-`, at
most 40 characters; anything else is logged as `unnamed`. The name goes into the audit log and into the
receipt of each send, beside the process id and the user id that the kernel gave. It decides nothing.

## Send your pane markers

Send your pane markers so that a client started in an agent's pane by accident is refused. Put the
header `Collie-Caller-Markers` on every request. Its value is your process's own pane variables,
form-encoded: `TMUX`, `TMUX_PANE`, `ZELLIJ_SESSION_NAME`, `ZELLIJ_PANE_ID`, `HERDR_PANE_ID`,
`HERDR_SOCKET_PATH`, and the others your multiplexer sets. Collie reads only the pane variables it
knows. Markers that place you in an agent's pane refuse the request. Markers never allow anything: a
shell pane's markers do not lift a refusal that Collie found itself. This matters most when Collie runs
as the systemd service, where it cannot read your environment itself.

## The health read

`GET /api/health` answers:

```json
{
  "ok": true,
  "version": "x.y.z",
  "deposed": false,
  "mode": "solo",
  "instance": "collie",
  "port": 8787,
  "bind": "127.0.0.1",
  "pid": 12345,
  "caller": { "label": "my-client", "pid": 23456 }
}
```

`instance` is the instance's full name, `collie` for the first instance and `collie-<name>` for another, never `null`. Older builds gave `null` for the first instance and the short name for another. `pid` is the process id of the
Collie bridge. Collie refuses to start the door when another process already listens on the socket, but
a process that took the socket before Collie started cannot be told apart. A client that cares compares
`pid` with the main process of Collie's service (`systemctl --user show -p MainPID collie`).

## The routes

The door answers these routes and no others. They take the same query parameters and bodies, and give
the same answers, as the phone's. Every other path answers `404`.

| Method and path | What it does |
| --- | --- |
| `GET /api/health` | What the client found: version, mode, instance, port, the bridge's pid |
| `GET /api/snapshot` | The list of spaces, tabs and panes |
| `POST /api/refresh` | A fresh listing now |
| `GET /api/pane/<id>` | A pane's screen |
| `GET /api/pane/<id>/chat`, `/history`, `/pins`, `/claude-commands` | The Chat view and what it needs |
| `GET /api/blobs/<hash>` | A picture the Chat view names |
| `GET /api/durable/conversations`, `GET /api/durable/conversation/<id>/items` | A durable agent's conversations |
| `GET /api/send/receipts?pane=<id>` | The receipts of a pane's recent sends, each with its caller |
| `GET /api/config` | The bridge's settings, as the phone reads them |
| `GET /api/crew` | The crew report on a lead; `404` on a member and on a single machine |
| `POST /api/send?session=<name>` | A send through the Send Protocol |
| `DELETE /api/send/<id>`, `DELETE /api/pane/<id>/held` | The cancel of a queued send |
| `POST /api/pane/<id>/reply` | A reply: text with a submit, raw text, or a bare Enter |
| `POST /api/pane/<id>/keys` | Keys |
| `POST /api/pane/<id>/send`, `POST /api/pane/<id>/answer` | A send to a durable agent, an answer to its question |
| `POST /api/ask/<id>` | An answer to a dialog on a pane |

Pane ids in a path are URL-encoded, as on the phone. The door reads a path as the routes do: `.` and `..`
segments are resolved first, and a path with a trailing slash or another case is not on the list.

Writes reach this instance's own panes only. A write that names a crew member with `?host=` is refused
with `door.local_only`, because the member would see only the lead's call and could not name your
program. To write to a member's panes, use that member's own door on its machine, or a paired device.
Reads may name a member. Pairing, devices, the crew's trust, updates,
tricks (also their parts, which a client token reads over the web port), Asks, WalkyTalky, uploads, notifications, settings writes, tabs and spaces, and the Files and
Changes views are not on the door.

A client that also starts, closes or stops sessions, or reads a pane's files, uses an owner token over
the web port instead, on every system: `collie token mint <name> --owner` ([Client tokens](tokens.md#your-own-client)).

A send through the door is your own send. It may steer an agent at work, and it is marked as your turn,
as a send from the phone is. An answer to a permission through the door is an answer: Collie cannot tell
a person from a program at the socket, so a client must show a permission to a person before it answers.

## Request ids

A write names its request id, `id`, as the phone's does: the Send Protocol, a reply, keys, an answer.
A second request with the same id gets the first one's answer and types nothing again. On the door,
`reply` and `keys` refuse a request with no `id`.

How long an id is remembered: a send through the Send Protocol, an answer to a dialog and a durable
agent's send or answer keep their receipt on disk, so a retry after a restart is still answered from it.
Keys, raw text and a bare Enter have no stored receipt on the phone's path. On the door, Collie keeps
their answer for ten minutes per Unix UID, pane and id, in memory, and only an answer that succeeded. The
same id with another body inside those ten minutes is refused with `door.id_reused`. A restart of Collie
forgets these, so a retry after a restart inside those ten minutes presses the keys again.

Keys to a pane that shows a dialog must name the dialog's prompt (`expected_prompt`, the same binding
the phone may send). Without it, or with a binding that is empty after a trim, the door refuses them.
The binding guards against a screen that changed since your program read it. It is not a security
control: a program can read the screen first and then send the prompt it found.

## Refusals

A refusal of the door has the shape `{ "ok": false, "error": "<sentence>", "code": "<code>" }`.
`door.agent_pane` also names the `paneId` and `session` it matched.

| Code | Status | Why | What to do |
| --- | --- | --- | --- |
| `door.agent_pane` | 403 | The caller, or a parent process, runs in a pane where an agent works | Run the client in a terminal or a shell pane where no agent works |
| `door.caller_gone` | 403 | The process that connected is gone or was replaced | Connect again from the process that makes the requests |
| `door.caller_unreadable` | 403 | Collie could not read `/proc/<pid>/status` for a process of your user above the caller; only for a write | Start the client from a shell whose processes Collie can read |
| `door.request_id_required` | 400 | A `reply` or `keys` request has no `id` | Send a new `id` with each write |
| `door.id_reused` | 409 | The same `id` came with another body in the last ten minutes | Use a new `id` for a new request |
| `door.keys_unbound` | 409 | Keys to a pane with a dialog name no `expected_prompt`, or an empty one | Read the screen and send the dialog's prompt |
| `door.local_only` | 409 | A write names a crew member with `?host=` | Use the member's own door, or a paired device |
| `door.bad_request` | 400 | The door could not read the request | Check the path and the headers |

A shared route gives its own refusals, the ones the phone gets. A body over 1 MiB answers `413`. A
refusal that comes before the door read the body closes the connection.

## Limits

At most 32 connections are open at once, and at most 8 of one process. A connection with no bytes for
five minutes is closed. No route on the door streams: each answers one body with its length. The
write routes keep the phone's limits: one send at a time per pane, the Send Protocol's cap on sends, and
an answer to a dialog only while the dialog is the one its hash names. The door adds no way around one.

## What shows a door caller

`audit.log` in the state folder names every write through the door with `"via": "door"` and the caller,
and every refused request with `door-refused`. The receipts of `GET /api/send/receipts` carry `caller`.
Each caller record also names the base name of the caller's program file (`exe`), which the program
cannot choose the way it chooses its `Collie-Caller` name. When Collie cannot read that file (as the
systemd service), the record names `argv0` instead: the base name of the program's first argument,
which the program sets itself. The app does not show door callers yet.
`collie door off` is how you revoke the door.
