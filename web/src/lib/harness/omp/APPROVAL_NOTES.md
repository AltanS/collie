# omp tool approval: keystroke recipe

The choreography notes file the Tier-2 bar asks for (`HARNESS_CONTRIBUTING.md`), for the third omp
screen the adapter lifts ([ADR 0078](../../../../../.adr/0078-the-omp-tool-approval-is-lifted-and-deny-never-lands-on-approve.md)).
Grammar: `approval.ts`. A wrong tap on this screen runs a shell command or writes a file, so every
claim below names its evidence.

Corpus: `omp--approval-bash.txt`, `omp--approval-write.txt`, `omp--approval-write--deny.txt` (omp
18.1.17, 2026-09-10, Nerd Font symbol preset) and `omp--v18-4-approval-*.txt` (omp 18.4.10,
2026-10-02, the default `unicode` preset: `bash` and `write` in both selection states, and a
fourteen-row `write`). Source, read in the published omp 18.4.10 packages (and, for the clamp and the missing timeout, `modes/components/hook-selector.ts` and `wrapper.ts` of 18.1.17 too): `tools/approval.ts`
(`formatApprovalPrompt`, `truncateForPrompt`), `extensibility/extensions/wrapper.ts` (the call),
`tools/bash.ts` and `tools/write.ts` (`formatApprovalDetails`), and pi-tui's
`overlays/hook-selector.ts` (the box, the keys).

This file replaces the assessment that stood here before the lift. Two of its statements were
source reads the 18.4.10 captures now settle: the `unicode` pointer is `❯`, and the 18.4.10 footer
prints glyph keycaps, `↑/↓ navigate  ⏎ select  ⎋ cancel`.

## What the screen prints

omp 18.4.10, a `write` call (`omp--v18-4-approval-write.txt`, 108 columns):

```
╭─ Allow tool: write ──────────────────────────────╮
│                                                  │
│ Path: /tmp/omp-sandbox-approval/note.txt         │   the body: what is approved
│ Content:                                         │
│ hello approval                                   │
│                                                  │
│  ❯ Approve                                       │   the pointed row
│    Deny                                          │
│                                                  │
│ ↑/↓ navigate  ⏎ select  ⎋ cancel                 │   segments split by two spaces
│                                                  │
╰──────────────────────────────────────────────────╯
```

The title is `formatApprovalPrompt`'s first line, `Allow tool: <tool name>`. Each later line of the
prompt is one body row, word-wrapped to the box: an optional `Reason: …` (a config pattern asked for
the approval), then the tool's details. `bash` prints `Command: <command>`. `write` prints
`Path: <path>`, a row reading `Content:` and the content. The box grows with the body
(`omp--v18-4-approval-write-long.txt`, fourteen content rows). omp shortens each field past 2000
characters itself and marks the cut `[…Nch elided…]`.

The two captured presets:

| Preset | Pointer | Footer | Captures |
|---|---|---|---|
| `unicode` (omp 18.4.10, the default) | `❯` | `↑/↓ navigate  ⏎ select  ⎋ cancel` | `omp--v18-4-approval-*.txt` |
| `nerd` (omp 18.1.17) | U+F054 | `up/down navigate  enter select  esc cancel` | `omp--approval-*.txt` |

The 18.1.17 captures also carry a one-row usage strip under the bottom border, from the operator's
statusline. The 18.4.10 captures carry none.

## Read the glyph, never the colour

The pointed row carries the preset's `nav.cursor` and one space before its label; the other row
carries three spaces. Both labels start at the same column. The pointed row also carries a theme
band, and the two capture sets show why the band is never read:

| Capture | Pointed row | Other row |
|---|---|---|
| `omp--approval-bash.txt` (18.1.17) | `│  U+F054 Approve`, bg `rgb(60,56,54)`, fg `rgb(254,128,25)` | `│    Deny`, no style |
| `omp--v18-4-approval-bash.txt` (18.4.10) | `│  ❯ Approve`, bg `rgb(0,130,179)`, fg `rgb(0,180,255)` | `│    Deny`, no style |

The band is the theme's `selectedBg`, painted by `paintSelectedRow` in `hook-selector.ts`, and the
label takes its `accent`. They differ between the two themes above, and a light theme, a 256- or
16-colour terminal or `NO_COLOR` moves them again. The glyph moves with the selection and with
nothing else: it is on `Approve` in four captures, on `Deny` in the other four, and on no other row.

## What a tap sends

