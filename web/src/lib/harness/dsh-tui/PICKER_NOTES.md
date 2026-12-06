# dsh-tui overlay picker choreography notes

Measured live on `dsh-tui` 0.20.2 (`dsh-core` 0.2.2-rc.5) running inside `herdr-core` 0.1.22 on 2026-12-05 at 200x120 and 80x30.

## Captures

- `/plan` (`PlanPicker`):
  - `web/src/fixtures/panes/dsh--v0202-plan-picker--w200.txt` (`Off ✓` pointed)
  - `web/src/fixtures/panes/dsh--v0202-plan-picker-moved--w200.txt` (after `Up`, `On` pointed)
  - `web/src/fixtures/panes/dsh--v0202-plan-picker--w80.txt` (`Off ✓` pointed)
  - `web/src/fixtures/panes/dsh--v0202-plan-picker-moved--w80.txt` (after `Up`, `On` pointed)
- `/effort` (`EffortSlider`):
  - `web/src/fixtures/panes/dsh--v0202-effort-slider--w200.txt` (`Max✓`)
  - `web/src/fixtures/panes/dsh--v0202-effort-slider-moved--w200.txt` (after `Left`, `Xhigh✓`)
  - `web/src/fixtures/panes/dsh--v0202-effort-slider--w80.txt` (`Max✓`)
  - `web/src/fixtures/panes/dsh--v0202-effort-slider-moved--w80.txt` (after `Left`, `Xhigh✓`)
- Deliberately NOT lifted:
  - `web/src/fixtures/panes/dsh--v0202-permission-picker--w200.txt`, `-moved--w200.txt`, `--w80.txt`, `-moved--w80.txt`: `/permission` can widen the sandbox in one tap, so it stays raw with the unread-dialog Escape card until reviewed on a phone.
  - `web/src/fixtures/panes/dsh--v0202-model-picker--w200.txt`: `/model` marks its active provider tab and effort tier with ANSI colour alone (no plain-text glyph), so it stays raw with the unread-dialog Escape card.

## Layout and verified keystrokes

- Both overlays render inside a `Pane` opening with `  ──────...` directly above the chat composer box (`╭─ / ⌸ ❯ / ╰─`) and its 2 status rows, with an optional right-aligned toast.
- `/plan`: `Select` -> `ListItem` rows (`    ❯ <label>` / `      <label>` with `✓` on the currently active choice, followed by one 6-space-indented description row per item), footer `    Enter to confirm · Esc to exit`. Verified live: `Up`/`Down` moves `❯`, `Enter` applies the focused option and closes the overlay, `Escape` closes without changing state.
- `/effort`: title `    Reasoning effort`, scale row `    Off ── Low ── Medium ── High ── Xhigh ── Max✓` (`✓` on the active level), footer `    ←/→ to adjust · Enter/Esc to done`. Verified live: `Left`/`Right` applies the adjacent effort level immediately (emitting a toast and moving `✓`), and `Enter` or `Escape` closes the overlay.

## Lift and binding

- `/plan` lifts as a walked `prompt-select` card (`family: "select"`, `caption: "Plan mode"`), with `Cancel` sending `Escape`. `coreSignature` blanks `❯ ` while preserving `✓` and every option label and description.
- `/effort` shows the applied level with one-step Left and Right controls. The check marks the applied setting. The terminal styles the keyboard focus separately, and it can move before the setting updates. Done sends Enter and Close sends Escape.
- Because the chat composer box, status rows, and optional toast add 5 to 6 non-blank rows below the overlay footer, both pickers compute `bindTail = tailLinesFor(rowsBelow)` (at most 8 <= `MAX_TAIL_LINES` 12) so the bridge binds strictly to the overlay region while ignoring the composer and ticking status chrome underneath.
- Fails closed on scrolled/windowed lists (`↑`/`↓` in the pointer column), unknown titles, unexpected rows between the overlay and the chat box, or non-status rows below the chat box.
