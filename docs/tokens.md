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
and make a new one. The name is what the audit log shows for every request of the token. It holds
letters, digits, `.`, `_` and `-`, at most 40 characters.

| Flag | What it sets |
| --- | --- |
| `--level see` | Lists the sessions and their states. No screen or message text. |
| `--level read` | The default. Also reads the screens and the messages of the sessions. |
| `--level send` | Experimental. All of `read`, and a program's message to one agent session at a time, with its replies in the token's mailbox. See [A program's message](#a-programs-message). |
| `--expires 30d` | Ends the token after 30 days. Units: `h`, `d`, `w`. The default is 90 days. |
| `--expires never` | The token does not expire. Revoke it when you no longer need it. |
| `--owner` | Makes a token for your own client. See [Your own client](#your-own-client). It takes no `--level`. |
| `--out <file>` | Writes the token into a new file only your account can read, and prints the path instead of the token. It never writes over a file. |
| `--json` | Prints the token and its facts as one JSON line. With `--out`, the line names the file (`tokenFile`) and holds no token. |

A `see` or `read` token types into no session, answers no question and changes nothing. A `send`
token puts a program's message into a session and does nothing else that writes. `control` answers "not
in this build". Only an owner token writes as you.

## What each level reaches

A level reaches a fixed list of routes. Collie checks every request of a token against that list and
refuses every other route, before it does anything else.

| Level | Routes |
| --- | --- |
| `see` | `GET /api/snapshot` and `GET /api/config` with no screen or message text, `POST /api/refresh`, `GET /api/crew`, `GET /api/telemetry`, `GET /api/events` (ids and states, never text), and the short forms of `GET /api/tricks` and `GET /api/update/check`. |
| `read` | All of `see`, the full snapshot and config, and a pane's screen, Chat view, scrollback and pins (`GET /api/pane/<id>`, `…/chat`, `…/history`, `…/pins`, `…/claude-commands`), pictures (`/api/blobs/<hash>`), a durable agent's conversations, and the send receipts. |
| `send` | All of `read`, `POST /api/pane/<session id>/message` (a program's message to one session) and `GET /api/client/inbox` (the replies). |

A token never reaches pairing, the device list, other tokens, updates, settings that change,
uploads, push, tricks other than their list, the Hill, WalkyTalky, the Changes view or the crew's own
routes. Only an owner token reaches the Files view of a pane, and no token reaches the Files view of a
space. In a crew, a `read` token on the lead can read a member's pane with `?host=`. The
member sees the request as `token:<name>`.

Secrets on a screen are masked for a token as for a phone, unless `COLLIE_REDACT=off` turns the
mask off.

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

## Your own client

An owner token is for a client that you use yourself, such as a terminal client on your desk. It does
what you do on the phone for your sessions: it reads them, sends, presses keys, answers questions,
starts a session from your launchers, closes a pane or a tab, stops an agent, and reads a pane's files.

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
tricks, push or uploads. It cannot start a one-off line or a sign-in. On a crew lead it writes to a
member's panes with `?host=`, as the phone does: the lead checks the token, and the member takes the
write on its lead's word, also when the member's own device list would not name it. A member that runs
an older Collie answers `409` with the code `owner.member_too_old`; update Collie on that member. A send
from it is your own turn, as from the phone, and the receipts and the audit log name the token, on the
lead and on the member. [The API over HTTP](api.md#the-owners-client) lists its routes and the request id each one needs.

`collie token off` and `collie token revoke` stop an owner token as they stop every other token, from
the next request, and they end a wait that is open.

## List, revoke, turn off

`collie token list` shows every token, and never the token itself:

```sh
collie token list
```

It prints the name, the id, the level, the kind (`owner` or `client`), when the token was made, when
it was last used and when it expires. The id is the eight letters after `ct_` in the token, so you can match a token you hold to
its row.

| Command | What it does |
| --- | --- |
| `collie token revoke <name>` | Ends one token. The id works too. |
| `collie token off` | Refuses every client token. Paired phones keep working. |
| `collie token on` | Lets the tokens work again, until each expires or is revoked. |

Each command takes effect from the next request, with no restart. Every command refuses in a pane
where an agent works: a person runs it in a shell pane or a terminal of their own. That check is a
speed bump, not a wall.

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
