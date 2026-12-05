# Herdr

Herdr is the terminal Collie drives by default. This page covers how to set it up, the Herdr core
(`herdr-core`) and herdr-app, the Collie panel for herdr-app, and how a Claude pane's Chat and History
follow its own Claude process on Herdr. [Terminals](multiplexers.md) compares the terminals.

## Set it up

Name the backend in `COLLIE_MUX`, point it at an endpoint, restart, and install the beacon hooks.

```bash
COLLIE_MUX=herdr collie start
```

The start line for the Herdr core is in the [herdr-core notes](#herdr-core-notes).

| variable | value | what it means |
| --- | --- | --- |
| `COLLIE_MUX_ENDPOINT_HERDR_CORE` | `/run/user/1000/herdr-core/work.sock` | the core's socket PATH |
| `COLLIE_MUX_ENDPOINT_HERDR_CORE` | empty | the socket `hc` would dial: `HC_SOCKET`, else `$XDG_RUNTIME_DIR/herdr-core/<session>.sock`, else `/run/user/<uid>/herdr-core/<session>.sock` when that directory exists, else `${XDG_STATE_HOME:-~/.local/state}/herdr-core/<session>/<session>.sock` (macOS); the session is `HC_SESSION` or `default` |

Herdr has no endpoint variable here: its socket is `HERDR_SOCKET_PATH`, not a
`COLLIE_MUX_ENDPOINT_` name.

```bash
collie restart                 # after every .env edit
collie hooks install claude    # once per host; tmux, zellij and tern need it, Herdr gets hook edges
                               # (on Rex it only gives a Claude pane its History)
```

[Pointing Collie at a multiplexer](multiplexers.md#pointing-collie-at-a-multiplexer) has the full table and says what those commands did.

## herdr-core notes

`herdr-core` is the new Herdr core. `hc` is its command line, and herdr-app is the window that draws
its terminals. The core keeps terminals alive and knows nothing about panes, tabs or spaces.
herdr-app keeps those in a document inside the core, and Collie reads that document to show the same
spaces and tabs. The Herdr TUI (`herdr`) is another product with another socket, and Collie keeps it
as a separate multiplexer.

```bash
COLLIE_MUX=herdr-core collie start
collie hooks install claude           # History and Chat for Claude panes
collie hooks install codex --native   # History and Chat for Codex panes
codex --no-daemon                     # on macOS, or two Codex in one folder
```

With `COLLIE_MUX` unset, Collie picks the core on its own only when the core's socket is there and
the Herdr TUI is neither running nor installed. Installed means `~/.config/herdr/config.toml` or a
`herdr.collie` folder under `~/.config/herdr/plugins/config/`. The bridge says why in one log line,
also when it does not pick the core, and `collie start` writes the choice to `.env`. A machine with
the Herdr TUI keeps `herdr`, even while the TUI is not running yet. Name `herdr-core` to say
otherwise. A socket file left by a core that stopped is still picked on a machine without the TUI,
and then reads as unreachable in the log and in `collie doctor`. `collie status` shows the
multiplexer and, when nobody named it, why.

The core's machine list (`hc machine ls`) is a source of candidates for `collie crew add`, and a
crew member may run the core with no Herdr TUI. See
[Herdr machines and the crew](crew.md#herdr-machines-and-the-crew).

The core can run several named sessions, and Collie calls each one a group. Collie drives one of them,
so an instance has one group, and the phone does not show it. It dials the socket that `hc`
would: `HC_SOCKET`, else `$XDG_RUNTIME_DIR/herdr-core/<session>.sock`, else
`/run/user/<uid>/herdr-core/<session>.sock` when that directory exists, else
`${XDG_STATE_HOME:-~/.local/state}/herdr-core/<session>/<session>.sock` (macOS). The session is
`HC_SESSION` or `default`. Pick another
session with `HC_SESSION` or `COLLIE_MUX_ENDPOINT_HERDR_CORE`, then `collie restart`. `collie start`
writes `COLLIE_MUX`, `HC_SESSION` and `HC_SOCKET` (when you set them) into the service unit, so a
restart dials the same session. `HERDR_SOCKET_PATH` is the TUI's and the core ignores it.

What works:

- Panes, with their screens, from the core. The screen is plain text, so the mirror shows no colour.
- Typing, and the keys in the Keys tray. A Super or Command chord, Ctrl+Enter, and a modified key the
  core has no name for are refused.
- Which agent runs in a pane and what it does. The core takes this from the program's own status
  report, so Claude Code reads as `claude`. A program that sends no report, such as Oh My Pi (`omp`),
  is named from the program that runs in the terminal, and its pane shows no status.
- Closing a terminal, and opening a new tab in a space (a new shell that herdr-app shows as a tab).
- Live updates. The core pushes terminal and layout changes, so the phone does not wait for a poll.
- History and Chat for a Claude pane, once `collie hooks install claude` is done. The core does not
  know the agent's conversation, so the hook supplies it from the terminal's `HC_TERMINAL_ID`. The
  hook never changes the agent name or the status the core reported. A pane that stays quiet for
  more than twelve hours keeps its Chat and History while the Claude process still runs. Collie drops
  the session when the process is gone.
- History and Chat for a Codex pane, once `collie hooks install codex --native` is done. Codex asks
  you to trust the new hooks at its next start. On Linux plain `codex` works while one Codex runs in
  a folder. On macOS, or for two Codex windows in one folder, start Codex as `codex --no-daemon`.
  See [Codex native hooks](multiplexers.md#codex-native-hooks).
- History and Chat for a pi or Oh My Pi pane, with no hook. Collie finds the pane's session log from
  the pane's folder: pi keeps one log folder per working directory, and the newest log whose header
  names that folder is the pane's.
- History and Chat for a dsh-tui pane on Linux and macOS, with no hook. Collie matches the
  `session.lock` held by the pane's foreground process or a worker in its process group, strips the
  composer chrome, surfaces the status strip and drafts, reads the input box through the `dsh-tui`
  profile, and lifts approvals, single/multi-select questions, plan review, `/permission`, `/plan`,
  and `/effort` to phone controls (`/model` stays raw with an Escape card).
- Two Oh My Pi or pi panes in one folder, each with its own Chat. Without help, Collie cannot tell
  their logs apart, so both show the empty card. The extension labels its terminal with the path of
  its session file (`omp.session_file` or `pi.session_file`), and Collie opens that file for that
  pane. Copy `omp-extension/collie-session-label.ts` into `~/.omp/agent/extensions/` (see
  `omp-extension/README.md`) or `pi-extension/collie-session-label.ts` into `~/.pi/agent/extensions/`
  (see `pi-extension/README.md`), and copy it again after each Collie upgrade. Check the label with
  `hc get <terminal> --json`, field `labels`. A wrong label can only point at one of your own
  sessions in that same folder.

What looks different on the core:

- **The mirror has no colour.** The core hands out the screen as plain text. The phone shows the
  words and the layout of the screen, and none of the agent's colours.
- **Claude's and Codex's History needs a hook.** The core does not know the agent's conversation. A
  Claude pane has History and Chat once `collie hooks install claude` is done. A Codex pane has them
  once `collie hooks install codex --native` is done (on macOS, or for two Codex windows in one
  folder, start Codex as `codex --no-daemon`). pi and Oh My Pi need no hook, because
  Collie finds their log from the pane's folder. A fresh pi or Oh My Pi pane shows an empty Chat until
  the agent's first reply, because pi writes its log only then. An older log in the same folder is not
  shown for a pane whose program started after it, and `pi --resume` keeps its Chat.
- **Text and submit stay separate.** Collie checks the input box before submitting. Multiline
  insertion and Oh My Pi's follow-up key use direct input, without the core's named-key quiet wait.
- **A start split beside a pane is refused.** herdr-app owns the split tree of a tab, and a terminal
  Collie starts cannot ask it for a place. A start opens as a new tab instead, when you ask for one.
- **The last viewer sets the width.** The terminal has the width of the last window that looked at it.
  herdr-app on a phone makes Claude narrow, and the phone then shows it narrow too. When no window
  looks at the terminal, it goes back to 200 columns.
- **Some dialogs cannot be answered from the phone yet.** A dialog of pi, opencode or Oh My Pi that
  marks the chosen row by colour alone shows no tappable options on the core, because the core sends
  no colour. The card offers Escape, and you answer on the screen. This waits for a colour option in
  the core, asked for in [herdr-core issue 68](https://github.com/herdrdev/herdr-core/issues/68). Claude and Codex dialogs are read from their words and work.
  So does pi's question, when the core answers the read.
- **The mirror shows the screen; older lines come when you ask.** The core holds a terminal's keys
  while it reads older lines, and under a dialog one such read takes about 25 seconds. So the phone's
  mirror reads the screen alone, and Load older at the top of the mirror reads the lines above it,
  once per tap. While the agent waits on you, Load older waits too, and says so.
  If the agent's transcript cannot be found, Load older remains available for any terminal rows the
  core retained; it does not reconstruct output the terminal no longer holds.

What the core cannot do:

- Rename a terminal, a tab or a space. The names belong to herdr-app. A new space is named after
  its folder.
- Focus a terminal, so "Show in terminal" is missing. herdr-app keeps focus on its own screen.
- Show colour. The core hands out the screen as text only.
- Show History for a Claude or Codex pane before its hook is installed, or for an agent other than
  Claude, Codex, pi, Oh My Pi and dsh-tui.
- Show a terminal on another machine. Terminals of machines added to the core (`box/t7`) are not
  shown. Add that machine to your [crew](crew.md) and its own Collie shows them.
- List sessions.

`collie doctor` has two rows for it. `hc-socket` dials the socket and shows the core's version and how
many terminals it keeps. `hc-version` shows `hc --version`. [Troubleshooting](troubleshooting.md)
lists the fixes.

## The Collie panel for herdr-app

herdr-app can show a small Collie panel: the bridge's state, the phone URL, and a button to pair a
phone. Collie never installs it. Copy the folder into herdr-app's mods folder by hand:

```bash
git clone --depth 1 https://github.com/AltanS/collie /tmp/collie-mod
cp -r /tmp/collie-mod/herdr-app-mod/collie ~/.config/herdr-app/mods/collie
herdr-app check ~/.config/herdr-app/mods/collie
```

> **Experimental.** The panel passes `herdr-app check`, but it has not run in a live herdr-app
> window yet. It needs Collie 1.25.0 or newer on your PATH and herdr-app 0.1.7 or newer.

The panel shows whether the bridge runs, its version, mode, port and service, the phone URL and how
many devices are paired. Its buttons run `collie start`, `stop`, `restart` and `push-test`. **Pair a
phone** shows a single-use code and its QR code, and writes the code nowhere. On a machine with two
instances, give the panel's block the prop `{ "instance": "collie-hc" }` in your layout to watch the named
instance. The short name from an older layout, such as `"hc"`, still works. Without the prop the panel
watches `collie`, the first instance. To remove the panel, delete `~/.config/herdr-app/mods/collie`. The
[mod's README](https://github.com/AltanS/collie/blob/main/herdr-app-mod/collie/README.md) lists every program it runs.

## Chat and History for a Claude pane

On Herdr, a Claude pane's Chat and History follow the pane's own Claude process. Herdr names the
conversation that last started in the pane, and a `claude -p` run started by the agent can start one
there too. So on Linux, Collie also reads the file Claude Code keeps for the pane's own process,
`~/.claude/sessions/<pid>.json` (or the same file under `CLAUDE_CONFIG_DIR`). It checks the process id
and its start time first. When the file names another conversation, Collie shows that one. With no
such file, Collie uses Herdr's answer.
