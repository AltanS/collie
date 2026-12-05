# dsh-tui ApprovalPanel choreography notes

Measured live on `dsh-tui` 0.20.2 (`dsh-core` 0.2.2-rc.5) running inside `herdr-core` 0.1.22 on 2026-12-05 at 200x120 and 80x30.

## Captures

- `web/src/fixtures/panes/dsh--v0202-approval--w200.txt` (option 1 pointed)
- `web/src/fixtures/panes/dsh--v0202-approval-moved--w200.txt` (after `Down`, option 2 pointed)
- `web/src/fixtures/panes/dsh--v0202-approval--w80.txt` (wrapped command and reason at 80 cols, option 1 pointed)
- `web/src/fixtures/panes/dsh--v0202-approval-moved--w80.txt` (after `Down`, option 2 pointed)

## Layout

- In-flow panel replacing the chat composer box at the tail of the screen, with 1 to 3 status rows painted underneath (usage gauge, model/effort/cache/ctx bar, `esc to interrupt`).
- Opening divider: `    ───... Awaiting approval · <tool> ...───`
- Body: command/request text, reason, optional warnings, and the prompt sentence (`Allow this operation?`).
- Options: `    ❯1. Yes, allow once` / `     2. No` (no space between `❯` and the digit). The focused row renders with `marginTop: 1`, inserting one blank line above whichever option carries `❯`.
- Footer: `    ↑/↓ select · Enter confirm · Esc reject` (or `↑/↓/Tab select ...` when a backend enables typed rejection reasons).

## Verified keystrokes

- `Up` / `Down`: moves `❯` between options (wraps modulo option count).
- `Enter`: commits the focused option.
- `Escape` (and `ctrl+c`): rejects the operation (fail closed).
- Digit `1`..`9`: picks an option on standard DSH two-row prompts, but `ApprovalPanel` disables single-key approve on `defaultToNo` prompts, disables single-key `allow-always` when feedback is enabled, and types digits as text when a rejection feedback row is focused.

## Lift and binding

- Lifted as a walked `prompt-select` (`family: "permission"`, `caption: "Awaiting approval: <tool>"`).
- Every option uses `pointerWalk(pointed, index)` (`Up`/`Down` + `Enter`) rather than raw digits, plus a `Reject` action sending `Escape`.
- `signature` spans `[divider..footer]` (at most 3 status rows below, inside the default 6-row bridge tail window, keeping ticking token/cache figures out of the bound region).
- `coreSignature` drops blank spacer rows (so the moving `marginTop: 1` gap does not break walk identity) and blanks the leading `❯`.
- Fails closed when the subject is missing or visibly clipped, the region contains hidden characters, or the footer lacks a live status row.
