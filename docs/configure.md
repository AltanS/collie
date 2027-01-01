# Configure

By default, Collie answers only a device you paired with `collie pair`. A paired device has full
control, so anyone on your tailnet who can reach the URL still needs a paired phone first. Without
`COLLIE_TRUSTED_USER`, the bridge prints a `TRUSTED_USER` warning, because every tailnet login can
reach the pair screen. Restrict access further:

```bash
# in your .env
COLLIE_TRUSTED_USER=you@example.com           # your tailnet login — Collie rejects anyone else
COLLIE_PUBLIC_HOSTS=myhost.tail1234.ts.net    # only behind your OWN proxy; on a tailnet `collie
                                              # start` discovers this for you
```

## The config file

Every Collie setting can be written in a TOML file. Write one with every setting and its default:

```bash
collie config init
```

That writes `~/.collie/config.toml`, the machine's own statement, and prints the path. Every key in
it is commented out, so the file as written changes nothing: uncomment a key and restart. Run
`collie config init --instance` instead to write `config.toml` beside your `.env`, which overrides
the machine's file for this one instance.

| file | layer | how it is located |
| --- | --- | --- |
| `~/.collie/config.toml` | machine | your home directory, or the path in `COLLIE_CONFIG` |
| `<config-dir>/config.toml` | instance | beside the `.env` the CLI already resolves |

The instance file wins key by key, never file by file: a key absent from it keeps the machine file's
value. There is no `config.<instance>.toml`, because on a Herdr-managed install the config dir is
already per instance, and on a binary install it is `~/.config/collie`. A second instance on one host
therefore puts its own settings in its own config dir, see
[docs/deployment.md → Multiple Collie instances on one host](deployment.md#multiple-collie-instances-on-one-host). A
`.collie/` inside a project directory is not read at all.

Three verbs drive the file:

1. `collie config init` writes a commented file with every setting and its default.
2. `collie config check` validates the two files that would be read, or one file you name.
3. `collie config show` prints both paths and every setting with its value and where it came from.

The precedence runs default, then `~/.collie/config.toml`, then `<config-dir>/config.toml`, then the
process environment, which includes your `.env`. `collie config show` names the winner for every key
at once, so "why is my poll interval still 1500" is answered in one line.

A broken key never stops the bridge. An unknown key or a wrong type is a problem that
`collie config check` prints and `collie doctor` reports, and that key alone falls back to what the
environment says. Every other key in the file still applies.

Collie reads `config.toml` only during startup. Run `collie restart` after modifying it.

> **Note.** A file holding any secret key (`[push] vapid_private`, `[stt] stt_key`,
> `[mux] durable_token`, or `[update] github_token`) is held to mode 600, exactly as
> your `.env` is. If Collie cannot tighten it, those keys alone are dropped and `collie doctor` says
> so.

## The environment still wins

Collie loads configuration from a `.env` file in `~/.config/collie`. If Herdr manages the
installation, the CLI queries Herdr for the plugin config directory (typically
`~/.config/herdr/plugins/config/herdr.collie`). Both paths resolve consistently across CLI commands,
so the service reads the file seeded here:

```bash
mkdir -p ~/.config/collie && cp .env.example ~/.config/collie/.env

# on a Herdr-managed install, seed Herdr's plugin config dir instead:
cp .env.example "$(herdr plugin config-dir herdr.collie)/.env"
```

Paths below use `~/.config/collie/…`. On a Herdr-managed install, replace that prefix with
`$(herdr plugin config-dir herdr.collie)`.

Collie reads `.env` only during startup. Run `collie restart` after modifying it.

Run `collie config init --print` to print the complete list of supported options and defaults;
[`.env.example`](../.env.example) provides a starter template for `.env`.

It includes `COLLIE_PORT`, `COLLIE_SERVE_MODE=http` (for Headscale or `.internal` domains), and
`COLLIE_SERVE_PORT` (to expose HTTPS on a port other than `:443`; see
[docs/deployment.md → One instance per user on one host](deployment.md#one-instance-per-user-on-one-host)). The
CLI reads the serve parameters to configure `tailscale serve`, rather than passing them to the
bridge.

## What each section holds

The config file groups every setting under a `[section]`. The environment name of a key is
`COLLIE_` plus the key in capitals, so `[bridge] poll_ms` is `COLLIE_POLL_MS` (the one exception is
`[mux] socket_path`, which maps to `HERDR_SOCKET_PATH`).

| section | what it holds |
| --- | --- |
| `bridge` | poll cadence, how many lines are read, where state lives, telemetry |
| `network` | the port, the bind address, allowed hosts and origins |
| `mux` | which multiplexer this instance mirrors, and where it lives |
| `access` | the Tailscale identity gate, the device header, the audit trail, the secret mask |
| `push` | the three Web Push (VAPID) values |
| `uploads` | the attachment size cap and the extra text types accepted |
| `journal` | where each harness keeps its own session log |
| `crew` | the budgets a lead gives a member, a peer's own browser, and whether the lead's tricks may read a member's files (`crew_trick_reads`) |
| `standby` | the deputy's second door: port, bind address, arming |
| `update` | where releases come from, how many versions stay, a GitHub token for the release check |
| `serve` | whether Collie publishes the front door, on what, and under which path (`base_path`) |
| `stt` | speech-to-text, absent until `collie stt setup` runs |

The durable agents one instance runs beside its multiplexer are not in `config.toml`. Each is one entry in
`sources.json`, in the same folder as `.env` ([Durable agents](durable-agents.md#attach-a-durable-agent)).

### Telemetry

Two keys in `[bridge]` set the daily install ping that
[What leaves your machine](security.md#what-leaves-your-machine) describes.

| key | environment | default | what it does |
| --- | --- | --- | --- |
| `telemetry` | `COLLIE_TELEMETRY` | on | `false` or `0` turns the ping off and deletes the install ID. The file also takes the words `off`, `no`, `on` and `yes` as strings, and a word Collie does not know reads as off. `DO_NOT_TRACK=1` and the switch in Settings turn it off too, and any off setting wins over an on setting. Each switch changes one machine. For a service, set `COLLIE_TELEMETRY=0` in that instance's `.env`, not in your shell profile. |
| `telemetry_url` | `COLLIE_TELEMETRY_URL` | Collie's own address | Where the ping goes, for a test server. An address that is not `https` (or `http` on `127.0.0.1` or `localhost`) turns the ping off. |

To read history from multiple agent home directories, provide a comma-separated list in
`COLLIE_TRANSCRIPT_ROOT`.

Pi-format journals default to `~/.omp/agent/sessions`, `~/.pi/agent/sessions` and
`~/.gentle-shell/agent/sessions`. An explicit `PI_CODING_AGENT_DIR` replaces those
homes; `COLLIE_PI_ROOT` can name a comma-separated list of session directories.
Gentle Shell keeps the sessions of the pi it bundles in the last of these, so they open in
Chat with no setting.

For an Oh My Pi profile that stores sessions inside a project, add that profile's `sessions`
directory to `COLLIE_PI_ROOT` in the bridge's `.env`, then restart that Collie instance. The bridge
does not inherit a terminal's project-local profile configuration. This setting replaces the
default list, so include the default session directories as well if other panes use them.
Discovery recognises symlink spellings of the same home or working directory, but still refuses
to guess between two unnamed pi or Oh My Pi sessions in the same folder.

[`docs/deployment.md`](deployment.md) covers custom domains and reverse proxies. Collie enforces a
same-origin policy, so any custom hostname or external TLS terminator must be explicitly
allowlisted:

```bash
COLLIE_ALLOWED_ORIGINS=https://collie.example.com
```

A browser request from a loopback origin, such as `http://localhost:5173`, passes only when it names
the bridge's own host and port, or when you list that origin here too.

