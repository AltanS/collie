# omp `ask` tool: keystroke recipe

The choreography notes file the Tier-2 bar asks for (`HARNESS_CONTRIBUTING.md`), for the second omp
screen the adapter lifts ([ADR 0077](../../../../../.adr/0077-the-omp-ask-single-select-is-lifted-and-its-multi-select-is-not.md)).
Grammar: `ask.ts`. Corpus: `omp--select-menu.txt` and `omp--select-menu-moved.txt` (omp 17.2.12,
2026-08), `omp--select-menu-other.txt` and `omp--select-menu-noted.txt` (omp 18.4.4, Nerd Font preset,
2026-10-01), `omp--v18-4-ask-*.txt` (omp 18.4.10, 2026-10-02), `omp--v18-8-ask-single-described.txt`
(omp 18.8.0, 2026-10-07), `omp--v18-8-ask-single-described-moved.txt` (omp 18.8.7, 2026-10-10),
and `omp--v18-10-ask-*.txt` (omp 18.10.3, 2026-10-13). Key semantics come from the published
Ask dialog implementation in those versions and the live probes below.

## What the screen prints

omp 18.4.10, a one-question single-select call (`omp--v18-4-ask-single.txt`, 108 columns):

```
╭─ Ask ──────────────────────────────────────────╮
│ Pick a color                                   │   the question, up to four rows
├────────────────────────────────────────────────┤
│ ❯ ○ Red                                        │   pointer column, radio, label
│   ○ Green                                      │
│   ○ Blue                                       │
│   ○ Other (type your own)                      │   omp adds this row last, always
│                                                │   blank rows pad the body
├────────────────────────────────────────────────┤
│ ⏎ select · n note · ↑/↓ move · ⎋ cancel        │
╰────────────────────────────────────────────────╯
```

The same box in the other two keycap dialects:

| Preset | Footer | Pointer | Radio | Capture |
|---|---|---|---|---|
| glyph keycaps (18.4 `unicode`, the default) | `⏎ select · n note · ↑/↓ move · ⎋ cancel` | `❯` | `○` | `omp--v18-4-ask-single.txt` |
| text keycaps (17.x) | `Enter select · n note · ↑/↓ move · Esc cancel` | `❯` | `○` | `omp--select-menu.txt` |
| Nerd Font (`nerd`) | `U+F0311 select · n note · ↑/↓ move · U+F12B7 cancel` | U+F054 | U+F10C | `omp--select-menu-other.txt` |

A batch under the Nerd Font preset (omp 18.18.0, `omp--v18-18-0-nerd-ask-*--w250.txt`, 2026-11-08) prints
the tab segment as `U+F0312/←/→ question`, a saved answer as U+F192 (`radio.selected`), and the review as
`U+F0311 submit · ↑/↓ scroll · U+F12B7 cancel` over `U+F054 Submit`. The glyphs live in `omp/keycaps.ts`,
and every one of them must come from the same preset as the footer. The text keycaps of 17.x never drew a
batch in a capture, so a batch footer in that dialect declines.

A row with a saved note ends in `  ✎ note` (`omp--select-menu-noted.txt`).

An option with a `description` prints it on rows of its own under the label, six columns in,
wrapped at that indent. The 18.4.10 source already draws these rows; 18.8.0 is where they were first
captured (`omp--v18-8-ask-single-described.txt`, 217 columns, cut narrow here):

```
│ ❯ ○ Staging (Recommended)                      │
│       Deploy to the staging cluster first, run │   a description, wrapped onto more rows
│       the full smoke suite against it, …       │
│   ○ Production                                 │
│       Ship straight to production.             │
│   ○ Skip                                       │
│       Do not deploy now.                       │
│   ○ Other (type your own)                      │
```

omp draws every option's description wherever the pointer is: one `Down` changes the pointer column
and nothing else (`omp--v18-8-ask-single-described-moved.txt`). It shows the first two rows of a
description and adds `<key> expand` to the footer when any description runs longer. At the same
indent it also prints an answer typed earlier under `Other`, and an option's `preview` behind a `│`
rail of its own.

