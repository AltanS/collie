# Herdr socket API — empirically verified (v0.7.2, protocol 16)

Probed live against a running Herdr server, most recently re-probed 2026-07-07 and cross-checked
against the bundled machine-readable schema — `herdr api schema [--json | --output PATH]`
(`schema_version 1`, covering requests, responses, errors, and events) is now the fastest way to
re-derive this contract without probing. These are the facts the bridge is built on; they confirm
the socket assumptions behind the design in [`ARCHITECTURE.md`](./ARCHITECTURE.md).

## Transport

- Unix domain socket at `$HERDR_SOCKET_PATH` (default `~/.config/herdr/herdr.sock`).
- **Newline-delimited JSON.** Request: `{"id": <string>, "method": <string>, "params": <object>}`.
  - `id` **must be a string** (integer → `invalid_request`).
- Response: `{"id", "result": {"type": "...", ...}}` or `{"id": "", "error": {"code", "message"}}`.
- **RPC is one-shot: the server closes the connection after a single response.** Send one
  request per connection. (Confirmed: a second request on the same connection never replies —
  the socket is already closed.)
- Malformed requests close the connection too, and the serde error message names the missing/
  wrong field — which is how this contract was reverse-engineered without side effects.
- **Exception:** `events.subscribe` keeps the connection open and streams events.
- **A request line is capped at 1 MiB.** Live-probed 2026-08-17 against herdr 0.7.5: a request of
  1 048 575 bytes (newline included) still gets a normal reply; 1 048 576 gets no reply at all —
  the server drops the connection or simply never answers. Nothing Collie sends is near that, but
  it is the ceiling to design against, and a hang at that size is the server, not the client. (The
  client-side hazard at large sizes was Collie's own: Bun's `socket.write()` accepts only what the
  socket has room for, and the unwritten tail must be resumed on `drain` — see
  [`bridge/write-drain.ts`](./bridge/write-drain.ts).)

## Methods the bridge uses (verified params)

| Method | Params | Returns (`result.type`) |
|---|---|---|
| `session.snapshot` | `{}` | `session_snapshot` → `snapshot{workspaces[], tabs[], panes[], agents[], layouts[], focused_*}` |
| `workspace.list` | `{}` | `workspace_list` → `workspaces[]` |
| `pane.list` | `{}` | `pane_list` → `panes[]` |
| `pane.read` | `{pane_id, source, lines, format}` | `pane_read` → `read{text, truncated, revision}` |
| `pane.send_text` | `{pane_id, text}` | (ack) |
| `pane.send_keys` | `{pane_id, keys}` | (ack) |
| `agent.send` | `{target, text}` | (ack) — writes **literal** text, no Enter |
| `pane.focus` | `{pane_id}` | `pane_info` → `{pane}` — moves the OPERATOR's screen |
| `pane.split` | `{target_pane_id, direction, focus: false, cwd?}` | `pane_info` → `{pane}` — the NEW pane |
| `pane.layout` | `{pane_id}` | `pane_layout` → `{layout{zoomed, panes[{pane_id, rect}]}}` — read only |

- **`pane.focus` moves pane, tab AND workspace in one call** — live-probed 2026-08-25 against the
  `collie-demo` sandbox session (herdr protocol 20): the reply is `pane_info` for the target, and the
  next `session.snapshot` reports `focused_pane_id`, `focused_tab_id` and `focused_workspace_id` all
  moved with it, so `tab.focus` / `workspace.focus` (which also exist) are never needed. A pane that
  is not there answers `pane_not_found`, probed read-only against the live server the same day. It
  moves the operator's real screen, so Collie calls it from exactly one place: the "Show in terminal"
  row (`bridge/mux/herdr/adapter.ts` `setFocus`).
- **`pane.split` is `splitPane` (M110), and Collie always sends `focus: false` and never a `ratio`.**
  Herdr's own schema (protocol 22, `herdr api schema --json`, `PaneSplitParams`) also takes `ratio`, `env`
  and `right_click`; `direction` is `right` or `down`. Probed 2026-12-01 on a scratch server (its own
  HOME and session, herdr 0.9.5): the answer is `pane_info` with the new pane's record (`pane_id`,
  `tab_id` the anchor's, `cwd` the asked one or the anchor's), the anchor keeps the focus, and an
  anchor that is not there answers `pane_not_found`. It never refuses a small pane: the headless server's
  tab is 120 by 40 cells, and eight splits of one pane to the right gave widths 60, 30, 15, 7, 4, 2, 1
  and 0, a pane 0 columns wide with no error (re-probed 2026-12-01, M110 round 2). In a ZOOMED tab it
  unzooms the tab, for a split of the zoomed pane and of another pane alike, and keeps the focus. A
  `pane.zoom {pane_id, mode: "on"}` on a pane of a background tab moved the focus to that tab, so a zoom
  back after the split is no remedy. Collie's call: `bridge/mux/herdr/client.ts` `splitPane`; the adapter
  reads `pane.layout` first and refuses a zoomed tab and an anchor whose half would hold no cell.
