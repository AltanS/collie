# omp model picker: keystroke recipe

The choreography notes file the Tier-2 bar asks for (`HARNESS_CONTRIBUTING.md`), for the fourth omp
screen the adapter lifts ([ADR 0079](../../../../../.adr/0079-the-omp-model-picker-is-lifted-as-its-visible-window.md)).
Grammar: `switch.ts`. Corpus: `omp--v18-4-switch*.txt`, 28 captures, omp 18.4.10, 2026-10-02 and 2026-10-03, in a
sandbox home with dummy provider keys. Behaviour below is read from pi-tui's
`overlays/model-picker.ts` and `overlays/model-browser.ts` and the coding agent's
`modes/controllers/selector-controller.ts` and `session/model-controls.ts` in the published omp
18.4.10 packages, and checked against those captures.

## What the screen prints

`/switch` with no argument, or Alt+P, opens a box anchored to the bottom of the pane, over the
transcript (`omp--v18-4-switch.txt`, 219 columns, shortened here):

```
╭─ Switch Model ────────────────────────────────────────────────────╮
│  Session-only switch — role models stay unchanged                  │   status row
│  🔍 >                                                              │   search row
│                                                                    │
│   openrouter/google/gemini-3.8-flash   🧠 59  ~327t/s  1m ◫ $0.75/3.75█ │   recents
│   anthropic/claude-sonnet-5-5          🧠 56  ~139t/s  1m ◫    $2/10│ │
│   ────────────────────────────────────────────────────────────  │ │   the rule
│ ❯ anthropic/claude-opus-5-5 ●          🧠 58   ~95t/s  1m ◫    $4/20│ │   pointer, current
│   openai/gpt-4 ⦸ context>8.2k          🧠 7          8.2k ◫   $30/60│ │   over-context
│   …                                                                │
│                                                                    │
│   Claude Opus 5.5 · 1m ctx · 128k out · $4/20 per M · reasoning     │   facts row
│   ● current · ● default ◒                                          │   chips row
│ ↑/↓ models · ⏎ use for this session · type to search · @ quick roles · ⎋ close · Alt+P task model │
╰────────────────────────────────────────────────────────────────────╯
```

- **The window** shows `max(5, floor(rows × 0.4) − 9)` rows. The captures hold 16 (63-row pane), 15
  (61 rows) and 5 (30 rows). A list longer than the window draws a scrollbar column: `█` for the
  thumb, `│` for the track. A shorter list pads the window with blank rows and draws no scrollbar.
- **A model row** is the pointer column (`❯ ` or two spaces), the `provider/id`, ` ●` on the
  current model, ` ⦸ context>N` on a model whose window the transcript no longer fits, then badge
  columns: intelligence `🧠 N`, speed (`~95t/s` estimated; measured `118t/s` or `0.9s 118t/s`, from
  76 columns), context `1m ◫`, price (`$4/20`, `free`, `included`, `varies`, `unknown`, or a credit
  multiplier `N×`).
- **The rule** separates the recent models from the rest. omp's list skips it: Up and Down never
  stop on it.
- **A narrow pane** shortens a row with `…` (`omp--v18-4-switch-truncated.txt`, 103 columns).
- **The chips row** is `● current` on the current model, then the roles that use the pointed model
  (`● default ◒`, `○ advisor ◒`). On an over-context model it is the warning instead:
  `⦸ context 157k exceeds 128k limit · compacts with current model, then switches`.

## What a tap sends

| Tap | Keys |
|---|---|
| the pointed row (not the current model) | `Enter` |
| a row `n` models below the pointer | `Down` × n, then `Enter` |
| a row `n` models above the pointer | `Up` × n, then `Enter` |
| the card's last row, `Close` (no search typed) | `Escape` |
| the card's last row, `Clear search` (a search typed) | `Escape` |

