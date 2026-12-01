# The mux contract — capability matrix

Collie's own interface to a terminal multiplexer lives in [`bridge/mux/`](./bridge/mux/): the port
([`types.ts`](./bridge/mux/types.ts)), what an adapter declares
([`capabilities.ts`](./bridge/mux/capabilities.ts)), and the one place a configured name becomes an
adapter ([`registry.ts`](./bridge/mux/registry.ts)). Why a port and not a relocated Herdr client:
[ADR 0022](./.adr/0022-the-mux-seam-is-a-port-collie-owns.md).

**This file is the evidence that the contract is not Herdr's shape renamed.** Every cell cites where
its answer was verified. Nothing here restates the port — read the code for that; read this to see
what each multiplexer can actually answer.

Sources, once:

| Tag | What it is |
| --- | --- |
| **API** | [`HERDR_API.md`](./HERDR_API.md) — the verified Herdr socket contract (0.7.2, protocol 16) |
| **T** | First-hand probe of **tmux 3.6b** on a throwaway server — M10/04 ground truth |
| **Z** | First-hand probe of **zellij 0.44.2** — M10/05 ground truth |
| **L** | First-hand probe of this host's **live test instances** — 2026-08-25, tmux socket `/run/user/1000/collie-tmux.sock` and zellij session `collie-zellij` |
| **TU** | First-hand probe of a **tuios daemon built from main (`c24cbc80`)**, protocol 1, on this host, 2026-10-01. A throwaway daemon in its own `XDG_RUNTIME_DIR`, state and config directories, never an operator's own. The read-only set ran through `scripts/mux-probe.ts --mux tuios` (12 of 12). The writes ran through the adapter against the same throwaway daemon, with a stand-in agent that reports its state with `tuios set-agent-state` from inside its pane, because no paid agent was used. The focus probe attached a real `tuios attach` and a tuios-web client (bound to 127.0.0.1) at once. Re-probed by the maintainer the same day on the released **tuios 0.8.4** (checksum-verified release binary, throwaway daemon on a second host): the read-only set 12 of 12, and a `claude-code` window reporting `needs_input` read as `claude`, `blocked`, with its session id, while a `gemini-cli` window read as `shell` |
| **TN** | First-hand probe of **tern 0.4.5 (`1d14241`)** on this host (Linux), 2026-10-05, against the operator's own session daemon, so every write went to a throwaway session made for it and killed after. The read-only set ran through `scripts/mux-probe.ts --mux tern` (12 of 12). The writes ran the `tern` verbs the adapter calls: `new session` / `new tab` (`--json` names the session, tab and block it made), `send … text`, `send … paste` (two lines arrived as two lines), `send … keys` over every key in `keys.ts`'s table plus `ctrl+c`, `alt+f`, `shift+tab`, `ctrl+alt+x`, `rename` (tab and session), `close`, `kill session`. `tern events` was recorded across those writes: create is `pane_spawned` + `layout_changed`, close is `layout_changed` + `pane_closed`, and a rename is a bare `layout_changed`. `ls --json` reports `focused` per TAB: one shown session with three tabs reported three focused blocks. The contributor ran a second round on the same Tern the same day and posted it in PR 356. `tern focus <block>` on a block in a background session with several tabs moved the window to that session, showed its tab and focused the block in one call, and `tern focus` on the first block moved it back. `tern send <id> text --help` printed Tern's help and typed nothing, and `tern send <id> text -- --help` and `-- '- item'` typed the text as written, so the adapter always passes `--`. `tern new session` and `tern new tab` make their session and tab with `shown: false` and do not move the window. `TERN_DAEMON_SOCKET` is the variable Tern reads (a path with no daemon answers `no Tern is running`), and `$TERN_PANE_SOCKET` inside a block equals `$XDG_RUNTIME_DIR/tern/daemon.sock`. The largest id seen is `519716812619778`, 49 bits. One real `ls --json` answer and one real `events` stream are kept in `bridge/mux/tern/captures/` |
| **HC** | [`HC_API.md`](./HC_API.md) — the probed herdr-core socket contract (`hc` 0.1.14, protocol generation 1, API status "preview"). Read-only calls ran against the live `default` core, and every write ran in a private `collie-lab` core session under `~/.cache/collie-lab/`, never an operator's own |
| **RX** | First-hand probe of **rex 0.0.1795019727 (`de27ab5`), API revision 18**, the Linux server, on this host, 2026-11-19. Reads ran against the operator's own server through `scripts/mux-probe.ts --mux rex` (12 of 12). Every write ran in a throwaway `collie-probe` session made for it and killed after, and again through `scripts/mux-e2e.ts --mux rex` against a server of its own under a temporary `XDG_RUNTIME_DIR` (probe 12 of 12, a typed command read back). Keys were sent to a block running `cat -v`. A real Claude Code 2.1.327 was started in a block, never given a prompt, and dismissed with Escape: it reported OSC 7501 `blocked`/`permission` as `claude-code` at its trust dialog, and the record was removed when it exited. `rex events --all --json` was recorded across creates, renames, closes and a status report. A Collie bridge with `COLLIE_MUX=rex` on a scratch port and state directory listed that block under `agents` as `claude`, `blocked`, and its Escape, sent through `POST /api/pane/:id/keys`, closed Claude. **A second probe on macOS** (rex 0.0.1793974979-g27b158, API revision 11, the Rex.app-managed server with the app attached, 2026-11-19): the probe passed 12 of 12 against the live server, `mux-e2e` passed against a throwaway server of its own under a temporary `XDG_RUNTIME_DIR` (a socket the macOS server honours too), every probed key arrived as on Linux — `ctrl+Enter` as `^[[27;5;13~`, `alt+A` lower case, a `?` refusing its whole batch — and focus read `focused` while the app was attached, the one case the Linux box could not probe. Three facts differ and are carried in the cells below: the binary is found through the `REX_BIN_DIR` the app exports (no fixed prefix holds one on a Mac), an ambient `REX_SESSION` scopes every bare `-b` to that session (exit 3 `not found` outside it, so the adapter strips it from the child env), and an exited `--keep-open` block answers `not found`, exit 3, instead of swallowing writes with exit 0 |
| **?** | Not probed yet. The adapter's spec probes it and fills the cell in; **an unprobed cell is never declared supported.** |

## The floor — not capabilities

An adapter that cannot answer these is not an adapter; there is nothing for Collie to render, so
there is nothing to declare.

| Port method | Herdr | tmux | zellij | tuios | tern | herdr-core | rex |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `reachable()` | any one-shot RPC answers (**API** § Transport) | `list-panes` exits 0 against the server (**T**) | `list-panes --json` parses for the configured session (**Z**) | `hello` pinned to protocol 1, and `list-verbs` showing that `subscribe` takes `workspace-renamed` (**TU**). A daemon that fails either reads as unreachable, and the snapshot throws a sentence that says what to update. Probed: `hello {protocol:2}` answered `protocol_mismatch: client speaks protocol 2 but this daemon only speaks up to 1` | `tern ls --json` exits 0 (**TN**). A tern that cannot be asked at all, such as no binary, no daemon answering or a call past its time budget, reads as unreachable | `hello {generation:1}`. A core at another generation answers `unreachable`, and the sentence names both generations (**HC** § Transport) | `rex --autostart=false ls --json` exits 0 (**RX**). Never autostart: a missing server answers exit 4, *no Rex server is running at …, and autostart is disabled* |
| `snapshot()` — panes, spaces, tabs | `session.snapshot`, one round trip (**API** § session.snapshot) | `list-panes -a -F '…'` → `%0 probe 0 lodge bash 80x24 0` (**T**) | `list-panes --all --json` + `list-tabs --all --json`, two calls (**Z**); plugin panes — tab bar, status bar, overlays — are dropped, and they are why the id is namespaced (`plugin_0` and `terminal_0` both existed in the probe) | `list-sessions`, then `list-windows` + `list-workspaces` per session, plus one `list-agents {all_sessions}`, in parallel (**TU**). Every workspace is listed, empty ones included, so a workspace is a tab only while it holds a pane on this machine | `tern ls --json`, one call, read as sessions, tabs and blocks (**TN**). A block that is not live or has exited is listed as a pane that is not alive. Ids are 64-bit, so any id of 16 digits or more is quoted before the parse and a rounded id never names another block | `terminal.list` and `doc.get {name:"herdr-app"}`, read side by side. A terminal that carries herdr-app's `herdr.space` and `herdr.tab` labels sits in that space and tab, and any other sits in one implicit space (**HC** § Documents). A document that fails to read costs the names, not the panes | `ls --json`, then per session `window ls -s <id> --json` (windows, layers, blocks, active window, focused block) and `client ls -s <id>`, then per terminal block `block call … process`, `program_status` and `title`. About 20 ms a call (**RX**) |
| `watch()` — notify me to re-read | `events.subscribe` (**API** § Event stream) | control mode `tmux -C` (**T**) | `subscribe` for content + a bounded census for structure (**Z**) — the hybrid, and the only one whose census is the bound and not a backstop | `subscribe` over every session, resumed with `after_seq` + `boot_id`, so a new watch replays what the last one missed (**TU**: two renames made while no watch was open reached the next watch as two callbacks) | `tern events` streams NDJSON lifecycle events (**TN**), with a `tern ls --json` census every 5 s as the backstop that fires a topology change when the listing's signature moved. A tab or session rename arrives as a bare `layout_changed`, so there is no session event to listen for | `events.subscribe` (**HC** § `events.subscribe`). A 15 s heartbeat and a 40 s silence watchdog bring a dead stream down once, and `missed` drops what it covered | `rex events --all --json`, one stream: `--all` is the only scope that carries both session creation and every block's own events (**RX**), plus a 5 s census |
| `refresh()` — look NOW | a no-op that resolves: every `snapshot()` is already a fresh RPC and the watch is a real stream, so there is no clock to move (**API** § Transport) | resync every live watch and re-arm the 5 s backstop — **L**: `refresh()` resolved in **4 ms** and produced a topology callback for a `rename-window` run from another shell | census now and drop the interval to its floor — **L**: after 20 s idle, an out-of-band `rename-tab-by-id` reached the watch **446 ms** after `refresh()` was called | a no-op that resolves, as Herdr's is: every `snapshot()` is a fresh set of round trips and the watch is a real stream (**TU**) | a no-op that resolves, as Herdr's is: every `snapshot()` is a fresh `tern ls --json` and the watch is a stream (**TN**) | a no-op that resolves: every `snapshot()` is already a fresh read | a no-op that resolves: every `snapshot()` is fresh `rex` calls (**RX**) |