## What a tap sends

| Tap | Keys |
|---|---|
| the pointed row | `Enter` |
| a row below the pointer, `n` rows down | `Down` × n, then `Enter` |
| a row above the pointer, `n` rows up | `Up` × n, then `Enter` |
| `Other (type your own)` | the same walk, then `Enter` |
| the card's last row | `Escape` |

The plan is not sent as one batch: the arrows go first, bound to the tapped screen, and `Enter` goes
only bound to a fresh read that shows the pointer on the tapped row (walk, verify, commit,
[ADR 0080](../../../../../.adr/0080-a-pointed-list-is-walked-verified-then-confirmed.md)). No digit
anywhere: the screen printed none, and the dialog ignores digits.

What each key does, from omp 18.4.10's `handleInput`:

- `Up` and `Down` move the pointer and clamp at both ends. A walk to a row on screen never needs a wrap.
- `Enter` on an option, in a one-question dialog, records that option and closes the dialog. The
  agent gets the answer at once. There is no review screen for one single-select question.
- `Enter` on `Other (type your own)` opens the answer editor, titled `Custom answer: <question>`.
  This one was pressed by hand on omp 18.4.4 (`omp--answer-editor-empty.txt`, PR 336). omp's adapter
  reads that box as an input (`answer-editor.ts`), so the phone's composer types the answer and Enter
  submits it. `Escape` in the editor returns to the dialog with nothing recorded.
- `Escape` cancels the dialog. omp reports the call as cancelled by the user.

The 17.2.12 text-keycap dialog is lifted on its footer alone: it prints `Enter select` and no tab
segment, so the screen has no Submit tab to advance to, and `Enter` is the only way it can answer.
Its source is not on this host.

## What the grammar requires, all of it

1. The bottom border is the last non-blank row, the footer is the row above it, and a divider sits
   above the footer.
2. The footer matches one captured preset. Current OMP may append `Alt+H hide`, then
   `Ctrl+O expand` or `Ctrl+O collapse`. A unicode batch adds exactly `⇥/←/→ question` and
   requires its styled tab strip. Unknown controls and scroll indicators still decline.
   `expand` offers only Expand/Cancel; answer buttons require the untruncated screen.
3. The body is option rows, each followed by its description rows if it has any, then blank rows.
   Every option row carries that preset's pointer or a space, then its radio, then a label.
   A batch may show one saved `◉` answer when revisited; a single question may not.
   A description row is exactly six columns in and sits under an option or under that
   option's previous description row, never under `Other`, never behind a `│`, and never opening
   with the preset's radio or pointer. Its rows join, one space apart, into the option's description
   on the card.
4. The last option is exactly `Other (type your own)`, no other row is, and at least one option sits
   above it.
5. Exactly one pointer.
6. A divider, question rows and the title `╭─ Ask ─╮` above the body. More than four question
   rows require the measured `Ctrl+O collapse` state. A batch has exactly one styled active tab;
   its index binds the walk identity and its styled region binds each write.
7. A signature no longer than the bridge accepts as a bound region (32000 characters here).

Anything missing returns null, and the screen stays raw with the unread-dialog card's Escape over it.

## What is not modelled

- **`n note`.** It opens the same editor for a note on the pointed row. `PromptModel` has no field for
  a footer action, so the card does not offer it; the Keys drawer sends `n`. A saved note shows as
  the row's description, `✎ note`, or as `✎ note · <description>` when omp prints one under the row.
- **The multi-select dialog** (see below).
- **Multi-select toggles, tab navigation and clipped lists.** (Previews: lifted on 18.12.6, see the end.) No new key recipe is inferred.

## The multi-select dialog stays raw

The two footers disagree about what Enter does:

| Version | Footer | Enter on an option |
|---|---|---|
| 17.2.12 | `Space/Enter toggle · n note · ↑/↓ move · Tab/←/→ · Esc cancel` | toggles the row |
| 18.4.10 | `␣ toggle · ⏎ submit · ↑/↓ move · ⇥/←/→ · ⎋ cancel` | submits the whole set at once |