Sent end to end by the action layer ([ADR 0080](../../../../../.adr/0080-a-pointed-list-is-walked-verified-then-confirmed.md)).
The model plans below are the plain walk `pointerWalk(pointedAt, i)`; the commit batch is the action
layer's, built from `clampedEnds` (point 6).

| Tap | Pointer on Approve | Pointer on Deny |
|---|---|---|
| Approve | one call, bound to the tapped screen: `Up`, `Enter` | walk `Up` bound to the tapped screen; after the read-back, `Up`, `Enter` bound to the fresh read |
| Deny | walk `Down` bound to the tapped screen; after the read-back, `Down`, `Enter` bound to the fresh read | one call, bound to the tapped screen: `Down`, `Enter` |
| the card's last row, `Cancel` | `Escape` | `Escape` |

The sticky arrow is the model's declared fact, `clampedEnds: true`, which omp's list earns (the clamp
bullet below). `Approve` is the first row and `Deny` the last, so the commit batch is `Up`, `Enter` for
Approve and `Down`, `Enter` for Deny whichever way the tap arrived. A walked row sends its arrows
first (bound to the tapped screen), polls until a fresh read shows the pointer on the tapped row,
and then sends the same sticky batch bound to that read. A timeout or a drift sends nothing. The
pointed row has no arrows to walk: it is one guarded write of the sticky batch. No digit anywhere:
the screen printed none. The footer prints the arrows and Enter, so every key is one the screen named.

What each key does, from omp 18.4.10's `HookSelectorComponent.handleInput`:

- `Up` and `Down` move the pointer through `MenuSelection.move(delta, false)`, which clamps at both
  ends and never wraps. So `Down` on `Deny` leaves the pointer on `Deny`, and `Up` on `Approve` leaves
  it on `Approve`. That is why the sticky arrow is safe: the extra `Down` before a Deny `Enter` is
  a no-op when the pointer is already on `Deny`, and it pulls a pointer that a desk `Up` moved
  in the last milliseconds back onto `Deny`. The same holds for `Up` before an Approve `Enter`.
  So even the gap that [ADR 0080](../../../../../.adr/0080-a-pointed-list-is-walked-verified-then-confirmed.md)'s
  verify step leaves (between the bridge's re-read and its send) cannot turn a Deny tap into an
  approval. The model declares the clamp as `clampedEnds`; the plans stay the plain walk.
- `Enter` calls the select callback with the pointed label. The wrapper approves only on the exact
  string `Approve` and throws `Tool call denied by user: <tool>` on anything else.
- `Escape` cancels. `select` resolves to `undefined`, which the wrapper treats as a denial.
- A digit jumps only to a label that starts with `N. `, and neither label does. Typing searches only
  when the list overflows its row budget, which two rows never do.

## What the card shows

- **Caption:** the title, `Allow tool: bash`, so the tool is named.
- **Approve's description:** every body row, joined by ` ↵ `. A row break is shown, never hidden, so
  `echo hi` and `rm -rf ~/x` on two rows can never read as one harmless `echo`. A soft wrap shows as a
  break too, which overstates and is the safe direction.
- **The accessible name** (`question`): the title and the same rows, one per line.
- **The raw mirror above the card:** what is above the box. The card starts at the box's title row,
  because it prints the title and every body row itself; the mirror no longer repeats them
  (2026-10-06, after the card began to show its question).

There is no elision. Every row of a `bash` body, a `Reason:` row, a wrapped `Path:` and a `write`
body's content is on the Approve button. A write with more than thirty content rows declines, and so
does a field omp itself shortened (it marks any field past 2000 characters), so the card never shows
less than the dialog does. A first draft cut the content to six rows and `… +N`; it was dropped
because the signature would bind rows nobody read and a content row `… +4` would forge the marker.

## What the grammar requires, all of it

1. The bottom border is the last non-blank row. Under the 18.1.17 preset alone it may instead be the
   row above exactly one non-frame row (the usage strip, not part of the signature because it
   ticks). Under 18.4.10 any row under the border declines: it could be a shell prompt under a box an
   exited omp left behind, and `Up`, `Enter` would run the last command.
2. Above the border: a blank box row, the footer, a blank box row, exactly two option rows, a blank
   box row.
3. The footer is exactly one preset's text from the table above, character for character.
4. The option rows read `Approve` then `Deny`, and exactly one carries that same preset's pointer.
5. Above the options, a body of rows that open with the box's left side, its first row not blank, a
   blank box row, and the title `Allow tool: <name>` with nothing after the name.
6. The tool is `bash` or `write`, the two whose body is captured, and the body has the captured
   shape: an optional `Reason:` row, then `Command:` (bash) or `Path:` and a later `Content:` row
   (write).
7. No `[…Nch elided…]` mark anywhere in the body, even split across a wrap, no
   `Provider safety checks:` row, no control, zero-width or bidi character, no row that ends in `…`
   without a right border (a clipped row), and at most thirty content rows.
8. A signature no longer than the bridge accepts as a bound region (32000 characters here).

Anything missing returns null, and the screen stays raw with the unread-dialog card's Escape over it,
which omp also reads as a denial.

## Declined on purpose

- **A third option row.** omp's config-write approval prints `Always for this session`, `Allow
  once`, `Deny`, starts its pointer on the second row and runs a ten-second countdown
  (`#promptCfgChange` in `interactive-mode.ts`). Its title is not `Allow tool:` either. Never
  captured.
- **A countdown.** `HookSelectorComponent` appends `(Ns)` to the title while a timeout runs, and on
  expiry it selects the pointed row, which is `Approve` by default. The tool wrapper passes no
  timeout in 18.4.10. A title with a countdown declines, so the card never races a clock.
- **Another tool.** `edit` (`File:`), `eval` (`Language:`, `Code:`), MCP tools (`Origin:`), `task`,
  `lsp` and the rest print other bodies. Each needs its own capture.
- **The `ascii` preset** (pointer `>`), the `nerd` preset in 18.4 (private-use keycaps in the footer,
  as the Ask captures of 18.4.4 show), and `❯` over the text keycaps. None is captured.
- **A shortened field or a safety-check section**, for the reasons above.

## Not proven by the captures

- **Probed live, 2026-10-02 (omp 18.4.10, Herdr, `tools.approvalMode: always-ask`, paired headless
  browser), with the old plans.** Deny was then always `Down`, `Enter` in one batch, which is
  what the Deny tap sends again from the pointed row and from Approve (via the walk), so the
  Deny-on-Deny probe is the evidence for `clampedEnds`. Approve was then `Enter` or `Up`, `Enter`;
  it is now always `Up`, `Enter`, and the walk-verify-commit of ADR 0080 has not been probed
  live with the new batches. Approve with
  the pointer on `Approve` ran `echo hello-approval-one`. Deny with the pointer on `Deny` (Down
  clamps) and Deny with the pointer on `Approve` each denied, and the file
  stayed absent. Approve with the pointer moved to `Deny` at the desk wrote the file (`Up`, `Enter`).
  A ten-line write showed six content rows and `… +4` on the card (the cut was dropped afterwards, so
  the card now shows all rows). Cancel denied, and the file stayed absent. A desk move followed at once by a Deny tap
  ended in a denial, which proves nothing about the guard. The guard was proven separately the same day
  through the bridge: with the dialog up and the pointer on `Approve`, `POST /api/pane/<id>/keys` with
  `Enter` and the signature of the same box with the pointer on `Deny` answered 409 `prompt_changed`
  and sent nothing (the dialog stayed up, the file stayed absent); the same call with the current
  signature and `Down`, `Enter` answered 200 and denied. Not probed: `Down` on `Deny` and `Up` on
  `Approve` read back on screen (the clamp is read from source, and the Deny-on-Deny tap above shows
  it), the 18.1.17 `nerd` preset, and a tool other than `bash` and `write`.
- **A body taller than the pane.** omp gives an overlay at most part of the terminal. Whether a very
  tall body scrolls, clips its top (then the title is gone and the grammar declines) or clips its
  middle is not captured. A middle clip would hide rows from the terminal too.
- **A process that exits under the dialog.** If omp exits with the box still painted and a shell
  prompt prints under it, the strip rule could read the prompt as the usage strip. Herdr stops
  reporting the agent about half a second after it exits (ADR 0053's addendum), after which no omp
  grammar runs.

## omp 18.12.6: the divided panel (2026-10-25)

Corpus: `omp--v18-12-6-approval-bash--w120.txt` and `omp--v18-12-6-approval-bash-later--w120.txt`
(plain pane reads of a real omp 18.12.6, 120 columns, no SGR; see the fixtures README). Source, read in
the published 18.12.6 package: pi-tui `overlays/approval-dialog.ts` (the keys, the rows, the footer),
`tools/approval.ts` (`requestApproval`, `approvalSummary`, `approvalChoiceLabels`, `sessionApprovalScope`)
and `modes/controllers/extension-ui-controller.ts` (`showCollabAwareApproval`). The grammar is
`detectDividedApproval` in `approval.ts`; its header lists every difference from the shape above.

| What | Evidence |
|---|---|
| Rows: title, one compact body row per detail, the choices, a `├─┤` divider, the footer | capture |
| Choices `Approve`, `Approve bash for this session`, `Deny`; the middle one only when the call may be granted | capture, `requestApproval` (`session` is optional) |
| Footer `↑/↓ choose · ⏎ select · Ctrl+⏎/Ctrl+Q approve · ⎋ deny · Ctrl+O details · type to deny and steer` | capture; the approve key and the keycaps follow the install. omp 19.9.0 on macOS prints `⌃` for `Ctrl+`; both are read, never mixed |
| `write` (`Path: … · Content: …`) and `edit` (`File: …`) panels lift as summaries: the row is shown as omp drew it, and the `edit` card adds that the change is not shown | capture, omp 19.9.0 |
| An extension may add up to four status rows under the input box, each with parts split by ` │ ` (with such rows the composer's band row may be blank); a row holding a shell prompt mark, or any other row, declines | capture, omp 19.9.0 |
| The list wraps: `#moveChoice` is `(choice + delta + count) % count` | source only |
| Enter approves, Escape denies, Down then Enter approves for the session | lab, raw keys on 18.12.6 |
| Escape denies from any row (`matchesSelectCancel` runs before the arrows) | source only |
| Enter and Ctrl+Q are ignored for 500 ms after the panel mounts (`APPROVE_ARM_MS`) | source only |
| A draft in the composer relabels Deny `Deny and send message`, moves the pointer onto it, and the footer starts `⏎ deny and send` | source only |
| The body is the COMPACT prompt: details cut to their first line, ` …` for more lines, each row clipped with `…` | source only; the capture's command is short |
| The composer band (`⠙ 4s > … ▶──6%──┃─────200K─` and `╰─`) stays drawn under the box; in the other composer shapes (`composer.shape`) that shape's own empty composer does, read by `composer-bottom.ts` | capture, omp 19.9.0 for the other shapes |

What a tap sends. `Approve` and the session row walk from the pointer and commit with a bare `Enter` on a
verified read. `Deny` is `Escape`, because the list wraps and no walk-and-Enter is safe from every row. No
`clampedEnds` is declared. See the amendment in ADR 0078.

Not proven by the captures, and so not lifted or not probed:

- **The pointer on the session row or on Deny.** Both are drawn from the source layout in the tests, never
  captured. The ask test moves the `❯` of the capture row by row.
- **A `Reason:` row, a two-row list, MCP tools and the `always-ask-cached` grants.** The first two lift
  because the source lays them out the same way; the rest decline.
- **A command the box clips.** Declined by its trailing `…`; no capture holds one. The same goes for a
  multi-line command, whose compact row ends in ` …`.
- **The nerd preset, lifted since 2026-11-08 (omp 18.18.0, `omp--v18-18-0-nerd-approval-bash--w250.txt`).**
  Its pointer is U+F054 and its footer keycaps are U+F0311 (Enter) and U+F12B7 (Escape); every other row is
  the `unicode` one, byte for byte. The footer and the pointer must come from one preset (`omp/keycaps.ts`):
  a pair from two presets declines. The 250-column `unicode` panel lifts as before
  (`omp--v18-18-0-approval-bash--w250.txt`). Not probed: a tap through the paired card on a nerd install.
- **Ctrl+O details.** The desk key swaps the full prompt in, wrapped, and the footer's last hint reads
  `less` (source: `#footerHint`). The footer no longer matches, so the grammar declines, which is the safe
  answer.
- **The unread-dialog card for the dialogs this grammar declines.** A declined panel still counts as a
  modal by its divider and `⎋ deny` footer at the tail (`dividedApprovalOnScreen`): the composer is not
  ready and the card offers Escape. A footer without `⎋ deny` (the draft's `⏎ deny and send`, source
  only) is not read this way.

## omp 18.6.1: `Allow tool: goal`, a dialog with no body (2026-10-25)

Corpus: `omp--v18-6-1-approval-goal--w120.txt` (a plain read of omp-gang tester 02's `/goal` run, last 16
rows). The tool has no `formatApprovalDetails` (`goals/tools/goal-tool.ts`), so the box is the title, the
spacer, a second blank row, `Approve`, `Deny`, a blank row, the footer and a blank row. `approval.ts` lifts it
through `BODYLESS_TOOLS`: exactly that body or nothing. The op the model called is in the transcript row
above the box, not in the dialog. The 18.12.6 divided panel for `goal` is not captured and declines.