`watch()` is on the floor because the *promise* is — "tell me to look again". Whether it is kept by a
push or a poll is what the two `push*Events` capabilities below declare.

`refresh()` is on the floor for the same reason: every multiplexer can take a listing on demand, and
it asks for nothing an adapter does not already do on its own schedule. What it buys is the
*schedule* — the operator's own tap, rather than the next census
([ADR 0031](./.adr/0031-freshness-is-a-declared-promise.md)). It writes nothing, which is what lets
`POST /api/refresh` be gated as a read and lets the live probe call it against a real session.

## The declared facts — not capabilities either

| Fact | Herdr | tmux | zellij | tuios | tern | herdr-core | rex |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `topologyLatency` — how soon a change nobody announced is seen | `push` (**API** § Event stream: workspace/tab/pane created, closed, renamed all arrive) | `push` (**T**) — control mode announces `%window-add` / `%window-renamed`; the 5 s resync is the backstop for unattached sessions and for a tmux with no control mode, never the bound | `bounded`, **12 000 ms** (**Z**) — the census ceiling, because zellij's CLI announces no structure change at all. **L**: an out-of-band rename reached the watch in **5 892 ms** with nobody looking and in **1 049 ms** while `attention` said `watched` | `push` (**TU**). The stream announces windows and sessions appearing, closing, moving and being renamed, and `workspace-renamed` announces a tab name. A `set-workspace-name` from outside Collie reached the watch in **0.4 to 0.6 ms**, and a window made with the tuios CLI was in `/api/snapshot` **263 ms** later, CLI start-up included | `push` (**TN**). `tern events` announces panes appearing, closing and exiting, tab creation and closing, layout changes, title and cwd changes; the 5 s census is the backstop, never the bound | `push` (**HC**). `created`, `finished`, `removed`, `lost`, `restarted`, `labels` and herdr-app's layout `doc` event all arrive. Screen content has no event, so output that changes no title, status or foreground is silent | `push` (**RX**): window, block and session lifecycle and labels all arrive on the stream; the 5 s census is the backstop |
| `spaces` — how many spaces it can hold | `"many"` (**API**) | `"many"` (**T**) — a space is a tmux session, and a server holds any number | `"one"` (**Z**) — one adapter instance IS one session, because every zellij verb is scoped to one; see *What a space and a tab ARE* below for the mapping and the web rule | `"many"` (**TU**). A space is a tuios session, and one daemon holds any number | `"many"` (**TN**). A space is a tern session, and one daemon holds any number | `"many"` (**HC**). A space is a herdr-app space, read from its layout document, plus one implicit space for terminals herdr-app does not show | `"many"` (**RX**): a space is a rex session, and a server holds any number |

Both are **facts, not capabilities**: they answer "how fast" and "what shape", never "whether", so
they sit beside `unsupportedKeys` on the declaration rather than in the capability list. Both are
published under `mux` in `/api/config`, and the phone reacts to the declaration and never to the
name. The number a `bounded` adapter states is its **ceiling** — the longest a change can sit
unseen — because a bound that only holds while the herd happens to be busy is not a bound.

The two defaults deliberately point opposite ways. `spaces` may be omitted and reads as `"many"`,
because a strip over one space is harmless while a hidden strip over three is navigation the operator
cannot reach. `topologyLatency` is **required**, because both of its answers promise the operator
something: defaulting to `push` would hide real staleness, and defaulting to `bounded` would invent a
counter for a multiplexer that is never stale.

**Attention tightens a census; it never changes the declaration.** The bridge knows whether a phone
read it within the last ten seconds (`bridge/state-engine.ts`) and hands that one word to `watch()`.
zellij's census runs between 1.5 s and 3 s while somebody is looking and between 3 s and 12 s while
nobody is; tmux and Herdr ignore it, because they push. The declaration keeps stating the idle
ceiling: attention is something the bridge observes, never something a caller can promise.

**L** — first-hand probe against this host's live test instances, 2026-08-25: tmux socket
`/run/user/1000/collie-tmux.sock`, zellij session `collie-zellij`.

## Capabilities