The plan is not sent as one batch. The action layer walks, verifies, then commits ([ADR 0080](../../../../../.adr/0080-a-pointed-list-is-walked-verified-then-confirmed.md)): it
sends the arrows first, bound to the tapped screen, reads the pointer back, and sends `Enter` only
bound to that read, when it shows the pointer on the tapped row. A timeout or a drift sends nothing.
A pointed row has no arrows, so its `Enter` goes out bound to the tapped screen. `n` counts model rows
only, because Up and Down skip the rule. No digit: the screen prints none.

What each key does, from omp 18.4.10:

- **`Up` and `Down` wrap** at both ends of the list (captured: `omp--v18-4-switch-wrapped.txt`, Up on
  the first model landed on the last of about 840). The card only walks between two rows that are
  both on screen, so a walk never reaches an end and never wraps. The window scrolls only when the
  pointer leaves it, and a walk inside the window never does.
- **`Enter` on a model** switches the live session to it for this session only (`onPick` →
  `#applySessionModel` → `setModelTemporary`). No config file is written. omp still records the pick
  in its recent-models list, appends a model change to the session log, resets the provider session
  and re-applies the thinking level. It prints `Session-only model: <id>` in the status line.
- **`Enter` on the current model** runs the same path with the same model. Nothing changes the model,
  but the side effects above still run, and the provider session reset loses the prompt cache. The
  card never offers it. The picker opens with the pointer on that row, so a desk Enter hits it by
  habit, and a phone tap is a deliberate act, so the card does not invite it.
- **`Enter` on an over-context model** compacts the session with the current model FIRST, then
  switches. A cancelled or failed compaction keeps the current model. That is not a model switch, so
  the card never offers these rows.
- **`Escape`** clears the search when one is typed, and closes the picker when the search is empty.
  So the card labels its last row for what the one tap does: `Clear search` while the search row holds
  text (the card then re-renders as the full list), `Close` while it is empty.

## What the card shows

- **One row per model omp printed in full.** The label is the whole `provider/id`, which may hold
  dots, colons and more slashes (`openrouter/anthropic/claude-opus-5.5:batch`). The session state
  always prints the provider; only the quick-roles state drops it, and that state is declined.
- **The description** is the badges omp printed, joined by ` · `. They are labels. The grammar checks
  that each one reads as a badge, but it never reads an id or a price out of them. It no longer
  starts with `● current`: the current model has no row on the card.
- **The badge column** shows `❯` on the pointed row, nothing on the other models, and `Esc` on the
  last row.
- **Rows the card leaves out, and still counts:** a row shortened with `…` (its id is not all on
  screen), an over-context row (above) and the current model. When the pointer sits on one of them,
  no card row carries `❯`. Each of the three still takes its place in every other row's walk, because
  Up and Down stop on it.
- **The current model is named in the accessible name.** When a row marked `●` is on screen with its
  full id, the card's `question` gains a last line, `● current: <id>`. Without a marked row in the
  window, or with a shortened one, there is no such line.
- **The last row says how to reach the rest.** Its description is the footer's own segment,
  `type to search`, so a card of a dozen rows out of about 840 models tells the person how to go
  further. The footer always prints it in the lifted state, so the description is always there. The
  label is the footer's verb, `Close`, while the search row is empty, and `Clear search` while it holds
  text. The grammar already parses the search row (`🔍 >` and the typed text), and the typed text is in
  the signature, so a search typed or cleared between render and tap refuses the tap.
