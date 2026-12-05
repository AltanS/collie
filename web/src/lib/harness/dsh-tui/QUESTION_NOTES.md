# dsh-tui AskUserQuestionPanel choreography notes

Measured live on `dsh-tui` 0.20.2 (`dsh-core` 0.2.2-rc.5) running inside `herdr-core` 0.1.22 on 2026-12-05 at 200x120 and 80x30.

## Captures

- Single-select:
  - `web/src/fixtures/panes/dsh--v0202-question-single--w200.txt` (option 1 pointed)
  - `web/src/fixtures/panes/dsh--v0202-question-single-moved--w200.txt` (after `Down`, option 2 pointed)
  - `web/src/fixtures/panes/dsh--v0202-question-single-custom--w200.txt` (inline custom answer row focused)
  - `web/src/fixtures/panes/dsh--v0202-question-single--w80.txt` (80-col wrapped footer, option 1 pointed)
  - `web/src/fixtures/panes/dsh--v0202-question-single-moved--w80.txt` (after `Down`, option 2 pointed)
- Multi-select:
  - `web/src/fixtures/panes/dsh--v0202-question-multi--w200.txt` (nothing checked, option 1 pointed)
  - `web/src/fixtures/panes/dsh--v0202-question-multi-checked--w200.txt` (after `Space`, option 1 checked `◉`)
  - `web/src/fixtures/panes/dsh--v0202-question-multi-moved--w200.txt` (after `Down`, option 2 pointed while option 1 stays checked)
- Multi-question batch:
  - `web/src/fixtures/panes/dsh--v0202-question-batch-1--w200.txt` (Question 1/2, option 1 pointed)
  - `web/src/fixtures/panes/dsh--v0202-question-batch-1-moved--w200.txt` (after `Down`, option 2 pointed)
  - `web/src/fixtures/panes/dsh--v0202-question-batch-2--w200.txt` (after `Right`, Question 2/2, option 1 pointed)

## Layout

- In-flow panel replacing the chat composer box at the tail, with 1 to 3 status rows underneath.
- Opening divider: `    ───...▾  📋 Question <pos>/<total>[  · <left> left]   ...───`
- Optional topic header (`    ◈ <header>`), question text, optional detail, option list, optional `    ✎ Custom answer： Type directly…` inline row (full-width colon `U+FF1A`), optional multi-select `    ✓ Submit selection (Enter)` row once at least one option is checked, and a key-hint footer ending in `Ctrl+K to fold / click the header` (wraps onto two lines at 80 cols).
- Single-select options render as `    ❯● <label>` (focused) / `     ○ <label>` (unfocused), with optional 7-space-indented description rows and `marginTop: 1` above the focused row.
- Multi-select options render as `    ❯○ <label>` / `    ❯◉ <label>` (focused) and `     ○ <label>` / `     ◉ <label>` (unfocused).

## Verified keystrokes

- `Up` / `Down`: moves `❯` between options and the inline custom answer row.
- Single-select: `Enter` submits the focused option; `Escape` cancels on Question 1 (or steps to the previous question on Question 2+, where `ctrl+c` cancels the whole batch). Digits are NOT shortcuts; typing any printable character appends to the inline custom answer field.
- Multi-select: `Space` toggles the focused option (`○` <-> `◉`); `Enter` submits once at least one option is checked (if nothing is checked and custom text is empty, `Enter` shows an inline error and stays on the dialog). Digits are NOT shortcuts.
- `Left` / `Right`: switches between questions in a multi-question batch.

## Lift and binding

- Single-select lifts as a walked `prompt-select` (`family: "select"`, caption stem `"Question"` so single and batch captures share one walk group). `coreSignature` drops blank spacers and normalises both `❯` and the moving radio dot `●` -> `○`.
- Multi-select lifts as a `multi-select` checkbox block using `toggle: "arrow-space"` (Up/Down pointer walk verified on each fresh read, then `Space` bound to the verified region), `advanceKeys: ["Enter"]`, and `escape.keys` (`["Escape"]` on Question 1 or `["ctrl+c"]` on Question 2+). `signature` normalises out `❯`, `◉` -> `○`, blank spacers, the optional `✓ Submit selection (Enter)` row, and ` · Selected N` in the footer, while `regionSignature` stays literal for bridge binding.
- Declines (returns null -> unread-dialog Escape card) when `❯` rests on the `✎ Custom answer：` row (`Type answer · ...`), when custom text is already typed, when options are scrolled/windowed (`↑`/`↓` in the pointer column), or when non-status rows appear below the footer.