In 18.4.10 a toggle is a walk then `Space`, Enter on an option submits the checked set without
toggling the pointed row, and both `Space` and `Enter` on `Other` open the answer editor. The
`toppings / Submit` tab strip leads to a review screen (`omp--select-multi-review.txt`) that prints a
numbered summary, `1. toppings: Cheese, Olives`, then `❯ Submit`. Those numbers are no digit shortcuts
(ADR 0009's digit trap): a reader that took them for numbered options would send a digit the screen
never printed.

No shared model carries a walk-then-Space toggle. `MultiSelectModel` knows a digit toggle and a
digit-jump-then-Enter toggle, and omp ignores digits. Adding a third recipe changes the core macro
in `lib/multi-select-action.ts`, which is its own decision. Until then these screens keep the raw
mirror and the Escape card. ADR 0077 says what a later slice needs.

## Not proven by the captures

- **Probed live, 2026-10-02 (omp 18.4.10, Herdr, 109 by 59, paired headless browser).** A real Ask
  dialog (`Pick a color`: Red, Green, Blue, Other) drew the card with four option buttons and Cancel.
  Taps on Blue, Green, Red and Blue each answered the agent with that colour (the agent echoed it).
  A tap on `Other` opened the answer editor. These taps were made with the old one-batch plan; the
  walk, verify, commit of ADR 0080 has not been probed live. The multi-select dialog drew no option card, only the
  Escape card, as designed. Not probed: a composer reply typed into the editor after the `Other` tap
  (PR 336 covers the editor itself), the Cancel row on this card, a pointer moved at the desk between
  the render and the tap, and the Nerd Font preset.
- **Probed live, 2026-10-10 (omp 18.8.7, Herdr, paired headless browser).** At 217 columns the
  same call draws the 18.8.0 capture's Ask region again. After one `Down` the region matches it
  byte for byte except the two rows the pointer left and reached, and `Escape` reports `Ask tool was
  cancelled by the user`. At 120 columns, against the web app from the #372 branch, a call whose
  first description wraps to two rows drew the card with each description on its option. A tap on
  `Production`, under that description, walked `Down` and confirmed with `Enter`, the prompt binding
  passing on both requests (ADR 0080), and the agent echoed `Production`. A first description too
  long for two rows put `Ctrl+O expand` in the footer: that screen drew no card at all, not even the
  Escape card, because `modalOnScreen` is false for it, on main too. The multi-select dialog drew the
  Escape card, its mirror wrapping or panning with Wrap lines before and after Put away; there
  `Space` toggled the pointed row and `Enter` submitted the ticked rows alone, as in 18.4.10. Not
  probed: a tap on the pointed row, on `Other` or on Cancel of a described card.
- **Still declined without a complete captured grammar:** wrapped option labels, a saved
  custom answer displayed under `Other`, scrolling option lists/reviews, note rows in review,
  `ask.timeout` countdown titles and the `ascii` preset. Long questions and descriptions are now
  captured in their collapsed and expanded states, as described below.
- **A recommended option** carries ` (Recommended)` after its label and starts with the pointer on
  it. Both are read off the screen as they are, so nothing special is needed
  (`omp--v18-8-ask-single-described.txt`: `Staging (Recommended)`, pointed when the dialog opens).

## OMP 18.10.3: current footer, batches and long questions (2026-10-13)

The prior exact footer rejected even a short one-question Ask because OMP added `Alt+H hide`.
Removing only that hint made the same real capture lift. A three-question call still declined:
its tabbed layout was outside the earlier grammar. In Chat this left the journal card saying
`Waiting for an answer` with no interactive dock; the journal itself is intentionally read-only.

The current question uses the same guarded pointer walk. Enter saves the answer and advances;
the final review is a separate card. Its footer is `⏎ submit · ↑/↓ scroll · ⎋ cancel · Alt+H hide`.
Up/Down scroll here, so Submit sends only Enter. Recognition requires each numbered answer in tab
order, the active Submit tab and the static `❯ Submit` row. A warning, missing answer or clipping
declines instead of submitting unseen answers. The numbers are never digit shortcuts.

Only background/bold styling identifies the active tab. Plain text alone cannot distinguish
identically worded steps: the tab index is part of `coreSignature`, and `expected_styled` binds
the full region at entry and commit. Pointer movement alone keeps the core identity.

OMP truncates questions past four rows and descriptions past two rows, advertising `Ctrl+O expand`.
The card first offers Expand, sending that key alone. Once `Ctrl+O collapse` proves the expanded
state, the card shows the complete captured text and the answer options.

**Live probe:** isolated bridge and real Herdr/OMP pane, paired Chromium mobile viewport. A long
three-question Ask expanded, then taps chose Below / Change / Confirm; the review showed those
answers, Submit closed it, and the agent echoed all three. A separate run submitted a typed
custom answer through the existing Other editor, then Keep / Confirm and the final review;
the agent echoed the custom text and both choices. No component or shared action model changed.

`src/components/agent-chat-omp-ask.test.tsx` replays the real captures through Chat: the unmodified parser fails
to draw single and batch controls; the corrected parser completes their guarded key sequences.
Unit cases also reject a style-only successor step, ambiguous tabs and incomplete reviews.
Batches and the review are lifted only for the default glyph preset.
Not live-probed: a desk/phone race, non-default symbol presets for batches, multi-select toggles,
scrolling lists or timeout dialogs. These are not claimed as supported by this change.

## omp 18.16.0: the hide hint as a glyph keycap (2026-11-05)

omp 18.16.0 prints the hide hint as `⌥H hide` (the editor beside it prints `⌃Q`, `⌃G`). The exact
`Alt+H hide` match read it as an unknown control, so `modal.ts` found no way out and `ask.ts` no
preset: the phone drew no card, the pane stayed `modal: unreadable`, and neither an answer nor `Other`
could be reached. Both now accept `Alt+H` or `⌥H` for that one hint. `Ctrl+O expand`/`collapse` stay
text-only until a glyph capture exists; a footer containing `⌃O expand` or `⌃O collapse` therefore
declines rather than offering answers on unrecognised long-text controls (ask.test.ts).
Corpus: `omp--v18-16-0-ask-single-glyph-hide*--w200.txt`, `omp--v18-16-0-answer-editor-empty--w200.txt`.
Probed on the host: `Down` moved the pointer one row; `Enter` on `Other` opened the answer editor;
`Escape` returned to the dialog.

## omp 18.18: a batch's current tab on a background alone (2026-11-09)

omp 18.18 paints the current question tab with a background and no bold; 18.10 drew it bold on a
background, and `readTabs` required both, so every 18.18 batch declined even on a styled read. The
current tab is now the one label whose every cell carries a background. Two labels painted, a label
painted in part, or a background past the current label's one padding cell (over the border, a
neighbour, the whole row) declines: a theme that paints every tab is unreadable rather than guessed.
omp 18.18's review adds `N unanswered questions; ⏎ still submits.` and marks each open question
`unanswered`. Only a complete review submits, so both the warning row and an `unanswered` value decline.
Corpus: `omp--v18-18-2-ask-batch*--w120.txt` (tmux `capture-pane -e`). On herdr-core the read is plain
until herdr-core #74 (`terminal.read` `format: "ansi"`) ships and the adapter asks for it, so a batch
there still shows the card with Escape.

