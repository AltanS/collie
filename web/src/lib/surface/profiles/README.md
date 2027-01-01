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
- `keys.draftEnd` lists the keys that take the cursor to the end of its line and from there over the line break, such as Claude Code's Ctrl+E and Right. Add to it and Replace press them once per row of the box when their probe landed inside the draft, then probe again. At the end of a draft the keys must do nothing. Without them, a draft whose cursor is not at its end is refused. Never Escape.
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

## Rows above the box

- `idle.volatile.above.ticks: true` says a counter, a clock or a spinner may repaint in place there. The Send Protocol reads every digit run and braille glyph above the box as a fixed mark.
- `idle.volatile.above.snow: true` says snow may fall there (Claude Code over a fresh chat). The Send Protocol reads lone one-dot braille, `*` and `✻` marks, and the `/snow to turn off` hint, as blank. Set it only for a harness that draws snow: on another one those marks are a spinner or a bullet.

## Rows under the box

- `idle.frame.bottomWraps` says how many more rows the status row that is the bottom edge may wrap onto on a narrow pane (Codex: 1). When the row over the lowest edge-shaped row has the edge's shape too, and the upper row is full where the lower one goes on, the box is tried one row up. The rows under the edge are then status rows. A run of edge-shaped rows past the bound, or an upper row with room for the lower row's first word, finds no box. The edges walk only, with a bottom edge that is not a blank row; at most 2.
- `idle.volatile.below.hints` lists the rows under the box that the harness hides or swaps while the box holds text. The Send Protocol leaves them out of its count of rows under the box.
- `idle.volatile.below.losesText: true` says a hint row may lose words when the box gets its first character, and keep the rest (Codex hides `? for shortcuts` and keeps a notice after it). A later row under the box then counts as that hint row when its words are the hint row's words with some left out, in the same order, at least one kept. Each hint row stands for at most one later row. A row with a word added or changed, and a row that no hint row of the first read gives, still count. The field needs `hints` and may only be `true`.
- `idle.volatile.below.edgeGap` says up to `rows` blank rows may stand between the bottom edge and the status rows, over a named footer run (`footerRows`). The walk accepts the gap only when the named run stands at the bottom and every row between the gap and that run matches `statusRow`. Claude Code keeps one blank row for a statusline that prints an empty line or has not printed yet, and draws its mode row under it, over the agents panel (issue 885). A popup, a dialog, or a person's statusline text after the gap still fails the walk. The field needs `footerRows`; `rows` is at least 1.
- `idle.volatile.below.losesRows: true` says the last rows under the box may go to the box when a draft needs their room (Claude Code in a short pane drops its mode row, then its statusline). A later read with fewer rows under the box keeps the count when its rows there are the first rows of the first read, unchanged and in order, and its box grew by at least as many rows. A row with new or changed text, a row gone from the middle, and rows gone while the box kept its height still count. The field may only be `true`.

## Paste

- `paste.block` says the harness takes one bracketed paste of a whole text and folds a long one into `collapse.pattern`. A `collapse.pattern` with a `chars` group checks that count against the pasted text's length (`agy` folds a line past 1,000 characters to `[Pasted text #N C chars]`).
- `paste.foldLines` says what the fold's `lines` group counts: `breaks` (the default, Claude Code) or `lines` (opencode, agy). It needs `paste.block`.
- `paste.drawsLate: true` says the harness draws a long text into its box bit by bit (OMP took 1.3 to 2.0 s for 4,200 characters, longer on a loaded machine). While the box holds only a part of the typed text when S1's reads end, or none of them came back, S1 reads on for up to 3.2 s; Enter still waits for the same exact match. The field may only be `true`.
- `paste.blockChars` lists characters that force even a short single-line send through `pasteBlock` instead of typed keys (for example, `agy` binds typed `\u201c` and `\u2018` as shortcuts, #954). Reserved leads still stay typed. It needs `paste.block`.
- `idle.frame.scroll.promptMarker` names a scroll indicator drawn inside the prompt row while the prompt row stays in view (`agy` draws `> ↑ N more lines` over the visible tail rows). When the prompt row matches it and at least one row stands below it, the marker row stays out of `interior.text` and the frame reads `scrolled: true`.

## Native hooks

- `nativeHooks` lists the events Collie writes into the harness's own hook file when a person asks for it (`collie hooks install codex --native`, ADR 0197). Each value is the seconds that file gives Collie's command, from 1 to 60.
- Each event must be an `edge` in `hooks` and a `start`, `prompt`, `stop` or `end` in `edges.events`. The edge kind also says the status the hook's beacon writes: a `prompt` is `working`, the rest are `idle`.
- A profile without the block has no such install. The next harness with its own hook file adds a block here, not a table in code.

## File mentions

A person types `@` in Collie's message box and picks a file from the pane's folder. The strip then writes the file in
the harness's own form. `mention` holds that form, and a harness gets the strip only with this block (ADR 0203). The
block is a contract: a harness joins with the block, its recordings and one row in
`bridge/surface/mention-contract.test.ts` (ADR 0208). Without the block, no client offers files for the harness's panes.

### The block

- `lead` is what the harness's own pick writes before the path, such as `@`. It is `""` where the pick writes a plain
  path (Codex). 0 to 8 code points, with no white space, quote or control character.
- `opens` is the sign that opens the harness's own file list for the word at the cursor, such as `@`. 1 to 8 code
  points, the same characters. It equals `lead` where the pick writes the sign. Codex writes a plain path and still
  opens its list on `@`, so there `lead` is `""` and `opens` is `@`.
- `quote` is `double` where the harness writes `@"a b.ts"` for a name with white space. With null, such a name is not offered.
- `end` says why a send whose last word starts with `opens` is safe. The submit key can take the open list's
  highlight instead of sending.
  - `submit`: the submit key ignores the list. It needs `idle.volatile.below.popups`.
  - `space`: the Send Protocol types one space after the text, before the submit key. The space closes the list.
- `note` names the recordings, by file name. The conformance test checks that each one exists.

Only `lead` and `quote` reach a client (`mention` on the pane row). `opens` and `end` stay in the bridge.

Two limits hold for every block. The path is relative to the pane's own folder, and no field says otherwise yet: a
harness that reads paths from another folder cannot join. The block applies to every version the profile matches,
versions outside the range included; this contract moves no range.

### The three questions

Each answer is a recording of the real program, never a guess from its docs.

1. **Form.** Pick a file in the harness's own list. What does it write into the box? Read the sign (`lead`, maybe
   none), the quoting of a name with a space (`quote`), and the folder the path is relative to.