| Capability | Consumed by | Herdr | tern | tmux | zellij | tuios | herdr-core | rex |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `paneGrid` | `GET /api/pane/:id` | `pane.read` with `format:"ansi"` (**API**) | `tern capture <id> --ansi` — SGR intact (**TN**) | `capture-pane -p -e` — SGR intact (**T**) | `dump-screen --ansi --pane-id <id>` — SGR intact, no padding (**Z**) | `capture-pane {styled:true}`, SGR intact and nothing else (**TU**: a red `printf` came back as `ESC[31;1m … ESC[m`, no other escape). A styled capture pads each row to the pane's width with spaces, and the adapter trims the padding. `revision` is the capture's own, read under the same lock as the content (probed: 56 → 146 across a typed command). It counts from 0 again when the daemon restarts, so the adapter moves its base past the last number it reported | `terminal.read`: plain text, no colour and no escape byte (**HC** § `terminal.read`). The revision is derived: it moves when a read of the same view returns different text | the tail of `block call format` (`vt`, with `max_bytes`) plus one `blob_read`, or `capture -b <id> --format=vt` as the fallback (**RX**). Both write rows with `\r\n`, a run of blank cells as `ESC[nC`, and OSC 8 links: the adapter turns the first into `\n`, the second into n spaces on the same row, drops the links, and keeps SGR alone (ADR 0008) |
| `gridScrollback` | the mirror's "Load older" | yes, bounded by the pane's ring; an alt-screen pane reports its viewport only (**API**, `bridge/types.ts` `readableLines`) | `tern capture <id> --scrollback` (**TN**) | `capture-pane -S -N` — 51 lines behind a 24-line viewport (**T**); depth is `history_size + pane_height` | `dump-screen --full` (**Z**) — 294 lines behind a 22-line viewport in the probe. Screen scrollback, **not** the agent's log; see below. `readableLines` is the pane's rows plus zellij's own default `scroll_buffer_size` (10 000), because no verb reports the real depth | `capture-pane {source:"recent", lines}`. A 200-line read returned 83 rows after `seq 1 80` in a 24-row pane (**TU**). `readableLines` is `history_rows` from `list-windows` plus the pane's rows | yes: `lines: N` adds up to N history lines above the screen. The core reports no history depth, so `readableLines` is not stated (**HC**) | yes: the output is always screen AND scrollback, about 64 MiB, so a read asks `format` with `max_bytes` for the byte total and reads only the tail with one `blob_read`, falling back to the whole `capture` when the tail holds fewer rows than asked; a viewport read keeps the last `size.rows` rows (**RX**, API revision 19) |
| `agentDetection` | the `agents`/`shellPanes` split, triage marks | agent name + status + status-change events (**API** § Object shapes, § Event stream) | **no** (**TN**) — Tern exposes panes as generic shells; requires beacon decorator (`collie hooks install claude`) | **no** — only `pane_current_command` / `pane_title` (**T**) | **no** — the listing reports a pane's title and its launch command, and neither is an agent (**Z**) | `list-agents {all_sessions}`: `harness_id` + `state` (**TU**: a stand-in agent reporting `needs_input` with `tuios set-agent-state --harness claude-code` from inside its pane read as `agent: claude, status: blocked`, then `done` after a phone-style reply). `needs_input` → `blocked`. Each tuios harness id maps to a Collie harness name (`claude-code` → `claude`); an agent Collie has no harness for reads as a shell (`agents.ts`). The needs-you text and tuios's approval verbs are not read in this version | yes, from the program's own OSC 7501 report: `status.app` to a Collie harness name (`claude-code` → `claude`) and `status.state` to the triage word (`error` → `blocked` with `blockedBy: "error"`, a turn that stopped on a failure and asks no question; **HC** § Status). A program that sends no report reads as a shell, and `foreground.name` never names the agent | **yes**, from OSC 7501 (`block call … program_status`): Claude Code reports `app: "claude-code"` and its state unprompted, read as `claude` (**RX**). `error` → `blocked` with `blockedBy: "error"`, as on herdr-core (probed 2026-11-25: rex keeps a `state: "error"` record with its `msg`). The record is removed when the program exits |
| `agentSessionRef` | `GET /api/pane/:id/history` | the pane record carries the session an agent named (**API** § Object shapes) | **no** (**TN**) — supplied via beacon decorator | **no** (**T**) — history is declared absent, not empty | **no** (**Z**) | `list-agents` `agent_session_id` → `{kind:"id"}` (**TU**). tuios keeps the id and the harness after the agent exits, which is `sessionAgent`'s case: the pane reads as a shell and its conversation still names its harness (probed) | **no** from the core (**HC**): it keeps the program's status, not the conversation id. The beacon decorator lifts it in session-only mode once `collie hooks install claude` is done. The hook's `HC_TERMINAL_ID` and `HC_TERMINAL_SOCKET` name the pane (**HC** § The terminal's own environment), and the agent and its status stay the core's | **no** (**RX**): rex keeps a status, not a conversation id. The beacon decorator adds it in session-only mode, on `$REX_BLOCK` and `$REX_SERVER` |
| `typeText` | `POST …/reply` step 1 | `pane.send_text` (**API**) | `tern send <id> text -- <text>` / `paste -- <text>` (**TN**). The `--` is required: without it a text that starts with a dash is read as a flag (probed for `text`; `paste` takes the same form). Refused past 128 KiB: the text is one argv element, and the adapter does not split it (ADR 0010) | `send-keys -t <pane> 'text'` (**T**) | `write-chars --pane-id <id> -- <text>` (**Z**). Refused past 128 KiB: zellij takes the text as an argv element with no stdin path, and 200 000 characters answered `Argument list too long` — the message is refused, never split (ADR 0010). **`paste` is deliberately not used**: probed, it wraps the text in `ESC[200~ … ESC[201~`, an input path neither other adapter takes | `send-text`, written to the PTY verbatim (**TU**) | a framed `terminal.attach` at the terminal's own size, one DATA frame, then CLOSE. `terminal.send` and `terminal.put` both end with Enter, so neither can type (**HC** § Typing) | `send -b <id>` with the text on STDIN, verbatim: a newline is Enter, as on tmux and zellij, and stdin has no argv cap (**RX**). A `--keep-open` block whose program exited takes it with exit 0 and delivers nothing, so the adapter checks `process` first and answers `gone` — revision 18; on revision 11 the same block answers `block target … not found`, exit 3, which `saysNotFound` reads the same way |
| `sendKeys` | `POST …/reply` step 2, `POST …/keys` | `+`-joined, e.g. `ctrl+c`; paging/edit keys refused (**API** § key grammar) | `tern send <id> keys <combo>...` (**TN**); `meta` chord is refused. `ctrl+Enter` was never probed, so it is declared in `unsupportedKeys` and refused | `C-c`, `BTab`, `PPage`, `DC` — its own names, and it sends the whole alphabet including the six Herdr refuses (**T**); it has no Super/Command key, so a `meta` chord is refused. `ctrl+Enter` arrives as a plain Enter (`^M`, probed on 3.6b), so it is its one `unsupportedKeys` entry, refused | `send-keys "Ctrl a"`, space-separated (**Z**); `Esc` is the one renamed key and every other name in the alphabet was accepted, so `unsupportedKeys` holds no named key. `ctrl+Enter` arrives as a plain Enter (`^M`, probed on 0.44.2), so it is the one entry, refused. It REFUSES a name it does not know (exit 2) rather than typing it. `Super a` exits 0 and delivers a bare `a`, so a `meta` chord is refused | `send-keys`, one call per batch, tokens joined by spaces (**TU**: every named key and every printable ASCII character arrived as a terminal's bytes, `shift+Tab` as `ESC [ Z`, `ctrl+alt+Delete` as `ESC [ 3 ; 7 ~`). A space is sent as `Space` and a comma as `Comma`, because tuios splits keys on both, so `unsupportedKeys` holds no named key. `ctrl+Enter` was never probed, so it is the one entry, refused until a probe shows it arriving as itself. The daemon parses every token before it sends any, so a batch holding a chord it refuses (`ctrl++`) sends nothing and answers `refused`. tuios's `meta+` is Alt and its Super reaches no pane, so a `meta` chord is refused before anything is sent | `terminal.keys`, by name (`Escape` is `esc`). A character the core has no name for (`$`, `!`) goes as raw text when it carries no modifier. A `meta` chord, `ctrl+Enter` and an unnamed modified key are refused, and the batch is checked whole before anything is sent (**HC**) | `send-key -b <id> -- <key>…`, `+`-joined (**RX**). Every named key arrived as itself on `cat -v`; `ctrl+Enter` arrived as `^[[27;5;13~`, not `^M`, so it is sent. Refused: `meta` (delivered nothing), `alt` with a capital (arrived lower case), `+` under a modifier (delivered nothing). A bare capital is sent as `shift+<letter>`. One key rex has no name for refuses the whole batch |
| `renamePane` | `POST …/rename` | `pane.rename`, `null` clears (**API** § Rename) | **no** (**TN**) — Tern renames tabs or sessions | `select-pane -T <label>`, and `-T ""` clears (**T**) — tmux's ONE title slot, shared with whatever the pane's program prints, so the adapter remembers what it set (see § Contract-owned rules, *Pane naming*) | `rename-pane --pane-id <id> -- <label>` (**Z**); an empty label restores zellij's own name, which is how `null` clears. zellij's ONE title slot, shared the same way and split the same way | `set-window {name}`, and `name: ""` clears (**TU**). Two slots, as on Herdr: `custom_name` is the name, `title` is the shell's, so no memory is needed | **no** (**HC**): no method renames a terminal | **no** (**RX**): `block rename` sets a real label, but rex fills it with its own defaults (`shell`, `Block <id>`), so a name the operator chose cannot be told from one rex chose |
| `closePane` | `POST …/close` | `pane.close` (**API** § Close) | `tern close <id>` (**TN**) | `kill-pane` (**T**) | `close-pane --pane-id <id>` (**Z**) | `close-window` (**TU**) | `terminal.kill`. A terminal that already finished is `gone` (**HC**) | `block close <id>` (**RX**); the window goes with its last block |
| `createTab` | `POST /api/tab` — JSON body `{"workspaceId": …, "label"?: …, "cwd"?: …}`; the space id is the one the snapshot reports (`GET /api/snapshot`), which under zellij is always the constant `session` | `tab.create`, returns the fresh shell (**API**) | `tern new tab [session] [--cwd]` (**TN**) | `new-window -d -P -F` returns the fresh pane's ids (**T**); `-d` so nothing the operator is looking at moves. **Refused** on tmux < 3.7 while the global `window-size` is `manual`: the spawn segfaults the whole server (tmux #4849, fixed in 3.7), so the adapter reads the option first and hands the operator the `tmux set -g window-size latest` that clears it — it never sets the option itself | `new-tab [--name] [--cwd]` prints the new tab's stable id; the fresh pane comes from the listing straight after, which the probe found already populated (**Z**) | `new-window {workspace, focus:false}` on the lowest empty workspace other than the one showing, then `set-workspace-name` for a label (**TU**). Refused when every workspace is in use, nine by default | `terminal.run` with `herdr.space`, a new `herdr.tab`, `no_parent` and `no_notify`; herdr-app shows it as a new tab. Collie writes no layout (**HC**) | `window new [label] -s <session> --focus=false --json [--cwd]`, which names the window and block it made (**RX**) |
| `splitPane` | `POST /api/launch` with `place: {"kind": "pane", "anchorPaneId": …, "direction": "right"\|"down"}` (M110, ADR 0193). It means exactly: a new pane beside ONE pane, on its right or below it, taking half of that pane's area, in its tab, opening a fresh shell. A ratio, `left`, `up` or a split of the whole tab is a capability of its own when it comes. It never moves the focus (§ Contract-owned rules, *A split never moves focus*) | `pane.split {target_pane_id, direction, focus:false, cwd?}`, never a `ratio`; the answer is `{type:"pane_info", pane}`, and a gone anchor is `pane_not_found` (**API**, probed 2026-12-01 on a scratch server, herdr 0.9.5). A headless server with no client never refuses a small pane | **no** (**TN**) — no verb splits one pane beside another | `split-window -d -h\|-v -t <pane> -P -F` (**T**, probed 2026-12-01 on tmux 3.7c): `-h` is right, `-v` is down, `-d` keeps the active pane. A gone target answers `can't find pane` (`gone`), a pane too small answers `no space for a new pane` (`refused`). It carries the same `window-size manual` refusal as `createTab` | **no** (**Z**) — `new-pane --direction` splits only the pane that has zellij's own focus, so a split of another pane would move the operator's screen first | **no** (**TU**) — tuios lays out windows, and has no verb for a pane beside a pane | **no** (**HC**) — herdr-app owns the split tree of a tab (`HC_API.md`), and a terminal Collie starts cannot ask it for a place | **no** (**RX**) — no verb splits one block beside another |
| `renameTab` | `POST /api/tab/:id/rename` | `tab.rename`, non-null only (**API** § Rename) | `tern rename <block> <name>` (**TN**) | `rename-window -t @N -- <label>` (**T**) | `rename-tab-by-id <n> <label>` (**Z**) | `set-workspace-name` (**TU**). tuios workspaces carry names, and a rename raises `workspace-renamed` | **no**: tab names belong to herdr-app | `window rename -s <session> <window> <label>` (**RX**). An unnamed window is labelled `Window <last 8 of its id>`, read as unnamed |
| `closeTab` | `POST /api/tab/:id/close` | `tab.close` — a bulk pane-close (**API** § Close) | `tern close <pane>` for every pane in the tab (**TN**) | `kill-window` (**T**) — and it ends the session too when it was the last window, exactly as tmux itself does | `close-tab-by-id <n>` (**Z**) — and zellij closes a tab whose last pane goes away, exactly as it does by hand | `close-window` for every pane on the workspace (**TU**), a bulk pane close | **no**: tabs belong to herdr-app | `window close -s <session> <window>` (**RX**) |
| `setFocus` | `POST /api/pane/:id/focus` — the pane sheet's "Show in terminal" row | `pane.focus {pane_id}`, ONE call: probed 2026-08-25 against the `collie-demo` sandbox session, the reply was `pane_info` and the next snapshot moved `focused_pane_id`, `focused_tab_id` AND `focused_workspace_id` together, so `tab.focus`/`workspace.focus` are never called. A pane that has gone answers `pane_not_found` (probed read-only against the live server) → `gone` | `tern focus <id>`, ONE call (**TN**): probed on a block in a background session, it moved the window to that session, showed the block's tab and focused the block together | `select-window -t <window> ; select-pane -t <pane>` — one invocation, both levels, because a screen showing the right window and the wrong pane is a half-kept promise (**T**, probed 2026-08-25 on the test server: `window_active` and `pane_active` moved together) — **plus `; switch-client -c <client_tty> -t <session>` for every attached non-control client sitting on another session**, because tmux's current window belongs to the SESSION and those two commands move nothing on a terminal that is showing a different one (**T**, probed 2026-08-25 on the two-session test server: focusing a `collie-tmux` pane answered `{ok:true}` while the client on `ss-wp` stayed put; with the switch-client leg the client moved and `#{session_name} #{pane_id}` followed). No client attached ⇒ nothing to switch, and the window/pane selection alone is right: the next attach lands there. The window id, the session id and the clients all come out of the same listing the snapshot uses, so a stale pane id is `gone` before anything is spawned; `can't find window:` / `can't find pane:` classify as `gone` | **no** (**Z**) — `action focus-pane-id` exists on 0.44.2 and does NOTHING: probed 2026-08-25 with a client attached, both `focus-pane-id terminal_3` and the bare `focus-pane-id 3` exited 0 while `list-clients` still reported the client on `terminal_0`, and `focus-next-pane` moved it, so the session was live. `go-to-tab <n>` DOES work (1-based over tab position, probed) — and a tab-level approximation is deliberately declined: the promise is "this pane is in front", and showing a tab whose focus sits on a neighbour is the quiet lie conformance exists to catch | `focus-window`. One call moves the session's focused window AND shows its workspace (**TU**). Probed with a real `tuios attach` in a pty and a tuios-web client over its websocket, both attached at once; see *Focus with a terminal and tuios-web attached* below. tuios has no verb that moves a client to another session, so when no client shows the pane's session and one shows another, the call is `refused` with that session's name. With no client attached it goes ahead, and the next attach lands there (probed). A window that has gone, or runs on another machine, is `gone` before anything is sent | **no** (**HC**): focus is per screen, in herdr-app's `view.json`, and not in the core. No pane reads as `focused` | **no**: `rex focus <block>` makes the block's window active on the server, but a screen follows only where a Rex app shows the session, and none was attached in any probe (Linux has no screen client), so it is not declared. A pane still reads `focused` only while an app (not a CLI client) is attached to its session (`client ls -s`) (**RX**) |
| `createSpace` | `POST /api/workspace` | `workspace.create` (**API**) | `tern new session <name>` (**TN**) | `new-session -d -P -F` (**T**) — claimed: it is one verb, it is detached, and a duplicate name comes back as `refused` with tmux's own sentence. It carries the same `window-size manual` refusal as `createTab`: `new-session` spawns a window too, so tmux #4849 kills the server here as well | **no** (**Z**) — `zellij attach --create-background` does make a detached session, but every zellij verb is scoped to ONE session, so a session created here would be invisible to the adapter that made it | `new-session {name, cwd}`, detached. A taken name answers `session_exists`, which is `refused` with tuios's own sentence (**TU**) | `terminal.run` with a fresh `herdr.space` and a fresh `herdr.tab`; herdr-app shows the ids it does not know as a new space and tab, named after the folder, so a space name cannot be set from the phone. Collie writes no layout (**HC**) | `new [label] --json [--cwd]`, which names the session, window and block it made (**RX**) |
| `pushTopologyEvents` | `bridge/event-poker.ts` | full event catalog: workspace/tab/pane created, closed, renamed (**API** § Event stream) | `tern events` streams NDJSON topology lifecycle events (**TN**) | control mode pushes `%window-add`, `%session-changed` (**T**) | **no** (**Z**) — no CLI verb announces one. `zellij watch` is a read-only attach, `zellij pipe` needs a WASM plugin on the other end, and `action --help` has no event verb. The adapter censuses `list-panes` instead: 3 s after any change, doubling to 12 s while nothing moves | `subscribe`: `window-created/-closed/-exit/-retitled/-focused/-moved/-minimized/-restored`, `workspace-switched`, `workspace-renamed`, `session-created/-closed`, and `gap` (**TU**) | yes (**HC**): `created`, `finished`, `removed`, `labels` and herdr-app's layout `doc` event | `session_created`, `session_destroyed`, and `window_*`, `block_closed`, `active_window_changed`, `*_label_changed` inside `session_event` (**RX**). `client_*` events are CLI connections, two per call, and are ignored |
| `pushPaneEvents` | `bridge/event-poker.ts` | `pane.agent_status_changed`, pane-scoped (**API** § Event stream) | **no** (**TN**) | `%output`, but only for the panes of the session a control client is ATTACHED to (**T**) — so the adapter attaches one per watched session, capped, and a 5-second listing is the floor | `subscribe --ansi --format json --pane-id <id> …` — several panes per stream, newline-delimited JSON `pane_update` frames (**Z**). It also emits one `pane_closed`, the single topology fact zellij does push, which shortens the census rather than replacing it | `agent-state`, `attention`, `bell`, `notification` and `output`, routed to the watched panes (**TU**: `send-text` produced an `output` callback in **3 ms**, `tuios set-agent-state` an `agent-state` callback in **20 ms**, CLI start-up included). `output` is subscribed only while a pane is watched | yes (**HC**): `status`, `turn`, `title` and `foreground` of a watched terminal | `program_status_changed` / `_removed`, `title_changed`, `pwd_changed`, `process_changed`, `child_exited`, as `block_event`s on the `--all` stream (**RX**). Not content: rex streams a terminal's output only on a data connection the CLI does not expose |
| `listSessions` | `bridge/sessions.ts` `SessionRegistry.refresh()`, the snapshot's `sessions` list and `?session=<name>` | **yes** (**API**): a Herdr install keeps its sessions at `<configRoot>/herdr.sock` and `<configRoot>/sessions/<name>/herdr.sock`, and a cleanly stopped session removes its socket, so the whole answer is one directory listing and a few `exists` calls, off the socket entirely (`bridge/mux/herdr/sessions.ts`). One bridge fronts them all, which is the behaviour multi-session has always had | **no** (**TN**) — every session of the daemon is a space; separate daemons are not listed | **no**, probed 2026-09-08 on tmux 3.6b: every session of this server is already a Collie space, so the only other instance is another SERVER, and tmux has no verb that lists servers (`tmux list-servers` answers `unknown command`, and `list-sessions` needs a server to ask in). A scan of `/tmp/tmux-<uid>` is not an answer either: it misses every `-S /path` server, and `tmux -L probe kill-server` left the socket file on disk, so the scan cannot tell a live server from a dead one. A second tmux server is fronted by a second collie | **no**, and NOT because zellij cannot list. Probed 2026-09-08 on zellij 0.44.2: `list-sessions --no-formatting` names every session on this machine and marks the stopped ones `(EXITED - attach to resurrect)`, a detached session still answers `action list-panes --all --json`, and a session name IS this adapter's endpoint, so the list and the endpoints are both real. What is declined is the price: zellij has no socket, so every read is a process (two per census, per session), and one collie fronting five sessions would spawn ten processes per poll interval for panes nobody asked to see. One collie drives one zellij session, which is the shape zellij takes anyway, and it is the same fact that declines `createSpace` | **no** (**TU**). Every session of this daemon is already a space. Another daemon lives under another `XDG_RUNTIME_DIR`, and tuios has no verb that lists daemons | **no**: each core session has its own socket and one collie drives one. Point another collie at it with `HC_SESSION` | **no** (**RX**): a rex server holds every session, and one adapter reads them all as spaces |

### Deliberately not capabilities

- **Image upload** (`POST /api/pane/:id/upload`). Read the route: `uploadPane` takes the config and
  never the multiplexer. It writes a file to the bridge host's disk and returns a path the operator
  pastes. A multiplexer cannot decline it, so declaring it would be theatre.
- **The floor**, above.
- **A single key.** `sendKeys` is one door; the keys behind it that a given multiplexer refuses are
  listed in that adapter's `unsupportedKeys` (Herdr's are enumerated in **API** § key grammar). One
  missing key must not close the door. A chord the multiplexer would deliver as a PLAINER key is
  listed there too, whole: `ctrl+Enter` reaches a tmux or zellij pane as a plain Enter, so sending it
  would press Enter (`EXTENDED_ONLY_CHORDS`, `bridge/mux/keys.ts`). A surface that offers a key as a
  button asks `keysDeliverable` (`bridge/mux/capabilities.ts`) first.

