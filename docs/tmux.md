# tmux

This page covers tmux: how to set it up, the notes on its binary, its socket paths, window creation and
a start beside a pane, and the tips for getting your windows back after a reboot.
[Terminals](multiplexers.md) compares it with the other terminals. tmux needs Collie's hooks to show an
agent: [Collie writes hooks into Claude's own settings](multiplexers.md#collie-writes-hooks-into-claudes-own-settings).

## Set it up

Name the backend in `COLLIE_MUX`, point it at an endpoint, restart, and install the beacon hooks.

```bash
COLLIE_MUX=tmux collie start
```

```bash
# in your .env: ~/.config/collie/.env, or Herdr's plugin config dir on a Herdr
# install. See Configure for the full precedence.
COLLIE_MUX=tmux
COLLIE_MUX_ENDPOINT_TMUX=/run/user/1000/collie-tmux.sock

# only if the binary sits somewhere unusual
# COLLIE_TMUX_BIN=/usr/bin/tmux
```

| variable | value | what it means |
| --- | --- | --- |
| `COLLIE_MUX_ENDPOINT_TMUX` | `/run/user/1000/collie-tmux.sock` | a socket PATH (`tmux -S`), because it has a `/` |
| `COLLIE_MUX_ENDPOINT_TMUX` | `work` | a socket NAME (`tmux -L work`), no `/` |
| `COLLIE_MUX_ENDPOINT_TMUX` | empty | tmux's own default server |
| `COLLIE_TMUX_BIN` | `/usr/bin/tmux` | only if tmux sits somewhere unusual |

```bash
collie restart                 # after every .env edit
collie hooks install claude    # once per host; tmux, zellij and tern need it, Herdr gets hook edges
                               # (on Rex it only gives a Claude pane its History)
```

```bash
# open a window or a tab for the agent
tmux -S /run/user/1000/collie-tmux.sock new-window -n claude
```

[Pointing Collie at a multiplexer](multiplexers.md#pointing-collie-at-a-multiplexer) has the full table and says what those commands did.

## tmux notes

`COLLIE_TMUX_BIN` is usually left unset. Collie checks a list of standard paths and does not read
`PATH`, which background services and Herdr actions do not share with login shells.

> **Note.** Keep socket paths short. Unix domain sockets longer than roughly 100 characters fail to
> connect, and tmux returns `error connecting to … (File name too long)`. Use `/run/user/<uid>/` or
> `/tmp` rather than a deep directory path.

On tmux versions before 3.7 with `window-size` set to `manual`, creating a window crashes the
server. Collie blocks window creation in this state and tells you to run
`tmux set -g window-size latest`; [Requirements](install.md#requirements) lists the tested
versions.

With `automatic-rename` on, tmux renames a window after whatever program is running in it; Collie
shows the last folder of that window's active pane instead, since a screenful of tabs named `bash`
says nothing. A window you named yourself keeps that name.

A start with `place` of kind `pane` ([Where a start lands](api.md#where-a-start-lands)) runs
`split-window -d`: the new pane takes half of the anchor pane, and the active pane stays. In a
zoomed window Collie adds `-Z`, so the window stays zoomed on the pane you see. A pane with no room
for half refuses it, and the start answers `pane.create_failed`.

## tmux tips, getting your windows back after a reboot

```bash
claude --resume      # reconnects the conversation, not the window
```

Collie does not store multiplexer state. Restarting a tmux server destroys its windows, leaving the
dashboard empty. Standard tmux plugins restore the window layouts and working directories:
[tpm](https://github.com/tmux-plugins/tpm) for plugin management,
[tmux-resurrect](https://github.com/tmux-plugins/tmux-resurrect) for saving session trees, and
[tmux-continuum](https://github.com/tmux-plugins/tmux-continuum) for automated snapshots.

> **Note.** Running agent processes are not preserved. Restart Claude Code manually after recovery.