Without this setting, the UI will load as an empty page. See
[Troubleshooting](troubleshooting.md#troubleshooting) for details.

## Your own slash commands

Put machine-specific commands, such as a Herdr plugin `/fork-in-herdr` or a custom `/deploy`, in
`commands.toml`. This is one of eight config files that share the same reader and load pattern:

| file | scope | confirm/danger flag | live reload |
| --- | --- | --- | --- |
| `commands.toml` | optional, per row | `confirm = true` | yes, no restart needed |
| `keys.toml` | optional, per row | `danger = true` | yes, no restart needed |
| `quick-replies.toml` | optional, per row | none | yes, no restart needed |
| `theme.toml` | none, the faces are a device setting | none | yes, on the next page reload |
| `launchers.toml` | none, matched by exact command instead; `[phone]` switches the rows a phone adds | none | yes, but an already-open tab re-reads the rows only on its next load |
| `cache-rules.toml` | none, matched by exact rule id instead | none | yes, no restart needed |
| `spaces.toml` | none, matched by exact registry name instead | none | yes, within a few seconds |
| `shortcuts.toml` | none, one table for the whole app | none | yes, reload the page |

These files are unchanged by the config file. They share the instance `config.toml`'s
directory, they keep their own formats and their own live reload, and nothing merges them into it.

Any row with the flag set requires a two-tap confirmation before it fires. Edits to any of these
files take effect without restarting the service. If Collie rejects a row, `journalctl --user -u
collie -n 20` prints the line number and the error.

```bash
cp commands.toml.example ~/.config/collie/commands.toml
```

```toml
[[commands]]
scope = "omp"                # optional; omit for every pane
command = "/fork-in-herdr"
description = "Fork this conversation into a new herdr tab"

[[commands]]
scope = "claude"
command = "/statusline"
description = "Set the status line"
bar = true
bar_label = "Status"
```

A pane that matches your configured rows displays only those rows. The narrowest row wins, as
documented in [ADR 0018](../.adr/0018-operator-command-rows-replace-the-catalog.md).

To verify, open a pane and tap **/**; your rows appear on the first screen.

### Putting a command on the actions row

`bar = true` also puts the row on the actions row, the one row of buttons above the keyboard. A bar
row is still an ordinary palette row, so it appears on both surfaces. `bar_label` is the button's
text and defaults to the command name without its slash.

The actions row is a belt, one full-bleed band above the keyboard. Collie's own controls sit
directly on the band: Keys, Type, Quick, Agent and the display gear. The running harness's own
commands sit beside them, in a section tinted with the harness's brand colour, so you can see at a
glance which buttons type into the agent. A sideways drag scrolls the belt; nothing is dropped.

Each harness ships its own buttons, in this order:

| Harness | Buttons |
| --- | --- |
| Claude Code | Model, Effort, Compact, Resume |
| Codex | Model, Compact, Resume |
| pi | Model, Compact, Tree, Resume |
| omp | Model, Compact, Tree, Resume |
| opencode | Model, Compact, Resume |
| Grok Build | Model, Compact, Resume |
| Muse Code | Model, Effort, Compact, Resume |
| Antigravity (agy) | Model, Compact, Resume |
| MiniMax Code (mcode) | Plan, Compact, History, Resume |

Codex, Grok and Antigravity have no Effort button, because their `/model` picker also sets the
reasoning effort. A bare `/effort` in Grok opens no picker at all.

pi and opencode have no effort command. pi keeps that dial inside `/settings`, a modal the keys pad
cannot usefully drive, and opencode cycles its variants on a key.

opencode spells two buttons its own way: Model sends `/models` and Resume sends `/sessions`. Its
Compact works once the session holds a turn, because opencode offers `/compact` only then.

omp's Model button sends `/switch`, which opens omp's compact session model switcher as a tappable
card on the phone; `/model` stays in omp's command palette for the full provider and role manager.
omp's Tree button sits between Compact and Resume and opens omp's session tree picker (`/tree`) in
the mirror.

Every harness button sends its command bare. **Model opens the agent's own model picker** (`/model`
on most harnesses, `/models` on opencode, `/switch` on omp). Collie keeps no list of model names,
because that list is the harness's and it changes without telling us. Effort works the same way.

Your bar rows replace the shipped harness segment for the panes they address, and leave it alone
everywhere else. The Agent palette is a separate surface and one bar row never blanks it
([ADR 0043](../.adr/0043-operator-bar-rows-replace-the-bar-not-the-palette.md)).

A `bar_label` longer than 12 characters is shortened and the button still appears. A `bar` that is
not `true` or `false` drops that one row, the same way a bad `confirm` does.

The row sends while the agent is busy, the same as the command palette. The checkmark appears only
when the pane took the text.

An Actions button sits at the belt's right end and opens [Actions](sessions.md#actions). It draws
its mark alone, behind a hairline, and carries no word. It takes the blue of an open dock while Actions
is open. A drag up, anywhere on the belt, opens the pane switcher, the Switch pane sheet. A sideways
drag scrolls the belt instead.

A mouse scrolls the belt three ways. Over its scrolling part, a wheel turn, a sideways swipe or Shift
with the wheel moves the pills while there is room, and at the end the page scrolls as before. A drag
with the mouse moves them too, and the drag never taps the pill under it. An arrow button over each
fade edge that still hides pills scrolls the belt by most of its width. A phone's touch scrolling
does not change, and no arrow shows there.

The agents mark left of the Files button counts the pane's running subagents. For omp and Gentle
Shell it counts their background jobs only while the pane's Chat is open on a phone; the Screen view
does not count them.

The Tasks mark shows the pane's task list with a done and total count. Claude Code, Codex, Grok and
opencode fill it from their own logs. For pi, Oh My Pi and Gentle Shell it shows the plan of the
newest `todo` call, only while the pane's Chat is open on a phone; the Screen view does not show it.

The jobs mark, a timer, sits right of the agents mark while a command the agent started in the
background still runs, or ended in the last ten minutes. Its badge counts the running jobs. A tap
opens a sheet with each job's label, command and run time, and the exit code once it ended.

Gentle Shell's `bash_background` and `monitor` fill the jobs mark, only while the pane's Chat is open
on a phone; the Screen view and the dashboard do not show it. The pane's working light stays as the
multiplexer reports it.

The pins mark, a pin, sits right of the jobs mark while the session has pinned messages. Its badge
counts them, and it is hidden at zero. A tap opens the **Pinned messages** sheet, newest first, each
row with its kind, the first lines of the text, how long ago, and an **Unpin** button. A tap on a row
opens the whole text, which scrolls, with **Unpin** and **Show in Chat**. Show in Chat scrolls to the
block when it is loaded. After the last Unpin the sheet closes and the mark goes. On a wide screen a tap
on the mark of another column focuses that pane and opens the sheet.

While the text box holds text or an attachment, an X sits at the belt's right end too, left of the
Actions button. One tap empties the box and its saved draft, and sends nothing to the pane. The X then
becomes Undo, which puts the text and the attachments back. Undo stays until your next act: a
keystroke, an attachment, a send, a tap on another belt button, or leaving the pane. Scrolling the
belt keeps it.

A Zoom button, a magnifier with a plus, sits just left of the Actions button. It opens the pane's
output alone, over the whole screen. The text keeps updating while the view is open.

Pinch with two fingers to make the text bigger, up to six times. Drag with one finger to move around
it. Double-tap a line to zoom in on it, and double-tap again to return to the normal size. The minus
and plus buttons at the top do the same in steps, and the number between them resets the zoom.

The zoomed output never wraps, whatever **Wrap lines** says. Each terminal line stays one line, so a pinch
only makes the text bigger and never reflows it. Drag sideways to read past the edge of the screen.
The pane view keeps your **Wrap lines** setting, with one exception. When a program such as `vim`, `less` or a
picker draws the whole screen of a shell pane, the pane opens at the top and its lines are not wrapped. The
display sheet says so under **Wrap lines**, and your setting stays as it is for every other pane. Collie
recognises such a program on tmux and on Herdr; on Herdr it works it out from the screen and the running process.

The X at the top, the Back button at the bottom on a phone, and the phone's own back gesture all
close the zoomed output. Zooming changes nothing on the computer. The pane keeps its size in the
terminal.

Left-handed? Set **Settings → Keys and touch → Hand** to **Left**. The belt turns round: the Switch, Zoom
and X buttons move to its left end, still above Send, and Keys becomes the rightmost button, with the rest
scrolling off toward the left. Send and Attach move to the left of the reply box. The setting is per
device and applies the next time you open a pane.

To verify, open a pane running Claude Code, Codex, pi or omp; the tinted segment sits at the right
of the row above the keyboard. Turn that segment off per device in **Settings → Keys and touch → Harness shortcuts**;
Collie's own controls stay.

### Stop a turn

A **Stop** button sits at the start of the belt, before Collie's other buttons, so it is in view
without a scroll. It stands there for every agent whose harness profile names a stop key, and it is
dimmed while nothing runs. It keeps its place and its size, so the other buttons never move when a
turn starts or ends. A tap on the dimmed button does nothing and sends nothing. An agent with no
stop key has no button. Stop does not type anything and does not send a message. It presses the
agent's own stop key, once, and tells you what happened.

To stop a turn, hold the button for two seconds. While you hold, the button fills from one edge to
the other, and the turn stops when the fill is complete. If you lift your finger earlier, nothing is
pressed, and the button says **Hold** for a moment. A sideways scroll of the belt also ends the hold.
The button keeps its size all the time. The hold ends when you open another pane, and the button goes
dim when the turn ends. While the Stop is in flight the button takes no more presses, so a second hold
cannot press a second Stop.

With a keyboard or a screen reader, Stop takes two presses, because neither can hold. The first press
changes the word to **Stop?**. Press again within four seconds to stop the turn.

Which key stops a turn is the harness's own choice, and the harness profile holds it. Most agents
stop on Escape, some on Ctrl+C, and some need Escape twice. The profile decides, not this page.

After the key goes in, Collie reads the screen again for up to three seconds and tells you one of
three things under the box:

| Receipt | What it means |
| --- | --- |
| **Stopped.** | The key went in, and two reads in a row show the turn over. The box is free. |
| **Stop sent. The agent still looks busy.** | The key went in, but Collie did not see the turn over on two reads in a row. Give it a moment, then tap Stop again if you need to. |
| A refusal | Nothing was pressed. The sentence says why. |

If the stop key opened a dialog instead, Collie says so and points you to its card.

Some agents, OMP among them, put a queued message back into their input box when you stop the turn.
When Collie sees it there right after the key, the receipt says so, for example "Stopped. 1 queued
message is back in the agent as a draft." In Chat the message moves to a **Back in the box** card.
Messages that came back together share one card.

The card has three buttons, and each reads the box again first. **Send** sends the draft only when the
turn is idle and the box holds exactly that text. **Discard** empties the box only when it still
holds that text; if you changed it, Discard removes the card and presses nothing. **Edit** empties the
agent's box the way Discard does, and only then puts the card's text into Collie's message box, above
any text you had typed there, so you can change it before you send it. While the draft
stands, a new message is refused, and the refusal points you to the card.

Collie refuses before it presses when pressing could do harm:

- **A dialog is open.** Escape would answer that dialog. Answer it on its card instead.
- **The box holds your text, and this harness's stop key would clear it.** Clear the box, or use the
  Clear button on the Keys board, then tap Stop again.
- **Collie cannot read this pane.** It does not press a key into a screen it cannot read. This also
  covers a screen where Collie cannot tell whether a turn runs.
- **The turn had already ended.** There was nothing to stop, so nothing was pressed.
- **This machine cannot stop from the phone yet.** Over a crew, the machine that runs the pane has an
  older Collie. Update it, then stop.

If no answer comes back from a crew machine in time, Collie says so. The Stop may have gone in, so
check the pane before you tap Stop again.

A Stop is always your tap. A WalkyTalky message, a hook, the command line and a queued action never
press one. Over a crew, the machine that runs the pane presses the key, reads the screen and sends
the receipt back through the lead.

A program that runs as a durable agent keeps the Stop it already had. It stops the turn it names,
with its own receipt, and it does not use the arm.

### Clear the box

The **Clear** button at the end of the chip row on the Keys board empties the harness's input box
in one tap, with no arm. Collie presses the harness's own delete key as often as the text needs,
reads the box again, and tells you in a notice above the belt whether the box is clear or why it was
not. The button is greyed when the box is empty, a dialog is open or the link is down, and if the box
does not empty Collie leaves what remains alone and does not press again.

After a Clear, the notice offers **Restore** for two minutes. One tap types the text back into the
box, as one line and without Enter, so nothing is sent. Restore goes away once you type in the box
again or open another pane. The bridge keeps the cleared text in memory with the Clear's receipt,
and never writes it to a log or to disk.

## Your own key presets

You can replace the Keys tray's **Presets** row in `keys.toml`, located next to `commands.toml`:

```bash
cp keys.toml.example ~/.config/collie/keys.toml
```

```toml
[[keys]]
scope = "claude"             # optional; omit for every pane
label = "Yes"
keys = ["Down", "Enter"]     # several chords go out as one batch
```

When a pane matches your defined rows, it displays only your presets instead of the default Ctrl
C/D/U/R/L/Z buttons ([ADR 0018](../.adr/0018-operator-command-rows-replace-the-catalog.md)). These
rows are yours as the operator and reach every phone. The pad above them (Esc, the arrows,
Enter/Tab/Space, the modifiers) is not set here: each phone arranges its own, see the next section.

Chords use herdr's syntax, not tmux's:

| key | chord | supported? |
| --- | --- | --- |
| Ctrl+C | `ctrl+c` (not `C-c`) | yes |
| Shift+Tab | `shift+tab` | yes |
| Ctrl+F7 | `ctrl+F7` | yes |
| Page Up | — | no |
| Home | — | no |
| End | — | no |
| Delete | — | no |

To verify, open a pane and tap **Keys → Presets** to view the new buttons. If Collie rejects a row,
check `journalctl --user -u collie -n 20` for the error details.

## Your own key pad

You can rearrange the Keys pad. Open **Keys** and tap the pencil beside the label:

1. Tap the pencil next to **Keys**. A tall sheet opens over the pane.
2. Drag a key to another place, or tap it and use the four arrow buttons.
3. Tap a dashed **+** to add a key in a free cell, or select a key and tap **Change** or **Remove**.

The pad is a grid of 7 columns. A key sits on one cell and can be wider (1, 2 or 3 columns) and taller
(1 or 2 rows). Select a key and tap **Width** or **Height** to resize it. It grows to the right and
down. A size that would cover another key, or leave the pad, looks dim, and tapping it tells you which
key is in the way. Collie never moves a second key for you. **Add row** puts a row at the bottom, up to
eight. Changes show in the dock at once. Collie keeps your pad in this browser, so a different browser
starts with the default pad until you share a layout into it. The default is the pad you had before,
with the Space bar three cells wide and Enter at the left end of the second row:

```
Esc    Tab    Shift  Ctrl   Alt    Up     ^C
Enter  Space (3 wide)        Left   Down   Right
```

Dragging a key moves its whole area. Drop it on a key of the same size and the two swap. Drop it on
anything else that is in the way and the target outline turns grey and dashed, a line says which key is
in the way, and the key goes back. An arrow button skips over keys in the way and stops at the next
place where the key fits; if there is none, it stays off.

A key sends a chord of up to three modifiers plus one key, for example Ctrl+Alt+Shift+T. It can also
send a short sequence of up to four steps, for example Ctrl+B and then C. A sequence goes out in
order as one call. In the key builder, pick **Character**, **Named** or **F keys** for those. Pick
**Modifier** to make a sticky Ctrl, Alt or Shift key like the ones on the default pad: tap it once to
arm the next key, again to hold it, a third time to let go. A modifier key stands alone, so it has no
steps and no name. Every key takes the same path as the built-in ones: it waits while the pane is
locked or offline, a key that can stop a program (Ctrl+D, Ctrl+Z, or a sequence with Ctrl+C) asks for
a second tap, and a key your multiplexer cannot send is grey.

| Control | What it does |
| --- | --- |
| Presets | Default, Claude Code, Prefix (Ctrl+B), Vim, Navigation. Each shows a preview and asks before it replaces your pad. |
| Share: Copy layout | Puts a short code on the clipboard. On plain http, select the code and copy it by hand. |
| Share: Import layout | Paste a layout code someone shared. Collie checks it, shows a preview and asks before it applies. |
| Restore default | Brings back the original pad, after a preview. |

Codes from earlier versions still import, with every key one cell. If Esc, Enter or an arrow is not
on your pad, a quiet line says so, with **Put back**. The Prefix (Ctrl+B) preset sends the `Ctrl+B` prefix, so it
fits a tmux running inside the pane. The Navigation preset has Home, End, PgUp and PgDn, which Herdr
cannot send, so they are grey on a Herdr pane
([ADR 0092](../.adr/0092-the-keys-pad-is-a-board-you-arrange.md)).

## Keyboard shortcuts

On a desktop browser you can drive Collie from the keyboard, the way you drive Herdr: one prefix
key, then one action key. You change the keys in `shortcuts.toml`, next to `keys.toml`:

```bash
cp shortcuts.toml.example ~/.config/collie/shortcuts.toml
```

```toml
[keys]
prefix = "ctrl+b"                    # the default
new_tab = ["prefix+c", "ctrl+alt+c"] # several bindings for one action
zen_mode = ""                        # unbind
```

The `[keys]` table is named like Herdr's, so you can copy a block from your Herdr file. Every
value is a string or a list of strings. Your value replaces that action's default whole. `""` or `[]`
unbinds the action. The example file lists every default as a commented line.

- The prefix is `ctrl+b` by default. Press it twice to send `ctrl+b` to the pane.
- A binding is `prefix+<key>`, or a direct chord such as `ctrl+alt+c`. A direct chord needs a
  modifier.
- The browser owns a few chords, such as `ctrl+w`, `ctrl+t`, `ctrl+n`, `ctrl+tab` and `ctrl+l`. A
  direct binding on one of them is refused. The full list is in
  [Keyboard shortcuts](keyboard-shortcuts.md#keys-the-browser-keeps).
- A bad line is dropped and the rest of the file loads. The shortcut list names each dropped line and
  the reason, in a note at its foot. `collie config check` and `collie doctor` name the dropped lines too.
- A Herdr name that Collie spells differently, such as `new_workspace`, is dropped too. The list
  says which Collie name to write.

The bridge re-reads the file when it changes. Reload the page to pick it up. Open the
[shortcut list](terminology.md#shortcut-list) with the prefix, then `?`, or from
Settings, Keys and touch, Keyboard shortcuts. [Keyboard shortcuts](keyboard-shortcuts.md) has every action
with its default keys, the key grammar and the Herdr names.

## Your own quick replies

You can customize the Quick dock phrases in `quick-replies.toml`:

```bash
cp quick-replies.toml.example ~/.config/collie/quick-replies.toml
```

```toml
[[replies]]
scope = "claude"             # optional; omit for every pane
title = "confirm"
items = ["yes", "no"]        # sent verbatim, one per button
```

When a pane matches your rules, your groups replace the default ones
([ADR 0018](../.adr/0018-operator-command-rows-replace-the-catalog.md)). The default phrases are
English (`yes`, `commit and push`, `drastically simplify`).

Use this file to run in other languages, or to send words like `approve` to specific harnesses.
Setting `scope = "shell"` targets standard shell panes, which otherwise only receive `y`/`n`.

To verify, open a pane and tap **Quick** to see your groups. If a row fails to load,
`journalctl --user -u collie -n 20` prints the error.

## Your own launchers

One tap runs a command you declared, in `launchers.toml` next to `keys.toml`:

```bash
cp launchers.toml.example ~/.config/collie/launchers.toml
```

```toml
[[launchers]]
command = "htop"             # required; the shell line, typed verbatim into the fresh shell
label = "Top"                # optional; defaults to the first word of command
# cwd = "~/dev/collie"       # optional; absent means "here" — see below
```

Where the row opens depends on where you start it, not on the row. From the **New page** (Shell,
then the row in the Command select), Start creates a new Space named after its folder, and the
row's label names the tab. From a **pane** — the switcher sheet you reach by
swiping up — a tap opens a new **tab in that pane's own Space**, beside it, named after the row.
If you later rename that pane from the phone, a tab that holds only that pane takes the new name too. A tab with more panes keeps its name.

Either way the bridge types the `command` into the fresh shell and sends Enter. The command owns
its own lifetime: one that closes itself takes the Space or tab with it, and `htop` stays until you
quit it.

`cwd` is where that new Space or tab opens. Give a row a fixed folder (as `htop` does above) and it
wins wherever you tap the row.

Leave it out and it means "here": the dashboard opens it in your home dir, a pane opens it in
*that pane's own* cwd — one cwd-less row follows you around your checkouts instead of always
landing at the top of one.

This file and the rows added from a phone (below) are the allowlist. `POST /api/launch` accepts
only a `command` that matches one of those rows exactly, an agent id from the machine's own list (the
machine types that agent's command itself), or a plain shell. A phone names a row and never sends a
line. Changes apply immediately without a restart, but an already-open tab re-reads the rows only on
its next load.

Two optional keys tell the phone more about a row:

```toml
[[launchers]]
command = "claude-danger"
label = "Claude Code, no prompts"
# The agent that reads the row: it is listed under Agent with that agent's mark.
harness = "claude"
# The line skips permission prompts, but an alias hides its flags.
no_prompts = true
```

One more optional key, `token = true`, lets a program with a `control` token start the row
([Start and stop a session](tokens.md#start-and-stop-a-session)). It is false when left out, and the
phone's own launches ignore it. A marked row with a fixed `cwd` starts only there.

Your rows appear in four places:

- **On the New page** (tap **+ New** on the dashboard). The switch at the top reads **Agent** | **Shell**.
  A row with `harness` is in the **Agent** select. A row without `harness` is in the **Command** select,
  which is the select under **Shell**.
- **In the New tab sheet** behind a workspace's **+** (below). Agents first, then commands.
- **In a Launch section on the dashboard.** It folds like Spaces.
- **In a Launch section in the switcher sheet** (swipe up from a pane).

On the New page a cwd-less row runs in the folder you name there, and a row with a fixed folder shows
that folder in place of the field. A row never starts in a worktree; pick an agent or Shell for that.
A row with a fixed folder shows it, shortened under home; a cwd-less row says "here" in the switcher
(the dashboard already implies home, so it says nothing there). Declare no rows and neither section
appears.

On a crew (several machines, one phone-facing lead), the lead's rows are the crew's rows. The New
page offers them on every machine you pick, and a tap starts the row on the machine you picked. The
lead sends the row to that machine over the crew link, and only the lead can: a machine refuses a row
that a phone sends to it directly. A machine's own `launchers.toml` still works. Its rows are that
machine's additions, and on the same `command` its own row wins, with its own `cwd`.

Each row is checked where it would run. A row whose agent is not installed there reads unavailable,
"not installed". A row with a fixed `cwd` that does not exist there reads unavailable, "no folder".
A `~` in a `cwd` is the home folder of the machine that runs the row. A machine that runs a Collie
from before this rule lists the lead's rows without the folder check, and refuses to start one until
it updates ([Upgrading](upgrading.md#launcher-rows-in-a-crew)).

The **Agent** select on the New page is Collie's own list: Claude Code, Codex, opencode, pi, omp,
Grok, Hermes, Kiro, Muse, Antigravity and dsh-TUI. Kiro starts with its tool permissions left as you set
them. An agent that is not on the machine's login `PATH` stays in the list, disabled, marked "not
installed". For another terminal agent, declare a row for it as above: it shows in the **Command**
select under **Shell**, starts in a pane like any command, and Collie shows no status for it.

MiniMax Code (`mcode`) is in the list as an experiment: it works where the multiplexer names an `mcode` pane, today the Herdr core.

To verify, reload the dashboard and look under the herd. If a row fails to load,
`journalctl --user -u collie -n 20` prints the error.

### A new tab from the plus

The **+** at the end of a workspace's tab row, and the **+** on a workspace heading of the dashboard,
open the **New tab** sheet for that workspace. Its title names the workspace, and the line under it
shows the workspace's folder.

The sheet lists that machine's agents, then its command rows, in the New page's order. An agent that
is not installed there stays in the list, dimmed, with its reason. A row with a fixed `cwd` says where
it always runs. On a crew, a lead's row on a member says **Lead**.

A tap opens the row as a new tab in that workspace, in its folder, and the phone steps into the new
pane. A row with `no_prompts` asks before its first start, as on the New page. **Just a shell** is last: it opens the
plain shell the **+** opened before. **More options** opens the New page for that workspace, for
another folder, a worktree or a one-off line.

A machine with nothing to start beyond a shell (no agent installed, no row) shows no sheet: the **+**
opens the shell at once. So does a dashboard heading that lists only a worktree's panes. On a large screen the tab row's **+** still opens a shell, and the space
header's **New agent in this space** opens the New page.

### Launchers added from a phone

A phone can add its own rows. They are kept in the lead's state folder, in `launchers-added.json`,
never in `launchers.toml`. On a crew a row you add is the crew's row, not one machine's: it shows on
every machine, whichever machine the New page had picked. Add, Rename and Remove are always answered
by the lead. The deputy keeps a read-only copy of the lead's rows and serves them if it takes over
([The deputy](crew.md#how-a-crew-is-wired)). A solo install is its own lead.

On the New page, tap **Add your own** under the **Agent** select or under the **Command** select.
It opens the page `/new/add`. The machine chosen on the New page stays where the first run lands. Pick **Agent** or **Command** at the top.
An agent has two ways: a **recipe** (a harness, option chips, and the exact line Collie will type)
and **Write a command**. A command row is always written by hand. **Add** returns to the New page
with the new row chosen. Below the form, **Added for the crew** lists every row a phone added on
the lead, with **Rename** and **Remove**, and the rows from `launchers.toml` with a lock and no
actions. A row that a member held from before this rule stays on that member and shows without
**Rename** or **Remove**. **How adding works** opens a short explainer with the lead's `launchers.toml`
path and an example row you can copy.

```toml
[phone]
adds = true          # default true: a phone may add rows built from a recipe
free_text = false    # default false: a phone may also add a line typed by hand
run = true           # default true: a phone may run a one-off command, and run it again from history
```

Put the `[phone]` table anywhere in `launchers.toml`. A value that is not `true` or `false` reads
as `false`. The bridge enforces the switches: a refused add changes nothing, and a row a switch
turns off stops starting at once. The row stays in the file, so turning the switch back on restores
it.

A **recipe** is an agent plus option chips from the bridge's own table, for example Claude Code and
"Skip permission prompts". The phone sends only the ids, and the bridge builds the line. Every chip
was read off that agent's own `--help`:

| Agent | Option | Adds |
| --- | --- | --- |
| Claude Code | Skip permission prompts | `--dangerously-skip-permissions` |
| Claude Code | Plan mode | `--permission-mode plan` |
| Claude Code | Model: opus, Model: sonnet | `--model opus`, `--model sonnet` |
| Claude Code | Continue last | `--continue` |
| Codex | Skip approvals and sandbox | `--dangerously-bypass-approvals-and-sandbox` |
| Codex | Never ask | `--ask-for-approval never` |
| Codex | Read-only sandbox, Web search | `--sandbox read-only`, `--search` |
| opencode | Auto-approve, Plan agent, Continue last | `--auto`, `--agent plan`, `--continue` |
| pi | Continue last, Thinking: high | `--continue`, `--thinking high` |
| omp | Continue last, Thinking: high | `--continue`, `--thinking=high` |
| Grok Build | Always approve, Continue last | `--always-approve`, `--continue` |
| Antigravity (agy) | Skip permission prompts, Plan mode, Continue last | `--dangerously-skip-permissions`, `--mode plan`, `--continue` |
| Muse Code | Yolo mode, Never ask, No question prompts | `--yolo`, `--approval-mode never`, `--disable-request-user-input` |
| MiniMax Code (mcode) | Continue last, Programmatic Tool Calling, Mode: lightweight, Mode: standard | `--continue`, `--ptc`, `--mode lightweight`, `--mode standard` |

A **free line**, such as an alias like `claude-danger` or a plain `htop`, is possible only with
`free_text = true`. Without it, **Write a command** shows one disabled row, "Turned off on" the
machine, and **Add** stays off. With it, **Check the line** shows the line with every hidden
character written as its code (for example `⟨U+200B⟩`) before **Add** turns on. It is at most 200 characters, and the bridge refuses a control character, a line
or paragraph separator and a bidi control in it, both when it is added and each time it is read.

The lead keeps at most 20 added rows. If a row has the same line as a row in `launchers.toml`, the
row in `launchers.toml` wins. Each added row records the paired device that added it. Revoking that
device removes its rows, from the phone or with `collie devices revoke`, and the audit log records
every add, rename and removal.

> **Caution.** A row that skips permission prompts carries a "No prompts" badge. Each device asks
> once before it first starts that row, and shows the command, the folder and the machine. Set
> `adds = false` on the lead to turn off every phone-added row.

### Profiles

Keep a second login of one agent beside the first, and pick it when you start a session. Open
**Settings**, then **Profiles**. With no profile added, nothing else changes.

A profile is a named folder that holds one login at a time. Each agent has a **Default** profile: its
normal folder, started with nothing set. Add a profile in one of two kinds:

- **Shared** (Claude Code only): Collie makes a new folder, `~/.claude-<name>`, and links the default
  folder's setup and history into it. Your sessions, `/resume`, skills, commands, plugins, hooks,
  `settings.json`, `CLAUDE.md` and the prompt history stay one set. Only the login and the agent's
  per-profile state are the profile's own.
  The shared profile also reads the Default folder's `settings.json`. A key helper, an environment block
  or a forced organisation in that file applies to the shared profile too. Use an own folder when the
  two logins must not share settings or history.
- **Own**: a folder you already use, taken as it is. Collie writes nothing into it. A folder that does
  not exist yet is made empty.

| Agent | What picks the folder | Kinds |
| --- | --- | --- |
| Claude Code | `CLAUDE_CONFIG_DIR` | Shared, Own |
| Codex | `CODEX_HOME` | Own |
| pi | `PI_CODING_AGENT_DIR` | Own |
| Grok | `GROK_HOME` | Own |

To sign in, start a session with the new profile. The agent shows its own sign-in in the pane:
Claude Code asks for a theme and then the login method, Codex offers a browser sign-in or a device
code, pi says to run `/login`, and Grok shows a code to approve in a browser. The first start of a new
Claude Code profile asks for a text style before the sign-in. Open Keys and press Enter to keep the one
it suggests. Some sign-ins need a browser on that machine. Claude Code and Grok also try to open that
page in a browser on the machine that runs the bridge.

A Claude Code profile shows who is signed in: the email under the profile's name in the list, and on
its page the full address with the plan, for example "Max". The bridge asks Claude Code itself, with
`claude auth status` run with the profile's folder, and reads only the sign-in flag, the email and the
plan from its answer. It opens no login file for this. It asks only where Claude Code has run before,
that is where its state file `.claude.json` exists. Any other profile reads "Not signed in" without
asking, so the command creates no files in a profile Claude Code has never started in. The answer is
kept in memory and shown on the phone only, and it is not written to disk or to the audit log. An
answer older than a minute is shown at once and checked again in the background. **Sign in again** on a profile that is signed in starts
`claude /login`, which opens the login menu. Codex, pi and Grok do not say which login they hold, so
their profiles show no email.

A sign-in session started from the Profiles page does not start in your home folder. It starts in an
empty folder of Collie's own, `sign-in` in the instance's state folder (`~/.local/state/collie/sign-in`
unless `COLLIE_STATE_DIR` moves it). The agent may still ask whether you trust that folder. Either
answer is fine for a sign-in.

The New page lets you pick the profile for an agent and for a row you built from its options. A row
you wrote by hand starts as you wrote it. A Claude Code session started from a desktop terminal with
the profile's line (shown on the profile's page) gets the profile's tag too, once its hooks report
the folder.

A shared Claude Code profile keeps three things per profile, because Claude Code keeps them in the
profile's own `.claude.json`: project trust, MCP servers added with `claude mcp add`, and the theme.
A link Collie could not make, because the profile folder already holds that name, is listed on the
profile's page. Collie never replaces it.

The history of an own folder is found with no restart and no `.env` line. An own Claude Code folder
may have no Collie hooks yet; its page says so and shows the line that installs them.

**Remove** forgets the profile's name only. The folder, its links and its login stay.

#### Change the login of a profile

When one login has run out of usage and another has some left, you can move a profile to the other
login without a new session. Open the profile's page and tap **Change login**. In a session, tap the
session's name and then **Change login**: it opens the same page for the profile that session runs
under. The page shows who is signed in now and, for Claude Code, how many sessions of the profile run.

**Change login** starts the agent's own sign-in for the profile's folder, in the same way as **Sign in
again**. The phone shows the agent's sign-in screens as cards. Pick the login method, tap **Open
sign-in page** to sign in with the other login in your browser, and paste the code into the
**Sign-in code** field. The button opens only the agent's own sign-in address; any other address is
shown as text to copy. Then go back to the Change login page and tap **Finish**. Collie closes the
sign-in session, asks the agent who is signed in, and shows the result. When the list already shows a
new email, the page finishes by itself.

- **Claude Code**: running sessions of the profile continue on the new login from their next message.
  Claude Code itself loads a changed login before each request, so no session needs a restart and each
  keeps its conversation.
- **Codex, pi and Grok**: the new login is used by sessions you start after the change. Start a new
  session to use it.

The old login stays until the new sign-in succeeds. If you cancel, enter a wrong code or leave the
sign-in, the profile stays signed in as before, and the result says "Still signed in as" with the
same email. The sign-in address and the code are not stored, logged or sent anywhere else. The
agent writes the new login into the profile's folder; Collie does not open that file.

On a crew member's session there is no **Change login** row, because profiles are per machine. Change
the login on the member's own Collie.

> **Note.** Profiles are per machine. A crew member's profiles are its own, and the New page reads
> the profiles of the machine you start on. Windows offers no profiles yet.
>
> On tmux and zellij, the first start of a new Claude Code profile shows the terminal view, not the
> sign-in card, until the agent has signed in. Type the code with the keys there. The phone treats that
> text as an ordinary message.

### Use several accounts of one agent

Two Claude subscriptions, a work and a personal Codex, a second set of pi providers: give each
account its own launcher row. Each row starts the agent with a different folder for its login and
settings. Collie does not switch accounts. The agent keeps the login in the folder you name.

```toml
[[launchers]]
command = "CLAUDE_CONFIG_DIR=~/.claude-work claude"
label = "Claude Code, work"
harness = "claude"

[[launchers]]
command = "CODEX_HOME=~/.codex-work codex"
label = "Codex, work"
harness = "codex"

[[launchers]]
command = "PI_CODING_AGENT_DIR=~/.pi-work pi"
label = "pi, work"
harness = "pi"

[[launchers]]
command = "omp --profile work"
label = "omp, work"
harness = "omp"
```

Collie types the `command` into a fresh shell, so a leading `VAR=value` sets the variable for that
one program, as it does in bash, zsh and fish. The `harness` key lists the row under **Agent** with
that agent's mark. Your plain **Claude Code** entry keeps the default account, so a personal login
needs no row.

| Agent | What separates the accounts | Sign in, once per folder |
| --- | --- | --- |
| Claude Code | `CLAUDE_CONFIG_DIR=<folder>`, the way Anthropic documents several accounts | `/login` in the pane |
| Codex | `CODEX_HOME=<folder>` | `codex login` in a shell with `CODEX_HOME` set |
| pi | `PI_CODING_AGENT_DIR=<folder>`, which moves settings, sessions and login | `/login` in the pane |
| omp | `--profile <name>`, or `OMP_PROFILE=<name>` | `/login` in the pane, or `omp login` |

To sign in, start the row once and run the sign-in in its pane. Each folder asks one time. After
that, the row starts signed in. The sign-in is the agent's own flow, and some need a browser on that
machine.

A running session keeps its account. To use the other account, start a new session from the other
row.

Three more things need to know the folder, because the bridge reads its own environment and not a pane's:

- **Chat history.** Collie finds a session's log under the default folder. For another folder, add
  its logs to the bridge's `.env`, with absolute paths, then restart that Collie instance. For
  Claude Code the setting is `COLLIE_TRANSCRIPT_ROOT=/home/you/.claude/projects,/home/you/.claude-work/projects`.
  Codex takes `COLLIE_CODEX_ROOT` (`/home/you/.codex-work/sessions`). pi and omp take `COLLIE_PI_ROOT`
  with the `sessions` folder of each home. Each setting replaces the default list, so name the
  default folder too.
- **Claude Code hooks.** Run `CLAUDE_CONFIG_DIR=/home/you/.claude-work collie hooks install claude`
  once per folder ([Terminals](multiplexers.md#collie-writes-hooks-into-claudes-own-settings)).
- **The 5-hour and 7-day windows** of a Claude Code pane are the ones its wrapped statusLine reports,
  kept apart per folder once the hooks in that folder report it. Collie reads no login
  ([Usage windows](#usage-windows)).

### Reaching a durable agent (experimental)

Each durable agent an instance runs beside its terminal is one entry in `sources.json`, written by
`collie durable attach` ([Durable agents](durable-agents.md#attach-a-durable-agent)). The first three
variables below are the older form, for a durable-only instance (`COLLIE_MUX=durable`) that drives
one durable agent, named `default`. Set the socket, or the URL with its token, never both.

| variable | example | what it means |
| --- | --- | --- |
| `COLLIE_DURABLE_SOCKET` | `/run/user/1000/durable/session.sock` | the durable agent's private Unix socket on this machine. Absolute, at most 103 bytes, mode `0600` |
| `COLLIE_DURABLE_URL` | `https://durable-member.example.com` | the address of a durable agent you deployed behind TLS. `https://` only, or `http://127.0.0.1:<port>` for a durable agent on this machine. At most 2048 bytes, no query |
| `COLLIE_DURABLE_TOKEN` | `your-32-byte-random-token-here` | the bearer token sent with every request to the URL. At least 32 bytes. A file holding it must be mode 600, and Collie never prints it |
| `COLLIE_PROGRAMS` | `off` | the kill switch for durable agents. The bridge ignores `sources.json`, logs one line and registers no durable agent, so the phone shows no Durable agents section. `collie doctor` and `collie durable list` say durable agents are off. Unset it, then `collie restart`, to bring them back. It does not turn off the env form above |

Both set, a URL without a token, or a token without a URL is a config error: the instance starts
and shows the durable agent as unreachable with that reason. Over https every poll is a billed request,
so Collie polls every 2 s while a phone watches and every 10 s otherwise.
[Durable agents](durable-agents.md#two-ways-to-reach-a-durable-agent) says what each way keeps out, and what
it does not.

### Starters from a durable agent (experimental)

A durable agent lists its starters on the New page that you open from it, under
**New conversation**. A starter is a named way to begin a conversation, such as a code review. It
takes no text: you tap it, and the durable agent decides what to start. The new conversation opens as a
pane. A tap repeated with the same request id opens the same conversation and starts nothing new,
and if the durable agent does not answer, **Try again** sends the same request id. A durable agent that cannot
be reached lists no starters. This is experimental and may change in any minor release.

### One-off commands and their history

A phone can also run a command that is not a launcher, once. Collie opens a shell in the folder you
name and types the line there, the same way it starts a launcher row. The line follows the same rule
as a free line: at most 200 characters, and no control, separator or bidi character. A one-off command
never starts on a new branch.

This is on by default, because a paired phone can already open a shell and type into it. Set
`run = false` in the `[phone]` table to remove the shortcut on that machine.

On the New page, switch to **Shell**. The **Command** select then ends with two additions: a
**Recent** group, which lists the lines in that machine's history, and **Type a command…**. Pick
**Type a command…** and a text field appears right under the select. Type the line and tap **Start**
(or the return key, which reads **Go**). The line above **Start** says what runs and where, for
example "Runs `htop` in ~/projects on desk". The worktree switch stays off for a one-off line.

Before the first run, Collie asks the machine to check the line. The check runs nothing and keeps
nothing. If the line carries a flag that skips permission prompts, such as
`--dangerously-skip-permissions`, this phone asks once before it starts, the same as for a row with
the "No prompts" badge. If the line breaks the rule above, a notice says why and nothing runs.

Pick a line from **Recent** to run it again. The **Folder** field fills with the folder that line last
ran in, unless you changed the folder yourself. While a line from **Recent** is chosen,
**Remove from history** and **Clear history** show under the select. **Clear history** asks first.
The **Again** row at the top of the page repeats a one-off run too. With `run = false`, the lines in
**Recent** stay in the list but are disabled, and **Type a command…** is gone. A machine older than
1.19.0 shows neither.

Each command that started is kept in that machine's state folder, in `commands-recent.json`. The file
keeps at most 12 lines, newest first, with the folder each one last ran in. Running a line again moves
it to the top. A line that seems to carry a secret, such as `TOKEN=abc deploy`, a URL with a
password, or a word like `token`, `secret` or `password`, still runs but is not kept. You can remove
one line, or clear the list, from the phone. With `run = false` the list
is still shown, but nothing in it starts. In a crew, each machine keeps its own list, and nothing is
copied between machines.

The list is not a permission. Starting a line from it is a new one-off run, which needs a paired
device, so unpairing or revoking a device leaves the list as it is. The audit log records the first
word of a one-off command and its length, never the whole line, because a line can hold a secret you
typed.

## Your own typefaces

The interface font is a per-device setting. Under **Settings → Look and feel → Typeface**, you can choose between
System, Space Grotesk, Aldrich, IBM Plex Sans, Geist, Atkinson Hyperlegible Next (the default) and Nunito. A
[theme](themes.md) that names a face writes it here once, when you pick the theme. You can add custom fonts in
`theme.toml`:

```bash
cp theme.toml.example ~/.config/collie/theme.toml
mkdir -p ~/.config/collie/fonts
cp departure.woff2 ~/.config/collie/fonts/
```

```toml
[[font]]
family = "Departure Mono"    # the picker's label AND the CSS family
file   = "departure.woff2"   # a bare name inside fonts/, woff2 only
weight = "400 700"           # optional
```

Custom fonts append to the built-in list rather than replacing it
([ADR 0148](../.adr/0148-a-theme-names-words-never-drawings-and-the-device-choice-wins.md)), unlike the behavior in
`commands.toml` and the other configuration files. Because fonts do not trigger actions, there is
nothing to shadow.

They appear below the shipped entries, and each client device selects its own.

Three behaviors to note:

- **Layout shift on first load.** Custom fonts lack metric-matched fallbacks, which causes a minor
  layout shift during initial load. Built-in fonts avoid this because their fallbacks are generated
  at build time.
- **Cold-load delay.** A cold load fetches the file with a brief delay; a cached client paints
  immediately.
- **Chrome only.** The selected font applies only to Collie's chrome. The terminal mirror,
  transcript, and rendered markdown retain their own typography.
- **Live on next reload.** Changes do not require a restart, taking effect on the next page reload.
  Invalid configurations log errors visible via `journalctl --user -u collie -n 20`.

## A project's own picture

A repository can name its own picture in a `collie.toml` at its root, and the phone shows it in
place of the agent's logo for every session that works in that repository.

```toml
# collie.toml, in the repository root
[project]
icon = "assets/logo.png"
```

The picture replaces the logo on the session's row, on the dashboard, in the sidebar, open or
closed, and beside the session's name at the top of the session. A small agent logo sits in its
corner, so you still see which agent runs there. The Collie mark is never replaced.

A push about that session shows the picture as its icon, the small square beside the title. A
session with no picture keeps the Collie icon. Chrome on Android and desktop Chrome and Firefox
show it. Safari always shows the site's own icon, so there the push stays as it was.

> **Note.** The file can change what Collie shows and nothing else. It never adds a command, a
> launcher, a key or a hook, and a table with such a name is ignored
> ([ADR 0160](../.adr/0160-a-repository-file-changes-what-collie-shows-and-nothing-else.md)).

| Rule | Value |
| --- | --- |
| Which file | The nearest `collie.toml`, from the session's folder up to the repository root |
| Outside a repository | Only a `collie.toml` in the session's own folder |
| Linked worktree | Its own tree first, then the main checkout |
| Workspace of repositories | A repository with no file takes the enclosing repository's, up to 4 levels |
| File size | At most 16 KB, UTF-8 TOML, a regular file (no link) |
| `icon` | A relative path with `/`, inside the repository, no `..`, not under `.git`, no link |
| Picture type | PNG, JPEG or WebP, read from the first bytes; no SVG, GIF or animation |
| Picture size | At most 256 KB, each side 64 to 1024 pixels |

A table or key Collie does not know is ignored, never an error. Run `collie doctor` in the
repository to see which file speaks for that folder, what it ignored, and whether the picture
passed. A repository that holds other repositories as folders, such as a workspace, can name one
picture for all of them: a member with no `collie.toml` of its own takes the workspace's, and
`collie doctor` says so. A member that wants no picture puts its own `collie.toml` with no `icon`:
the nearest file wins and names none. A changed picture shows within a few seconds and fades in.

`icon` stays a text path for good. A later release that lets the file say more adds a new key,
and never changes what `icon` takes.

To turn the pictures off on one phone, open **Settings → Look and feel → Project pictures**. To turn
every repository's file off on a machine, set this in the instance's `.env` and restart Collie:

```bash
COLLIE_PROJECT_FILES=0
```

The config file takes the same switch as `project_files = false` under `[access]`.

## Your own cache rules

Use `cache-rules.toml` to change a prompt-cache lifetime that your provider changed.

```bash
cp cache-rules.toml.example ~/.config/collie/cache-rules.toml
```

Collie ships one rule per harness and provider. Collie read each rule from a vendor page on a
recorded date. A vendor can change that value without notice. A gateway, a proxy that sits between
your agent and the vendor, can change it too. Use this file to override values until Collie ships an
update.

```toml
[[rule]]
id = "claude.api"
ttl_seconds = 3600
source_url = "https://platform.claude.com/docs/en/build-with-claude/prompt-caching"
retrieved = "2026-09-12"
note = "our gateway sends ttl 1h on every request"
```

Collie keeps a row only when all four rules hold. `id` must name a shipped rule. `ttl_seconds` must
be an integer from 1 to 86400. `source_url` must be a non-empty string. `retrieved` must parse as a
valid `YYYY-MM-DD` date, and it must not be later than today. Invalid rows are dropped and logged.
The rest of the file still applies.

Two more rules decide what a file means. Two rows with the same `id` are not an error: the later row
wins. A `note` you write as an empty string drops the whole row, so leave the field out instead.

A row binds at the tier rule, the one its `id` names. The per-model split under that tier moves with
it, so one row covers every model on that tier.

> **Note.** You may change a number. You may not remove its source page or retrieval date. The rule
> catalog requires both fields.

`collie doctor` checks three items. `cache-claims` warns when nobody has re-checked a shipped rule in
180 days. `cache-rules` names every dropped row and the reason it was dropped. `cache-env` flags when
you set `ENABLE_PROMPT_CACHING_1H` or `FORCE_PROMPT_CACHING_5M` in your shell. The bridge runs as a
separate service and cannot read your agent's environment. Mirror these Claude Code variables here so
the bridge can read them.

These are the rule ids you may write.

| rule id | what it covers |
| --- | --- |
| `claude.subscription` | Claude Code on a Claude subscription, Pro or Max |
| `claude.api` | Claude Code on an API key or a third-party provider |
| `codex.subscription` | Codex CLI signed in with a ChatGPT plan |
| `codex.api` | Codex CLI on an OpenAI API key |
| `pi.anthropic`, `opencode.anthropic` | pi or opencode talking to Anthropic |
| `pi.openai`, `opencode.openai` | pi or opencode talking to OpenAI |
| `pi.google`, `opencode.google` | pi or opencode talking to Google |
| `pi.unknown`, `opencode.unknown` | pi or opencode on an upstream that documents no TTL |

## The prompt-cache countdown

A chip on each agent pane shows how long that agent's prompt cache stays warm.

Every supported harness caches the current conversation. Harnesses charge lower rates while that
cache stays warm. The chip counts down idle time since the agent's last request. It does not track
total session age. Each new request resets the timer.

The chip's hourglass carries the state in one of three colours, and the number beside it stays grey.
The hourglass is green while the window is wide, red during the final quarter of it, and blue once
the window expires or a turn pays the full rate. The chip says `cold` in the blue state, and `<1m`
instead of seconds when under one minute remains.

Some actions drop the cache while time is still left: a `/model` switch to another model, an effort
change, a compaction, and `/reload-plugins --force`. The chip turns blue as soon as Claude Code writes
the action to its transcript, and the sheet names the action. opencode reports a compaction and a
model change the same way.

The chip sits at the right end of the pane header's second line, after the pane's workspace. On a
crew the machine's name sits beside it, on the same line. Tap the chip to view the underlying rule:
the rule id, the vendor source page, and the retrieval date.

> **Note.** Values are vendor claims with recorded dates, not live measurements, unless marked
> **measured**. Claude Code writes cache windows directly to its transcript, so Claude panes are
> usually measured.

Some panes show no chip. This is expected. A pane shows a chip only after its agent completes one
turn. Collie makes no assumptions before measurement. A pane shows nothing if its harness lacks a
journal adapter, or if its vendor publishes no lifetime data.

Collie can also send push alerts to a phone before a cache expires. One variable controls the timing.

| var | default | meaning |
| --- | --- | --- |
| `COLLIE_CACHE_WARN_SECONDS` | `300` | how many seconds before a watched pane's cache expires the push goes out; floor 30, ceiling 3600 |

This setting controls only the push alert. It does **not** control when the chip turns red. The
red threshold is fixed at one-quarter of each rule's TTL. The push itself fires at whichever is
shorter, this setting or half the pane's own cache lifetime, so a five-minute cache (Codex,
OpenCode, pi, omp) warns about two and a half minutes before it goes cold, even though that is
less than the configured 300 seconds. To enable warnings for specific panes or all panes, see
[voice-and-push.md](voice-and-push.md#which-alerts-collie-sends).

## Attachments

The paperclip beside the message box uploads a file to the host and puts its path in your message.

```bash
# in your .env
COLLIE_MAX_UPLOAD_MB=25              # default 10, floor 1, ceiling 512
COLLIE_UPLOAD_EXTRA_TYPES=rb,ex,zig  # bare extensions, no dot
```

Collie saves the file under `<state-dir>/uploads` with owner-only permissions and appends its
absolute path to your draft. The agent reads it from that path, because a terminal cannot take a
pasted file. Uploads are swept 48 hours after they are written.

To mark up a photo before you send it:

1. Pick a photo with the paperclip, or paste one into the message box.
2. Look at the preview sheet that opens.
3. Tap **Edit** to open the tools, or tap **Attach** to send the original as it is and stop here.
4. Use **Crop**, **Draw**, **Circle** or **Arrow** on the photo.
5. Tap **Undo** or **Redo** to step through your changes, or **Reset** to start over.
6. Tap **Use this image**.

The photo joins your draft as a thumbnail, and its marker, such as `[Image #1]`, stands in your text.
A tap on the thumbnail opens the tools again. The edited photo then takes the place of the first one
under the same number. **Cancel** closes the sheet and attaches nothing.

**Use this image** with no change sends the original, the same as **Attach**. A photo you changed
goes up as a JPEG when it came as one, and as a PNG otherwise. A photo the browser cannot show
attaches as it is, with no error. A browser with no canvas skips the sheet and attaches the photo as
it is, and its thumbnail has no tools.

You can also type the full path of a picture on the agent's machine into a message to Claude Code,
for example `/home/me/shots/bug.png`. Claude Code attaches such a file itself when it exists. Collie
never opens or checks a path you typed. It sends the message when the input box shows every picture
path as an image, or shows none of them as an image. A message with a path to a picture that exists
and a path to one that does not stays unsent, and Discard and Replace are offered as for any message
that did not go.

| Setting | Default | What it does |
| --- | --- | --- |
| `COLLIE_MAX_UPLOAD_MB` | `10` | Largest file accepted, in whole megabytes. Out of range or not a whole number falls back to the default and logs a warning. |
| `COLLIE_UPLOAD_EXTRA_TYPES` | *(empty)* | Extra text types to accept, beyond the list below. Comma-separated bare extensions; a leading dot is forgiven and anything that is not letters and digits is dropped with a warning. |

Three kinds of file are accepted, and they are checked differently.

**Images** are identified by their signature bytes, never by their name or their declared type:
`png`, `jpg`, `gif` and `webp`. SVG is refused on purpose, because it is script-bearing markup
rather than a picture.

**PDF** needs both: a `.pdf` name and the `%PDF-` signature at the start of the file. Anything else
named `.pdf` is refused.

**Text** is identified by its extension, with the bytes as a veto: a file whose first 4 KB contain a
NUL or a stray control byte is refused whatever it is called. The shipped list is `md`, `markdown`,
`txt`, `json`, `jsonl`, `yaml`, `yml`, `toml`, `csv`, `tsv`, `log`, `xml`, `html`, `htm`, `css`,
`js`, `jsx`, `mjs`, `cjs`, `ts`, `tsx`, `py`, `go`, `rs`, `sh`, `bash`, `sql`, `diff` and `patch`.

> **Note.** `COLLIE_UPLOAD_EXTRA_TYPES` adds text types only. An image or a PDF needs a signature to
> check it against, so there is no binary format you can add this way.

Raising `COLLIE_MAX_UPLOAD_MB` raises two other numbers with it. The bridge reads a whole upload into
memory before it can measure it, so a large cap plus several uploads at once is that much memory. And
the runtime's body limit applies to every route, not only the upload one, so a large cap lets a large
body reach any handler, where that handler's own limit then refuses it. Nothing is deleted before its
48 hours are up, so the uploads directory holds at most what was sent in two days. Raise the number
because you need it, not by default.

In a [crew](crew.md), both settings are per machine, and the machine that stores the file is the one
that enforces them. The lead refuses an oversize body before forwarding it, to save your uplink, but
it refuses it against its own number. Set the same values on every member, or a peer will refuse
what its lead let through.

## Favourite and recent folders

The New page lists the folders you started something in before, so you tap one instead of typing
a path.

Under the Folder field sit two lists for the machine the start goes to. **Recent** holds the last
8 folders something was started in, newest first. It counts only starts that worked and named a
folder, and it never lists your home dir, because a blank field already means home. A new branch's
own folder is not added, because it is a new checkout, not a place you return to.

You may also type a path. `~/projects` and `/srv/www` mean what they say. A name with no leading `/` or
`~`, such as `projects`, is a folder under your home, like `cd projects` in a fresh shell, and the
line above Start shows the full path (`~/projects`) before you tap. A path with `..` in it is refused.
The folder must already exist on the machine that runs the start, and it must be a directory. If it is
not there, nothing starts and a notice above Start says "There is no folder … on this machine." Collie
checks the folder only when you tap Start. On a crew, the machine you picked checks its own disk.

While you type, the folders on the chosen machine that match the text after the last `/` show under the
field, the names that start with it first, and a tap puts one in the field with a `/` at the end, so the
list then shows the folders inside it (Tab takes the first row on a desktop keyboard). Only folders under
your home are listed, never Collie's own state and config folders, so a path outside home lists nothing,
`/tmp` too, which for a bridge that runs as a systemd service is its own private `/tmp`, not the host's.

A tap on a row fills the Folder field and starts nothing, so you can still change the choice above. The star
beside a row moves it to **Favourites**, up to 12, in the order you starred them. A second tap on the
star moves it back to the top of Recent.

**Browse** sits under the two lists. A tap on it lists the sub-folders of the folder in the field, or
of home when the field is blank. Tap a folder to go into it, and the field follows. **Up**, or a part
of the path above the list, goes back. A folder that is a Git repository carries a `git` badge.
**Use this folder** fills the field, like a tap on a Recent row.

When the field holds a path that does not exist, such as `~/src/plektra-`, Browse opens at the
nearest folder that does (`~/src`) and lists only the names that start with the rest (`plektra-`).
So typing in the field narrows the list. A path outside your home shows "Nothing to browse here".

Browse reads folder names only, under your home folder, with the limits of the Files view. It hides
dot-folders unless you type the dot, never lists `.git` or Collie's own state and config folders,
does not follow a link out of home, and shows at most 200 folders. It creates nothing, and it needs
a paired device, as Files does.

The list belongs to the machine, not to the phone. Each machine keeps its own in `folders.json` in
its state directory, `~/.local/state/collie/folders.json` unless `COLLIE_STATE_DIR` moves it. Every
device you use sees the same list, and the file appears only after the first start in a folder or
the first star. The same lists fill **Other folder** under **New worktree**, where they pick the
folder the branch's own folder goes in.

In a [crew](crew.md), each machine keeps the folders that exist on it, and the page shows the list
of the machine you picked. A machine that runs an older Collie has no list, and the page then shows
none for it. Browse lists the disk of the machine you picked too, and an older machine says it needs
an update.

## Secret masking

Collie masks known secret shapes in pane text before it reaches your phone.

```bash
# in your .env; the default is on
COLLIE_REDACT=off
```

| variable | default | what it does |
| --- | --- | --- |
| `COLLIE_REDACT` | `on` | Masks API keys, JWTs, PEM private keys, bearer tokens and `password=` values in the mirror, Chat, History, push notifications, file bodies in Files and diffs in Changes. `off` sends them as they are. |

In the config file this is `[access] redact`. The mask keeps the width of what it hides, so the
mirror's layout holds. It catches high-confidence shapes only; the limits are in
[Security](security.md#what-leaves-the-machine-is-masked).

In a crew, the lead also masks the text its members send, by its own setting. A member's text
reaches your phone unmasked only when the lead and that member both set `COLLIE_REDACT=off`.

## Report a problem

When three sends in a row on one pane fail for a reason that points at Collie, a card above the
reply box offers to report it. **Settings → Updates and about → Offer a report when sending fails** turns the
card off for that device (stored in the browser, on by default). The pane menu's **Report a problem**
and the **Report a problem** button on the same card in Settings still open the sheet.

Nothing leaves the phone until you tap **Open on GitHub** or **Copy report**, and Collie holds no
GitHub token. From a pane, the report holds the screen's shape by default, with every letter and long
number blanked; turn off **The screen's shape** in the sheet to leave it out. What the report holds, and how to read it before you send it, is in
[Troubleshooting](troubleshooting.md).

## Multi-session

By default, one Collie instance serves every Herdr session it finds. The phone calls each one a
**group**, and the switcher in the header lists them as **Groups**. A group holds spaces.

`COLLIE_MULTI_SESSION=on` (the default) discovers and serves every named Herdr session under your
config root, switchable from the header. Setting `COLLIE_MULTI_SESSION=off` serves only the primary
Herdr session. Every discovered Herdr session is accessible through the same URL, including private or sandbox
sessions. [Security](security.md) lists this behavior as a sharp edge.

### Your own group labels

Give a group a label of your own in `spaces.toml`, next to `keys.toml`. The file name is older than
the word: the phone called a group a space when the file first shipped. The file keeps its name, so
no label is lost.

```bash
cp spaces.toml.example ~/.config/collie/spaces.toml
```

The phone calls a Herdr session a group. Herdr's registry names one by the folder its socket lives
in, so `<config root>/sessions/project-yt/` shows as `project-yt`. In Collie's own words a session is
one agent conversation, so the phone says "group" and not "session". A label replaces the registry name
in the group switcher, on its trigger, on the group tag of a row in **All groups**, and on a durable
agent's row. The switcher keeps the registry name under the label.

```toml
[labels]
"project-yt" = "Video"
default = "Home"
```

The key is the Herdr session name the switcher shows today, and `default` is the primary group. Quote
a name that holds anything but letters, digits, `-` and `_`.

> **Note.** A label is display-only. Links (`?s=`), notifications, the crew and the terminal keep
> using the registry name, so a label can change at any time without breaking a bookmark.

Collie applies a few rules to every row:

| rule | what happens |
| --- | --- |
| a name no group has | the row is kept and never shown |
| a value that is not a string, or is blank | the row is dropped and logged |
| a control or invisible format character, tab or line break | replaced by a space |
| more than 48 characters | cut to 48 and logged |

A dropped row never costs you the rest of the file. Edits show within a few seconds, with no
restart. In a crew, each machine labels its own groups in its own `spaces.toml`.

### A folder for each group

When each group is one project, a launch from the dashboard should start in that project, not in
your home folder. Name the folder in the same file, under the same registry name:

```toml
[folders]
"project-yt" = "~/projects/yt"
```

A launcher row with no `cwd`, or a new space with an empty Where field, opens in the group's
folder. A row's own `cwd`, a folder typed in Where, and a pane's own folder all still win. The folder
is absolute or starts with `~/`; a row with a `..` segment or a control character is dropped and
logged. A folder that is not on disk at launch time falls back to home.

## Usage windows

The figures beside the model show the limits the agent itself reports for Claude and Codex, usually the 5-hour and 7-day ones. A plan that reports one limit shows one. A weekly limit for one model shows as `7d` and the model name (`7d Opus 30%`), and a row with more than three limits shows the first three and a count (`+1`). They read as a percentage of what is used (`7d 83%`) unless you choose dots in Settings, Chat and terminal, Context and limits. Off in the same place hides the whole line, the model name and the cost too, so no figure and no gap is left. Only the status items of tricks stay, because they follow the trick's own switch.

```bash
# stop reading Codex's session files for its limits
COLLIE_ACCOUNT_WINDOWS=0
```

Collie reads no login and asks no vendor for these numbers. It never opens, reads, copies or sends
the login file of Claude Code, Codex or any other agent. Each figure is one the agent states on this
machine.

- **Claude, always.** Claude Code hands the limits to its statusLine command on every answer,
  for a Pro, Max or Ultra account. The statusLine Collie wraps writes them down, and the phone shows
  them. With no wrapped statusLine Claude shows no limits: run `collie hooks install claude` where
  you already have a statusLine ([Terminals](multiplexers.md#collie-writes-hooks-into-claudes-own-settings)).
  An API-key, Bedrock or Vertex session has no limits to show. `COLLIE_ACCOUNT_WINDOWS` does not
  turn these off: they cost no read of any login and no network call.
- **Codex, on by default.** On a ChatGPT login Codex writes the limits into its own session files
  (`$CODEX_HOME/sessions`, or `~/.codex/sessions`). Collie reads the end of the newest files from the
  last two hours, while a Codex pane is open, at most once in five minutes. A Codex on an API key has
  no limits to show.

`COLLIE_ACCOUNT_WINDOWS` governs only the Codex source.

| form | what it does |
| --- | --- |
| unset, `1`, `on`, `true`, `yes`, `all` | Collie reads Codex's limits |
| `0`, `off`, `false`, `no` | Collie reads no Codex session file |
| a list such as `codex` or `claude,codex` | Codex is read when the list names it |

`claude` in a list is accepted and changes nothing, because Claude's limits come from its statusLine.
An id Collie does not know is dropped with a warning, so a typo never turns on a source you did not
name. `opencode` and `grok` were removed, because they read another program's login: in a list they
are ignored, with a warning that says so. In the config file, `[bridge] account_windows` takes `true`
or `false`, a string with the same forms, or an array such as `["codex"]`.

> **Note.** Up to 1.31.0 Collie read your Claude login file to ask Anthropic for the limits, and it
> could read the OpenCode Go and Grok logins too. That road is gone. Claude's limits now need the
> wrapped statusLine, and OpenCode Go and Grok show no limits. pi and OMP show none yet either.

`collie doctor` shows both in its `account-windows` row: where Claude's limits come from, and whether
Codex is read.

The context figure needs no setting. For pi, OMP, Codex and OpenCode, Collie reads the tokens of the last turn from the session log. It reads the model's window from Codex's log, or from the harness's own model list on disk (pi's `models-store.json`, OMP's `models.db`, OpenCode's `~/.cache/opencode/models.json`). A model that list does not name shows the token count (`ctx 222k`) and no percentage, and the Dots view draws nothing for it; the model name still shows. The tag also shows the session's cost in dollars after the figures when the harness reports one: Claude Code through the wrapped status line, pi, OMP and OpenCode from their logs. Codex has none, so its tag shows no cost.

## Dark mode / light mode

> **Note.** Collie follows your phone's appearance by default.

To pin it, open **Settings → Look and feel**, find **Light or dark** under **Theme**, and pick
**System**, **Light** or **Dark**. The [Theme](themes.md) setting picks the colours; this one picks the light or
the dark half of them. The setting is
stored **per device** in the browser rather than on the bridge. Your phone can remain on Dark while
a laptop tracks the OS. The preference persists across reloads and PWA reinstalls on the same
device.

### The terminal mirror is deliberately different

The mirror always renders on a **dark ground**. Light mode inverts the entire element instead of
re-colouring individual spans.

Agents emit absolute 24-bit colour codes (`38;2;r;g;b`) tuned for dark backgrounds, which downstream
parsers cannot reliably remap. Rendered directly onto white, most agent output drops below a 3:1
contrast ratio. Inversion preserves the intended contrast. The measurements are documented in
[ADR 0002](../.adr/0002-invert-the-light-terminal-mirror.md).

This implementation has two practical consequences:

- **Keep your agents configured for dark themes.** This is the default for Claude Code, codex,
  opencode and pi. If an agent uses a *light* theme, it emits dark-on-light values that become
  illegible in Collie under both modes. This stems from the agent output rather than Collie itself.
- **Diffs and highlighted rows render as dark blocks** in light mode. Contrast remains intact, but
  the visual weight is reversed.

> **Note.** Installed on iOS, in light mode, the status-bar text remains white and can blend into
> the background. iOS does not allow web apps to update this value dynamically. Run Collie directly
> in the browser instead of as an installed PWA to avoid this limitation.

## The community theme list

Refresh in **Browse community themes** fetches the list from colliepwa.dev, unless you name
another address for a test against a staged copy of the site:

```bash
# in your .env
COLLIE_THEME_REGISTRY_URL=http://myhost:8834/themes/registry.json
```

The address takes `https://` to any host. Plain `http://` works only for this machine, a tailnet
address (`100.64.0.0/10` or a `.ts.net` name) or a name without a dot. Any other value prints one
warning when the bridge starts, and colliepwa.dev is used. A list fetched from one address is not
shown under another, so the next Refresh fetches again. Leave it unset for normal use.

## Math

Math is off by default. To draw LaTeX as equations, a write device downloads the math engines to
the host once, then each device picks its engine.

1. Open **Settings → Look and feel → Math**.
2. Tap **Download the math engines (about 4 MB)**, or pick **KaTeX** or **MathJax** to download and choose in one tap.
3. Wait for the progress bar to finish; the engine you picked becomes the choice.

The download is one file that holds both engines. The host keeps it in the `math` folder of its
state folder, `~/.local/state/collie/math/` unless `COLLIE_STATE_DIR` moves it, and serves it to
every paired device. Each device then picks **Off**, **KaTeX** or **MathJax** for itself. Nothing
downloads until someone taps, and a read-only device cannot start the download.

| Card says | What it means |
| --- | --- |
| The download did not finish | The connection to GitHub broke. Nothing was kept; tap again. |
| The host is short of disk space | The host needs about five times the pack's size free. |
| The download did not match the release | The file's hash is not the one the release lists. Nothing was kept. |
| This build has no math engines to download | A development build. A build from source serves `web/dist/math/` instead. |

To remove the engines, tap **Remove the math engines** on the same card. That deletes them from
the host and sets this device to Off. Another device that chose an engine then shows formulas as
their source until the engines are downloaded again.

> **Note.** An update does not bring the engines along. After an update the card offers the
> download again, and until then equations show as their TeX source.

What the engines draw, and how to write an equation, is in [Equations](changes.md#equations).

## Zen mode

> **Note.** Zen mode is off by default.

Enable it in **Settings → Keys and touch → Zen mode** (stored per device in the browser). This adds a **Zen mode**
option to the pane menu, under the ⋮ beside Find and History. Tapping it hides all Collie UI
elements: the header, tab and pane strips, agent statusline, and composer docks. Only the terminal
mirror remains visible. A floating button in the top-right corner or the Escape key restores the
interface.

Zen mode is **transient**. The configuration persists, but the active state resets when you switch
panes or reload the page. Panes always open with standard chrome.

The terminal mirror continues polling in Zen mode, and interactive buffer elements remain
functional. Prompt buttons, "Load older", and "Show entire history" controls stay available because
they are part of the content stream rather than chrome.

## Enter sends

> **Note.** Enter stays a new line until you turn **Enter sends** on. Nothing changes by itself.

To make Enter send the message, open **Settings → Keys and touch → Enter sends** and turn it on. The
choice is stored per device and never leaves it.

With the switch on, a physical keyboard's Enter sends the message and **Shift+Enter** adds a new
line. The on-screen keyboard's Enter always adds a new line, so a tap on a phone never sends by
mistake. Use the Send button there. **Ctrl+Enter** and **Cmd+Enter** send with the switch on or
off, and they always did.

The reply box of a durable agent follows the same switch. The full-screen editor, which opens from
**Expand** for long text, keeps Ctrl+Enter and Cmd+Enter only, so Enter there is always a new line.

Collie reads each Enter press to tell the two keyboards apart. A press counts as a physical
keyboard's only when it names the Enter or numpad Enter key, no input method is composing text, the
key is not held down, and the on-screen keyboard is not up. Any doubt leaves the new line.

The first time Collie sees an Enter press from a real keyboard and you have not chosen, that Enter
still adds its new line, and one line above the reply box says "Using a keyboard? Enter can send."
**Turn on** switches it on. The close button switches it off. Either way the line does not come back
on this device, and **Enter sends** in Settings still changes the choice.

## Scroll closes the keyboard

Open **Settings → Keys and touch → Scroll closes the keyboard** and turn it off to keep the on-screen
keyboard up while you scroll back through a pane.

With the switch on, the default, a one-finger scroll towards older text puts the keyboard away. The
reply box keeps its draft, and a tap on it brings the keyboard back. With the switch off, the reply
box keeps its focus through the scroll, so you can read back and go on typing. The choice is stored
per device.

## Large screens

> **Note.** On a tablet or an open Fold the pane screen shows several panes side by side, and from 900 pixels wide the dashboard shows its Spaces in columns. A phone held upright and flat is not changed.

The layout turns on for the pane screen when the screen is at least 600 CSS pixels wide and at least
480 pixels tall. A phone held sideways is under 480 pixels tall, so it keeps the phone layout.
To switch it off, open **Settings → Look and feel → Large-screen layout** and pick **Off**. **Auto**,
the default, turns it on where the screen is big enough. The choice is stored per device.

The dashboard follows the same switch, from 900 pixels wide. The Spaces stand side by side in
columns 384 pixels wide, as many as fit (two at 900 pixels, three at 1280, four at 1920, six at most).
The tab bar at the foot is gone. A header spans the window, at the height of a pane's top strip, and
the views are a control in it: Crew when you have a crew, Dashboard, Files, and then your tricks'
items. Asks is a button beside Actions, and **New** is the last button of the row with the counts
and the filters, a row that stays in view while you scroll. A band at the top repeats every session that
needs you or finished unseen, as a card with its question. A session in the band also keeps its row
in its Space, so nothing moves out of place. The band closes when nothing waits, and the
**needs you** switch hides it, because the columns then show only those sessions. Narrower than 900
pixels, and with **Off**, the dashboard is the one narrow list, with its tab bar at the foot. When
there is nothing to show yet, for example before pairing or before the first agent, the screen is
one centred block.

The layout has three parts.

- **The sidebar.** It lists your panes, the same list the pane switcher shows. The button in its top
  row folds it to a narrow rail of icons, and the choice is kept on this device. The ColliePWA mark
  in the top row goes home. Under it, one block stays at the top while the list scrolls: the filter
  field, and a row with the count of what needs you and the three list views. While you filter, the
  field shows how many rows match, such as `3 of 14`. **New space** and **Settings** sit at its foot.
- **The row of panes.** Each space keeps its own row, and the row scrolls sideways. Tap a pane in
  the sidebar to show it. Hold it and lift (right-click with a mouse) for **Open here**, which replaces the
  pane you are in, or **Open beside**, which adds it next to that pane. You can also drag a pane
  into the row: hold it until it presses in, then move it (with a mouse, just drag it). **Remove from view** takes a pane out of the row. The agent keeps running.
- **The space header.** It holds the space's name, its tabs and a **+** for a new tab. A long name
  takes at most a third of the bar and ends in an ellipsis, and the tabs start a small gap after it;
  point at it to read the whole name. Hold a tab
  (right-click with a mouse) to **Rename** it or **Close tab**, as on the phone. Closing the tab you
  work in moves you to a pane of the tab beside it. The Actions button opens [Actions](sessions.md#actions).
  Two arrow buttons, or a vertical swipe, move to the space above or below.
  The name is a button: it opens the dashboard at this space, with its column in view and the focus on its
  first row, and `prefix+o` does the same.

Each pane has a width: **1/2**, **4/5** or **Full** of the row. A pane is never narrower than 440
pixels, so a width that would make it narrower is not offered. When the row cannot hold two panes at
that size, every pane is **Full** width and the control is hidden. The row snaps to the start of a
pane when you stop scrolling, and a scroll to the side never goes back a page in the browser. The row
always ends with **Add a pane**. It lists the panes of this space that the row does not show, each
with **Open here** (the pane becomes the last one in the row). It also offers **New agent in this
space**, which opens the New page on that pane's machine and folder and adds the agent as a new tab
of this space, next to the pane you are in, and **New agent in a new space**.

A tap on **1/2**, **4/5** or **Full**, or on the Narrower pane and Wider pane shortcuts, grows or
shrinks the pane on a spring that starts fast and settles in about a third of a second. The panes
beside it and the row's scroll move with it in the same motion, and a second tap during the motion
carries it on. The pane ends at the same width and in the same place as with no motion. A device set
to reduce motion, and a foldable held as a book, change at once.

Every pane has its own belt, except when you hold a foldable like a laptop (see below). The pane you
work in has a frame and the reply box. A tap on another pane's belt acts on that pane and moves you
there. Tap the pane to move without acting.

The sidebar and the tab strip sit one step darker than the page. A pane without focus stays on the
page, and the pane you work in is the lightest surface, with a soft frame, also when it is the only
pane. A theme may set the two grounds, `surface-recess` and `surface-paper`, and gets them from its
own colours when it does not ([Themes](themes.md)). The phone looks as before.

The layout is kept on this device only, and Back and shared links work as before.

**Sheets.** From 900 pixels wide, with the screen flat, a sheet opens as a panel in the middle of the
window with four round corners, not as a strip at the bottom edge. That holds for a session's menu,
the Attachment view, the Rename box and every other sheet. Close one with Escape, its close button or a
click beside it. There is no handle to pull. A picture opens as wide as it is, up to most of the
window. A menu that opens from its button, the three dots of a session, a tab or a space, opens
beside that button and does not darken the page. A phone, a small tablet, a folded foldable and
**Off** keep the sheet from the bottom.

**Settings.** From 900 pixels wide the eleven pages of Settings stand in a list at the left edge of
the window, like the sidebar beside your panes, with the search above them, and the page you chose
opens beside it. The list stays in view while you change a setting, and the arrow keys walk it. One
header spans the window: Back leaves Settings for the page you opened it from, and on a page one
level down or more the header names the path, such as Tricks / CI. Every address keeps working, and
the browser's Back returns to the page before. Settings itself opens Updates and about while a
release waits, and Look and feel otherwise. A phone, a tablet and **Off** keep Settings as one page
with the index of its pages.

**Search Settings.** The field at the top of Settings, on the index and above the list, finds a
setting by its name. A setting on a page opens that page at the setting and marks it. A setting
that lives in a pane, in the Files and Changes views or on the New page is found too, and the
result says where it is, for example "In a pane: the ⋮ menu, then Pane settings". A setting that
shows only in some states, such as the Hands-free voice switch, says what it waits for. Enter opens
the first result, and Escape clears the field. With a keyboard, `/` puts the cursor in the field while no
text field has the focus.

**Keyboard.** A desktop browser can drive all of this from the keyboard, the way Herdr is driven:
`Ctrl+B`, then one key ([Keyboard shortcuts](keyboard-shortcuts.md)).

**Foldables.** On a foldable held half open, Chrome and Samsung Internet split the screen at the fold.
Held like a laptop, the conversation stays above the fold, and the belt and a taller reply box sit
below it. Only the pane you work in keeps its belt, below the fold. The other panes show Chat only.
This split applies at any width, so it also changes a half-open flip phone. The layout goes back to
flat while the keyboard is up. Held like a book, the split applies from 600 pixels wide. With two
panes, each half shows one pane and the sidebar becomes the rail. With one pane, the sidebar stays
open in one half and the pane fills the other. Other browsers show the flat layout only.

### Pane navigation

A gesture moves you between panes and spaces, on a phone and in the large-screen layout. Left and
right go to the previous and next pane of the space, in the switcher's order. Up and down go to the
previous and next space. At the first or last pane or space, a move stays put. Choose the method in
**Settings → Keys and touch → Pane navigation**. A change shows the next time a pane opens.

| Method          | How it works                                                                                                                                                                                                                                                                        |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Two fingers** | The default. Hold one finger still on the chat or the terminal, then put a second finger down. The phone buzzes and a box shows where you are. Swipe with the second finger: a short swipe is one step, a long one takes more. Lift the second finger, then the first, to go there. |
| **Joystick**    | Hold the handle just above the belt, then drag the same finger. Let go on another pane to go there, or back where you started to stay. On a phone, a quick drag up opens the pane switcher.                                                                                         |
| **Off**         | No gesture. The pane switcher still moves you, and on a large screen so do the sidebar and the space header.                                                                                                                                                                        |

The box names the pane you are moving to, with its status, its space and its place in the space,
above a map of the spaces. You stay where you are when you lift the first finger with no swipe, lift
it while the second finger is still down, or put a third finger down. Nothing under your fingers is
tapped when they lift. The first time the gesture starts on a device, a short notice above the belt
says how it works and where to turn it off.

The gesture keeps the page's own touches. One finger held alone does nothing new: a long press still
selects text and opens its menu. A pinch still zooms, because a second finger that lands within the
first 300 ms counts as a pinch. A finger that was scrolling, or that starts at the left or right
edge of the screen where the phone's own back gesture lives, never starts the gesture. From the
moment the second finger lands until you lift the first, the page holds off selection and scrolling,
and a selection you made earlier is cleared. Pane navigation is touch only, and a mouse does nothing
here. With TalkBack on, the gesture should do nothing, because TalkBack takes two-finger swipes for
itself; the pane switcher still moves you.

## Chat view

> **Note.** Chat is the default view of an agent pane since 1.17.0. Terminal is one tap away.

An agent pane opens in **Chat**. Chat draws the agent's own conversation instead of the terminal:
your turns, its replies, thinking behind a fold and a card per step. The composer,
the belt and the pane menu stay where they were. To read the terminal instead, open the pane's **⋮**
menu and tap **Terminal view**. The choice is one setting for the whole device, stored in the
browser, and a device that already chose the terminal keeps it. **Chat view** in the same menu
switches back.

A progress line Claude Code prints to you in the middle of a turn, `● … · summary` in the
terminal, shows in Chat as a quiet line in grey behind a small dot, not behind the Thinking fold.
The recap Claude Code prints when you come back to an idle session, `※ recap: …` in the terminal,
shows in Chat too, in grey under the label **Recap**. To stop the recaps, turn them off in Claude
Code's `/config`.

When you queue a message while Claude Code works, Chat shows it on a **Waiting to send** card, and
the card's **Send now** button sends the whole queue to the running turn at once. Only Claude Code
offers it, because the button presses Ctrl+Enter, the key that agent defines for this. The button is
hidden on a read-only device and on a saved copy.

On Claude Code the same card also has an **Edit** button, left of **Send now**. It takes all the
waiting messages out of the agent's queue and puts them into Collie's message box, in the order they
waited, above any text you had already typed there. Change them and send them as a new message.
Collie presses Up, Claude Code's own key for this, once, and reads the session log to check that the
queue came back. When a message went out in that moment, Collie says "It already went out." and
types nothing. When it cannot tell, it says "The text may have reached the agent. Read the chat." A
message with a picture or a pasted block cannot come back whole, so Edit refuses it and presses
nothing. Edit is hidden where Send now is hidden, and needs no setting.

Most other agents, OMP and pi among them, write nothing about a queued message into their log until
the turn ends. For them Chat draws the messages Collie itself queued on the same **Waiting to send**
card, until the agent's log shows each as a prompt. That card has no button. Collie cannot take a
message out of the agent's queue, so there is no Cancel: to take it back, stop the turn.

When Collie can no longer tell where a queued message went, the card says **Not confirmed** instead
of disappearing. That happens when the agent sits idle with an empty box twice in a row, or after 30
minutes without a running turn. Its **Discard** button removes the card and sends nothing.

The **Short form of long replies** switch, in the pane's Display sheet and in **Settings → Chat and terminal**, is off by default. With it on, Chat, the full reply card and History show a reply written with the cc-stretch plugin as its short form, and a tap on a phrase opens it. A `{{name}}` without a bar shows as `name`.

**Suggested prompts.** When an agent has finished its turn and offers a next prompt, Chat shows up to three of them as chips above the message box, under the label **Suggested**. A tap puts the text into the box and puts the cursor there. It never sends: you read it, change it and send it yourself. Claude Code draws such a prompt in grey in its empty input box; a Herdr pane can also carry up to three as its `suggestion_1` to `suggestion_3` tokens. The chips wait while the agent works, while a question stands on the screen, and while the soft keyboard is open. To turn them off, open **Settings → Chat and terminal** and switch off **Suggested prompts**. The switch is on by default and belongs to the device.

**Pinned messages.** Tap a message, a reply, a thinking block or a tool card in Chat, then its **⋯**,
**Message actions**, which shows at the block's top right. The **⋯** opens a sheet with **Pin** (or
**Unpin**), **Copy text** and **Select text**. The tap that shows the **⋯** does not open the keyboard. A
hold on the block opens the same sheet at once. The **⋯** hides again after 4 seconds or on a tap elsewhere.

On a phone a Chat block does not select text, so that the hold always opens the sheet. To select part of a
block, choose **Select text** in its sheet. A second sheet opens with the block's text, where the system's own
selection works. Its **Copy all** button copies the whole text. **Copy text** and every Copy button in Chat
flash the text they copied for a moment. On a desktop the
**⋯** shows while the pointer is over the block, and a right click opens the sheet at once. A pinned block
carries a small pin mark. A pin is a
copy: the machine that owns the pane keeps the text in a file under its state folder, one file for each
session, so a pin outlives the pane, a restart of the bridge and the paging of Chat, and a reopened
session shows its pins again. The machine copies the block from its own log and never stores what the
phone sends. A session keeps at most 100 pins, and a tool card pins with its name, its input and its
result as Chat shows them, capped as Chat caps them. A pin is a copy that outlives the log, and every
paired device can read it, tool results included. Unpin it to delete the copy. A reply that is still
being written, a picture, a shell pane, a read-only device, a saved copy and a machine on a build
older than 1.28.0 offer no Pin. On a crew, a member keeps its own pins and the phone reaches them
through the lead.

One thing in Chat is known to be incomplete. Hermes can remove a turn from its log after Collie
read it, for example when it compacts. Chat then keeps showing that turn until the session is read
again. The terminal never has this problem.

Chat reads the agent's session log, not the screen. That means a pane gets Chat only when Collie
knows which session the pane is running, and the agent has to tell the multiplexer. The pane itself
cannot work this out.

| Multiplexer | What reports the session | Chat works for |
| --- | --- | --- |
| Herdr | The matching Herdr integration for that agent, installed once with `herdr integration install <agent>` (for example `claude`, `codex`, `opencode`, `pi`, `omp`, `grok`, `hermes`), then restart the agent | Every agent that has an integration and a session log Collie reads |
| Rex, tmux, zellij, Tern (tmux, zellij and Tern are experimental) | Collie's [beacon hooks](multiplexers.md#agent-beacons-optional-linux) | Claude Code, after `collie hooks install claude`; Codex, after `collie hooks install codex --native` (on macOS, or for two Codex in one folder, started as `codex --no-daemon`) |
| tuios | The tuios daemon | The agents the daemon reports |

OpenClaw needs no Herdr integration for Chat. Herdr does not pass an OpenClaw session on, so Collie
reads the session name off the footer of `openclaw tui` (`agent main (main) | session work | …`) and
opens that agent's session database under `$OPENCLAW_STATE_DIR`, or `~/.openclaw`, read-only. Set
`openclaw_root` when the state folder is somewhere else. The pane must report itself to Herdr as
agent `openclaw`. Collie never reads OpenClaw's config file or its gateway token.

Kiro needs no Herdr integration either: Herdr names a `kiro-cli` pane agent `kiro`, and Collie finds
the pane's session by the lock the running Kiro holds in it. Collie reads Kiro V3 sessions, started
with `--v3` or `--agent-engine v3`, or with V3 set as the engine in Kiro's own settings. A V1 or V2
session has no Chat or History. Set `kiro_root` when Kiro keeps its sessions somewhere else.

dsh-tui needs no Herdr integration for Chat. It reports its state to Herdr itself, but Herdr does
not pass its session on, so Collie asks the kernel which session lock (`session.lock`, held with
`flock`) the pane's foreground dsh process holds, and reads that session's log under
`$DSH_HOME/sessions`, or `~/.dsh/sessions`, compressed or plain. This works on Linux, where
`/proc/locks` lists every lock and who holds it, and on macOS, where Collie asks `lsof` which files
the process holds open, and those of the processes in its group. On Windows, or on a Mac without
`lsof`, a dsh-tui pane keeps its terminal view. Set `dsh_root` when dsh keeps its sessions somewhere
else.

Grok needs no Herdr integration for Chat either. Collie reads the list of live sessions Grok keeps
(`active_sessions.json`, in `$GROK_HOME` or `~/.grok`) and takes the one its process holds. When the
list does not name the process, Collie asks `lsof` which `chat_history.jsonl` the process holds open.
That works on Linux and macOS, not on Windows. When two Grok panes sit in one folder, a pane that
the list does not name yet keeps its terminal view rather than show the other pane's chat.

Antigravity CLI (`agy`, which Herdr may also call `antigravity`) needs no Herdr integration for Chat
either. Collie asks which `presence/<uuid>.lock` file the pane's foreground agy process holds, and
reads that conversation from `conversations/<uuid>.db` under `~/.gemini/antigravity-cli`,
read-only, or from its `transcript.jsonl` when the database is empty. It never guesses the newest
conversation in a folder. On Linux, Collie reads `/proc/locks` without needing `lsof` or extra privileges;
on macOS, it asks `lsof` which files the process holds open. This works on Linux and macOS, not on
Windows; without it an agy pane keeps its terminal view. Set `agy_root`, or `COLLIE_AGY_ROOT`, when
Antigravity keeps its home somewhere else.

`herdr integration status` shows which integrations are installed. A hook is read when the agent
starts, so an agent that was already running when you installed it needs a restart. Oh My Pi is the
`omp` integration, not the `pi` one: they are two agents with two hooks, and they share one log
format.

A new agent pane shows Chat at once, before it has anything to read, with one line: "Send a
message to start". Codex reports its session only after your first message, and pi writes its log
only after its first reply, so both start this way. The conversation appears as soon as there is one.

A pane falls back to the terminal when something happens that Chat cannot show: the agent asks you a
question before there is anything to read, or its first turn ends and it still has no session, or no
log file to read. The terminal then shows a line that names what is missing, and the **⋮** row says
why. A first turn that runs for a minute with nothing to read and no other sign also falls back. A pane that was already busy when you first opened it, with no session, shows the terminal at
once. When the session or the log arrives later, the pane goes back to Chat.

An agent that Collie has no screen reader for, such as OpenClaw, asks its questions in dialogs that
Chat cannot draw as cards. While such a pane asks, it shows the terminal, so the dialog is on screen
and you answer it there; when it stops asking, the pane goes back to Chat. Chat never hides the
row, so you can tell a missing hook from a missing feature. `collie doctor` lists those
panes under `agent-sessions` and names the integration line (`integration-<agent>`) that fixes each.
The [troubleshooting page](troubleshooting.md) has the steps, under **a pane has no Chat or History**.

## Reading offline

When the bridge is out of reach, the phone shows the last copy it saved, and you can read it but not act on it.

The phone keeps two things for each pane: the last terminal text it saw, and the newest Chat turns as
Chat drew them. It never keeps the raw terminal screen as Chat. When you open Collie and the bridge
does not answer within about a second and a half, the phone draws this saved copy at once, and
replaces it with live data when the bridge answers.

On a weak connection, one read that is late does not turn the screen red at once. The phone treats
the bridge as lost only when no live answer has come for 8 seconds. A live answer, and every wake of
the phone, clears that count. A pane or Chat read with no answer draws the saved copy only after the
phone treats the bridge as lost.

A saved copy looks different from a live screen:

- The agent list is dimmed, each status is in the past tense ("was working", "needed you"), and the
  header shows **as of** and the time it was saved.
- A Chat pane shows "Saved copy from" and the time. The bridge still holds the older turns.
- Prompt buttons, cards and the send button are off. A tap on a saved copy cannot reach the agent.

The connection bar names one of three causes:

| Bar | Cause | What the phone shows |
| --- | --- | --- |
| You are offline | The phone says it has no network | The saved copy, with its time |
| No connection to the bridge. Check your connection or Tailscale. | Any other read that failed | The saved copy, with its time |
| Pair screen | The bridge refused this device: not paired, revoked or expired | Nothing saved. The refusal deletes the copy |

A VPN such as Tailscale keeps the phone's network flag on in airplane mode, so the bar cannot always
tell "no network" from "the bridge is down". It then says only that the bridge does not answer.

While the app is open, the bar and the saved copy appear on the first poll that gets no answer. A
poll waits at most 6 seconds, one second longer than the bridge waits for the multiplexer. A server
error (5xx) counts on the second one in a row. What is on screen stays there, and the first live
answer brings back the live view.

Right after you return to the app, the first poll that gets no answer does not count alone. A
Tailscale link can need a moment to come back, so the phone asks again half a second later, and
shows the bar only when that poll gets no answer too.

**Keep chat on this phone**, in **Settings → Privacy and data**, sets how long the Chat turns stay on the phone:

| Value | What it does |
| --- | --- |
| Off | Keeps no Chat turns, and deletes the ones already kept |
| 1 day | The default |
| 7 days | Keeps them for a week |

The terminal text has its own lifetime of 24 hours, and this setting does not change it. In the
terminal view, the only offline copy is that terminal text.

> **Note.** The phone keeps only text the bridge already masked, and drops a pane's copy while the
> pane asks for a password. [What the phone keeps](security.md#what-the-phone-keeps) lists every
> item, its size bound and its lifetime.

## Changes

The [Files screen](changes.md) shows what an agent changed in its workspace's git repos, under its
**Changes** segment. Two per-device settings decide how far it looks for repos, in **Settings → Dashboard and projects → Changes**:

| Setting | Default | What it does |
| --- | --- | --- |
| Look for repos inside this folder | on | Also lists repos in folders below the workspace folder, even ones the parent repo ignores |
| How deep to look | 2 | How many folder levels below the workspace folder the search goes, 1 to 4 |

See [Which folder, and which repos](changes.md#which-folder-and-which-repos) for how the search works.

## Language

Collie's interface is available in twelve languages. Configure this under **Settings → Look and feel → Language**.

- English
- Deutsch
- Español
- 한국어
- 日本語
- 简体中文
- 繁體中文
- Русский
- Italiano
- Français
- Português
- Türkçe

The selection is saved locally in the browser per device. The terminal mirror remains untranslated:
it displays the raw output from the agent, while quick replies, menu labels, and key caps match the
underlying screen or keyboard names.

A notification's title follows the same choice: "claude needs you" arrives as "claude 입력 대기" on a
device set to Korean. The device picks up a new choice the next time Collie is open on it, and until
then its titles stay in the language it had. The body under the title is the pane's own name and
place, and is never translated ([Web Push](voice-and-push.md#web-push-optional)).


---

[← back to the README](../README.md)
