# Rex

This page covers Rex: how to set it up, which agents Rex names, what works, what to know before you turn
it on, and what works differently. Rex support is an experiment. [Terminals](multiplexers.md) compares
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

Rex is Superlogical's terminal server: it keeps your sessions running when you close the app.
Collie mirrors it as an experiment.

> **Experimental.** Rex support is new, and Rex itself is in beta. The support may change, or be
> withdrawn, in a patch release. It is off until you name it with `COLLIE_MUX=rex`, and a first run
> never picks it on its own. Collie was tested on **Rex 0.0.1795019727**, the Linux server.

Rex names an agent from the status the agent reports about itself:

| Agent | Rex names it | Chat and History |
| --- | --- | --- |
| Claude Code | yes, tested on 2.1.329 | yes, with `collie hooks install claude` |
| Codex | yes, tested on 0.170.0, once you trust its folder | no |
| pi | yes, tested on 1.3.0 | no |
| Grok | yes, tested on 1.0.89 | no |
| omp | from 18.8.7 on | no |
| opencode | no, 1.19 reports nothing | no |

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
through `$REX_BLOCK` and `$REX_SERVER`, which Rex sets in every block.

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
