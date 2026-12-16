# zellij

This page covers zellij: how to set it up, the notes on its binary, its sessions and its limits, and the
tips for what to do after a reboot. [Terminals](multiplexers.md) compares it with the other terminals.
zellij needs Collie's hooks to show an agent: [Collie writes hooks into
Claude's own settings](multiplexers.md#collie-writes-hooks-into-claudes-own-settings).

## Set it up

Name the backend in `COLLIE_MUX`, point it at an endpoint, restart, and install the beacon hooks.

```bash
COLLIE_MUX=zellij collie start
```

```bash
# in your .env: ~/.config/collie/.env, or Herdr's plugin config dir on a Herdr
# install. See Configure for the full precedence.
COLLIE_MUX_ENDPOINT_ZELLIJ=collie-zellij

# only if the binary sits somewhere unusual
# COLLIE_ZELLIJ_BIN=/home/you/.local/bin/zellij
```

| variable | value | what it means |
| --- | --- | --- |
| `COLLIE_MUX_ENDPOINT_ZELLIJ` | `collie-zellij` | a session NAME, not a path |
| `COLLIE_MUX_ENDPOINT_ZELLIJ` | empty | the single running session |
| `COLLIE_ZELLIJ_BIN` | `/home/you/.local/bin/zellij` | only if zellij sits somewhere unusual |

```bash
collie restart                 # after every .env edit
collie hooks install claude    # once per host; tmux, zellij and tern need it, Herdr gets hook edges
                               # (on Rex it only gives a Claude pane its History)
```

```bash
# open a window or a tab for the agent
zellij --session collie-zellij action new-tab --name claude
```

[Pointing Collie at a multiplexer](multiplexers.md#pointing-collie-at-a-multiplexer) has the full table and says what those commands did.

## zellij notes

If your distribution lacks zellij packages, download a binary from
[zellij's GitHub releases](https://github.com/zellij-org/zellij/releases). Place it in one of the
six fixed directories Collie probes: `~/.local/bin`, `/usr/bin`, `/bin`, `/usr/local/bin`,
`/opt/homebrew/bin`, or `/opt/local/bin`. Collie does not search arbitrary `PATH` entries for
`zellij`. If you install it elsewhere, set `COLLIE_ZELLIJ_BIN` to its full path.

Leaving the endpoint empty defaults to the single running session. If zero or multiple sessions
exist, Collie halts with an error instead of selecting one. If a named session exits, Collie reports
it by name instead of switching to an active one.

Zellij requires `XDG_RUNTIME_DIR` to locate sessions. If Collie reports all sessions as exited,
verify that the systemd service includes this environment variable
([contract](../MUX_CONTRACT.md#pointing-a-collie-at-a-multiplexer)).

Zellij sessions persist independently of their initial terminal. Create a session with
`zellij -s collie-zellij` and detach using `Ctrl o` `d`. On headless hosts,
`zellij attach --create-background collie-zellij` starts a detached session directly (verified on
zellij 0.44.2).

> **Note.** Collie manages active sessions, but it does not create or restart them.

Zellij has no **New worktree**. A worktree opens as a new space, and Collie cannot open one on
zellij.

Zellij 0.44 and later reports each pane's folder, so zellij panes get the Files button and show
their branch. An older zellij reports no folder, and its panes have neither.

## zellij tips, after a reboot there is nothing to restore

```bash
zellij -s collie-zellij                                  # start the session
zellij attach --create-background collie-zellij          # headless: start it detached
claude --resume                                           # reconnects the agent
```

Zellij does not provide an equivalent to tmux-resurrect. Sessions persisted after terminal
detachment show as `(EXITED - attach to resurrect)`, and attaching triggers re-execution of session
commands, so a reboot means starting the session fresh with one of the commands above and launching
agents inside it, reconnecting each with `claude --resume` or `claude --continue`.

> **Note.** Because attaching produces side effects, Collie does not attach to or resurrect
> sessions. Exited sessions appear as *unreachable*, and the UI displays a disconnection banner
> instead of an empty session list.