## Pointing a collie at a multiplexer

Three keys. `bridge/config.ts` resolves them once at startup and `bridge/index.ts` is the only place
they become an adapter. **`COLLIE_MUX` has no default any more**: the first `collie start` without one
probes for a live Herdr socket, a running tmux server and zellij sessions, and then asks — or, with no
terminal, takes the only one it found and says so. Zero or several, and it refuses rather than guess.
Whatever it settles on is written into the config-dir `.env`, so the question is asked once.
One case is settled before the question: with no `COLLIE_MUX`, no Herdr TUI socket and a herdr-core
socket where `hc` would dial, the bridge and `collie start` both pick `herdr-core`
(`bridge/mux/herdr-core/pick.ts`), and the bridge logs why. The service unit then carries
`COLLIE_MUX=herdr-core`, with `HC_SESSION` and `HC_SOCKET` when the operator set them
(`cli/unit.ts`), and `collie update` runs no `herdr plugin` command (**HC**).

| Key | Default | What it says |
| --- | --- | --- |
| `COLLIE_MUX` | — (asked on first start) | Which adapter drives this collie. An unknown name refuses to start, with the valid ones in the message. |
| `COLLIE_MUX_ENDPOINT_<NAME>` | — | Where that adapter's multiplexer lives, in **its** words. Herdr reads `HERDR_SOCKET_PATH` instead, so nothing about an existing deployment moves. For tmux: `COLLIE_MUX_ENDPOINT_TMUX` is a server **socket name** (`-L`) when it has no `/`, a **socket path** (`-S`) when it does, and **empty means tmux's own default server**. For herdr-core: the core's client socket path. Empty means the socket `hc` would dial: `HC_SOCKET`, else `$XDG_RUNTIME_DIR/herdr-core/<HC_SESSION or default>.sock` (**HC** § Transport). |
| `COLLIE_TMUX_BIN` | — | Absolute path to `tmux`, when it is somewhere unusual. Empty probes fixed paths — never `PATH`, which a systemd unit and a Herdr plugin action do not share with the operator's shell. |
| `COLLIE_ZELLIJ_BIN` | — | The same, for `zellij`. The fixed-path probe tries `~/.local/bin` first, because that is where zellij's own installer puts it. |
| `COLLIE_REX_BIN` | — | The same, for `rex`. The fixed-path probe tries `$REX_BIN_DIR` first, which rex itself exports into every block — `/usr/bin` from the Linux package, the app bundle's `MacOS` dir on a Mac, the only place a binary lives there — then the usual prefixes. |

For zellij, `COLLIE_MUX_ENDPOINT_ZELLIJ` is a **session name**, and **empty means the single running
session** — with none, or with two, Collie refuses to start driving one rather than guessing, and the
message names what it found. A configured session that has exited is refused by name; it is never
silently replaced by a neighbour.