- **`pane.layout {pane_id}` answers the anchor's tab** as `pane_layout` → `{layout: {zoomed, area,
  focused_pane_id, panes: [{pane_id, focused, rect: {x, y, width, height}}], splits}}`, read only, and
  `pane_not_found` for a pane that is not there (probed 2026-12-01, herdr 0.9.5). A verb a server does
  not know answers `invalid_request` with `unknown variant` and the verb's name; the adapter reads that for
  `pane.split` or `pane.layout` as `unsupported` and stops asking.
- `pane.read` `source` ∈ `visible | recent | recent_unwrapped | detection` — **snake_case on the
  wire**: `recent-unwrapped` gets `invalid_request: unknown variant` (live-probed 2026-08-03,
  herdr 0.7.5; the variant list above is quoted from that error). `detection`'s semantics are
  unverified. `format` ∈ `text | ansi`.
  - **`recent_unwrapped` is a no-op for Claude panes** (byte-identical to `recent` across working
    and idle panes, live-probed 2026-08-03): Claude Code runs on the alt screen, so the read is the
    visible grid, and its renderer hard-wraps prose at the pane width — there are no soft-wrapped
    rows for the unwrap to merge. It only differs on scrollback-accumulating panes (shells: one
    probe measured 199 → 188 lines with logical lines up to 222 cols re-joined).
  - **`recent_unwrapped` is how a wrapped URL gets repaired.** The mirror renders the grid, so a URL
    longer than the pane arrives cut at the column edge and the client can only link the first
    fragment — with a truncated href (`web/src/lib/links.ts`). The bridge asks for `recent_unwrapped`
    when the grid it already has shows a URL touching a row end with a row below that could
    continue it (`hasSplitUrl`), strips the SGR and sends it as
    `PaneReadResponse.logicalText`, which the client uses to give every fragment of that URL the href
    of the whole URL. Same `lines` and same `ansi` format as the mirror read above, deliberately: the
    observation that keeps this read from harvesting is the one the mirror read rests on too, and the
    repair is only ever one extra read, on a pane that is showing the split.
  - **A `recent` text read can scroll the pane it reads.** Herdr's agent-automation docs state that
    for an idle, recognized agent at the bottom of its transcript, `recent` / `recent_unwrapped`
    reads "automatically use the agent's mouse-scroll interface" when `lines` asks for more than the
    visible screen, collecting overlapping pages and "returning the viewport to the bottom before
    completing the read". Claude runs on the alt screen, which has no host scrollback, so that is the
    only way those rows can be reached — and the operator watches their terminal scroll up and snap
    back, once per read. Live-probed 2026-08-10 (herdr 0.8.0), idle claude pane, `viewport_rows: 71`:

    | `source` | `lines` | `format` | elapsed | lines returned |
    |---|---|---|---|---|
    | `recent` | 70 | `text` | 0.00s | 71 |
    | `recent` | 71 | `text` | 0.00s | 72 |
    | `recent` | 72 | `text` | 0.85s | 73 |
    | `recent` | 400 | `text` | 13.8s | 401 |
    | `recent` | 200 | `ansi` | 0.00s | 71 |
    | `recent` | 600 | `ansi` | 0.00s | 71 |
    | `visible` | 600 | `ansi` | 0.00s | 71 |

    The threshold is exactly `lines > viewport_rows`; one row over is enough. **`format: "ansi"` was
    never observed to harvest** — that is an observation across the probes above, not a documented
    guarantee, so don't lean on it. `visible` is immune by construction: it *is* the rendered
    viewport, clamped to it however large `lines` is, so there is nothing above to collect. A
    background poll that reads panes on a timer must therefore use `visible`
    (`bridge/state-engine.ts`); anything asking for scrollback is asking to move the operator's
    screen, and should be a deliberate, user-initiated read.
  **`format: "text"` returns clean plain text (no ANSI escapes)** → safe to render, no XSS surface.
- `agent.send` writes literal text only; to submit a reply, follow with an Enter keypress
  (`pane.send_keys {keys: ["Enter"]}`) — submit-key name needs live confirmation per agent.
- **`pane.send_text` writes RAW bytes — no bracketed paste.** Live-probed 2026-07-27 (herdr 0.7.4) by
  sending into a pane running `/usr/bin/cat -v`, which renders control bytes visibly: the text came
  back bare, with no `^[[200~` / `^[[201~` framing. Two consequences worth keeping:
  - A PTY is an ordered byte stream, so a following `send_keys` **cannot** overtake the text. Any
    "the Enter arrived before the text" theory is dead on arrival — including blaming the settle
    delay between the two calls (`sendReplySteps`, `bridge/server.ts`). See #34, where that was the
    first and wrong hypothesis.
  - A `\n` inside `text` is delivered as a real newline keypress, not as pasted content. What the TUI
    does with it (submit vs. insert) is the harness's choice, not something the paste framing hides.
- **`pane.send_text` has no 1,024-byte cap. Live-probed 2026-08-28 on herdr 0.8.2.** A claim from a
  2026-08-26 herdr **0.8.0** Codex probe said one RPC kept only the first 1,024 bytes. It does not
  reproduce here. Method: a throwaway shell pane running `cat > file`, so the count is bytes that
  reached the PTY, not glyphs a TUI chose to render. One `pane.send_text` per trial, then `wc -c`:

  | Sent (bytes) | Arrived (bytes) | Payload |
  | --- | --- | --- |
  | 1023 / 1024 / 1025 / 2048 / 3000 | identical | ASCII, no newline |
  | 2000 / 8000 / 40000 | identical | ASCII with a `\n` every 40 bytes |
  | 2760 | identical | multi-byte UTF-8, no newline |

  Every RPC acked `{"type":"ok"}`. There is no `truncated` flag and no error on a long send, so a
  future cap would be silent — re-probe before trusting a new herdr with a large paste. Until one
  appears, **do not chunk a send.** Chunking is what [`.adr/0010`](./.adr/0010-long-sends-are-verified-via-the-paste-placeholder.md)
  rejects: `pane.send_text` carries no bracketed paste, so a chunk boundary landing on a lone `\n`
  submits a half-written message.
- **Bytes arriving intact is not text arriving intact.** Re-probed 2026-10-03 on herdr 0.9.0 (macOS):
  12,000 bytes reached a raw-mode reader byte-for-byte, as twelve ~1,022-byte reads. Claude Code
  turned those reads into separate paste tokens and kept only the last one. Markers written inside
  `text` pass through untouched, which is how Collie sends a long reply to Claude as one bracketed
  paste ([`.adr/0010`](./.adr/0010-long-sends-are-verified-via-the-paste-placeholder.md), addendum).
- **An ack means "herdr took the bytes", never "the TUI acted on them".** Both `send_text` and
  `send_keys` return before the target program has read, let alone rendered, anything. So a
  successful RPC pair is not evidence a reply was delivered — a focused TUI dialog can swallow the
  text and consume the Enter with both calls reporting success. Anything that needs delivery
  *confirmed* must read the pane back and look (`web/src/lib/reply-action.ts`).

> **Herdr answers no `OSC 10` / `OSC 11` background query, and relays SGR verbatim** (live-probed
> 2026-07-29 in a pane running a raw-mode `stty` probe: both queries returned nothing).
>
> Two things follow, and both matter to anything that renders pane output:
> - **A harness that asks what background it is on gets no answer and falls back to dark.** Codex
>   emits both queries at startup; with no reply its output is dark-authored (`#f6e2b7`, `#abdfa7` —
>   L=0.774 and 0.642, light values that only make sense on a dark ground). Collie cannot answer
>   either: it reads a rendered buffer downstream of the PTY, so the negotiation happens between the
>   harness and herdr on a channel Collie does not own.
> - **Herdr does not rewrite escape codes into its own theme.** `format:"ansi"` returns what the
>   program wrote — `\x1b[38;5;1m` stays a palette index, never a resolved RGB. So herdr's
>   `[theme]` setting governs how *herdr's own UI* paints a pane, not what a client receives, and the
>   same palette-index colour can legitimately differ between the desktop TUI and Collie (which
>   applies its own 16-slot table). See [`.adr/0002`](./.adr/0002-invert-the-light-terminal-mirror.md).

## `session.snapshot` — one RPC, the whole herd (new in 0.7.2)

`session.snapshot` `{}` → `{"type":"session_snapshot","snapshot":{...}}`. One-shot like every RPC —
no special connection handling, no streaming. The `snapshot` bundles everything a client needs to
bootstrap or resync in a single round trip:

```jsonc
{ "version":"0.7.2", "protocol":16,
  "workspaces":[ /* same record shape as workspace.list → workspaces[] */ ],
  "tabs":      [ /* same record shape as tab.list → tabs[] */ ],
  "panes":     [ /* same record shape as pane.list → panes[] */ ],
  "agents":    [ /* precomputed subset of panes[] that carry an agent */ ],
  "layouts":   [ /* per-tab PaneLayoutSnapshot, see layout.updated below */ ],
  "focused_workspace_id":"w0…", "focused_tab_id":"w0…:t1", "focused_pane_id":"w0…:p1" }
  // focused_* are string | null
```

Docs-blessed pattern: **bootstrap with `session.snapshot` → `events.subscribe` → re-`session.snapshot`
on reconnect or staleness.** CLI mirror: `herdr api snapshot` prints the raw reply — handy for
diffing shapes without writing a client.

Collie's bridge polls this method (one RPC per tick instead of the `workspace.list` + `pane.list`
+ `tab.list` trio) and falls back to the trio on older servers that don't know the method. Old-server
detection: the error reply is
``{"id":"","error":{"code":"invalid_request","message":"invalid request: unknown variant `session.snapshot`, expected one of ..."}}``
— the bridge treats an `unknown variant` error on `session.snapshot` specifically as "fall back,"
not a hard failure.

## `pane.send_keys` key grammar (verified)

The server **validates** every key and rejects unknown names with
`{error:{code:"invalid_key", message:"unsupported key <X>"}}` (pane lookup happens first, so probe
against a real pane). Empirically enumerated against Herdr 0.7.0 — it is **NOT** tmux syntax:

- **Special keys (bare, case-insensitive):** `Up` `Down` `Left` `Right` `Tab` `Enter` `Escape`
  `Space` `Backspace` (alias `BS`), and function keys `F1`…`F12`.
- **Literal single characters:** a one-character string is typed as that character — digits (`"1"`,
  `"2"`, …), letters, punctuation (live-verified 2026-07-04). This is what Collie's prompt-select
  taps send: `{keys:["1"]}` answers a permission dialog; `{keys:["2","Enter"]}` picks option 2 of an
  AskUserQuestion select.
- **Modifier chords (join with `+`):** `ctrl+c`, `ctrl+u`, `ctrl+d`, `ctrl+l`, `ctrl+r`,
  `shift+tab`, `ctrl+left`, `alt+f`, … Modifiers: `ctrl` / `shift` / `alt` / `cmd` / `super`
  (case-insensitive). This is the **same grammar as `config.toml [keys]`**.
- **Multi-modifier chords work, in any modifier order** (live-verified 2026-07-20 against 0.7.3 on
  a throwaway sandbox pane, with `PageUp` → `invalid_key` in the same run as proof the validator was
  active): `ctrl+shift+p` / `shift+ctrl+p`, `alt+shift+p` / `shift+alt+p`, triple
  `ctrl+alt+shift+p` / `ctrl+shift+alt+p`, and modifier+special `alt+Up` all ack. Independently
  confirmed against 0.7.4 by @bnivanov (issue #20).
- **NOT supported** (all return `invalid_key`): tmux-style `C-c` / `BTab`; and the keys
  `PageUp` `PageDown` `Home` `End` `Insert` `Delete` (in any spelling). There is no forward-delete
  and no scrollback paging via keys — the web mirror is scrollable instead.
- ⚠️ Consequence: Ctrl-C is **`ctrl+c`**, not `C-c`. Multiple keys per call are applied in order,
  e.g. `{keys:["Down","Enter"]}`.
- Re-checked against 0.7.2's bundled schema: unchanged.

## Rename methods — set an object's label (verified)

Three sibling RPCs set a display label on a workspace, tab, or pane. Live-verified 2026-07-18.

| Method | Params | `label` | Returns (`result.type`) | Event |
|---|---|---|---|---|
| `pane.rename` | `{pane_id, label}` | `string \| null` — **null clears** | `pane_info` → `{pane}` | **none** |
| `tab.rename` | `{tab_id, label}` | `string` (non-null) | `tab_info` → `{tab}` | `tab_renamed` |
| `workspace.rename` | `{workspace_id, label}` | `string` (non-null) | `workspace_info` → `{workspace}` | `workspace_renamed` |

- **`pane.rename` is the odd one out, twice over.** Its `label` accepts `null`, which **clears** the
  label (the `label` key then disappears from the pane record); the sibling two take a non-null
  string. And it emits **NO event** — a renamed pane surfaces only on the next `session.snapshot` /
  `pane.list` poll. `tab.rename` / `workspace.rename` DO emit: `tab_renamed` →
  `{type, tab_id, workspace_id, label}`, `workspace_renamed` → `{type, workspace_id, label}` (the
  `event` field is snake_case on the stream, as everywhere).
- **Errors:** an unknown id → `{code:"pane_not_found" | "tab_not_found" | "workspace_not_found",
  message:"<kind> <id> not found"}`.
- **No length limit; empty string accepted** (stored as-is on tab/workspace). Re-verified on
  `tab.rename` 2026-07-19: `label:""` is stored **literally** (the tab's label becomes empty — it does
  **not** reset to the default number), and `label:null` is rejected with
  ``{code:"invalid_request", message:"invalid request: invalid type: null, expected a string"}`` —
  confirming tabs/workspaces have **no "clear"** (only `pane.rename` clears, via `null`). Collie makes
  its own opposite choices per object: a blank pane "Save" clears (blank → `null`), while a blank tab
  "Save" is refused client- and bridge-side, since a literal-empty tab chip is useless. See
  `bridge/server.ts` (`normalizeTabLabel`).
- **Undocumented field:** once set, a pane's label rides along as **`label?: string`** in `pane.list`,
  `pane.get`, `pane.current`, and `session.snapshot` panes (omitted when unset — so it's absent from
  the base pane shape below). Workspaces already expose `label`; tabs likewise.
- **`agent.rename` `{target, name}`** also exists in the schema, but it is a DIFFERENT operation
  (renames an agent session, not a pane/tab/workspace) — **unverified and unwired by Collie**. Listed
  only so it isn't mistaken for the label renames above.

## Close methods — kill a pane or a whole tab (verified)

Two sibling structural ops remove panes. `tab.close` live-verified 2026-07-19 on the sandbox session.

| Method | Params | Returns (`result.type`) | Event | Error (unknown id) |
|---|---|---|---|---|
| `pane.close` | `{pane_id}` | `ok` | `pane.closed` | `pane_not_found` |
| `tab.close` | `{tab_id}` (schema: `TabTarget`) | `ok` | `tab.closed` | `tab_not_found` |

- **`tab.close` is a BULK pane-close: closing a tab terminates EVERY pane inside it.** Verified by
  creating a throwaway tab holding a plain shell pane, then `tab.close {tab_id}` — the next
  `session.snapshot` no longer lists the tab **or** its inner pane. So it's no more privileged than
  closing those panes one-by-one (which `pane.close` already allows) — same remote-shell threat model.
- **Success is a bare `{"result":{"type":"ok"}}`** (same shape as `pane.close`), not a record reply
  like the renames — there's nothing left to describe. The closure surfaces on the next snapshot poll;
  `tab.close` also emits a `tab_closed` event (which Collie doesn't consume).
- **Errors:** unknown id → `{code:"tab_not_found", message:"tab <id> not found"}`; a missing `tab_id`
  → ``{code:"invalid_request", message:"invalid request: missing field `tab_id` …"}``.

## Move methods — reorder tabs and workspaces (verified)

Two sibling structural ops reorder objects. Both live-verified 2026-07-20 on the sandbox session.

| Method | Params | Returns (`result.type`) |
|---|---|---|
| `tab.move` | `{tab_id, insert_index}` | `tab_list` → that workspace's tabs, post-move order |
| `workspace.move` | `{workspace_id, insert_index}` | `workspace_list` → all workspaces, post-move order |

- **Tabs: array order is authoritative, `number` is stable.** `tab.move` reorders the array
  returned by `tab.list` / `session.snapshot` **without renumbering** — after moving `t2` (number 2)
  before `t1` (number 1), the snapshot lists `[t2, t1]` with numbers unchanged. Herdr itself renders
  array order: the default label of an unlabeled tab is **positional** (post-move, `t2` displays as
  "1"). ⚠️ Consequence: a client that sorts tabs by `number` un-does the user's reorder — render
  tabs in array order, never number order.
- **Workspaces are the opposite: `workspace.move` renumbers.** After moving `w7` (number 5) to the
  front, it becomes `number 1` and every other workspace shifts — `number` always equals position,
  so array order and number order never disagree and sorting workspaces by `number` is safe.
- **`insert_index` counts positions in the PRE-removal list** (workspace-scoped for tabs, clamped at
  the end). Moving an item toward the end therefore needs `target + 1`: with `[t2, t1]`,
  `tab.move {tab_id: t2, insert_index: 1}` is a **no-op**; `insert_index: 2` yields `[t1, t2]`.
- The event catalog lists sibling `tab.moved` / `workspace.moved` events (0.7.2); emission not
  observed here (no live subscription during the probe).

## What Herdr should provide — a redraw of one pane (our ask, not a Collie capability)

A program can keep the screen of an earlier layout after a resize, with a stale input box on its last
rows (Altan's OMP 18.6.1 pane, 2026-10-25). Collie proves such a box stale with its probe and refuses
the send with nothing deleted ([ADR 0048](.adr/0048-the-input-box-is-found-by-its-own-frame.md), the
2026-10-25 addendum). It does not mend the pane: a pane's geometry is the operator's screen, and Collie
does not write it ([ADR 0008](.adr/0008-collie-does-not-run-a-terminal-emulator.md)). What would let a
client mend it without touching the layout:

1. **A per-pane redraw**, for example `pane.redraw {pane_id}`: deliver `SIGWINCH` to the pane's
   program, or resize its PTY by itself, with no change to any `rect`, focus or zoom.
2. **Every PTY resize reaches background panes**, and the emulator and the program agree on the size
   afterwards, so a stale screen does not happen in the first place.

What we probed on herdr 0.9.5 (2026-10-25, a scratch session with its own `XDG_RUNTIME_DIR` and a
small logger that printed every `SIGWINCH` it got). Collie calls neither method.

| Method | Params | Returns |
|---|---|---|
| `pane.layout` | `{pane_id}` | `{layout: {area, panes: [{pane_id, focused, rect}], splits, zoomed}}`: the pane's tab, each pane's `rect` in cells |
| `pane.resize` | `{pane_id, direction, amount}` | `{resize: {changed, layout}}`: `direction` is `up`, `down`, `left` or `right`, `amount` a ratio of the split |

- **`changed` means the split's ratio moved, not the cells.** A ratio step of 0.01 answered
  `changed: true` and left every `rect` as it was.
- **A resize in a split reaches the program, even in a background workspace.** The pane's PTY gets
  `SIGWINCH`, and focus stays where it was.
- **A pane that fills its tab cannot be resized.** `pane.resize` and `pane.zoom` change nothing
  there, and Herdr has no call that resizes one pane's PTY or sends it `SIGWINCH`.
  `workspace.focus` would redraw it, but it moves the operator's desktop (ADR 0031).
- On 0.9.5 a client resize also reached a background PTY, which differs from the 0.9.4 note in the
  omp gang's tester 06 report. `pane.clear` exists in the schema, but it is not documented.

## Object shapes (observed)

```jsonc
// workspace.list → workspaces[]
{ "workspace_id":"w0000000000000", "number":1, "label":"demo",
  "focused":false, "pane_count":2, "tab_count":1,
  "active_tab_id":"w0000000000000:t1", "agent_status":"done" }

// pane.list → panes[]
{ "pane_id":"w0000000000000:p1", "terminal_id":"term_…", "workspace_id":"w0000000000000",
  "tab_id":"w0000000000000:t1", "focused":false, "cwd":"/…/demo",
  "foreground_cwd":"/…/demo", "agent":"claude", "agent_status":"done",
  "agent_session":{"source":"herdr:claude","agent":"claude","kind":"id","value":"…"},
  "revision":0,
  "scroll":{"offset_from_bottom":0,"max_offset_from_bottom":128,"viewport_rows":48} }
```

`agent_status` ∈ `idle | working | blocked | done | unknown`. Panes without an agent omit/null `agent`.

**No record says that a program is on the alternate screen** (checked against the 0.9.5 schema and live,
2026-12-29). While one is, `scroll.max_offset_from_bottom` reads 0, even over a shell that has scrollback,
and the count comes back when the program ends. `pane.process_info` carries `shell_pid` and
`foreground_process_group_id`, equal while the shell itself is in front. Collie's rule for
`fullScreen` is built from these ([MUX_CONTRACT.md](MUX_CONTRACT.md)).

**Herdr 0.9's API status is not its terminal client's unread status.** A completed agent can be
`idle` on the API while the terminal client shows `done`: the client projects that from its own
acknowledgements and `state_change_seq` (v0.9.0,
[`endpoint_agent_state.rs`](https://github.com/herdrdev/herdr/blob/v0.9.0/src/client/shell/endpoint_agent_state.rs)).
Collie's Ready · unseen section must recognise both settled statuses using its own activity ledger,
not require a literal `done` from Herdr. See [ADR 0003](.adr/0003-one-shared-seen.md#herdr-09-compatibility).

> **`agent_session` has TWO kinds, and it can outlive the agent that reported it** (live-verified
> 2026-07-29 against claude, codex and pi panes). Each harness's herdr integration reports through
> `pane.report_agent_session`, and what it reports differs:
> - `kind:"id"` + a uuid — claude (`source:"herdr:claude"`) and codex (`source:"herdr:codex"`, from
>   codex's `SessionStart` hook; verified on codex 0.145.0).
> - `kind:"path"` + an **absolute path to the log file** — pi (`source:"herdr:pi"`). pi's integration
>   prefers `agent_session_path` over an id whenever its session manager has a file open.
>
> Two consequences. A harness only reports at all once `herdr integration install <agent>` has been
> run — pi's was missing on this host and the pane simply carried no session of its own. And Herdr
> keeps reporting the LAST session announced for a pane, so relaunching a pane's agent as a different
> harness leaves the previous one's ref behind: a pane running `pi` was observed still advertising a
> `herdr:claude` id. The record's own `agent` field is what distinguishes the two — compare it against
> the pane's `agent` before trusting the ref (`bridge/state-engine.ts`).
>
> "Last" does not hold within one running grok (live-verified 2026-10-08, grok 1.0.46, Herdr 0.9.0).
> A `/resume` inside grok reports the resumed id with session-start source `load`, and Herdr answers
> `ok` but keeps the pane's first id. Herdr accepts a replacement from grok only for source `new`,
> still so on its main branch that day. `GrokTranscriptSource.reconcile` (`bridge/journal/grok.ts`)
> corrects the stale id from grok's own `active_sessions.json`.

> **Pane records now carry `scroll`** (new in 0.7.2, live-verified 2026-07-07): `pane.list`,
> `pane.get`, `pane.current`, and `session.snapshot` panes all include
> `scroll: {offset_from_bottom, max_offset_from_bottom, viewport_rows} | null` (all `uint64`;
> `offset_from_bottom == 0` means the pane is scrolled to the bottom). The adapter's `viewport` read
> uses it: `visible` follows the operator's scroll, `recent` does not.

> **`visible` follows the operator's scroll; `recent` ends at the live screen** (live-probed
> 2026-10-25, herdr 0.9.3, after `pane.scroll`): a shell pane scrolled 50 rows up read old rows
> through `visible`, while `recent` with `lines` = `viewport_rows` in `ansi` was byte-identical to
> `visible` at offset 0 (40 of 40 rows). A Claude Code pane scrolled 30 rows up read the same live
> last row through `recent`; Herdr trimmed one trailing blank row from the live screen, so `recent`
> carried one scrollback row above it. A Claude pane scrolled 405 rows up read old output with no
> input box through `visible`, which is how phone sends failed "could not find the input box". So a
> `viewport` read of a scrolled pane goes to `recent` (`bridge/mux/herdr/adapter.ts` `readLiveScreen`). The adapter asks `pane.get` once per pane per second (`SCROLL_STATE_MEMO_MS`), so the reads of one request share the answer.

> **Pane records carry `tokens` on Herdr 0.9.4** (live-verified 2026-10-14 on 0.9.4):
> `session.snapshot` (`panes[]` and `agents[]`) and `pane get` include
> `tokens: Record<string, string>`; a pane with no tokens omits the key. A process sets and clears
> them with `herdr pane report-metadata <pane> --source <id> --token NAME=VALUE --clear-token NAME`.
> Herdr cuts a value at 80 code points without an error. Collie reads only `suggestion_1`,
> `suggestion_2` and `suggestion_3`, only from `panes[]`, as the agent's suggested next prompts
> (`paneSuggestions` in `bridge/mux/herdr/client.ts`). The values are untrusted program output: the
> bridge cleans each one with the one shared cleaner (`bridge/suggestions.ts`: escape sequences and
> control characters out, blanks folded, at most 200 graphemes), keeps them as suggestions of source
> `tag`, and shows them on the pane row only while the agent is idle or done (ADR 0200). A client
> renders them as plain text that a tap puts in the composer, never sends. This is probed on no Herdr
> build yet: a Herdr that sets no such token gives the pane no `tag` suggestions, and nothing breaks.

> **`revision` is a stub on Herdr 0.7.x** (live-verified 2026-07-05 on 0.7.0; reconfirmed unchanged
> on 0.7.2, live-verified 2026-07-07): `pane.read`, `pane.list`, and `session.snapshot` all return
> `revision: 0` for every pane, including actively-changing ones. Treat it as advisory /
> future-proofing only — never as a load-bearing change detector (Collie's prompt-select race
> guard re-derives the menu from content for exactly this reason).

## Event stream (now wired: event-poked polling)

`events.subscribe` `{subscriptions: [{type, pane_id?}]}` keeps the connection open and streams
events. Empty `subscriptions: []` → ack only, no events ever arrive. The ack and the event frames
are shaped differently — worth calling out explicitly:

- **Ack:** `{"id":"<id>","result":{"type":"subscription_started"}}`.
- **Event:** `{"event":"<snake_case>","data":{...}}`. Note the split: subscription `type` values
  are dot-form (`pane.agent_status_changed`), but the `event` field on each streamed line is
  snake_case (`pane_agent_status_changed`). Real example line:
  `{"data":{"pane_id":"w6:p3","type":"pane_agent_detected","workspace_id":"w6"},"event":"pane_agent_detected"}`.

The full event catalog (subscription `type` values), 0.7.2 additions marked `*`:

```
workspace.created  workspace.updated  workspace.renamed  workspace.closed  workspace.focused  workspace.moved *
worktree.created   worktree.opened    worktree.removed
tab.created        tab.closed         tab.focused        tab.renamed       tab.moved *
pane.created       pane.closed        pane.focused       pane.moved        pane.exited
pane.agent_detected  pane.output_matched  pane.agent_status_changed
layout.updated *   pane.scroll_changed *
```

`*` = new to the catalog in 0.7.2 (`workspace.moved`, `tab.moved`, `layout.updated`,
`pane.scroll_changed`); `workspace.updated` and `pane.focused` were already listed but are called
out here too since they're easy to miss in the block above.

- **Scoping, verified:** `pane.agent_status_changed`, `pane.scroll_changed`, and
  `pane.output_matched` **require** `pane_id` in the subscription (omit it →
  ``invalid_request: missing field `pane_id` ``). Everything else is global — subscribe with just
  `{type}`.
- **`layout.updated`** (global) payload is a full `PaneLayoutSnapshot`: `{workspace_id, tab_id,
  zoomed, area, focused_pane_id, panes:[{pane_id,focused,rect}],
  splits:[{id,direction,ratio,rect}]}` — the same shape as `session.snapshot`'s `layouts[]`.
- **`pane.scroll_changed`** (pane-scoped) payload: `{pane_id, workspace_id, scroll}` (`scroll`
  shape as in "Object shapes" above).
- **Rich payloads:** `pane_created` / `workspace_created` carry the **full** pane/workspace
  record, not just ids. `pane_exited` carries `{pane_id, workspace_id}`. `pane_agent_detected`
  carries `{pane_id, workspace_id, agent?}` and can fire in herd-wide bursts on re-detection —
  consumers should debounce it.

Collie now polls `session.snapshot` (above) as the source of truth, and additionally holds a
long-lived `events.subscribe` stream — global lifecycle events plus a per-agent-pane
`pane.agent_status_changed` subscription, resubscribed whenever the agent-pane set changes —
purely to **poke** the poller: an event triggers an immediate debounced re-poll, it never updates
state by itself. While the stream is healthy, interval polling relaxes to `COLLIE_POLL_IDLE_MS`
(default 12000 ms, min 1000 ms); when the stream is down or reconnecting, it drops back to the
fast `COLLIE_POLL_MS` cadence. Events accelerate; the snapshot stays authoritative — a missed
event costs one interval, never correctness.

Also visible in the 0.7.2 schema but unused by Collie: `events.wait`, `pane.send_input`,
`agent.list`, `pane.wait_for_output` — run `herdr api schema` for the full ~80-method catalog.
