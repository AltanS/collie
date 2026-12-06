# Input profiles

One JSON file per harness. The file name is the profile id. `profile.ts` parses and checks each file.
The schema is the `Profile` type and the doc comments in `profile.ts`. This page lists the fields that
need a rule to be read right.

## Keys

- `keys.submit` is the list of keys that send a text on an idle box.
- Some harnesses send with a key that also queues in a turn, so a send there presses that key.
- `keys.commandSubmit` is the list of keys that send a command, when they differ from `submit`.
- `keys.enterWhileRunning` says what Enter does in a turn. The Send Protocol presses Enter into a turn only on `queues`.
- `keys.queueKey` is the one key that queues a message in a turn. It is never Enter and never Escape.
- `keys.commandsRunInTurn` lists the command words the harness runs at once during a turn, as a lab run measured them. Collie sends such a command in a turn with the command keys and never holds it. Each entry is one word that starts with a reserved lead, never a word in `keys.neverHeld`. `keys.commandsRunInTurnNote` says which version and commands the lab ran.
- A command matches an entry when its first word is the entry: `/goal` matches `/goal pause`, never `/goals`.
- The list applies only where the profile is trusted with a turn: a version the binary reported, on a range that is not revoked. On an unread version or a revoked range the command is held as before.

- `keys.clearAll` is the one key that empties a box where `keys.clear` (a Backspace per character) cannot, such as OMP's Ctrl+C on a draft that starts with `->` or `=>`. A clear presses it at most once per request, only after a fresh read showed a draft and the clear key left the box unchanged, and never on an empty box: the same key may quit the program there. Never Escape.
- `reservedLeads` lists the leads a plain send may not start with. `reservedLeadNotes` gives a lead that has no command route either (OMP's `->` and `=>`) its refusal sentence; such a lead is refused in every writing mode.
- `collapse.refuseLiteral` says the harness expands a typed chip label (`📄 #1`) into a body it still holds. A send whose text matches `collapse.pattern` is refused `reserved_lead` before any key.

### Keys that differ by platform

`keys.submit` may be an object instead of a list.

```json
"submit": { "default": ["alt+Enter"], "win32": ["ctrl+q"] }
```

`keys.queueKey` takes the same form with one key per platform.

```json
"queueKey": { "default": "alt+Enter", "win32": "ctrl+q" }
```

- `default` is required. The other keys are platform names: `win32`, `darwin` or `linux`.
- The parser keeps the default in `keys.submit` and `keys.queueKey`, and the rest in `submitByPlatform` and `queueKeyByPlatform`.
- The bridge resolves them with `forPlatform` from `process.platform`. `profileForPlatform` does both steps.
- `wsl` is Linux under WSL (`surfacePlatform` in `bridge/host.ts`). For a send, the bridge reads the pane's agent environment where the multiplexer names its process: with neither `WSL_DISTRO_NAME` nor `WSL_INTEROP` the pane gets the `linux` keys (`paneSurfacePlatform`, issue 797).

## Command list

- `idle.volatile.below.commandList.pointerFill` says the highlighted entry has no glyph and stands on a fill of its own. The box's fill is what the top edge row paints in the column where the command starts.
- A read without colour finds no pointer there, so a command is not entered over that list.
- `commandList.inEdgeRun` says the list stands in the box's own edge run, right over the top edge. The interior walk ends at the list's lowest entry.
- A list in that run that is not the typed command's own reads as holding Enter, like a dialog over the box.

## Rows under the box

- `idle.frame.tailRows` lists the non-blank footer patterns a closed box requires under its bottom edge (dsh-tui status and launchpad rows). At least one non-blank row must stand below the bottom edge and every non-blank row there must match one of the patterns, so a stale box left above a shell prompt or transcript rows is never found. Closed boxes only; open boxes are rejected by the parser.
- `idle.frame.bottomWraps` says how many more rows the status row that is the bottom edge may wrap onto on a narrow pane (Codex: 1). When the row over the lowest edge-shaped row has the edge's shape too, and the upper row is full where the lower one goes on, the box is tried one row up. The rows under the edge are then status rows. A run of edge-shaped rows past the bound, or an upper row with room for the lower row's first word, finds no box. The edges walk only, with a bottom edge that is not a blank row; at most 2.
- `idle.volatile.below.hints` lists the rows under the box that the harness hides or swaps while the box holds text. The Send Protocol leaves them out of its count of rows under the box.
- `idle.volatile.below.losesText: true` says a hint row may lose words when the box gets its first character, and keep the rest (Codex hides `? for shortcuts` and keeps a notice after it). A later row under the box then counts as that hint row when its words are the hint row's words with some left out, in the same order, at least one kept. Each hint row stands for at most one later row. A row with a word added or changed, and a row that no hint row of the first read gives, still count. The field needs `hints` and may only be `true`.
- `idle.volatile.below.edgeGap` says up to `rows` blank rows may stand between the bottom edge and the status rows, over a named footer run (`footerRows`). The walk accepts the gap only when the named run stands at the bottom and every row between the gap and that run matches `statusRow`. Claude Code keeps one blank row for a statusline that prints an empty line or has not printed yet, and draws its mode row under it, over the agents panel (issue 885). A popup, a dialog, or a person's statusline text after the gap still fails the walk. The field needs `footerRows`; `rows` is at least 1.
- `idle.volatile.below.losesRows: true` says the last rows under the box may go to the box when a draft needs their room (Claude Code in a short pane drops its mode row, then its statusline). A later read with fewer rows under the box keeps the count when its rows there are the first rows of the first read, unchanged and in order, and its box grew by at least as many rows. A row with new or changed text, a row gone from the middle, and rows gone while the box kept its height still count. The field may only be `true`.

## Draft scroll

- `idle.frame.scroll.countBlankRows: true` counts blank continuation rows inside the draft box toward `idle.frame.scroll.rows` (dsh-tui's 5-row paste viewport). By default only non-blank draft rows count, so a scrolled paste whose visible tail rows are blank would otherwise not read as `scrolled: true` and could look empty. The field may only be `true`.

## Paste

- `paste.block` says the harness takes one bracketed paste of a whole text and folds a long one into `collapse.pattern`.
- `paste.foldLines` says what the fold's `lines` group counts: `breaks` (the default, Claude Code) or `lines` (opencode). It needs `paste.block`.

## Native hooks

- `nativeHooks` lists the events Collie writes into the harness's own hook file when a person asks for it (`collie hooks install codex --native`, ADR 0197). Each value is the seconds that file gives Collie's command, from 1 to 60.
- Each event must be an `edge` in `hooks` and a `start`, `prompt`, `stop` or `end` in `edges.events`. The edge kind also says the status the hook's beacon writes: a `prompt` is `working`, the rest are `idle`.
- A profile without the block has no such install. The next harness with its own hook file adds a block here, not a table in code.

## File mentions

- `mention` says how the harness reads a reference to a file in its folder (ADR 0203). Without it, no client offers files for the harness's panes.
- `mention.lead` is the sign before the path, such as `@`. `mention.quote` is `double` where the harness reads `@"a b.ts"`, or null; with null a name with white space is not offered.
- `mention.end` says why a send that ends on a mention is safe. The harness opens its own file list for the last word, and Enter can take that list's highlight instead of sending.
  - `submit`: the submit key ignores the list. It needs `idle.volatile.below.popups`.
  - `space`: the Send Protocol types one space after the text before the submit key.
- `mention.note` names the proof of both parts. A profile names the block only where a document or a recording proves the form, and a recording or a protocol test proves the end.
- Only omp has the block today. The documented forms of the others wait for a recording of the end: Claude Code `@path` (Enter takes the list's highlight), Codex a plain path (quoted with white space), pi `@path` or `@"path"`, kiro `@path` or `@"path"`, hermes `@file:path`.

## Identity

- `identity.agentNames` lists other names a multiplexer reports for the harness.
- The bridge files a pane under the profile id, whichever name the multiplexer used.
- A name may not be the id of a profile or the name of another profile.
- `identity.viewerInFront` says the harness can run a session in a host process of its own and leave a viewer in the pane. It is `{ "hostFlag": "--<name>" }`: the session host runs `identity.binary` and names the viewer's pid as the argument after that flag. The bridge then places a hook edge from outside the pane's foreground only through such a host (`bridge/surface/relay.ts`, ADR 0207). Only claude declares it.

## Probe

- `probe.status` is `verified` only where a live probed send passed on a version inside the range.
- A profile with `probe.status: "provisional"` sends every text through the probed path.
- The note says where the evidence comes from. A harness with no live send says so.

## Versions

- A range is `verified` through the ledger row in `web/src/lib/harness/verified-versions.json`, or through a version where a live send passed. The probe note names those versions.
- A range with no evidence is `provisional`, and its version fields are null.
- A version above every range is read as `provisional`, with the nearest older range.
