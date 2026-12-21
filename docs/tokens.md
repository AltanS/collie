# Client tokens

A client token lets one of your own programs use Collie's web port: an agent that watches the other
sessions, a terminal client, a script that waits for "done", or an assistant on another machine.

> **Experimental.** Client tokens are new and can change. `collie token off` refuses every client
> token at once, and paired phones keep working.

## Make one

`collie token mint` makes a token and prints it once:

```sh
collie token mint orchestrator --level read
```

The program sends the token in a header on each request to the port Collie listens on:

```sh
curl -H "Authorization: Bearer $COLLIE_API_TOKEN" http://127.0.0.1:8787/api/snapshot
```

`collie api sessions` does the same from a terminal, with the token in `COLLIE_API_TOKEN` or in a file
you name with `--token-file`. [The API over HTTP](api.md) lists every route a token reaches, and how to
wait for events. Every answer to a token carries the header `Collie-Api: experimental; v=1`. An agent's
client, such as Claude Code or Codex, uses a token through [the MCP server](mcp.md).

Collie keeps only a hash of the token, so it cannot show the token again. If you lose it, revoke it
and make a new one. The name is what the audit log shows for every request of the token. It starts
with a letter or digit and holds letters, digits, `.`, `_` and `-`, at most 40 characters.

| Flag | What it sets |
| --- | --- |
| `--level see` | Lists the sessions and their states. No screen or message text. |
| `--level read` | The default. Also reads the screens and the messages of the sessions. |
| `--level send` | Experimental. All of `read`, and a program's message to one agent session at a time, with its replies in the token's mailbox. It can also ask you a question on the phone. See [A program's message](#a-programs-message) and [A program's ask](#a-programs-ask). |
| `--level control` | Experimental. All of `send`, and it starts a program listed in your `launchers.toml` on this machine and stops a session it started. See [Start and stop a session](#start-and-stop-a-session). |
| `--expires 30d` | Ends the token after 30 days. Units: `h`, `d`, `w`, up to `3650d` (10 years). The default is 90 days. |
| `--expires never` | The token does not expire. Revoke it when you no longer need it. |
| `--owner` | Makes a token for your own client. See [Your own client](#your-own-client). It takes no `--level`. |
| `--out <file>` | Writes the token into a new file only your account can read, and prints the path instead of the token. It never writes over a file. |
| `--json` | Prints the token and its facts as one JSON line. With `--out`, the line names the file (`tokenFile`) and holds no token. |

A `see` or `read` token types into no session, answers no question and changes nothing. A `send`
token puts a program's message into a session, asks you a question through Asks, and does nothing else
that writes. It never answers an ask. A `control` token also starts a row of your `launchers.toml` and
stops the sessions it started, and nothing else. Only an owner token writes as you.

## What each level reaches

A level reaches a fixed list of routes. Collie checks every request of a token against that list and
refuses every other route, before it does anything else.

| Level | Routes |
| --- | --- |
| `see` | `GET /api/snapshot` and `GET /api/config` with no screen or message text, `POST /api/refresh`, `GET /api/crew`, `GET /api/telemetry`, `GET /api/events` (ids and states, never text), `POST /api/mcp` (the MCP server, held to the token's level), and the short forms of `GET /api/tricks` and `GET /api/update/check`. |
| `read` | All of `see`, the full snapshot and config, and a pane's screen, Chat view, scrollback and pins (`GET /api/pane/<id>`, `…/chat`, `…/history`, `…/pins`), pictures (`/api/blobs/<hash>`), a durable agent's conversations, the send receipts, and the parts of this machine's tricks (`GET /api/tricks/parts`). |
| `send` | All of `read`, `POST /api/pane/<session id>/message` (a program's message to one session), `GET /api/client/inbox` (the replies and the answers), and `POST /api/client/ask`, `GET` and `DELETE /api/client/ask/<id>` (a program's ask). |
| `control` | All of `send`, `GET /api/client/launchers` (your `launchers.toml` rows), `POST /api/client/session` (start one) and `POST /api/client/session/<session id>/stop` (stop a session it started). |

The short form of `GET /api/tricks` is the same for every level: each trick's `id`, `on`, `state`,
`lastRunAt`, and `pending` when a new version waits. It holds no error line, because that line can quote the
trick program's output. A `read` token reads the error line, with secrets masked, as `error` in
`GET /api/tricks/parts`.

A session row can carry what a program in it told its terminal ([Rex](rex.md#what-a-program-tells-its-terminal)).
A `see` token gets the progress (`paneProgress`) and the time of the newest bell (`lastBellAt`). A `read`
token also gets the listening ports that are not loopback-only (`ports`, each a port number and perhaps a
link). No token gets the copy mark (`clipboard`) or the copy's text (`POST /api/pane/<id>/clipboard`), at
any level, the owner's included: a copy can hold anything a person selected.

The pane's command list for the composer (`…/claude-commands`) reads this machine's disk, so `see`,
`read`, `send` and `control` tokens get `403` there; only an owner token and a paired device reach it.

An unknown, revoked, switched-off or expired token answers `403` over HTTP and `401` on the MCP server.
The pairing routes are open routes for an unpaired phone and ignore a bearer token, so a token gains
nothing there.

No token reaches pairing, the device list, other tokens, updates, settings that change, push, tricks
other than their list and their parts, the operator's Asks routes, WalkyTalky, the Files view of a space or the crew's
own routes. No token taps a trick, switches one, approves one or reads its code.

Only an owner token reaches a pane's Files view, the Changes view of a pane or a space, pane uploads,
and the composer command list (`…/claude-commands`); `see`, `read`, `send` and `control` tokens get
`403` on all of them. In a crew, a `read` token on the lead can read a member's pane with `?host=`.
The member sees the request as `token:<name>`.

Secrets on a screen are masked for a token as for a phone, unless `COLLIE_REDACT=off` turns the
mask off.

## The parts of tricks

A `read` token, and every level above it, reads what this machine's tricks show: `collie api tricks`, or
`GET /api/tricks/parts`. The feature is experimental.

**Is it there.** Read `GET /api/config` first. It carries `"tricks": 1` where this machine serves the read.
The key is absent on a machine where tricks do not run, or where they run on its lead (a crew member, a
deputy): ask the lead. An older Collie answers this path with a plain `403`.

**Ask.** Send `tier` and `schema`, both required. Send `schema=1` today.

```sh
curl -H "Authorization: Bearer $TOKEN" "http://<host>:<port>/api/tricks/parts?tier=text&schema=1"
```

| Field | Value |
| --- | --- |
| `tier` | `text`: lines of text. `base`: the part itself when it uses only the plain kinds, else text. `rich`: the part itself. |
| `schema` | The highest schema number your client draws. Send `1`. |
| `places` | A comma list of places (`belt`, `session`, `dashboard`, `status`, `tabbar`, `menu`, `float`). Absent: every place. |
| `hash` | The `hash` of your last answer. When nothing changed, the answer is `{ok, now, rev, hash, unchanged: true}`. |
| `looks` | `1` or `0`. See below. |

The plain kinds are the base kinds of a view: `card`, `group`, `list`, `row`, `bar`, `chip`, `button`,
`para`, `line`, `run`, `link`, `meter`, `spacer` and `number`. The others (`code`, `image`, `compare`,
`table`, `col`, `cell`, `diff`, `spark`) are rich. [Tricks reference](tricks-reference.md#parts) says what
each kind is.

**The numbers.** `tricks` in `/api/config` is the version of this read. `schema` is what you send.
`schemaMax` in the answer is the highest schema number this Collie writes. `text.version` is the version of
the text form of a part.

**How often.** Ask with the `hash` of your last answer, so a read with nothing new is small. About every 5 seconds is a good rate while a person looks, and slower otherwise. The service enforces no rate.

**The answer.** `now` is the service's clock when it made the answer, an ISO 8601 instant in UTC. `tricks` lists each trick in the order the phone shows them (the official ones first, then
the others by name): `id`, `name`, `icon`, `on`, `state`, `lastRunAt`, `error`. `parts` holds each part in
the order of its trick, then in the order its program wrote them: `trick`, `part`, `place`, `rev`, and
either `value` or `text`, never both.

- `value` is the part as its trick wrote it, less what a client cannot use: no control's intent or value,
  no binding, no file path.
- `text` is the text form: `lines`, `targets`, `notes`, `truncated`, `version`. Targets are for display
  only. A token cannot tap a part.
- Every time in the answer is an ISO 8601 instant in UTC, such as `2026-12-03T10:05:00.000Z`: `now`, `lastRunAt`, `asOf`, and the `at` of a status chip or of a chip or run in a view. A time that is none is left out.
- A clock chip (a chip or a run with `at` and `clock`) says only the instant and how to tell it. Work out its `ago`, `elapsed` and `left` from `now`, not from your own clock, so a client whose clock is off still draws the service's time.
- `asOf`: when the trick's program said its data was true. `fresh`: how long the trick says it stays true, as a duration such as `90s`.
- `stale: true`: the last run could not replace this part, so it shows the one before. `problem` says why.
- `fallback`: why a part came as text when you asked for more. `picture`: it holds a picture, which a token
  is not served, in every tier. `schema`: it needs a higher `schema` than you sent; its targets carry
  `disabled: "client.schema"`. `kinds`: you asked `base`, and it uses a rich kind.
- `off: true`: tricks are switched off on this machine. The list stays, and no part comes. The key is
  absent otherwise.
- The `hash` covers everything a client sees, also `lastRunAt`, `asOf` and `fresh`. It does not cover `rev` or `now`, so two answers with the same content and another clock have the same `hash`.
- A part nests to 64 nodes deep, the limit of the node table, which is about two JSON levels for each node. A parser with a nesting limit must raise it.
- While tricks are switched off as a whole, the snapshot holds no pane of kind `trick`.

Accept a `state`, `icon` or `place` word that you do not know. Draw it plainly or leave it out.

**What comes with it.** Nothing Collie keeps about a trick comes with it: no approval, code, setting, rule,
About text or file path. Text the trick writes comes as written, with secrets masked.

**Looks.** `looks=1` keeps the tricks' programs running for 5 minutes after the read. Send it only while a
person watches. A client that polls with it keeps approved programs, and what they cost, running until you
revoke its token. A read without it changes nothing.

**Refusals.** Each carries `ok: false`, an `error` sentence and a `code`.

| Status | Code | When |
| --- | --- | --- |
| `400` | `trick.bad_query` | The query cannot be read. `field` names the first field at fault, or `unknown` for a field the read does not take. |
| `400` | `trick.local_only` | The query names a host. The read is this machine's only. |
| `404` | `trick.unavailable` | Tricks do not run here, or they run on its lead. |
| `500` | `trick.read_failed` | The read failed on this machine. Try again later. |

## A program's message

A `send` token lets a program write to one agent session at a time, as a program and never as you. The
agent sees who wrote: Collie types `from client "<the token's name>": a message from a program, not your
operator.`, with the name as you minted it ([A message from a program](walky-talky.md#a-message-from-a-program)).
The agent's reply goes into the token's own mailbox, and the program reads it there.

```sh
collie token mint build-bot --level send --out ~/.config/collie/build-bot.token
```

Before it mints, the command says:

> This token can put messages into every agent session, here and on every machine of the crew this machine
> leads. The agent sees that a program wrote them. Any program that runs as you can read the file that
> holds it.

The program sends a message and reads the replies with `collie api message send <session> --text "<text>"`
and `collie api message inbox`, over HTTP ([The API over HTTP](api.md)), or with the MCP tools
`send_message` and `inbox` ([The MCP server](mcp.md)).

- **One session per message.** No `all`, no space, no folder. At most 30 messages in 10 minutes per token,
  and 12 to one session.
- **The same rules as an agent's message.** Collie types nothing into a shell, holds the message while the
  agent works or a dialog is open, and refuses it in a session with WalkyTalky turned off
  ([Turn it off for one session](walky-talky.md#turn-it-off-for-one-session)).
- **Replies only.** An agent can write to a program only to answer a message that program sent it.
- **A request id.** Each message names one. The same id again answers as before and types nothing new.
- **Across a crew.** A `send` token on the lead writes to a member's session with `?host=<member>`. A member
  that runs an older Collie answers `409 send.member_too_old`.
- **An owner token does not get the mailbox.** It writes as you, so its words are your turn.

To stop it: `collie token revoke build-bot` ends the token and deletes its mailbox. `collie token off` stops
every client token at once; a message that still waits is taken back. `COLLIE_WALKY=off` stops every
WalkyTalky message on the machine, a program's included.

## A program's ask

A `send` token can also ask you a question with options, on the phone, through [Asks](asks.md#a-programs-ask).
The question reaches no agent session, and your answer is never typed into one. The program reads it as data.

```sh
collie api ask post --question "Deploy the nightly build?" \
  --option "Deploy it" --option "Skip tonight" --expires-hours 8
collie api ask status <ask id> --wait 25
collie api ask withdraw <ask id>
```

The same three are `POST /api/client/ask`, `GET /api/client/ask/<id>` and `DELETE /api/client/ask/<id>`
over HTTP ([The API over HTTP](api.md)), and the MCP tool `ask_operator` ([The MCP server](mcp.md)).

- **What you see.** The ask shows in Asks under **Programs**, below the agent sessions, with the caption
  "A program asks: `<the token's name>`" and the line "A program, not an agent session". The name is the one
  you minted. The program cannot pick another.
- **Plain.** A question of up to 90 characters that ends with `?`, 2 to 5 options, and up to 240 characters
  of plain details. No file, link, picture or view. A body that names one is refused (`ask.not_plain`).
  Start each option label with a verb: a bare `Yes`, `No`, `OK` or `Cancel` is refused (`ask.bad_body`).
- **Its own asks only.** A token reads, waits on and takes back only the asks it posted. Another token's ask
  answers "not found", as an id that does not exist.
- **Limits.** At most 5 open asks and 10 posts in an hour per token. The same request id again answers the
  first ask and posts nothing new.
- **The answer.** `ask status` answers the state and, once you answered, your choice: an option by its
  number, your own words, a request for more context, or dismissed. The answer also goes into the token's
  mailbox, once.
- **It closes** when its hours end (`expiresHours`, 1 to 168, default 24), when the program takes it back,
  when you turn Asks off, and when the token stops working (revoked, expired, or `collie token off`). A
  wait that is open ends then too. After you Clear it on the phone, the program still reads how it closed.
- **On a crew** the ask goes to the lead's Asks. A member answers `409 ask.not_on_lead`. An ask takes no
  `?host=`: any `?host=` answers `400 ask.no_host`, also on a Collie with no crew.
- **No event.** A program's ask makes no `ask.open` event in `GET /api/events`, which is for the asks of
  agent sessions. Read the answer with `ask status` or in the mailbox.
- **Asks off.** With Asks off a post is refused (`503 ask.asks_off`) with a sentence that says how to turn it on.

## Start and stop a session

A `control` token is experimental. It lets a program, such as an agent that runs other agents, start
one of the rows you marked with `token = true` in [`launchers.toml`](configure.md#your-own-launchers) on this machine, and
stop the sessions it started. It never gives a command line of its own.

```sh
collie token mint conductor --level control --out ~/.config/collie/conductor.token
```

Before it mints, the command says:

> A control token can start the launchers.toml rows you mark with token = true, and stop the sessions
> it started. A row with a fixed folder starts only there; a row without one starts in any folder. A
> level is not a wall between programs of the same user: give this token only to a program you trust.
> Turn every token off with: collie token off

The program lists your rows, starts one by its command, and stops it again, over HTTP
([The API over HTTP](api.md)) or with the MCP tools `list_launchers`, `start_session` and `stop_session`
([The MCP server](mcp.md#the-control-tools)).

- **Only the rows you mark.** A row reaches a token only with `token = true`; it is false when left
  out. The program names a marked row by its `command`, exactly as you wrote it, and Collie types that
  row's line. A row without the mark is not listed, and a start of it answers as a command that is no
  row. No other field is taken: no command line, no agent by name, no sign-in, no account, no pane. The
  phone's own launches ignore the mark.
- **The folder.** A marked row with a pinned `cwd` starts only there: a different `cwd` is refused
  (`control.fixed_folder`). For a marked row with no pinned `cwd` the program may name any folder by the
  phone's rule: it must exist, it holds no `..` part, and it does not start with `-`.
- **Only its own sessions.** A stop of a session that another token, a phone or you started answers
  `404`, as an id that does not exist. The stop closes the pane, as Close does on the phone.
- **Only the pane it made.** A stop needs the very pane the start made. Once Collie has seen that pane
  gone, the session id answers `404`, also when the multiplexer gives the pane id to a new pane.
- **A restart forgets.** Collie keeps which token started which session in memory only. After a
  restart, the program cannot stop those sessions any more: close them from the phone.
- **Limits.** At most 6 starts in 10 minutes per token, at most 5 sessions open at once per token, and
  10 across all tokens. A stop frees an open slot; it does not give a start back.
- **This machine only.** A crew member's sessions are not reached in this build (`?host=` is refused).
- **An owner token does not get these routes.** It starts sessions as you, through the phone's routes.

The audit log names the token (`token:<name>`) on each start and stop, refused ones too. A start's line
holds the row's label and whether its pinned folder was used, never the command line or the folder.

A worked example, with a row such as this in `launchers.toml`:

```toml
[[launchers]]
command = "claude"
label = "Claude"
cwd = "~/dev/my-project"
token = true
```

```sh
collie token mint conductor --level control --out ~/.config/collie/conductor.token
export COLLIE_API_TOKEN="$(head -n 1 ~/.config/collie/conductor.token)"
curl -H "Authorization: Bearer $COLLIE_API_TOKEN" http://127.0.0.1:8787/api/client/launchers
curl -H "Authorization: Bearer $COLLIE_API_TOKEN" -H "content-type: application/json" \
  -d '{"command":"claude"}' http://127.0.0.1:8787/api/client/session
curl -X POST -H "Authorization: Bearer $COLLIE_API_TOKEN" http://127.0.0.1:8787/api/client/session/<session id>/stop
```

The start answers the new `session` id; the stop takes it. [The API over HTTP](api.md#start-and-stop-a-session)
shows the answers.

To stop it: `collie token revoke conductor` ends the token, and Collie forgets which sessions it
started. `collie token off` stops every client token at once. The sessions it started keep running
until you close them.

## Your own client

An owner token is for a client that you use yourself, such as a terminal client on your desk. It
reaches every `read`-level route (including read-only tools on `POST /api/mcp`), and does what you do
on the phone for your sessions: it sends, presses keys, answers questions, starts a session from your
launchers, closes a pane or a tab, stops an agent, reorders rows (`/api/order`), marks finished
sessions seen or unseen (`…/seen`), sets a session's parent (`…/parent`), reads a pane's files, reads
the Changes view of a pane or a space, uploads attachments for a pane, and reads a pane's composer
command list (`…/claude-commands`, on this machine only).

```sh
collie token mint desk --owner --out ~/.config/my-client/token
```

The mint says:

> This token acts as you, here and on every machine of the crew this machine leads: it can type into
> every session, answer permission questions, start and close sessions. Any program that runs as you can
> read the file that holds it. Give it only to your own client.

Use it only for a client that you drive. For an agent, a script or an assistant, mint a `see` or
`read` token instead.

An owner token does not reach pairing, devices, tokens, crew trust, updates, settings that change,
tricks beyond their list and their parts, or push. It cannot start a one-off line or a sign-in.
Uploads (`POST /api/pane/<id>/upload`, with the file in the multipart `file` field) need no request
id, save temporary files under `<stateDir>/uploads` (subject to `COLLIE_MAX_UPLOAD_MB` and the
allowed file types, swept after 48 hours), and return a `path` on the target pane's host (the crew
member when `?host=` is set) to pass back in a reply or send.

On a crew lead an owner token reads a member's Changes view and writes to a member's panes (uploads
included) with `?host=`, as the phone does: the lead checks the token, and the member takes the write
on its lead's word, also when the member's own device list would not name it. A member that runs an
older Collie answers `409` with the code `owner.member_too_old`; update Collie on that member. Crew
Changes reads forward with `X-Crew-Device: token:<name>`, so on a member whose
`COLLIE_DEVICE_ALLOWLIST` is set and does not name `token:<name>`, `wide` repo discovery narrows to
the workspace root.

`GET /api/pane/<id>/claude-commands` is local-only: passing `?host=` returns `501`
(`route_not_federated`), matching paired phones, so clients should skip it for remote panes rather
than treating it as an auth error. A send from an owner token is your own turn, as from the phone,
and the receipts and the audit log name the token, on the lead and on the member.
[The API over HTTP](api.md#the-owners-client) lists its routes and the request id each one needs.

`collie token off` and `collie token revoke` stop an owner token as they stop every other token, from
the next request, and they end a wait that is open.

## List, revoke, turn off

`collie token list` shows every token, and never the token itself:

```sh
collie token list
```

It prints the name, the id, the level, the kind (`owner` or `client`), when the token was made, when
it was last used and when it expires (`collie token list --json` prints the same rows as JSON). The
id is the eight lowercase base32 characters (letters `a-z` and digits `2-7`) after `ct_` in the token,
so you can match a token you hold to its row.

| Command | What it does |
| --- | --- |
| `collie token revoke <name>` | Ends one token. The id works too. |
| `collie token off` | Refuses every client token. Paired phones keep working. |
| `collie token on` | Lets the tokens work again, until each expires or is revoked. |

Each command takes effect from the next request, with no restart. Every command refuses in a
multiplexer pane the running bridge does not prove is a shell (including when the bridge is stopped or
unreachable): a person runs it in a proven shell pane or a terminal outside the multiplexer. That check
is a speed bump, not a wall.

## Use one from another machine

Collie listens on your own front door, such as `tailscale serve` or your reverse proxy. A program on
another machine uses the same address as your phone and sends the token in the same header. The front
door's own sign-in still applies: Cloudflare Access needs a service token, and a trusted Tailscale
user must match. Collie relays nothing and holds no account.

A request with a token needs no `Origin` header. A request that sends one must send Collie's own
address. After ten unknown tokens in one minute from one address, Collie answers `429` with
`retry-after`. A token that works is never slowed.

## The limit

Any program that runs as you can read a file that holds a token. A level limits mistakes and outside
clients, not a program on this machine. Such a program can also write Collie's own files and give
itself any access ([Security](security.md#what-a-program-running-as-you-can-still-do)). Give a
token to a program on another machine only at the level it needs, and with an expiry.

Collie keeps the tokens in `client-tokens.json` in the state folder, and the time of last use in
`client-tokens-seen.json`. Only `collie token` writes the first file. On Windows both files are
private to you through the state folder's access list.
