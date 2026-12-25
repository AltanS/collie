# Rex

This page covers Rex: how to set it up, which agents Rex names, what works, what to know before you turn
it on, and what works differently. [Terminals](multiplexers.md) compares
the terminals.

## Set it up

Name the backend in `COLLIE_MUX`, point it at an endpoint, restart, and install the beacon hooks.

| variable | value | what it means |
| --- | --- | --- |
| `COLLIE_MUX_ENDPOINT_REX` | `unix:///run/user/1000/rex/server.sock` | a Rex server, as `rex -S` takes it: an address or a host label |
| `COLLIE_MUX_ENDPOINT_REX` | empty | the server `rex` finds by itself |
| `COLLIE_REX_BIN` | `/opt/rex/bin/rex` | only if the `rex` binary sits somewhere unusual |

```bash
collie restart                 # after every .env edit
```

The start line and the hooks step are in the [Rex notes](#rex-notes).

[Pointing Collie at a multiplexer](multiplexers.md#pointing-collie-at-a-multiplexer) has the full table and says what those commands did.

## Rex notes

Rex is Superlogical's terminal server. It keeps your sessions running when you close the app.
Collie stays off Rex until you set `COLLIE_MUX=rex`. A first run never picks it on its own. Collie
is tested on the Linux Rex server (Rex 1.0+, including 1.0.1).

Rex names an agent from the status the agent reports about itself:

| Agent | Rex names it | Chat and History |
| --- | --- | --- |
| Claude Code | yes, tested on 2.1.329 | yes, with `collie hooks install claude` |
| Codex | yes, tested on 0.170.0, once you trust its folder | yes, with `collie hooks install codex --native` |
| pi | yes, tested on 1.3.0 | yes, discovered automatically by folder |
| Grok | yes, tested on 1.0.89 | yes, discovered automatically by folder |
| omp | from 18.8.7 on | yes, discovered automatically by folder |
| OpenCode | mapped when reported (1.19 reports nothing) | no |
| Hermes Agent | mapped when reported | no |

An agent that Rex does not name shows as a shell. A tested version is the one Collie was checked
with, and an older one may work too.

What works: the terminal view, sends, the permission and question cards, the keys, new tabs and
new spaces, closing a pane or a tab, and renaming a tab. Collie was developed and tested on a Linux
Rex server, at API revisions 18 and 19. The
contributor also ran the probe and the write test on a macOS Rex app at API revision 11, and the
commit reports that both passed and that the keys arrived as on Linux. macOS reports are welcome.

**Before you turn it on.** On Linux, `rex server install` enables systemd's `rex.socket`, and then
any connection starts the server, Collie's too. Collie looks at the server every few seconds, so
such a server never idles out while Collie runs. To keep it stopped, stop `rex.socket` and
`rex.service` together.

```bash
COLLIE_MUX=rex collie start
# optional: gives a Claude pane its History
collie hooks install claude
```

Collie shows each Rex session as a space, each window as a tab, and each block as a pane. A
block that is not a terminal has no screen, and Collie leaves it out. A window that you have not
named shows as unnamed, because Rex gives it a label of its own (`Window` and the last 8
characters of its id).

The status is what the program in the block reports about itself, and any program can print one.
Rex drops it when the program that printed it exits. Collie does not read a status that the block's
own shell prints, for example with `printf` at the prompt, so a plain shell never shows as an agent
that needs you. A program that you start from the shell can still claim any status while it runs.

Rex does not know the conversation id, so a pane's History needs the hooks. They name the session
through `$REX_BLOCK`, which Rex sets in every block. The Rex build that Collie was tested on also
sets `$REX_SERVER`, and Collie then checks that the block is on its own server. Rex 1.0.1 does not
set it, so Collie joins on the block id alone, which is unique.

The endpoint is the Rex server. Leave it empty to use the server that `rex` finds by itself, or set
anything `rex -S` takes. Collie asks `rex` never to start a server: start yours with
`rex server start`, or `rex server install` to start it at boot. `collie doctor` prints the `rex`
binary it found, the server's address and its API revision, and it warns on a revision that Collie
was not tested with.

Some things work differently on Rex:

- A pane counts as the one your terminal shows only while a Rex app is attached to its session. On
  a server with no app attached, no pane is focused.
- Rex has no screen client on Linux, so a Linux Rex server never shows a pane as focused.
- Show in terminal is not offered. A Rex focus moves a screen only where a Rex app shows the
  session, and Collie was never tested with one.
- Pane rename is not offered: Rex gives every block a label of its own choosing, so Collie cannot
  tell your name from its default. Tab rename works.
- The Keys tray sends only keys that Rex can send as they are. A chord with Cmd or Super, Alt with
  a capital letter and `+` under a modifier are refused, and so is a symbol that Rex has no key for,
  such as `?`. Text you type in the composer is not a key press, and this limit does not touch it.
- A read of a pane takes only the end of its output, in two short `rex` calls. Load older can need
  more rows than that tail holds, and then it reads the whole scrollback, so it is slower on a very
  long one. Rex keeps about 100,000 lines.

## What a program tells its terminal

A program in a Rex block can tell its terminal five things: ring the bell, ask for a notification,
report progress, listen on a port, and copy text. Rex passes each one on, and Collie shows it on the
session's row. A program prints an escape code for each, so any program can send one.

### The bell

A bell marks the session unseen, a shell too, until you open it. A bell from the session that an
attached Rex app shows marks nothing, because you heard it there. A Linux Rex server has no app,
so there every bell marks. A bell sends no push. A child session that sends no push when it finishes
(`quietWhenDone`, see [the API](api.md)) gets no bell mark either.

### Notifications

A program can ask for a notification (OSC 9 or OSC 777). Collie can send it to your phone as a push.
This is off by default. Turn it on and off in Settings, Notifications, with **Program
notifications**. The switch shows only on a terminal that passes notifications on.

- The push title is `Program in` and then the name you gave the session, never the title the
  program set. The mark comes first, so a phone that cuts a long title still shows it. The program
  cannot remove it, so its push never looks like one of Collie's own.
- Its text is the program's title and body on one line, with control codes out and every secret
  shape masked.
- Each session has its own notification, and a new one replaces the last.
- A session with an agent that Collie tracks sends no program notification, because Collie already
  sends its own push when that agent waits or finishes.
- A session sends at most three at once, and then one a minute. All sessions together send at most
  five at once, and then one a minute.
- Quiet hours mute it, as every push.
- Only a session on the lead's own machine can send one. A crew member's sessions send none.

### Progress

A program can report its progress (OSC 9;4): a percent, a busy state with no percent, a pause or an
error. The session row shows it. Collie clears it when the program says so, when the session goes,
when Collie loses its link to Rex, and 15 minutes after the newest report, because a program that
exits does not clear it. The row updates at once when it clears; it does not wait for the next poll.

### Ports

The session row lists the ports a program in the session listens on, at most 64, the lowest first.
Collie lists a port unless the program listens only on loopback. Dev servers bound to `localhost`
(such as Vite or Next) appear once bound to a non-loopback address, for example Vite's `--host` or
this machine's tailnet address.

A port gets a link when your tailnet reaches it: the program listens on every address, or on this
machine's tailnet address. A firewall on this machine can still block a port that has a link. The
address and the process stay on this machine; only the port number and the link reach the phone.

The link uses a host name only when Collie proved that the name is this machine: the name resolves
to addresses that this machine's own network holds. A name that points to a proxy on another machine
gives no link. Collie checks at start, every 10 minutes until a name passes, and every hour after.

For a crew member's session, the lead builds the link from the host name it uses to reach that
member. It does so only when the member's own link names the same host, or the lead uses the short
form of that name. Otherwise the port shows with no link.

### Copies

A program can copy text (OSC 52), for example with a copy key in an editor. Collie keeps the copy in
memory for ten minutes, up to 256 KiB, and the session row says only that a copy exists and how large
it is. A paired device that may write to the session fetches the text with one tap, and a newer copy
replaces the older one. The text is cleaned as the screen is: control codes out, line breaks and tabs
kept, and secrets masked when masking is on. Line breaks at the end go, so a paste does not press
Enter. The app learns how many lines the text has, and whether the mask changed it. All copies
together take at most 8 MiB of memory; past that, the oldest copies go first. No client token gets a copy, the owner's included, and neither does a program through the local door.