## omp 18.12.6: option previews (2026-10-25)

Corpus: `omp--v18-12-6-ask-previews--w120.txt` (omp-gang tester 04, case 9; plain pane read, last 30 rows).
Source: pi-tui `overlays/ask-dialog.ts` `renderRowLabel` and `renderCachedPreview`. Each option with a
`preview` draws it under its label and description, one row per rendered line, as `      │ <line>`. The
preview is markdown or fenced code, so a row may be empty. Above the panel omp also echoes the call as
`╭─── Ask 1 questions`; that block lies above the `╭─ Ask ─╮` title and the grammar never reads it.

| What | Evidence |
|---|---|
| Rows: label, description, then `│ ` preview rows, all six columns in | capture, source |
| Preview is drawn for every option whatever the pointer | source (`renderRowLabel` has no pointer test for it) |
| Footer `⏎ select · n note · ↑/↓ move · ⎋ cancel · Alt+H hide` | capture; already accepted |
| A tap is the same walk and Enter | source; not probed on a card |

Declined: a preview under `Other` or under no option, a description row after a preview, a preview of
blank rows only, and a hidden or bidi character.

The plan-mode question follows the same shape: `omp--v18-12-6-ask-plan-mode--w120.txt` (omp-gang tester 14, plan
mode on, "Gather task for plan mode"). Four choices with a description and a preview each, `Other (type your own)`
last, the footer `⏎ select · n note · ↑/↓ move · ⎋ cancel · Alt+H hide`. The echo block above the panel and the
status row on its first line are outside the region. The choices are fixed text, so the card is the ordinary one:
a choice is a walk and Enter, `Other` opens the answer editor (the phone types there), Cancel is Escape.

