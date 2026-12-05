# dsh-tui PlanReviewPanel choreography notes

Measured live on `dsh-tui` 0.20.2 (`dsh-core` 0.2.2-rc.5) running inside `herdr-core` 0.1.22 on 2026-12-05 at 200x120.

## Captures

- `web/src/fixtures/panes/dsh--v0202-plan-review--w200.txt` (`1. Approve` pointed)
- `web/src/fixtures/panes/dsh--v0202-plan-review-moved--w200.txt` (after `Down`, `2. Keep planning` pointed)
- `web/src/fixtures/panes/dsh--v0202-plan-review-feedback--w200.txt` (after second `Down`, inline feedback row `❯✎` focused)

## Layout

- In-flow panel triggered by `exit_plan_mode`, replacing the chat composer box at the tail with 1 to 3 status rows painted underneath.
- Opening divider: `    ───... Plan review ...───`
- Prompt question (`    Approve this plan and leave plan mode?`) followed by the rendered plan markdown (which may itself contain numbered steps `1. ...`, `2. ...`).
- Decision rows pinned near the bottom:
  - `    ❯ 1. Approve` / `      1. Approve` (one space between `❯` and the digit, unlike `ApprovalPanel`)
  - 6-space-indented description row
  - `      2. Keep planning` / `    ❯ 2. Keep planning`
  - 6-space-indented description row
  - Feedback row: `     ✎  Tell the model what to change…` (becomes `    ❯✎` when focused)
- Footer: `    ↑/↓ select · 1/2 quick-pick · type feedback · Ctrl+V paste · Enter submit · Esc dismiss`

## Verified keystrokes

- `Up` / `Down`: moves `❯` across `1. Approve`, `2. Keep planning`, and the `✎` feedback row.
- `Enter`: submits the focused decision row.
- `Escape` (and `ctrl+c`): dismisses the plan review without approving.
- `1` / `2`: quick-pick shortcuts when not typing in the feedback row, but `PlanReviewPanel` refuses Approve if feedback text is non-empty.

## Lift and binding

- Lifted as a walked `prompt-select` (`family: "plan"`, `caption: "Plan review"`, plan markdown carried in `subject`, `Dismiss` sending `Escape`).
- Options are parsed upward from the `✎` feedback row and stop immediately at option `1.`, so numbered steps in the plan markdown above are never parsed as choices.
- `coreSignature` drops blank spacers (handling the `marginTop: 1` focus shift) and blanks `❯ `.
- Declines (returns null -> unread-dialog Escape card) whenever `❯` sits on the `✎` feedback row or the feedback buffer already contains typed text, when the terminal omits the plan body or its text fills the scrolling viewport, or when the footer lacks a live status row.