- **The core signature blanks what the pointer's own move changes.** omp rewrites the two detail rows
  under the list (the pointed model's facts row and its chips row) every time the pointer moves, so
  the core replaces each by one fixed token, and blanks the `❯` glyph. Nothing else differs between two
  pointer positions of one picker, the scrollbar thumb included (captured:
  `omp--v18-4-switch-ptr-*.txt`). The full `signature` keeps both rows verbatim, so a tap on a stale
  screen is still refused at entry. A search typed is another dialog: its rows and its search row
  differ.
- **The card starts at the window.** The title, the status sentence and the search row as typed stay
  in the raw mirror above it, verbatim. The card's accessible name carries the same three rows, then
  the current line.

### Why the current model is not offered, and what is still open

An Enter on the current model switches nothing. It resets omp's provider session and loses the prompt
cache, so the one tap that looks safest costs the most. A screen whose only offerable row was the
current model therefore declines (the grammar still needs one offered model row), and the Escape card
stands in for it.

Residual risks, named in review, and where each stands now:

- **A streaming agent can push a row over the context limit between the poll and the tap.** Enter on
  an over-context row compacts the session instead of switching. This is covered by the verified
  commit of [ADR 0080](../../../../../.adr/0080-a-pointed-list-is-walked-verified-then-confirmed.md): the walk is sent first, the pointer is read back, and `Enter` is bound to
  that read, so a row that turned over-context is no longer offered by the fresh read, and no `Enter`
  is sent. The residual window is the bridge's own read-to-send gap, a few
  milliseconds, closable only by a conditional send in the multiplexer, which does not exist.
- **A key typed at the desk between two keys of the walk lands in the picker.** Same cover: the
  walk's arrows are sent first, the fresh read must show the pointer on the tapped row, and a desk
  keystroke that moved the pointer elsewhere or typed into the search makes that read fail the check,
  so `Enter` is not sent. The same residual window applies.
- **A typed search makes the first Escape clear the search.** Resolved by the label: the last row says
  `Clear search` while a search is typed and `Close` when it is empty, so each tap does what its label
  says. The person taps twice only to leave a searched picker, and the second tap reads `Close`.

## Searching from the phone

The card types nothing into the search box. To search:

1. Open the Keys drawer and type the letters there, or long-press Send and pick "Type into terminal".
2. Each keystroke redraws the window. The signature changes, so a tap from the old render is refused
   (the bridge answers 409) and the card re-derives on the next poll.
3. Tap a row of the new window, or `Clear search` to clear the search. With the search empty again the
   same row reads `Close` and closes the picker.

A leading `@` switches the picker to its quick-roles state. The grammar declines that state, and the
Escape card stands in for it.

## What the grammar requires, all of it

1. The bottom border is the last non-blank row.
2. The footer above it is the session footer of one preset (`18.x` or `19.x`, `unicode` or `nerd`):
   `18.x`: `↑/↓ models · ⏎ use for this session · type to search · @ quick roles · ⎋ close · Alt+P task model`;
   `19.x`: the same list with `⇥ provider · ←/→ thinking` inserted before `type to search`, and on
   111–128 column panes the trailing ` · Alt+P task model` suffix may be clipped with `…` as long as
   `⎋ close` stays intact.
3. Above the footer: the chips row, the facts row (non-empty), a blank row.
4. The title `╭─ Switch Model ─╮`, then the status row `Session-only switch — role models stay
   unchanged` (plus ` · thinking <Level>` or ` · no thinking` on `19.x`), then the search row
   `🔍 >`, then a blank row.
5. A window of 5 to 60 rows between them. Each row is a model row or the rule. With a scrollbar,
   every row carries a scrollbar cell, one of them is the thumb `█`, and none is blank. Without one,
   blank rows may pad the window after the last model row, and nowhere else.
6. Each model row reads whole: the pointer column, `provider/id` (`18.x`) or `<name>  <provider>`
   (`19.x`), the optional ` ●` and ` ⦸ context>N`, then badges that each match one of the columns
   above. A shortened row is accepted as a row the arrows stop on and is not offered.
7. Exactly one pointer, at most one `●`, at most one rule.
8. The chips row is blank, a list of chips that each open with `●` or `○`, or the over-context
   warning. It agrees with the pointed row: the warning exactly when that row carries `⦸`, otherwise
   `● current` exactly when it carries `●`.
9. At least one row the card can offer. The current model is never one, so a window whose only
   offerable row is the current model declines.
10. A signature no longer than the bridge accepts as a bound region (32000 characters here).

Anything missing returns null. The screen then stays raw, with the unread-dialog card's Escape over
it when the footer still names its way out.

## Declined on purpose

| Screen | Capture | Why |
|---|---|---|
| a search with no match | `-nomatch` | `No matching models`: no row to walk from |
| the `@` quick-roles state | `-quick-roles` | another action: it applies a role's model AND its thinking level |
| the task-model state (Alt+P) | `-task` | another action: it sets the model spawned task agents use |
| a 74-column pane | `-clipped` | omp clips the footer to `… @ quick roles …`, so no way out is on screen |

The first three keep the Escape card: the modal gate (`modal.ts`) accepts one task-mode segment,
`Alt+P task model` or `Alt+P session model`, after the way out. The clipped picker gets no card,
like omp 18's `/tree`: nothing on screen names a key that closes it.

## The Nerd Font preset (omp `symbolPreset: nerd`), lifted since 2026-11-06

Before, a Nerd Font omp (the one omp's own start tip asks for) got the Escape card for `/switch`, because
the footer, the search icon, the pointer, the status dot and two badge icons are private-use glyphs.
`PRESETS` in `switch.ts` now holds the glyph set of each preset, and the footer, character for character,
picks which one reads the rest. A screen that mixes two presets declines.

| Glyph | `unicode` | `nerd` |
|---|---|---|
| Enter keycap in the footer | `⏎` | U+F0311 |
| Tab keycap in the 19.x footer | `⇥` | U+F0312 |
| Escape keycap in the footer | `⎋` | U+F12B7 |
| search icon | `🔍` | U+F002 |
| pointer | `❯` | U+F054 |
| status dot (current model, role chips) | `●` | U+F111 |
| over-context marker (19.x) | `⦸` | U+F05E |
| intelligence badge | `🧠` | U+EE9C |
| context badge | `◫` | U+E70F |
| unselected role chip | `○` | U+F10C |

The codepoints are the same in omp 18.4.10 (`omp--v18-4-switch-nerd.txt`) and 18.17.0
(`omp--v18-17-0-nerd-switch*.txt`). The card prints the unicode glyphs for every preset (a private-use
glyph may not exist in the card's face), while the signature keeps the screen verbatim. omp 18.18.0
printed the dot of an unselected role chip under `nerd` as U+F10C (`○` in `unicode`,
`omp--v18-18-0-nerd-switch--w250.txt`, 2026-11-08), so it reads since. omp 19.7.0 captured the `nerd`
over-context glyph as U+F05E (`⦸` in `unicode`, `omp--v19-7-0-nerd-switch-overcontext--w160.txt`), so
the 19.x `nerd` reader handles over-context rows too (the 18.x `nerd` reader still declines them).

Also declined, read from source and not captured: the `ascii` preset (`>` pointer, `[/]` search,
`[x]` mark), a config error in place of the status row, a rebound key in the footer, and a row with
a word or badge the grammar does not know.

## omp 19.x (`named` layout, captured 2026-12-21 on omp 19.7.0, issue #936)

Corpus: `omp--v19-7-0-*switch*.txt`, 20 captures in a scratch `HOME` with dummy API keys and an
isolated scratch tmux server (`unicode` and `nerd` presets, 160, 120 and 80 columns). Source checked
at `can1357/oh-my-pi@v19.7.0` (`packages/coding-agent/src/ui/styles/pickers/model-picker.ts`,
`model-browser.ts`, `packages/coding-agent/src/ui/overlays/pickers/model-picker.tsx`,
`model-browser-state.ts`).

Four changes in omp 19.7.0 relative to 18.x:

1. **Status row thinking suffix.** `paintModelPicker` appends ` · thinking <Level>`
   (`Auto|Off|Min|Low|Med|High|XHigh|Max|Persistent`) or ` · no thinking` for the currently pointed
   model (`omp--v19-7-0-switch-thinking-off--w160.txt` → `-thinking-on--w160.txt`). Moving the pointer
   between a non-reasoning model and a reasoning model (or between models with different clamped
   efforts) rewrites the status row, so `coreSignature` blanks the status row's thinking suffix and
   `question` keeps only the fixed status sentence, while `signature` keeps the status row verbatim so
   a desk `Left`/`Right` change still refuses a stale entry.
2. **Named model rows.** `pickerBrowser` calls `browser.setPickerNames(true)`, so each row prints
   `<display name>  <provider display name>` (separated by exactly two spaces) instead of
   `provider/id`, and the first detail row opens with `provider/id` instead of the display name.
   `readNamedModelRow` peels right-aligned badge cells from the right in omp's fixed column order
   (`cost`, `ctx`, `perf`, `intelligence`, requiring at least two spaces between adjacent badges, and
   accepting measured speed with an optional service tier word such as `fast` or `priority`), then
   optional ` ⦸ context>N` and ` ●`, then splits `<name>  <provider>` on exact two spaces. Card labels
   render as `<name> · <provider>` so identical display names across providers (`Claude Opus 4.6 ·
   Anthropic` vs `Claude Opus 4.6 · OpenRouter`) stay distinct.
3. **Extended footer and 120-column truncation.** The session footer adds `⇥ provider · ←/→ thinking`
   (`U+F0312` under `nerd`), growing from 97 to 125 cells. On 111–128 column panes (including standard
   120-column terminals, `omp--v19-7-0-switch--w120.txt` and `omp--v19-7-0-nerd-switch--w120.txt`),
   `frameRow` clips only the trailing ` · Alt+P task model` toggle with `…`, leaving `⎋ close` and
   every key Collie emits intact. Both `switch.ts` and `modal.ts` accept a prefix of ` · Alt+P task
   model` (or `session model` in `modal.ts`) clipped by `…` right after a complete `⎋ close` hint;
   panes ≤110 columns (`omp--v19-7-0-switch-clipped--w80.txt`) clip `⎋ close` itself and decline, just
   like 18.x at 74 columns.
4. **Live keystroke verification (2026-12-21, omp 19.7.0, scratch tmux, no model turns).** Verified
   `Up`/`Down` moves across the recents rule and over-context rows, `Escape` clears a typed search on
   the first press and closes on the second, and `Down` + `Enter` switches the live session model
   (`Session-only model: anthropic/claude-haiku-5-5. Use Alt+M or /model for roles.`).

## Not proven by the captures

- **Walks checked live without Enter, 2026-10-02 (omp 18.4.10, Herdr, sandbox pane), made before
  the walk, verify, commit of [ADR 0080](../../../../../.adr/0080-a-pointed-list-is-walked-verified-then-confirmed.md).** The grammar
  read a fresh bridge capture, the walk minus its `Enter` was sent, and a second capture showed the
  pointer on the target row, for every walk tried. That is the same check the action layer now makes
  on every tap, by hand and with the one-batch plan: Down and Up across the rule in the full list,
  Down past three over-context rows and two shortened rows in a `nemotron` search, and Up and Down
  across a window scrolled to the list's end. No `Enter` was sent, so no model was switched.
- **Not probed:** a tap through the paired card (the bridge's signature check on this screen, and
  now the split walk of ADR 0080 on it; the live walk checks above were made with the one-batch
  plan), the Close and `Clear search` rows, and a desk keystroke between render and tap. The Nerd Font
  preset was read from captures only, with no tap sent (2026-11-06).
- **Shapes read from source, none captured:** measured speed badges (`118t/s`, `0.9s 118t/s`), the
  credit price `N×`, the `included`, `varies` and `unknown` prices. The grammar accepts their
  spellings from the source. A badge it does not know declines the screen.
