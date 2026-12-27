# Multi-question AskUserQuestion — TUI choreography notes (T7)

Empirical findings from driving a live Claude Code multi-question `AskUserQuestion` dialog in a
sandbox pane through the bridge (`/api/pane/:id/keys` + `pane.read`), 2026-07-05, Claude Code TUI as
of that date. These are the ground truth behind `wizard.ts` and the fixture set
`web/src/fixtures/panes/claude--wizard-*.txt`.

## Screen anatomy

A multi-question dialog (N questions in ONE tool call) renders a **stepper header** above the
current step, then the current step's body, e.g.:

```
←  ☒ Focus area  ☐ Scope  ☐ Workflow  ✔ Submit  →

What scope should this work have?

❯ 1. Small
     A focused, minimal change touching little surface area.
  2. Medium
  …
  4. Type something.
─────────────────────────────────────────────
  5. Chat about this

Enter to select · Tab/Arrow keys to navigate · Esc to cancel
```

- **Chips**: one per question, in order, plus a fixed final `✔ Submit` chip, wrapped in `←`/`→`.
- **Glyphs are answered-state only**: `☐` unanswered, `☒` answered. `✔` is the Submit chip always.
- **The CURRENT step is marked by STYLING, not a glyph**: its chip is the one segment on the line
  with a background colour (observed SGR `38;2;0;0;0` + `48;2;177;185;249` — black on light
  purple). Everything else on the line has no background. So "which step am I on" requires the
  parsed SEGMENTS (`AnsiSegment.bg`), not just line text — the only grammar so far that does.
- Only the CURRENT question's options are on screen. Other questions appear only as you navigate.
- A **single-question** AskUserQuestion shows a lone chip (e.g. `☐ Color Theme`) with **no Submit
  chip and no ←/→** — that stays prompt-select territory (T2). The wizard grammar requires ≥2
  question chips AND the Submit chip.

## Navigation model (all verified live)

| Key | Effect |
|---|---|
| `1`…`9` (digit) | **Instantly selects that option AND advances one step right.** No Enter needed — unlike the single-question select ("digit then Enter"). |
| `Up` / `Down` | Move the `❯` pointer within the current question's options. |
| `Enter` | Select the pointed option and advance one step right. |
| `Tab` / `Right` | Next step **without answering** (you can skip past unanswered questions). Clamps at Submit — no wraparound. |
| `Left` | Previous step. |
| `Esc` | Cancels the whole dialog (per footer; not exercised — it aborts the tool call). |

- Answering ALWAYS advances exactly **one step right** — even when re-answering an earlier
  question it advances to the next question in sequence, not to the next unanswered one.
- Answering the LAST question advances to the **Submit review step**.
- Revisiting an answered question: the chosen row gains a trailing ` ✔` (`2. UI ✔`) and the `❯`
  pointer RESETS to row 1 (it does not point at the chosen row).
- `N. Type something.` — a text field: the current question's own answer, typed into the field and
  answered with `Enter` (which also advances). The phone types it through the card's editor, never
  the composer, and never a button: its digit focuses an EMPTY field but answers with a filled
  one's text. The keystroke detail is in [`ASK_FIELD_NOTES.md`](./ASK_FIELD_NOTES.md). `N. Chat about this` — **aborts the ENTIRE wizard**: the tool call resolves as
  "User declined to answer questions" immediately (verified). It is an escape, not an answer.

## The Submit review step

```
←  ☒ Focus area  ☒ Scope  ☒ Workflow  ✔ Submit  →

Review your answers

 ● Which focus area should we work on?
   → UI
 ● What scope should this work have?
   → Medium
 …

Ready to submit your answers?

❯ 1. Submit answers
  2. Cancel
```

- **There is NO hint footer** — the buffer's last non-blank line is `2. Cancel`. T2's tail-footer
  anchor (`classifyFooter` on the last line) can never match this state; the wizard grammar anchors
  the review phase on the `1. Submit answers` / `2. Cancel` pair at the tail instead.
- Digit `1` **or** Enter fires the submit (verified both); `2` cancels.
- **Claude Code 2.1.302 can bar an echoed question**: a question that wraps (and, on some
  screens, every question) is drawn with a dim `│` down its left, `│ ● <question>` then
  `│   <wrapped text>`, while its `→ <answer>` row stays bare. The review loop reads every echoed
  row through `questionRowText`, the same gutter strip the question step uses, so a barred item
  opens its answer like a bare one (`claude--v2302-wizard-review-long-q--w140.txt`,
  `claude--v2302-wizard-review-barred--w140.txt`).
- Reaching Submit with unanswered questions is allowed: the review shows
  `⚠ You have not answered all questions` (and lists only the answered pairs) but still offers
  `1. Submit answers`.