2. **End.** Write a text that ends on `opens` and a file name, as one paste, the way the Send Protocol writes it. Is
   the list open? Does one space close it and leave the text unchanged? If yes, `end` is `space`. `submit` needs the
   `popups.submitIgnores` proof. A list that does not close on a space means no block. If no list opens at all,
   `end` is still `space`: a space that is not needed costs nothing, and a missing one is a send that silently fails.
3. **Start.** A text that starts with `opens`. Does the list open, or does the harness use the sign for something
   else? If it opens the list, the text is a message: leave the sign out of `reservedLeads`, and a command that
   starts with it goes as a send (`mentionAsMessage`). If the harness uses the sign for something else, either keep it
   in `reservedLeads`, and such a text then goes as a command, with the end space too; or leave the block out.

A missing block is a correct result. A harness whose list does not close on a space gets none. So does one whose
form plain typing cannot make, for example a file chip.

### Run the proof

Start the harness in a scratch tmux server, never your own, with an idle box and no turn running. Use `env -i`, so
the server takes no markers from your pane. The socket name must start with `mention-lab-`:

```sh
env -i HOME="$HOME" PATH="$PATH" TERM=xterm-256color tmux -L mention-lab-x -f /dev/null new-session -d -s lab -x 120 -y 40 -c <project> '<harness>'
```

Use a scratch git repo with `README.md`, a file in a sub folder and a file named `my notes.md`. Then:

```sh
# 1. The list on a partial name and the pick: read the form off <folder>/file/picked.txt.
bun scripts/mention-proof.ts --socket mention-lab-x --pane lab --trigger @ --partial READ --out <folder>/file
# 2. The end: the text on the form, as one paste, then with one space.
bun scripts/mention-proof.ts --socket mention-lab-x --pane lab --trigger @ --partial READ --form @README.md --out <folder>/file
# 3. The name with a space: <folder>/spaced/picked.txt is the spaced pick, the -spaced recording.
bun scripts/mention-proof.ts --socket mention-lab-x --pane lab --trigger @ --partial my --form '@"my notes.md"' --out <folder>/spaced
# 4. The start: the text that is the mention alone.
bun scripts/mention-proof.ts --socket mention-lab-x --pane lab --trigger @ --partial READ --sentence "" --form @README.md --out <folder>/start
```

- Each run saves `list-open`, `picked`, `ends-on-form`, `after-space` and `one-paste-with-space`.
- Each run also writes `cursors.json`: the cursor column and row after each step. It shows whether the pick wrote a
  space after the path, without counting cells. It is a reading aid; do not commit it.
- `--never <key>` names the harness's own submit key. Every Enter is refused anyway.
- The helper never presses a submit key and never attaches a client. It talks only to a `mention-lab-` socket.
- Pass `--form` as the harness writes it: bare where `quote` is null.
- For the list at 60 columns: `tmux -L mention-lab-x resize-window -t lab -x 60`, then `--until list-open`.
- Stop the server with `tmux -L mention-lab-x kill-server`.

### What to commit

- The screens, named `<harness>--v<version>-at-<state>--w<columns>.txt` in `web/src/fixtures/panes/`. The spaced
  pick is `-at-picked-spaced-`, on every harness.
- Scrub them first (that folder's README): no account, no user name, no host name. A recording holds account details
  even with no model turn: a banner can show the account's address and plan, and every path shows the home folder.
  Start the harness with a scratch HOME where it can run with one (Codex through the harness lab's `prepareRun`,
  Claude Code through the browser leg's start script). A harness that needs your own login folder (agy) shows your
  account; scrub that line, keeping its length.
- A row per screen in `web/src/fixtures/surface-labels.json` and in the fixtures README.
- The block, with the screens named in `note`.
- The row in `bridge/surface/mention-contract.test.ts`. It checks the pick against `lead` and `quote`, each pair of
  screens (the list open, then gone with the text kept), the start screens, and beside every "no list" a positive
  control: the same check finds the list on the row's typed list screen.

### Who has it

| Harness | Form (`lead`, `quote`) | `opens` | End | Proof |
| --- | --- | --- | --- | --- |
| omp | `@path`, no quoting | `@` | `submit` | omp 18.6.1 and 18.12.6, ADR 0203 |
| Claude Code | `@path`, `@"a b.md"` | `@` | `space` | 2.1.336, ADR 0208 |
| agy | `@path`; a name with a space comes out bare, so it is not offered | `@` | `space` | 1.5.24, ADR 0208 |
| Codex | a plain path, `"a b.md"` | `@` | `space` | 0.174.0, ADR 0208 |

pi, kiro and hermes have no block yet: no recording. Their documented forms are pi `@path` or `@"path"`, kiro `@path`
or `@"path"`, and hermes `@file:path`.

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