**One environment variable is load-bearing for zellij and easy to lose.** zellij finds its running
sessions through a socket directory under `XDG_RUNTIME_DIR`. Probed: the same `list-sessions` under
`env -i` reported a live session as `(EXITED …)`. A collie that sees every zellij session as exited is
looking at a unit file with no `XDG_RUNTIME_DIR`.

Multi-session discovery is a declared capability (`listSessions`) and no longer a question about which
multiplexer this is. `COLLIE_MULTI_SESSION` stays the operator's off switch, outside the capability,
and the adapter says whether there is anything to front. Herdr declares it and walks its own config
root; tmux and zellij decline it, each for a reason in the table above, so a tmux collie fronts the
one tmux server its endpoint names and a zellij collie fronts its one session.

**A collie pointed at another multiplexer never dials Herdr's socket.** `createMux` builds exactly the
adapter `COLLIE_MUX` names and no other, and the Herdr adapter is the only thing that dials the path
`HERDR_SOCKET_PATH` resolves to (`bridge/index.ts`). So Herdr need not be installed or running for a
tmux or zellij collie — the
[walkthrough](./docs/multiplexers.md#pointing-collie-at-a-multiplexer) starts one without it.

### Sessions and sources

A collie runs one terminal multiplexer as its primary session, plus the other sessions that adapter
reports through `listSessions`. Since M55 it may also run durable agents beside it: each entry of
`sources.json` (in the config dir next to `.env`, mode 0600) is one more session, named by the entry,
built by the same factory with the durable adapter, and kept for the life of the process. Only
discovered terminal sessions come and go with `refresh()`. A durable agent is never the primary, except on a
durable-only collie (`COLLIE_MUX=durable` with the old `COLLIE_DURABLE_*` variables), where its one
durable agent is the primary session named `default`. A pane's address stays (host, session, paneId), so two
durable agents may use the same conversation id. On a collie that runs a durable agent, every entry of the
snapshot's `sessions` carries a card (kind, mux, caps, where, state, experimental), and
`/api/config?session=<name>` answers that session's capabilities; with no durable agent, both are what they
were. The adapter reads its socket, URL and token from the source entry, never from the environment.

### What a space and a tab ARE, per multiplexer

The contract's nouns are space → tab → pane. Each adapter says which of its own levels those are, and
the answer is part of the adapter's header rather than folklore:

| Collie | Herdr | tmux | zellij | tuios | tern | herdr-core | rex |
| --- | --- | --- | --- | --- | --- | --- | --- |
| space | workspace (`w6`) | **session** (`$0`) | **the session, and there is exactly one** — a constant id, never the session's name | **session**, by its `id`. The name is what the wire takes, a rename leaves the id alone, and a daemon restart restores it (**TU**) | **session**, by its numeric id, labelled by its name | herdr-app space (`sp…`, from the `herdr.space` label and the layout document); `herdr-core` for terminals herdr-app does not show | **session** (`session:<uuid>`) |
| tab | tab (`t3`) | **window** (`@3`) | **tab** (`tab_3`, off zellij's stable `tab_id`) | **workspace** (`<session id>:2`), shown only while it holds a pane | **tab**, by its numeric id. An unnamed tab is labelled with its bare number | herdr-app tab (`tb…`); `herdr-core.1` in the implicit space | **window** (`window:<uuid>`); one labelled `Window <last 8 of its id>` reads as unnamed |
| pane | pane (`w6:p3`) | **pane** (`%7`) | **terminal** (`terminal_7`, carried through unchanged) | **window** (the window's UUID, carried through unchanged. It survives a rename, a move and a daemon restart, **TU**) | **block**, by its numeric id, carried through as a string | terminal (`t7`, the core's address, carried unchanged) | **block** (`block:<uuid>`, carried through unchanged), terminal blocks only |

tmux's three levels are Collie's three levels, and every id is carried through unchanged — which is
what makes them stable across a rename (a `session_id` survives what a `session_name` does not).

**zellij has the same three levels and does not get the same mapping**, and the reason is its CLI
rather than taste: every zellij verb is scoped to one session (`action --session`, and no verb lists
panes across sessions), so one adapter instance drives one session and its world has exactly one
space. That space's id is a **constant** rather than the session's name — a name is the one thing
about a session an operator could change, and identity rule 2 says an id may not move under them. The
tab id is prefixed (`tab_3`) because zellij's tab ids and pane ids are both bare integers and the two
namespaces are unrelated. One consequence to know about: zellij hands a new tab the lowest free tab
id, so tab ids **are** recycled — pane ids are not, which is where identity rule 4 actually bites.

**tuios has tmux's three levels, and every id holds.** A window id is a UUID that survives a
rename, a move between workspaces and a daemon restart. A session is addressed on the wire by its
NAME, which `rename-session` changes, so the space id is the session's `id` instead, which a rename
leaves alone and a restart restores (probed: `tuios kill-server`, `tuios start-server`, every session
and window id came back unchanged). A workspace is a numbered slot with an optional name, so a tab
id is the space id plus the number. tuios lists all nine workspaces, empty ones included, and the
adapter shows a workspace as a tab only while it holds a pane on this machine.

**How many spaces a multiplexer can hold is DECLARED, not counted.** Every adapter answers `spaces`
beside its capabilities (`bridge/mux/capabilities.ts`) — zellij `"one"`, tmux and Herdr `"many"` —
and it is published in `/api/config` under `mux`. It is not a capability, because nothing degrades:
there is no verb to decline and no control to grey out. The web reads it in one place
(`useMuxHasSpaces`, `web/src/lib/mux-capability.ts`) and drops the space strip on `"one"`, leaving
the tab strip as the top level; the way BACK out of a drill-in is navigation rather than a space, so
it stays. An absent answer reads as `"many"` — the fail-open direction, where at worst a strip shows
one chip, instead of hiding a level the operator cannot then reach.

**An exited zellij session reads as UNREACHABLE, not as an empty herd.** zellij keeps a stopped
session listed as `(EXITED - attach to resurrect)`; probed, `action` against one answers
`Session 'x' not found` and exits 1, so Collie says the same: `reachable()` is false, the snapshot
throws with a message naming the session, and the operator gets the disconnected banner. Resurrecting
it re-runs the session's commands, so it stays the operator's own `attach` to make.

**And zellij has THREE ways of saying "no session", which is why the adapter matches all three.** A
name it never knew answers *not found. The following sessions are active: …*; a box with none answers
*No active zellij sessions*; and `--session <name>` against a session that has since exited answers
**There is no active session!**. Measured on 2026-09-08 by killing a live peer's session: the third
spelling was unmatched, so the binding kept a name it could no longer use and the operator read *could
not read the session's listing* rather than the sentence that tells them an `attach` brings it back.

## Contract-owned rules

Fifteen things the contract owns outright, because an adapter deciding them independently is how the
seam rots.

| Rule | What the contract says | How each adapter meets it |
| --- | --- | --- |
| **Host locality** | The port takes no host, and **an adapter reports only panes whose terminal runs on this machine**. A multiplexer that links machines of its own may expose panes that live elsewhere; its adapter drops them, because the journal, the uploads and the audit log for a pane sit on the machine that runs it. A dropped pane is not a refusal and not an error, it is another collie's pane, reached by talking to that collie ([ADR 0036](./.adr/0036-the-map-of-machines-is-collies-a-mux-reports-one-machine.md), [ADR 0144](./.adr/0144-one-lead-one-door-and-the-operator-moves-the-crown.md)) | Herdr's daemon knows one machine, and the machine linking its 0.9.0 client added is client-side and off the socket, so nothing to drop today (**API**); tmux and zellij each serve one machine per server socket, and a remote session is somebody's ssh, not the adapter's (**T**, **Z**); tuios: a window with `host` set runs on another machine and is dropped, and the counts are counted without it (**TU**); herdr-core: an address with a `/` (`box/t7`) is a terminal on a machine added to the core, and the adapter drops it (**HC**) |
| **Identity** ([`identity.ts`](./bridge/mux/identity.ts)) | A pane id is opaque above the adapter, stable across reconnect/restart/rename, unique within one collie, never recycled, and safe as one URL segment | Herdr `w6:p3` (**API**); tmux `%0` (**T**); zellij `terminal_<n>` (**Z**) — three shapes, all carried unchanged; tuios: the window UUID (**TU**); herdr-core: the core's address, `t7`, carried unchanged and never reused on that core (**HC**) |
| **Keys** ([`keys.ts`](./bridge/mux/keys.ts)) | One neutral spelling: `+`-joined lower-case modifiers in canonical order `ctrl alt shift meta`, then a single character or one CapitalCase name from a **closed, complete** alphabet | Herdr's grammar is nearly it, minus `meta`→`super`/`cmd` (**API**); tmux and zellij each need a real translation table (**T**, **Z**); tuios: the same names, joined by spaces, a space and a comma spelled `Space` and `Comma`, and no `meta` (**TU**) |
| **Agent names** ([`agents.ts`](./bridge/mux/agents.ts)) | `MuxPane.agent` is `shell` or a name one of Collie's harness readers answers to: the phone's screen readers (`web/src/lib/harness/registry.ts`) and the journal readers (`bridge/journal/registry.ts`, aliases included). Both look the name up exactly, so a multiplexer's own id for a harness (`claude-code`) reaches neither, and an agent Collie has no harness for reads as a shell. `agents.test.ts` fails when the list drifts from the two registries, and the snapshot check enforces it | Herdr reports the short harness names the readers were written against (**API**); tmux and zellij report a shell unless a beacon names the harness, and the beacon carries Collie's own name; tuios maps its manifest ids (`claude-code` → `claude`) and reads any other harness as a shell (**TU**). Found by the tuios adapter, the first to report ids in its own vocabulary (#321); herdr-core maps the program's own `status.app` (`claude-code` → `claude`, `cursor-agent` → `cursor`) and reads any other as a shell (**HC**) |
| **The grid** | Already rendered by the multiplexer, colour only. Collie runs no terminal emulator ([ADR 0008](./.adr/0008-collie-does-not-run-a-terminal-emulator.md)) — an adapter may **decline** the grid; it never gets a VT parser written for it | all three render on demand (**API**, **T**, **Z**); tuios renders on demand too (**TU**); herdr-core hands out plain text with no colour, so it declares the grid and shows none (**HC**) |
| **Refusal** | One shape, four reasons, and `unsupported` is not a failure — the UI explains it (M10/06) instead of reporting an error | every adapter returns it rather than throwing; conformance checks both directions (M10/03); tuios: `window_not_found`, `session_not_found`, `pty_not_found` and `no_windows` are `gone`, any other daemon code is `refused`, and no code is `unreachable` (**TU**) |
| **Pane naming** | `paneLabel` is ONLY a name an operator gave the pane THROUGH COLLIE (`renamePane`). A title the pane's own program wrote is `terminalTitle`, never `paneLabel`. A multiplexer with one title slot cannot tell the two apart from its listing, so its adapter remembers the labels it set itself — in memory, keyed by pane id, cleared by `renamePane(null)` and when the pane leaves the listing — and reports everything else in that slot as `terminalTitle`. After a bridge restart an operator's earlier label therefore degrades to `terminalTitle`: still visible, less prominent, never a lie | Herdr has two slots and needs no memory — `label` is the operator's, `terminal_title` is the program's (**API** § Object shapes); tmux (`pane_title`, **T**) and zellij (the listing's `title`, **Z**) have one each and keep the memory described here; tuios has two slots, as Herdr does: `custom_name` and `title` (**TU**). Until the program sets a title, tuios fills `title` with its own placeholder, `Terminal <first 8 characters of the window id>`, and the adapter reports no `terminalTitle` for it. A pane rename through Collie also renames the pane's tab when the tab holds exactly that one pane and the adapter declares `renameTab`, because the person sees one name there; a tab with two or more panes keeps its name, and clearing a label (`null`) leaves the tab alone. The tab rename is best effort: its failure never fails the pane rename, and the audit line says `tabRenamed` |
| **Focus** | `MuxPane.focused` is **the pane the operator's own terminal is showing** — a fact the snapshot reports, never a pane Collie chose. Every adapter answers it on the floor; only CHANGING it is a capability (`setFocus`), and the phone changes it on one named tap and never as a side effect of navigation ([ADR 0031](./.adr/0031-freshness-is-a-declared-promise.md)). Focus is per-client everywhere, so "no client attached" is a real answer: `false` on every pane. **It is also per SPACE, and a reader must resolve the space first**: every space has an active tab with an active pane, so a server with three spaces reports three focused panes at once and only the one in the focused space (`MuxSpace.focused`) is on the operator's screen. Changing it is the same two levels — a `setFocus` that moves a pane inside a space nobody is attached to has kept the promise only for the next attach, so an adapter whose clients can sit on another space must carry them (tmux's `switch-client`, above) | Herdr reports `focused` per pane, and `session.snapshot` carries `focused_pane_id`/`focused_tab_id`/`focused_workspace_id` beside it (**API** § Object shapes) — read straight through. tmux: the active pane of the active window, which is a property of the SESSION, so every client on it sees the same pane; WHICH session is in front comes from `list-clients`, filtered by `client_control_mode` so this adapter's own watch never counts as a person (**T**, probed 2026-08-25: Collie's watcher `1`, two real terminals `0`; with none attached the old last-activity ordering still answers). zellij: `is_focused` is per-TAB (probed: two panes of one tab both report it after a split) AND'd with the tab's `active`, so a detached session — which marks no tab active — honestly reports no focused pane (**Z**, probed 2026-08-25); tuios: the session's focused window on the workspace it shows, read from `list-windows`; the space in front is the session a client is `attached` to, or the most recently active one when none is (**TU**); herdr-core: the core has no focus at all, so no pane is `focused` and `setFocus` is `unsupported` (**HC**) |
| **A split never moves focus** (`splitPane`, M110, ADR 0193) | A split puts its new pane in the anchor's tab and changes no `focused` flag of any pane, tab or space, also when the anchor sits in a background tab or space. The new pane is not focused. The rule is the *Focus* rule above applied to a create: a phone or a program must never move the operator's screen by making something. `splitPane` means exactly right or down, half of the anchor's area, beside that one pane. The conformance check `a split puts a new pane in the anchor's tab and moves no focus, in the focused tab and in a background tab` runs it with the anchor in front and behind, and checks that an adapter that declares it absent refuses it and makes nothing | Herdr sends `focus:false` on every `pane.split` (**API**); tmux passes `-d` (**T**); every other adapter declares it absent and answers `unsupported` (**TN**, **Z**, **TU**, **HC**, **RX**), and so does the durable adapter, which has no terminal |
| **Counts** | `MuxSpace.paneCount`, `MuxSpace.tabCount` and `MuxTab.paneCount` count **what the same snapshot carries**, never what the multiplexer's own listing counts. The two differ whenever an adapter drops a pane the contract has no place for, and the phone renders the count beside the panes it contradicts | Herdr's `pane_count`/`tab_count` come off the daemon's own workspace record and nothing is dropped (**API**); tmux counts the panes of each session and window it publishes (**T**); zellij counts the panes it publishes, because zellij's tab listing adds `selectable_floating_panes_count` and its plugin panes — a tab bar, a status bar, a floating release-notes pane — are in that number and are correctly dropped, so its tab said "3 panes" over 2 reachable ones (**Z**, measured 2026-09-08 on the crew leg, M22/04); tuios counts the windows it publishes, never the workspace's own `window_count`, because a window on another machine is dropped (**TU**) |
| **A blank `cwd`** ([`requestedCwd`](./bridge/mux/types.ts)) | An empty or whitespace `cwd` on a create request means **no directory asked for**, identical to omitting it. It is never turned into a flag, an argument or a path. The reason it arrives at all: `MuxPane.cwd` is empty when the multiplexer reports none, and the launch route hands a neighbouring pane's `cwd` straight down, so "unknown" reaches the port spelled `""` | all three route it through `requestedCwd` first — herdr leaves the option off (**API**), tmux omits `-c` (**T**), zellij omits `--cwd` (**Z**). Before the rule, a launcher row beside ANY zellij pane failed outright: zellij reports no pane cwd, so `--cwd` arrived with no value and zellij refused the whole call (measured 2026-09-08, M22/04); tuios omits `cwd` from `new-window` and `new-session` (**TU**) |
| **Transport death** | An adapter whose transport died *during* a call answers `unreachable`, never `refused`. One exception: a text write, a key write or a create whose request went out and got no answer, by a time-out, or by a connection that closed or failed with a socket error after the request was handed to it, answers `unconfirmed`, because the multiplexer may have acted on it; a multiplexer that cannot be reached at all stays `unreachable` (M100 spec 03 and 04, `aWriteTimeOutIsNotARefusal` and `aKeyTimeOutIsNotARefusal` in `bridge/mux/conformance.ts`). `refused` means the multiplexer understood and said no, so retrying is pointless — a transport that went away mid-call is the opposite, and mis-reporting it puts a red per-tap error where the disconnected banner and its retry belong | a dropped socket / closed stream (**API**); tmux's `server exited unexpectedly` and `lost server` classify with "no server running" (**T**, `tmux/protocol.ts`); a dead session's verb, and a read that RAN OUT OF BUDGET — a zellij read is a process spawn, not a socket round trip, so a busy machine can miss the 5 s budget, and the kill now names itself instead of arriving as an unparseable listing (**Z**, measured 2026-09-08 on a peer under a `crew update` push, `zellij/exec.ts`). Pinned per adapter — the conformance world has no perturbation for it, because killing a live transport mid-call is shaped differently in each transport and a shared knob would only model one of them; tuios: an exception with no daemon code, a closed connection included, is `unreachable` (**TU**); herdr-core: an exception with no `data.kind`, a connection that closed mid-call included, is `unreachable`; a `not_found`, `finished` or `machine_unknown` kind is `gone`, and any other kind is `refused` (**HC**) |
| **Worktrees** ([ADR 0126](./.adr/0126-collie-makes-a-worktree-with-git-and-opens-it-as-a-space.md)) | A worktree is Collie's. The bridge runs git on the host and opens the checkout with `createSpace`. An adapter has no worktree verb. `createWorktree` is still a capability name the phone reads, but no adapter declares it: the bridge lifts it when the adapter declares `createSpace` and a git binary is found, and refuses an adapter that declares it itself. The repo and whether a space is a linked worktree are read from the space's folder on disk, never from the multiplexer. The repo and the worktree verbs run with the person's rights, as the person's shell would. The reason it is the contract's: a worktree verb on the port was one vendor's feature, and the Herdr core, whose spaces belong to herdr-app, has none to offer | every adapter that declares `createSpace` gets worktrees from the bridge alone: Herdr (`workspace.create`, or `worktree.open` when the request carries the worktree fact, see the next row, **API**), tern (**TN**), tmux (**T**), tuios (**TU**) and herdr-core (**HC**). zellij declares no `createSpace`, so it has no worktree either (**Z**). The default folder is still Herdr's own (`[worktrees] directory` in its `config.toml`, else `~/.herdr/worktrees`), so a checkout made before the rule keeps its place |
| **The status record** (`MuxPane.programStatus`, [`program-status.ts`](./bridge/mux/program-status.ts), [ADR 0182](./.adr/0182-a-pane-carries-the-programs-own-status-record.md), 2026-11-25) | ONE shape for what a program said about itself with OSC 7501, its root record: `state` (`idle`, `working`, `done`, `blocked`, `error`), and `kind` (`permission`, `question`, `auth`, with `blocked` only), `msg`, `progress` (0 to 100, in steps of 10), `app`, `title` when it sent them. Every adapter fills it through `cleanProgramStatus`, which cleans `msg` and `title` with the title normalizer and caps them at 200 and 80 graphemes. It rides BESIDE `status` and `blockedBy` and decides neither: `error` is still `blocked` plus `blockedBy: "error"`. It is set only on a pane whose agent the report named. It lives as long as the multiplexer keeps the report, and the adapter passes that on as it is: the protocol says `done` and `error` outlive the program, but both multiplexers that keep a report drop it when the program exits, and an adapter that kept it itself would leave a record on a pane that now reads as a shell, or an agent that quit under Needs you. No adapter reads a screen to make one | herdr-core: the `status` object of `terminal.list` (**HC**), which also carries `msg`, `title` and `progress`. rex: `block call … program_status`, root record only (`id` empty), whose keys are `state`, `kind`, `app`, `effective_app`, `msg` and `title` (decoded) and `progress` (a number), probed 2026-11-25 with a child process printing reports in a `collie-lab-*` session; a record of the block's own login shell is still not read. Rex keeps a record until the process it names as `owner` exits, and that is not always the writer: a report printed by a child of a `sh -c` block program was owned by that `sh` and outlived the child (probed 2026-11-25). Herdr, tmux, zellij, tuios, tern and durable leave it absent |
| **A worktree space** (`MuxSpaceRequest.worktree`, [ADR 0126](./.adr/0126-collie-makes-a-worktree-with-git-and-opens-it-as-a-space.md), 2026-11-13) | A `createSpace` request MAY carry `worktree: { repoRoot }`: a fact that the folder (`cwd`) is a linked git worktree of the repository at `repoRoot`. `repoRoot` is the **main repository root**, never a linked checkout's top level. The bridge guarantees it: the worktree route reads it with `git rev-parse --git-common-dir`, and `withRepoFacts` ([`repo-facts-mux.ts`](./bridge/repo-facts-mux.ts)) fills it from the folder's `.git` file for every other caller, so a launch or a plain "New space" on a linked worktree carries it too. The fact is made on the machine that owns the folder and never crosses a crew link (the member runs its own create). An adapter **MUST** open the folder and answer the same `MuxCreatedPane` shape with the fact as without it. It **MUST NOT** refuse, or answer differently, because the fact is present. It **MAY** use the fact to file the space under its repository in its own record. When its own worktree call is missing or answers with a refusal, it **MUST** fall back to its plain open. A rejection that may have opened the folder (a timeout, a dropped connection) **MUST** be answered as a refusal, and **MUST NOT** be followed by a plain open in the same call, which could open the folder twice. The caller retries, and the retry does not reach the adapter while a space shows the folder: the bridge reuses that space first ([`worktree-reuse.ts`](./bridge/worktree-reuse.ts)), so this holds on every adapter without any of them keeping a memory of folders. An adapter with no record of worktrees ignores the fact. It is a fact, not a verb: it adds no capability, and a request without it behaves as it always did. The conformance check `a space request that names a worktree is answered like one that does not` runs against every adapter, those that decline `createSpace` included | Herdr (**API**) opens it with `worktree.open` (`cwd` the repo root, `path` the checkout) so Herdr's sidebar nests it; it learns once that a server lacks the method, and any error answer falls back to `workspace.create`. tmux, tuios, tern and herdr-core ignore it (**T**, **TU**, **TN**, **HC**), and zellij and the durable adapter decline `createSpace` the same way with or without it (**Z**) |

Three traps worth naming, the first two found while writing this table:

- **Scrollback is not history.** zellij's `dump-screen --full` is untyped screen text; the journal
  reads the *agent's own log* and knows turns, tools and content ([`bridge/journal/`](./bridge/journal/)).
  If screen scrollback is ever exposed it gets its own capability name — never `agentSessionRef`.
- **The pane list is not the pane.** Collie's `AgentView` carries things only Collie knows (when you
  last looked, whether a pane is unseen). Those are the bridge's, not the multiplexer's, and
  `MuxPane` deliberately stops short of them.
- **A title outlives the program that wrote it.** tmux keeps a pane's `pane_title` after the program
  that printed it has exited (live-observed: a bare `bash` still advertising a finished agent's task).
  The adapter reports both raw facts — the title as `terminalTitle`, the foreground command as
  `foregroundCommand` — and the bridge marks the pair "a shell + a title" as a stale title
  (`bridge/state-engine.ts`), which the phone renders quietly instead of as the pane's name. Nothing
  is dropped: a title is never deleted on a guess about who wrote it.

### What still differs by multiplexer when a worktree is opened

The fact removes one difference. These remain, and each is a property of the multiplexer, not of the contract. None of them is in Collie's own session list except where it says so; the list nests a worktree under its repository on every multiplexer from the folder's `.git` on disk (`withRepoFacts`), whatever the multiplexer's own record says.

- **A parent space (Herdr only).** `worktree.open` needs the repository's own workspace. When none is open, Herdr opens one itself, unfocused, as the parent. Herdr's own `worktree.create` did the same before M81. tmux, tuios, tern and herdr-core open exactly one space and never add a parent. Collie's list shows Herdr's parent as one more ordinary space with a shell pane.
- **The multiplexer's own nesting.** Only Herdr's sidebar groups by a worktree record, and only when the open worked. When Herdr refuses the call, or lacks it, the space is plain in Herdr's sidebar. In Collie's list it is nested all the same. tmux, tuios, tern and herdr-core keep no such record.
- **The label.** Herdr honours it, and renames a space that already shows the checkout. tmux uses it as the session name, and refuses a second session of that name. tuios and tern use it as the name (tern makes `session-<time>` when none is given). herdr-core ignores it: herdr-app names the space after its folder. Collie's list shows the name the multiplexer gave.
- **A retry after a lost answer is the same on every multiplexer.** The bridge, not an adapter, handles it: a create whose checkout already exists first looks in the current snapshot for a space whose first pane stands in that folder (real paths) and uses it, so no adapter is asked to open the folder twice. A launcher row is typed there only when that pane is a live bare shell; otherwise the answer says the launcher was not started. What is left is the case where the multiplexer opened the folder and its snapshot cannot be read at that moment: the bridge then opens it the ordinary way, and tmux, tuios, tern and the Herdr core can add a second space (Herdr answers `already_open`).
- **A subfolder.** The fact belongs to a checkout's top-level folder. `withRepoFacts` also sets it for a folder inside a linked worktree, and Herdr then refuses the open (`worktree_not_found`) and gets the plain space. Collie's list is unaffected.
- **Focus.** Herdr is opened with `focus:false`, tmux creates the session detached. The tuios, tern and herdr-core paths send no focus call. None of this was measured on a live multiplexer for the worktree case.

### A multiplexer with no screen

`durable` is the one adapter whose panes have no terminal behind them: a durable agent owns its
conversations and draws nothing ([ADR 0146](./.adr/0146-a-durable-agent-is-a-session-with-no-screen-that-acts-by-id.md)).
The contract names that case instead of bending the rules above for it, and the conformance suite
holds it to what is written here.

- **Focus.** There is no operator terminal to show a pane, so a world that cannot move focus out of
  band (it leaves `focusOutOfBand` unset) owes the opposite of the focus rule: no pane is ever
  reported `focused`, `setFocus` is not declared, and a call to it answers `unsupported`. Every other
  adapter must supply `focusOutOfBand`, so the half that proves "the snapshot reports the terminal's
  focus" still runs for all of them.
- **Agent names.** A pane reports `durable` as its agent. The name is in
  `MUX_SCREENLESS_AGENT_NAMES` ([`agents.ts`](./bridge/mux/agents.ts)) and not in `MUX_AGENT_NAMES`,
  because that list is exactly the names the screen and journal readers answer to, and a durable pane
  reaches neither: the bridge keeps its own log, and the phone shows Chat alone. `isMuxAgentName`
  accepts both lists, so the name passes the floor without becoming a reader.
- **The grid.** `paneGrid` is not declared, so the grid read answers `unsupported`, which is the
  existing rule for a declined grid. Typed keys and new tabs answer the same way.
- **The durable agent's own controls.** `sendTurn`, `steerTurn`, `abortTurn` and `starters` are declared from the
  durable agent's `caps.send`, `caps.steer`, `caps.abort` and `caps.starters` (WIRE.md section 4) of the last good read,
  and no other adapter declares them. The phone draws the text box, Steer and Stop in the belt, and the new-tab and
  new-space buttons that open the New page, only for a capability that is declared `true`. A durable pane
  whose agent declares no `sendTurn` has no text box; with no open question, no action, no Stop and no
  starters either, it has no bottom block.
- **Durable agent actions.** `programActions` is declared from the durable agent's `caps.actions` of the last good read,
  and no other adapter declares it. A pane the durable agent lists buttons for carries them as `actions` (at most
  four, each cleaned by the adapter: a label of at most 16 characters, one of twelve icon names or none).
  `paneActions(paneId)` reads them from the last listing and asks nothing; the snapshot attaches them at serialise
  time, like `turnId`. A tap is `POST /api/pane/:id/action`, which hands the adapter ONE `action` control through
  `controlTurn` with the receipt rules of send and abort (WIRE.md section 7.10), never retried. The durable agent's 404
  `no-such-pane` is `gone`, its 404 `no-such-action` and 422 `action-refused` are `refused`, its 409 `stale` is
  `stale`, and a POST that may have left without an answer is `unknown`. The phone draws the buttons in the
  durable agent's section of the belt only for a declared `programActions`, and reads an unanswered one as absent.
- **Renaming.** `renameTab` and `renameSpace` are declared from the durable agent's `caps.rename` of the last
  good read, and no other adapter declares `renameSpace`. Each posts `POST /rename` with `kind: "tab"`
  or `kind: "workspace"` and a request id the adapter mints (WIRE.md section 7.8), once and never
  retried. A durable agent that declares no `rename` answers `unsupported` with no socket touched. The
  durable agent's 404 is `gone`, its 422 `rename-refused` is `refused`, and a POST that may have left
  without an answer is `refused` with a detail that says the rename may have been applied.
  `renamePane` stays undeclared: a pane's title is the conversation's, and Collie keeps no operator
  label for it. `renameSpace` is an optional method of the port (`renameSpace?`), so Herdr, tern, tmux,
  zellij and tuios have none and never declare it: none of their adapters names a space today. The
  phone draws the Rename row of the space sheet (`POST /api/space/:id/rename`) only for a declared
  `renameSpace`, and reads an unanswered one as absent.
- **Closing.** `closePane` and `closeTab` are declared from the durable agent's `caps.close` of the last good
  read. Each posts `POST /close` with `kind: "pane"` or `kind: "tab"` and a request id the adapter mints
  (WIRE.md section 7.9), once and never retried. A durable agent that declares no `close` answers
  `unsupported` with no socket touched. The durable agent's 404 `no-such-target` is `gone`, its 422
  `close-refused` is `refused`, its 409 `not-supported` is `unsupported`, and a POST that may have left
  without an answer is `refused` with a detail that says the close may have been applied. There is no
  workspace close capability: the phone has no control for it, so a workspace close stays on the wire.
- **History and reopen.** `programHistory` is declared from the durable agent's `caps.history` and
  `reopenConversation` from `caps.reopen` of the last good read, and no other adapter declares either
  (M53 spec 11, WIRE.md section 7.16). Three optional methods of the port carry them:
  `listConversations(page)` and `conversationItems(id, page)` are reads of the durable agent's own record, open
  and closed, paged by an opaque cursor, asked only when the phone opens the list or a conversation;
  `reopenConversation(id)` posts `POST /reopen` with a request id the adapter mints, once and never
  retried, and answers the pane that shows the conversation again. A durable agent without the cap answers
  `unsupported` with no socket touched. The durable agent's 404 is `gone`, its 422 `reopen-refused` is
  `refused`, a cursor the durable agent never gave is `refused` before anything is sent, and a POST that may
  have left without an answer is `refused` with a detail that says the conversation may have been
  reopened. Each pane names its session `sessionId ?? pane.id`, the key of the bridge's own log of it.
  The home of a durable machine is its conversation list, open and closed: the phone fills in the closed
  ones only for a declared `programHistory`. A closed conversation opens read-only,
  with the Reopen button only for a declared `reopenConversation`.

### Focus with a terminal and tuios-web attached

**Probed on 2026-10-01 against tuios main (`c24cbc80`), because #321 asked for it.** Two clients
attached to one throwaway daemon at once: a real `tuios attach` in a 120x40 pty, and tuios-web bound
to 127.0.0.1 with a headless client on its `/ws` socket, sending the size a browser sends. Both
clients' output ran through a VT emulator (pyte), and the table records what each client drew and
which pane its sidebar marked focused. Session `probe` holds `alpha` and `gamma` on workspace 1 and
`beta` on workspace 2; session `other` holds `omega`. Every `setFocus` went through the adapter.

| Clients | Call | Answer | Terminal draws | tuios-web draws | Snapshot's focused pane |
| --- | --- | --- | --- | --- | --- |
| both on `probe` | `setFocus(beta)` | ok | `beta`, workspace 2 | `beta`, workspace 2 | `probe/beta` |
| both on `probe` | `setFocus(gamma)` | ok | `alpha` + `gamma`, `gamma` marked | the same | `probe/gamma` |
| terminal on `other`, web on `probe` | `setFocus(beta)` | ok | `omega`, unchanged | `beta`, workspace 2 | `probe/beta`, and `other/omega` |
| terminal on `other`, web on `probe` | `setFocus(omega)` | ok | `omega` | `beta`, unchanged | `other/omega` |
| terminal on `other`, none on `probe` | `setFocus(gamma)` | `refused`: *The terminal shows session other. tuios cannot move it to session probe.* | `omega`, unchanged | (not attached) | unchanged |
| none | `setFocus(gamma)` | ok | a terminal that attaches to `probe` afterwards lands on `gamma` | | `probe/gamma` |

What it settles. Focus is the SESSION's in tuios, so every client on a session follows one
`focus-window` together, and the snapshot reports what they both show. A client on another session is
not moved, because tuios has no verb that moves a client between sessions; with two clients on two
sessions, both spaces are focused in the snapshot, which is true (two screens show two sessions).
The adapter refuses only when no client shows the target session and some client shows another, so
the call never answers ok while moving nothing anyone sees.

## Conformance across a crew link

**Measured on 2026-09-08, in the VM lab: a tmux peer and then a zellij peer, both under a herdr
lead.** The read-only set was
run against each peer's panes through the lead's HTTP surface with `?host=<member>`
([`scripts/crew-mux-probe.ts`](./scripts/crew-mux-probe.ts)), and against that peer's own multiplexer
adapter-locally on the peer itself ([`scripts/mux-probe.ts`](./scripts/mux-probe.ts)). Both peers
scored **10 of 12 through the lead and 12 of 12 adapter-locally**, and the same two checks failed on
both — which is what makes the gap readable as a property of the crew surface rather than of either
multiplexer. The two runs do not grade the same thing, and this section says which side grades what
— so nobody reads a crew run as covering the port, or an adapter run as covering the link.

`MuxTarget` takes no host and never will ([ADR 0036](./.adr/0036-the-map-of-machines-is-collies-a-mux-reports-one-machine.md)),
so a suite cannot be pointed at another machine's multiplexer. It is pointed at the LEAD instead.
That works because the host axis is the crew's, but it means the transport under the suite is the
**phone's route table** (CREW_PROTOCOL.md §5, [`bridge/crew/forward.ts`](./bridge/crew/forward.ts)),
which is narrower than the mux port in five measured ways.

| What the crew surface cannot carry | Which check goes ungraded | Grade it here instead |
| --- | --- | --- |
| `listSessions` has no forwardable route. The worktree routes (`GET /api/worktree/plan`, `POST /api/worktree`) are forwarded to the addressed host, whose bridge runs git there, so they grade no adapter verb on either side | *an undeclared capability answers `unsupported`* — a refusal for `listSessions` cannot be observed across a link at all | adapter-locally, on the peer |
| the pane-read route fixes `MuxGridRequest` at `{scope:"recent", styling:"preserve"}` (`readPane`, `bridge/server.ts`) | *a declared grid read answers the contract's shape* — a `viewport` or `strip` read is not askable across a link | adapter-locally, on the peer |
| `refresh` has no forwardable route | *`refresh()` resolves and changes nothing* — vacuous across a link | adapter-locally, on the peer |
| a capability a peer declares absent that is a WRITE (`createSpace`, `setFocus`) | *an undeclared capability answers `unsupported`* — the probe never sends a write across a live link, so those refusals cannot be observed either | adapter-locally, on the peer |
| the wire carries no `alive` (only live panes are published) and no `agentSession` (`toPaneWire` strips the ref, leaving `hasSession`) | *an undeclared pane fact is absent rather than guessed* grades `agentDetection` across a link and never `agentSessionRef` | adapter-locally, on the peer |

**The world set is fixture-only, on either side.** It is not "not yet run live": a world check needs
the perturbations a `MuxConformanceWorld` supplies — reconnect, mux restart, a pane dying — and only
a fake transport can be told to do those. `bun test bridge/mux` runs it, and running it on the peer's
own build is the whole of what a peer owes there.

**A multiplexer's reachability is a per-host fact, and the merged snapshot cannot yet say it.**
Measured on both legs, and the multiplexer makes no difference to it: the peer's tmux server was
killed, the peer's own bridge logged
`[state] poll failed, marking disconnected`, and the lead went on publishing all six of that peer's
panes with its host row reading `reachable: true, protocol: "ok"`. A pane read then answered `502`
with the true reason. `SnapshotResponse.bridge` carries this fact for the collie the phone is
talking to; `ServerSummary` has no per-host equivalent, so an operator reads a healthy chip over
panes that no longer exist until they tap one. **This is a gap, not a rule that holds today.** The
fix is one additive-optional per-host field under CREW_PROTOCOL.md §7.1 — never an adapter change,
because the adapter already answers correctly and already says so on its own machine. The zellij leg
repeated it by deleting the peer's zellij session: the peer's own bridge went unreachable in one
sweep and the lead's host row still read healthy over five stale panes.

**A forwarded WRITE used to get the lead's POLL budget, and a mux whose verbs are processes does not
always fit in it. Closed on 2026-09-08.** Measured on the zellij peer: `POST /api/launch?host=<member>` answered
`write_outcome_unknown … launch: timed out after 1200ms` on two of three tries, and each of those had
in fact created the tab — so the operator's screen gained a pane the phone never confirmed. 1200 ms is
`DEFAULT_CREW_TIMEOUT_MS`, which CREW_PROTOCOL.md §10.1 sizes at 0.8 of the lead's poll interval so a
slow peer cannot stall the lead's own sweep. A one-off write from the phone stalls no sweep, and the
route it drives waits for the new pane's shell to draw a prompt before it answers, which on zellij is
several process spawns plus that wait. herdr and tmux fit; zellij straddled it. **The fix was the crew
decision this paragraph asked for, and no adapter changed**: a forwarded write now dials on its own
`WRITE_BUDGET_MS` (5000 ms) and a forwarded read keeps the poll budget, CREW_PROTOCOL.md §10.1.

**A peer's multiplexer logo never crosses the link, and that is settled rather than open.** `logoUrl`
is a path, and a path only answers on the machine that serves it, so
[`bridge/crew/router.ts`](./bridge/crew/router.ts) drops it from a peer's block. zellij is the case
that makes the consequence visible: it ships a logo, the peer's own browser would render it, and on
the lead the peer's mux is named in text only.

**The per-host capability answer is the LEAD's feature, so an older lead dresses every peer's panes
in its own block.** Measured on 2026-09-08 with a real released **1.6.0** lead over the same two
peers (CREW_PROTOCOL.md §16, the version-skew leg): `GET /api/config?host=member` answered `200`
with the **lead's herdr block**, and `?host=nope` answered `200` with the same block rather than the
`404 host.unknown` this build sends. The peer's `hello` carried its own block the whole time; a
1.6.0 lead simply has no reader for it. That is the closed reading and it is the right one — absent
means *use the lead's answer*, which is exactly what the phone got before the field existed — but
name the consequence rather than leave it to be discovered: on a lead older than this milestone a
tmux peer's panes are offered the lead's worktree switch and greyed on the lead's `unsupportedKeys`,
because nothing on that lead knows the peer answers differently. There is no adapter change and no
peer change to make. The remedy is levelling the lead, which `collie crew status` already prints
beside the skew it reports.