- **Claude Code 2.1.336 prints no `Ready to submit your answers?`**: the echoed answers run
  straight into `❯ 1. Submit answers`, and the warning reads `⚠ Some questions are unanswered`
  (2.1.326 still printed the prompt; the string is gone from the 2.1.330 binary on). The grammar
  reads the prompt when it is there and never requires it; the tail pair and the stepper above it
  are the anchors. Digit `1` still submits and `2` still cancels (verified on 2.1.336). The
  single-question multiSelect review (`multi-select.ts`) dropped the same line and is read the
  same way; its `1` also still submits (verified on 2.1.336).

## Round-trip model: INCREMENTAL (decided)

Two candidate models for the phone wizard:

1. **Pre-walk + batch**: on detection, drive `Right`×N reading the buffer after each step to
   collect every question's options, walk back, render the full form offline, then replay
   `digit, digit, …, Enter` on Submit.
2. **Incremental mirror** *(chosen)*: render only what the TUI currently shows — the stepper
   (parsed per-question answered/current state) + the current step's body. Every tap sends exactly
   ONE keystroke (an option's digit; `Left`/`Right` for nav; `1` on the review step to submit),
   then revalidates; the TUI advances itself and the next poll re-derives the next step.

Why incremental wins here:

- **Detection stays passive.** A socket call types into a real terminal (CLAUDE.md security
  posture); the pre-walk would send keystrokes as a side effect of merely RENDERING a pane —
  racing a possibly-active terminal user and mutating pointer state with no user intent.
- **Each tap is atomic and race-guardable** exactly like T2: re-fetch, re-derive the wizard from
  the FRESH buffer, compare against what the user tapped, send one key. A batch replay of
  N digits has no such per-key guard — one drifted step mis-answers everything after it.
- **No client-side form state to drift.** The TUI is the single source of truth for selections;
  the stepper glyphs and the review step echo it back. Collie never has to reconcile "what I think
  you picked" against "what the terminal thinks".
- Cost: one poll round-trip between steps (~1 revalidation; the post-send revalidate makes it
  feel immediate). Acceptable on the phone; correctness beats latency here.

## Fixture corpus (all sandbox-captured, PII-scrubbed)

| Fixture | State |
|---|---|
| `claude--wizard-q1.txt` | Fresh wizard: all `☐`, Q1 current (bg chip on `☐ Focus area`) |
| `claude--wizard-q2.txt` | Q1 answered (`☒`), Q2 current (bg chip on `☐ Scope`) |
| `claude--wizard-q1-revisit.txt` | Navigated back to answered Q1: `2. UI ✔` row, pointer on row 1 |
| `claude--wizard-submit.txt` | Review step, all answered — NO footer, bg chip on `✔ Submit` |
| `claude--wizard-submit-unanswered.txt` | Review step reached via Right-skips: `⚠ You have not answered all questions` |
| `claude--v2302-wizard-long-question--w54.txt` | Claude Code 2.1.302 at 54 columns: a nine-row question puts the stepper eleven rows above the first option, so the stepper scan is bounded by the dialog's rule, not a row count (vanilla behaviour). The capture also runs a theme plugin whose two-column gutter beside the dialog makes each full-width rule wrap into a `──` stub row, read as part of the rule above it (`isRuleRow`; theme hardening) |
| `claude--v2302-wizard-review-long-q--w140.txt` | Claude Code 2.1.302 review step under a theme plugin at 140 columns: the long first question wraps and is barred (`│ ●`), the other two are bare. All three must be listed |
| `claude--v2302-wizard-review-barred--w140.txt` | Review step with every echoed question barred, one-row questions included. **Derived**: see its row in `fixtures/panes/README.md` |
| `claude--v2336-wizard-review--w139.txt` | Claude Code 2.1.336 review step, both answered: no `Ready to submit your answers?` line above the Submit pair |
| `claude--v2336-wizard-review-unanswered--w139.txt` | Claude Code 2.1.336 review step reached via Right-skips: `⚠ Some questions are unanswered`, no ready prompt |

Plus T2's `claude--select-multi.txt` (a mid-flight question phase) and `claude--select-menu.txt`
(single-question — must keep detecting as prompt-select, never as wizard).

## The ask form (Claude Code 2.1.354 and later)

The stepper of `☐`/`☒` chips is gone: the row under the top rule reads `Ask  Phone ✔   Colour   Submit`
(`claude--v2358-ask-tabs-*.txt`, described in `fixtures/panes/README.md`). The keys measured on 2.1.358:

- A digit alone selects and advances, as before. A pick-one question asked alone takes it the same way, so an
  `Enter` after it would answer whatever comes next.
- The review takes `1` (submit) and `2` (cancel).
- On a pick-many step a digit toggles while `❯` is on an option, types while it is on the field, and does
  nothing on `Next`, where Left moves onto the field.