## omp 19: the Ask form (issue 866, 2026-11-26)

Corpus: `omp--v19-1-1-ask-*--w89.txt` (Nerd Font glyphs in the form) and `omp--v19-2-0-ask-*--w89.txt`
(unicode glyphs in the form, Nerd Font glyphs in the working row), six pane reads a reporter sent on
2026-11-25, rewritten with neutral text in the same shape. Grammar: `ask-form.ts`. No live omp 19 run
happened here, and omp 19's source is not on this host.

omp 19 replaced the dialog above with a form. The title is `╭─ Ask ─╮`, or `╭─ Ask · N of M answered ─╮`
for several questions. There is no divider and no footer. The open question lists its options with the
pointer column and a radio (`◉` on the chosen one, the agent's default included), `Other: type your own`
last, then a blank row and a `Submit` row. Every other question folds to a heading with `✓` or `○` and a
row two columns in (a value, a placeholder, or a checkbox question's chips, told apart by background).
Under the form sit omp's working row, opening with the escape keycap, the statusline and the composer's
`╰─` row. After Ctrl+C the pointer is gone and the composer prints `↑ answer the questions above, or type
here to skip them`.

| Capture | Form | Pointer | Read as |
|---|---|---|---|
| `ask-single` | one radio question | on the first option | the question card |
| `ask-multi` | radio, checkboxes, text; `2 of 3 answered` | on the first option | the question card of the open question |
| `ask-multi-composer` | the same | none | not focused: the composer readers own the screen, no card |

**Answered from the question card, for one question with radios (ADR 0151 rule 3h).** On 19.0.0 a second tap,
the review card's Submit, follows; on 19.1.1 the first tap submits. See "omp 19: the answer" and "omp 19.1.1" below.
Checkboxes, several questions and a wrapped option have their card since "omp 19.9.0" below. The pointer on
`Other` and a text question keep the card with Esc; a form with no pointer is the composer's reading.

Known limits: the statusline under the form shows the turn's seconds, inside the 12 rows the unread card
binds, so an Esc tap can be refused as "the screen changed" when the second ticks between the phone's read
and the tap. The two answer cards bind the box alone, title to bottom border, so the seconds do not refuse them. And on the `-composer` captures the composer's skip hint reads as a draft (chrome.ts); the
Surface reads that screen `unreadable`, so a phone reply there is refused, as before.

## omp 19: the answer (live lab, omp 19.0.0, 2026-11-26)

A scratch omp 19.0.0 (the newest 19.x a seven-day package age guard allowed; 19.1.1 and 19.2.x were not
reachable) in a scratch tmux at 120 by 40 and 80 by 24, one pane read after every key, and what the agent
received. Corpus: `omp--v19-0-0-ask-*--w120.txt` and `--w80.txt`, with a neutral folder in the statusline.

The form is a set of tabs, one per question, and a last tab `Submit`, the review page:

```
╭─ Ask ─────────────────────────╮
│ ✓ Pick a colour               │   `✓` answered, `○` no answer
│    Red   ✓ Green   Blue       │   the options on one row, the answer marked
│                               │
│ ❯ Submit                      │
╰───────────────────────────────╯
```

| Key | On | The screen | The agent |
|---|---|---|---|
| Down, Up | an option | the pointer moves one row, the radios stay; both stop at the ends | |
| Down | the last option (`Other`) | the review page | |
| Space | an option | fills that radio, nothing else | |
| Enter | an option | fills it and opens the review page with `✓ <label>` and `❯ Submit` | nothing |
| Enter | `❯ Submit`, one answer marked | the box collapses to `✔ <label>` | the label |
| Enter | `❯ Submit`, `○` heading | collapses to `(no answer)` | no answer |
| a digit, `j`, `k`, Home, End | the question | nothing | |
| Esc, Ctrl+C | the form | the pointer leaves, the composer has the keys (Up returns) | |
| Esc twice | the form | the ask is cancelled | |
| typing | `Other` | fills it (`◉ Other: <text>`) | |

A recommended option opens with the pointer on it and its radio already filled. A tap on another option
walks Up or Down to it; Enter moves the fill there.

What a tap sends, two cards, each one walk, one read back and one commit (ADR 0080):

| Card | Shown when | A tap | Sends |
|---|---|---|---|
| the question | one question, radios, the pointer on an option | an option N rows away | `Down` or `Up` × N, then, after a read that shows the pointer on it, `Enter` |
| the review | `✓ <question>`, exactly one `✓ <label>`, `❯ Submit` | `Submit` | `Enter` |

`Other` is on no card: typing there fills it, and no card types into it. A review page with the `○` heading,
with no pointer, or with a row the reader does not know is no card: Enter there would send no answer. It keeps
the card with Esc. Each card binds the box alone. No digit, no Space, no Tab and no text is ever sent.

A review page drawn differently on a later version declines, so the second Enter is not sent and the
person finishes on the screen. A review row that fills the box declines too.

## omp 19.1.1: a one-field form submits on Enter (live lab, 2026-11-30)

A scratch omp 19.1.1 in a scratch tmux at 120 by 40, one pane read after every key. Corpus:
`omp--v19-1-1-ask-*--w120.txt`, the rows from the prompt down, with a neutral folder in the statusline.
19.1.1's `ask` tool takes an html `<form>`; a radio the model marks `checked` shows as `◉`.

| Key | On | 19.0.0 | 19.1.1 |
|---|---|---|---|
| Down, Up | an option | one row; both stop at the ends | the same |
| Down | `Other` | the review page | the same |
| Enter | an option, one-field form | marks it, opens the review page | **submits it**: the box collapses to `✔ <label>`, no review page |
| Up | `❯ Submit` on the review page | (not recorded) | back to the question, the pointer on `Other` |
| Enter | `❯ Submit`, `✓` | submits the marked answer | the same |
| Enter | `❯ Submit`, `○` | `(no answer)` | the same |

The cause is in omp's shipped source, `pi-tui/src/html-form/dialog.ts`: with exactly one field (`#sole`),
Enter calls `#submit()`. With more fields, or when the pointer walks Down past `Other`, the review page
follows as on 19.0.0, and its card still answers it. A model-set default (`◉`) changes none of this.

What a tap sends is unchanged: the question card walks, reads the pointer back, then sends Enter. On 19.1.1
that Enter is the answer. Each card's option carries `echo`, the answer its Enter leaves in the collapsed
box (the option's label; the review's marked answer for Submit). After the Enter the bridge reads the
newest collapsed box at the tail (`ask-form.ts` `detectAskFormEcho`): the form gone and `✔ <tapped label>`
settles `sent` at once. Any other read keeps reading to the end of the after bound, because omp may draw
the box a frame after the form leaves, and a frame may still show an earlier answer's box at the tail. At
the bound's end the last read decides: a box that names another answer, or `(no answer)`, ends `unknown`
with the screen shown, never `sent`. A box the reader cannot read whole (a label that fills its row with no
`…`, a wrapped answer, any other row) is no evidence either way, and the generic rule stands: the dialog
left the screen. A label cut with `…` counts as the tapped one when its visible part, at least four
characters, starts it (`prompt-model.ts` `echoNames`).

| Capture | Screen | Read as |
|---|---|---|
| `ask-default`, `-moved` | the form, `◉` on Red, the pointer on Red, then on Green | the question card |
| `ask-nodefault`, `-moved` | the form, no `◉`, two earlier answers above it | the question card |
| `ask-answered`, `ask-nodefault-answered` | Enter on Green: the box collapsed to `✔ Green` | no card; the echo `Green` |
| `ask-review` | Down past `Other`: `✓ Which colour?`, `✓ Red   Green   Blue`, `❯ Submit` | the review card, echo `Red` |
| `ask-review-up` | Up from the review page: the pointer on `Other` | the card with Esc |

With the pointer on `Other` (`Other:  type your own`, a caret column) the screen gets the card with Esc: Enter
there opens a text prompt, and no card types into it.

## omp 19.9.0: checkboxes and several questions (live lab, 2026-12-30)

omp 19.9.0 under herdr on macOS, panes of 62, 88 and 114 columns, a scripted model, one pane read after every
key, and what the agent received. Corpus: `omp--v19-9-0-ask-*`, with a neutral folder in the statusline.

| Key | On | The screen | The agent |
|---|---|---|---|
| Down, Up | an option | the pointer moves one row; no answer changes | |
| Down | `Other` of the sole question | the review page; Up returns to `Other` | |
| Up | the first option of a later question | the question before it, pointer on `Other` | |
| Space | a checkbox row | ticks it, a second Space unticks it | |
| Enter | a checkbox row, something ticked | the ticks stay; sole question: **submits**; several: the next question | the ticked labels, or nothing yet |
| Enter | a checkbox row, **nothing ticked** | **ticks the pointed row first**, then the same | that row |
| Enter | a radio row, several questions | marks it, opens the next question; after the last, the review page | nothing |
| Right, Tab | several questions | the next question, no answer changed; after the last, the review page | |
| Left | several questions | the question before; from the review page, the last question | |
| Right | the sole question | nothing | |
| Enter | the review page | submits, also with `○` headings | every answer, `(no answer)` for a gap |
| Enter | `Other` | opens a text prompt | |
| Esc | the form | the pointer leaves, the composer has the keys; a second Esc cancels the ask | |

What a tap sends:

| Card | Shown when | A tap | Sends |
|---|---|---|---|
| the question | radios, the pointer on an option | an option | the walk, a read, `Enter` |
| the checkboxes | checkboxes, the pointer on an option | an option | the walk, a read that shows the pointer there, `Space` |
| | the sole question | `Submit`, off until a row is ticked | `Enter` |
| | one of several | `Next` | `Right` |
| the review | several questions, or a sole checkbox question with two or more ticks | `Submit` | `Enter` |
| | | `To the composer` | `Escape` |
| | several questions | back | `Left` |

`Submit` waits for a tick because of the third Enter row: with nothing ticked omp would send the pointed row,
which nobody chose. A form of several has no such button on a question: `Next` is `Right`, not Enter.

How the screen is drawn:

- An option too long for the box wraps to rows four columns in, at 60 columns also its description; the card
  joins them. A folded heading wraps two columns in. A folded question's choices are always one row, each cut
  with `…`, the ones that do not fit counted as `+N`, the chosen ones first.
- The composer row under the form is a bare `╰─` while the form has the keys, and holds the skip hint or a
  draft while the composer has them.
- An extension that adds footer rows prints them under `╰─`. Two drawings are read: the rows at column 0 right
  under it, and a blank row just above `╰─` with the rows indented. At most two rows, each holding ` │ `; any
  other row there declines.
- The collapsed box marks answers `✓` (19.1.1: `✔`), checkbox answers joined by a comma.

Limits: a radio question of several has no way back on its card (the review page has one). A text question,
a deck (`Ask · 1 of 2`, no `answered`), `Other`, and a sole review page with no answer get the card with Esc
alone. A form whose keys went to the composer has no card.
